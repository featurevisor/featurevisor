import * as React from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { DatafileContent } from "@featurevisor/types";

import { CatalogNotFoundError, fetchDatafile, fetchEntityDetail } from "../api";
import { useCatalog, useRevision } from "../context/CatalogContext";
import { decodeRouteSegment, getEntityRoute } from "../entityTypes";
import { FullViewDialog, useFocusOnClose, useFullView } from "../components/fullView";
import { isMac } from "../platform";
import { Icon } from "../components/icons";
import { TOKEN_CLASSES } from "../components/trees";
import { variationColor } from "../components/variations";
import {
  Badge,
  Button,
  EmptyState,
  EntityKey,
  PageHeader,
  PageSkeleton,
  pillClass,
} from "../components/ui";
import { getDeadlineClock } from "../metadata";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import type { CatalogIndex } from "../types";
import { getComparedValues, type Cell, type Why } from "../query/engine";
import {
  completeFql,
  expectsMore,
  matchLabel,
  type CompletionItem,
  type CompletionKind,
  type CompletionSource,
} from "../query/complete";
import { toCsv } from "../query/csv";
import { FIRST_QUERY, examplesFor, type ExampleGroup, type ExampleSource } from "../query/examples";
import { parseFql, projectOf, type FqlError, type FqlProject } from "../query/fql";
import {
  queryHash,
  queryOf,
  savedQueryHash,
  savedQueryKeyOf,
  searchWithoutQuery,
} from "../query/link";
import { toMarkdown } from "../query/markdown";
import { evaluates, type Report } from "../query/report";
import { summaryOf } from "../query/summary";
import { QueryCheatSheet } from "./QueryCheatSheet";
import { KEYWORD_CLASS, highlight, markErrors } from "./queryHighlight";
import {
  EVALUATION_LIMIT,
  datafileEnvironments,
  runReport,
  type Result,
  type ResultColumn,
  type ResultRow,
  type ResultValue,
} from "../query/run";

/** `?view=full` opens the full view */
const FULL_VIEW_PARAM = "view";

/** Scenarios CONTEXT offers as people, at most this many, read once the index loads */
const SCENARIO_PEOPLE = 40;

type ScenarioPerson = NonNullable<CompletionSource["scenarios"]>[number];

/**
 * Each attribute's values the conditions compare, in the datafile a query reads unless it names
 * environments: the last environment's, or the project's own. A query evaluating features has it
 * loaded already, and one datafile, rather than each environment's, keeps a large project light.
 */
function useComparedValues(
  wanted: boolean,
  environment: string | null,
  setKey: string | undefined,
) {
  const [values, setValues] = React.useState<Record<string, unknown[]>>();
  const revision = useRevision();
  React.useEffect(() => {
    if (!wanted) return;
    let active = true;
    fetchDatafile(environment, setKey)
      .then((datafile) => {
        if (active) setValues(Object.fromEntries(getComparedValues([datafile])));
      })
      // Without datafiles, as from an older export, values are simply not offered
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [wanted, environment, setKey, revision]);
  return values;
}

/** Test scenarios' people: each scenario's context, and its place in the rollout */
function useScenarioPeople(
  wanted: boolean,
  index: CatalogIndex | undefined,
  setKey: string | undefined,
) {
  const [people, setPeople] = React.useState<ScenarioPerson[]>([]);
  React.useEffect(() => {
    if (!wanted) return;
    const keys = (index?.entities.test || [])
      .filter((entity) => entity.testKind === "scenario")
      .slice(0, SCENARIO_PEOPLE)
      .map((entity) => entity.key);
    if (!keys.length) return;
    let current = true;
    Promise.all(
      keys.map((key) =>
        fetchEntityDetail("test", key, setKey)
          .then((detail): ScenarioPerson | undefined => {
            const test = detail.entity as {
              assertions?: Array<{
                context?: Record<string, unknown>;
                at?: number;
                description?: string;
              }>;
            };
            const first = test.assertions?.find((assertion) => assertion.context);
            if (!first?.context) return undefined;
            return {
              key,
              description: first.description,
              context: first.context,
              at: typeof first.at === "number" ? first.at : undefined,
            };
          })
          .catch(() => undefined),
      ),
    ).then((found) => {
      if (current) setPeople(found.filter((item): item is ScenarioPerson => Boolean(item)));
    });
    return () => {
      current = false;
    };
  }, [wanted, index, setKey]);
  return people;
}

export function QueryPage() {
  const { setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey && decodeRouteSegment(encodedSetKey);
  const { manifest } = useCatalog();
  const { index: read, error } = useCatalogIndex(setKey);
  // A query may ask for anything, so it waits for all there is to know
  const index = manifest.dev?.pending?.length ? null : read;
  const location = useLocation();
  const navigate = useNavigate();
  const environments = React.useMemo(
    () => manifest.projectConfig.environments || [],
    [manifest.projectConfig.environments],
  );
  // The query lives after `#`, so a long one is never cut off on its way to a server. A link to a
  // saved query names it by key instead, so it always opens the query as the project has it now.
  const savedKey = queryOf(location) === null ? savedQueryKeyOf(location) : null;
  const saved = savedKey ? index?.queries?.find((query) => query.key === savedKey) : undefined;
  const written = queryOf(location) ?? saved?.query ?? FIRST_QUERY;
  const [draft, setDraft] = React.useState(written);
  const [ran, setRan] = React.useState(written);
  // The cheat sheet, and what to give focus back to once it closes
  const [helping, setHelping] = React.useState(false);
  const helpOpener = React.useRef<HTMLElement | null>(null);
  useDocumentTitle("Query", setKey);

  // A link or Back changes the URL, which the editor then shows. The URL also echoes what the
  // editor ran, and copying that back could replace what was typed since and move the caret to
  // the end, so the page skips a query it is already showing the results of.
  const shown = React.useRef(ran);
  shown.current = ran;
  React.useEffect(() => {
    if (written === shown.current) return;
    setDraft(written);
    setRan(written);
  }, [written]);

  const where = React.useRef(location);
  where.current = location;
  const run = React.useCallback(
    (query: string) => {
      setRan(query);
      shown.current = query;
      // Keeps the rest of the URL, such as the full view, and moves an older link's `?q=`
      const { pathname, search } = where.current;
      navigate(
        { pathname, search: searchWithoutQuery(search), hash: queryHash(query) },
        { replace: true },
      );
    },
    [navigate],
  );

  // An older link's `?q=` moves after `#` as the page opens
  React.useEffect(() => {
    if (new URLSearchParams(location.search).has("q")) run(written);
  }, [location.search, run, written]);

  // `?view=full` shows the editor and results over the page, with room for wide reports
  const { expanded, open, close } = useFullView(FULL_VIEW_PARAM);
  const expandRef = React.useRef<HTMLButtonElement | null>(null);
  useFocusOnClose(expanded, () => expandRef.current?.focus());
  // Names the query may read, checked once the index loads
  const project = React.useMemo<FqlProject>(
    () => (index ? projectOf(index, environments) : { environments }),
    [index, environments],
  );
  // Runs as you type, once you pause. A query that does not parse yet waits longer, and not at
  // all while completions are open, since the next words often finish it: its errors would
  // interrupt a thought. Cmd+Enter runs at once.
  const [completing, setCompleting] = React.useState(false);
  const draftParses = React.useMemo(
    () => parseFql(draft, project).errors.length === 0,
    [draft, project],
  );
  React.useEffect(() => {
    if (draft === ran || (completing && !draftParses)) return;
    const timer = setTimeout(() => run(draft), draftParses ? 400 : 1500);
    return () => clearTimeout(timer);
  }, [draft, ran, run, draftParses, completing]);
  const parsed = React.useMemo(() => parseFql(ran, project), [ran, project]);
  // Errors are about the query that ran, so the editor marks them only while it shows that query
  const marked = draft === ran ? parsed.errors : undefined;
  const editorRef = React.useRef<HTMLTextAreaElement | null>(null);
  // What completions offer beyond the index loads once the editor is first used: test scenarios'
  // contexts, each in a storage block of its own, and the values conditions compare, from a
  // datafile. Opening the page to read results fetches neither.
  const [editorUsed, setEditorUsed] = React.useState(false);
  const scenarios = useScenarioPeople(editorUsed, index, setKey);
  const comparedValues = useComparedValues(
    editorUsed,
    environments.length ? environments[environments.length - 1] : null,
    setKey,
  );
  // Names the editor completes
  const completions = React.useMemo<CompletionSource>(() => {
    const entities = index?.entities;
    const features = entities?.feature || [];
    const variables = entities?.variable || [];
    const segments = entities?.segment || [];
    const definitions = [...features, ...variables, ...segments, ...(entities?.attribute || [])];
    return {
      environments,
      features: features.map((entity) => ({
        key: entity.key,
        description: entity.description,
        variables: entity.variableKeys || [],
      })),
      variables: variables.map((entity) => ({ key: entity.key, description: entity.description })),
      segments: segments.map((entity) => entity.key),
      attributes: (entities?.attribute || []).map((entity) => ({
        key: entity.key,
        description: entity.description,
      })),
      tags: [...new Set(definitions.flatMap((entity) => entity.tags || []))].sort(),
      owners: [...new Set(definitions.flatMap((entity) => entity.owners || []))].sort(),
      values: comparedValues,
      scenarios,
    };
  }, [index, environments, scenarios, comparedValues]);
  // Examples name this project's own features, teams and attributes
  const exampleGroups = React.useMemo(() => {
    const entities = index?.entities;
    const features = entities?.feature || [];
    const definitions = [...features, ...(entities?.variable || []), ...(entities?.segment || [])];
    const owned = new Map<string, number>();
    for (const owner of definitions.flatMap((entity) => entity.owners || []))
      owned.set(owner, (owned.get(owner) || 0) + 1);
    const references = (refs: string[] | undefined, type: string) =>
      (refs || [])
        .filter((ref) => ref.startsWith(`${type}:`))
        .map((ref) => ref.slice(type.length + 1));
    const source: ExampleSource = {
      features: features.map((entity) => ({
        key: entity.key,
        variations: entity.variationValues || [],
        variables: entity.variableKeys || [],
        segments: references(entity.references, "segment"),
        requires: references(entity.references, "feature"),
      })),
      variables: (entities?.variable || []).map((entity) => entity.key),
      attributes: (entities?.attribute || [])
        .slice()
        .sort((a, b) => (b.usedByCount || 0) - (a.usedByCount || 0) || a.key.localeCompare(b.key))
        .map((entity) => entity.key),
      owners: [...owned]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([owner]) => owner),
      // What features bucket by alone, such as userId. Part of a combined bucketBy, an
      // attribute such as country still names audiences.
      bucketBy: [
        ...new Set(
          features.flatMap((entity) =>
            entity.bucketBy && !/ (?:and|or) /.test(entity.bucketBy) ? [entity.bucketBy] : [],
          ),
        ),
      ],
    };
    return examplesFor(source);
  }, [index]);
  const [lastGood, setLastGood] = React.useState<Report | undefined>(parsed.report);
  React.useEffect(() => {
    if (parsed.report) setLastGood(parsed.report);
  }, [parsed.report]);

  if (error) return <EmptyState title="Unable to load catalog index" description={error} />;
  if (!index) return <PageSkeleton label="Loading the query" variant="overview" />;
  const report = parsed.report || lastGood;
  // A query that ran with errors keeps the last good one's results, dimmed and out of reach
  const stale = !parsed.report;
  // Shown in one place at a time, so a report evaluates once
  const workspace = (
    <>
      <FqlEditor
        value={draft}
        onChange={setDraft}
        onRun={() => run(draft)}
        completions={completions}
        onUse={() => setEditorUsed(true)}
        onCompleting={setCompleting}
        errors={marked}
        textareaRef={editorRef}
      />
      <Errors
        errors={parsed.errors}
        outdated={!marked}
        onSelect={
          marked &&
          ((error) => {
            // Selects what the error is about, or puts the caret where something is missing
            const textarea = editorRef.current;
            textarea?.focus();
            textarea?.setSelectionRange(error.start, error.end);
          })
        }
      />
      {report && (
        <div className={`transition-opacity ${stale ? "opacity-40" : ""}`} inert={stale}>
          <Results report={report} index={index} setKey={setKey} name={saved?.key} stale={stale} />
        </div>
      )}
    </>
  );
  // An example replaces what is typed, and runs at once
  const choose = (query: string) => {
    setDraft(query);
    run(query);
  };
  // Queries the project keeps, grouped by their namespace, each opened by its key
  const namespace = manifest.projectConfig.namespaceCharacter || ".";
  const savedGroups: MenuGroup[] = [];
  for (const query of index.queries || []) {
    const cut = query.key.lastIndexOf(namespace);
    const section = cut === -1 ? "In this project" : query.key.slice(0, cut);
    let group = savedGroups.find((candidate) => candidate.section === section);
    if (!group) savedGroups.push((group = { section, examples: [] }));
    group.examples.push({
      key: query.key,
      title: cut === -1 ? query.key : query.key.slice(cut + 1),
      about: query.description || "",
      query: query.query,
    });
  }
  const openSaved = (key: string) => {
    const { pathname, search } = where.current;
    navigate(
      { pathname, search: searchWithoutQuery(search), hash: savedQueryHash(key) },
      {
        replace: true,
      },
    );
  };
  // Saved comes first when the project keeps any, and is left out when it keeps none
  const menus = (
    <div className="flex items-center gap-2">
      {savedGroups.length > 0 && (
        <ExamplesMenu
          label="Saved"
          groups={savedGroups}
          onChoose={(example) => example.key && openSaved(example.key)}
        />
      )}
      <ExamplesMenu
        label="Examples"
        groups={exampleGroups}
        onChoose={(example) => choose(example.query)}
      />
    </div>
  );
  // A link naming a saved query this set does not keep says so, above the query it shows instead
  const missing = savedKey && !saved && (
    <p role="status" className="text-sm text-muted">
      No saved query called <code className="font-mono text-text">{savedKey}</code> in this project.
    </p>
  );
  const closeHelp = () => {
    setHelping(false);
    requestAnimationFrame(() => helpOpener.current?.focus());
  };
  const help = (
    <button
      type="button"
      onClick={(event) => {
        helpOpener.current = event.currentTarget;
        setHelping(true);
      }}
      aria-label="Open the FQL cheat sheet"
      data-tip="Cheat sheet"
      className={`${TOOL_BUTTON_CLASS} text-ui font-medium`}
    >
      ?
    </button>
  );

  return (
    <div className="pb-8">
      <PageHeader
        title="Query"
        description="Ask the project a question in FQL: what is defined, who owns it, and what people get."
      />
      <div className="page-x space-y-4">
        <div className="flex items-center justify-between gap-3">
          {menus}
          <div className="flex items-center gap-2">
            {help}
            <button
              ref={expandRef}
              type="button"
              onClick={open}
              aria-label="Open the query in a full view"
              data-tip="Full view"
              className={`${TOOL_BUTTON_CLASS} [&>svg]:h-3.5 [&>svg]:w-3.5`}
            >
              <Icon name="expand" />
            </button>
          </div>
        </div>
        {missing}
        {!expanded && workspace}
      </div>
      {expanded && (
        <FullViewDialog
          label="Query in a full view"
          title="Query"
          hint={`${isMac() ? "⌘" : "Ctrl"} Enter runs, Ctrl Space suggests`}
          onClose={close}
        >
          <div className="h-full space-y-4 overflow-auto p-5">
            <div className="flex items-center justify-between gap-3">
              {menus}
              {help}
            </div>
            {workspace}
          </div>
        </FullViewDialog>
      )}
      {helping && (
        <QueryCheatSheet
          onClose={closeHelp}
          onTry={(query) => {
            closeHelp();
            choose(query);
          }}
        />
      )}
    </div>
  );
}

/** The small round buttons beside Examples, for the cheat sheet and the full view */
const TOOL_BUTTON_CLASS =
  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-elevated text-muted outline-none transition-colors hover:border-edge hover:text-text focus-visible:ring-2 focus-visible:ring-accent";

/** How tall the Examples menu grows, and how far it keeps from the window's edges */
const MENU_HEIGHT = 448;
const MENU_WIDTH = 352;
const MENU_MARGIN = 12;

/**
 * Where the Examples menu sits: below its button, or above it when there is more room there,
 * as tall as the room allows. It is placed over the page, since the page's card clips what
 * leaves it, and a short report would cut the menu off.
 */
function menuPlace(button: HTMLElement) {
  const rect = button.getBoundingClientRect();
  const gap = 6;
  const below = window.innerHeight - rect.bottom - gap - MENU_MARGIN;
  const above = rect.top - gap - MENU_MARGIN;
  const width = Math.min(MENU_WIDTH, document.documentElement.clientWidth - 2 * MENU_MARGIN);
  const left = Math.max(
    MENU_MARGIN,
    Math.min(rect.left, document.documentElement.clientWidth - width - MENU_MARGIN),
  );
  const downward = below >= Math.min(MENU_HEIGHT, 240) || below >= above;
  return downward
    ? { left, width, top: rect.bottom + gap, maxHeight: Math.min(MENU_HEIGHT, below) }
    : {
        left,
        width,
        bottom: window.innerHeight - rect.top + gap,
        maxHeight: Math.min(MENU_HEIGHT, above),
      };
}

/** Questions ready to run, by what they are about */
/** An item of the Examples or Saved menu, a saved one with its key */
type MenuItem = ExampleGroup["examples"][number] & { key?: string };
type MenuGroup = { section: string; examples: MenuItem[] };

function ExamplesMenu(props: {
  label: string;
  groups: MenuGroup[];
  onChoose: (item: MenuItem) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = React.useState<React.CSSProperties>();

  React.useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const follow = () => buttonRef.current && setPlace(menuPlace(buttonRef.current));
    follow();
    // It follows its button as the page or the full view scrolls, and as the window resizes
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    return () => {
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      const inside = (target: EventTarget | null) =>
        buttonRef.current?.contains(target as Node) || menuRef.current?.contains(target as Node);
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !inside(event.target)) {
        if (event instanceof KeyboardEvent) {
          event.stopPropagation();
          buttonRef.current?.focus();
        }
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close, true);
    };
  }, [open]);

  return (
    <div>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((current) => !current)}
        className={pillClass(false)}
      >
        {props.label}
        <Icon name="chevronDown" className="-mr-0.5 h-3.5 w-3.5 text-faint" />
      </button>
      {open &&
        place &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={place}
            className="fixed z-[60] overflow-auto rounded-lg bg-elevated p-1 shadow-pop"
          >
            {props.groups.map((group) => (
              <div key={group.section} className="py-1">
                <div className="caption px-2.5 pb-1 pt-1.5">{group.section}</div>
                {group.examples.map((example) => (
                  <button
                    key={example.key ?? example.title}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      props.onChoose(example);
                    }}
                    className="block w-full cursor-pointer rounded px-2.5 py-1.5 text-left hover:bg-raised focus-visible:bg-raised focus-visible:outline-none"
                  >
                    <span className="block text-ui font-medium leading-5 text-text">
                      {example.title}
                    </span>
                    {example.about && (
                      <span className="block text-xs text-muted">{example.about}</span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

const EDITOR_TEXT =
  "m-0 px-4 py-3 font-mono text-ui leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]";

/** A wavy line under what an error is about, as editors mark them */
const ERROR_MARK =
  "underline decoration-rose-500 decoration-wavy decoration-[1.5px] underline-offset-[5px] [text-decoration-skip-ink:none]";

/** How each kind of completion shows its label, as the editor colours the same words */
const COMPLETION_CLASSES: Record<CompletionKind, string> = {
  keyword: KEYWORD_CLASS,
  feature: "text-text",
  variable: "text-text",
  attribute: "text-text",
  column: "text-text",
  operator: TOKEN_CLASSES.operator,
  value: TOKEN_CLASSES.string,
};

/** Characters that open completions as they are typed: names, the start of a key, or a read */
const OPENS_COMPLETIONS = /^[\w'.{*]$/;

/** Characters that open completions where the query waits for something (`expectsMore`) */
const WAITS = /^[ ,([:]$/;

/** The list's width, wide enough for a namespaced key and what it is */
const COMPLETIONS_WIDTH = 384;

/** A label with the letters typed marked, as the list matched them */
function Matched(props: { label: string; typed: string }) {
  const letters = new Set(matchLabel(props.typed, props.label)?.letters);
  if (!letters.size) return <>{props.label}</>;
  return (
    <>
      {props.label.split("").map((character, at) =>
        letters.has(at) ? (
          <span key={at} className="font-bold underline decoration-1 underline-offset-2">
            {character}
          </span>
        ) : (
          character
        ),
      )}
    </>
  );
}

/**
 * A plain text area over its own highlighted copy, so typing, selecting and the caret are the
 * browser's own while the text shows in colour. Completions open as names are typed, where the
 * query waits for something, or with Ctrl+Space, under where the text they complete starts.
 */
function FqlEditor(props: {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  completions: CompletionSource;
  /** The editor is focused or typed in, first of all, so what completions need can load */
  onUse?: () => void;
  /** Whether completions are showing, while which a query that does not parse waits to run */
  onCompleting?: (showing: boolean) => void;
  /** Errors in the query shown, each underlined where it is */
  errors?: FqlError[];
  textareaRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
}) {
  const { value, errors } = props;
  const segments = React.useMemo(() => markErrors(highlight(value), errors || []), [value, errors]);
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const ownRef = React.useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = props.textareaRef ?? ownRef;
  const markerRef = React.useRef<HTMLSpanElement | null>(null);
  const activeRef = React.useRef<HTMLLIElement | null>(null);
  const [caret, setCaret] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<{ top: number; left: number } | null>(null);
  // Where the caret goes once a chosen completion is in the text
  const pendingCaret = React.useRef<number | null>(null);
  // Set while a completion goes in through the browser's editing, which reports it as typing
  const accepting = React.useRef(false);
  const listId = React.useId();

  const completion = React.useMemo(
    () => (open && caret !== null ? completeFql(value, caret, props.completions) : null),
    [open, caret, value, props.completions],
  );
  const items = completion?.items || [];
  const showing = items.length > 0 && position !== null;
  const { onCompleting } = props;
  React.useEffect(() => onCompleting?.(showing), [showing, onCompleting]);
  // What is written of the item so far, whose letters the list marks in each label
  const written = completion && caret !== null ? value.slice(completion.from, caret) : "";

  React.useLayoutEffect(() => {
    const marker = markerRef.current;
    const box = boxRef.current;
    if (!completion || !marker || !box) {
      setPosition(null);
      return;
    }
    const width = COMPLETIONS_WIDTH;
    setPosition({
      top: marker.offsetTop + marker.offsetHeight,
      left: Math.max(0, Math.min(marker.offsetLeft, box.clientWidth - width - 8)),
    });
  }, [completion, value]);

  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (pendingCaret.current === null || !textarea) return;
    textarea.setSelectionRange(pendingCaret.current, pendingCaret.current);
    setCaret(pendingCaret.current);
    pendingCaret.current = null;
  }, [value]);

  React.useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, showing]);

  const accept = (item: CompletionItem) => {
    const textarea = textareaRef.current;
    if (!completion || !textarea) return;
    let insert = item.insert;
    let target = completion.from + (item.cursor ?? insert.length);
    // A keyword's space is not doubled where one already follows, and the caret steps over it
    if (
      item.cursor === undefined &&
      insert.endsWith(" ") &&
      /\s/.test(value.charAt(completion.to))
    ) {
      insert = insert.slice(0, -1);
      target = completion.from + insert.length + 1;
    }
    const next = value.slice(0, completion.from) + insert + value.slice(completion.to);
    setActive(0);
    setOpen(Boolean(item.chain));
    if (next === value) {
      // Completing a word already written in full changes no text, so nothing later would move
      // the caret. It moves now, rather than at the next keystroke.
      textarea.setSelectionRange(target, target);
      setCaret(target);
      return;
    }
    pendingCaret.current = target;
    // Through the browser's own editing, so Undo takes the completion back as it does typing
    textarea.setSelectionRange(completion.from, completion.to);
    accepting.current = true;
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, insert);
    } finally {
      accepting.current = false;
    }
    if (!inserted) props.onChange(next);
  };

  const caretOf = (textarea: HTMLTextAreaElement) =>
    textarea.selectionStart === textarea.selectionEnd ? textarea.selectionEnd : null;

  return (
    <div ref={boxRef} className="card relative transition-colors focus-within:border-accent">
      <pre aria-hidden="true" className={`${EDITOR_TEXT} pointer-events-none text-text`}>
        {segments.map((segment, index) =>
          segment.error && !segment.text ? (
            // Where something is missing: a mark one character wide that takes no room
            <span key={index} className={`absolute ${ERROR_MARK}`}>
              {"\u00a0"}
            </span>
          ) : segment.className || segment.error ? (
            <span
              key={index}
              className={[segment.className, segment.error && ERROR_MARK].filter(Boolean).join(" ")}
            >
              {segment.text}
            </span>
          ) : (
            segment.text
          ),
        )}
        {/* keeps a last empty line as tall as the text area's */}
        {"\n"}
      </pre>
      {completion && (
        // An invisible copy of the text up to what is completed, to find where that sits
        <div
          aria-hidden="true"
          className={`${EDITOR_TEXT} pointer-events-none invisible absolute inset-0`}
        >
          {value.slice(0, completion.from)}
          <span ref={markerRef}>{"\u200b"}</span>
        </div>
      )}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => {
          // A completion going in has set the list already
          if (!accepting.current) {
            // Typing starts afresh: a caret a completion meant to place no longer applies
            pendingCaret.current = null;
            const input = event.nativeEvent as InputEvent;
            const typed = input.inputType === "insertText" ? input.data || "" : "";
            const char = typed.slice(-1);
            // A name, a quote or a read opens the list, and so does a space or bracket where
            // the query waits for something particular, such as after WHERE or an operator
            if (
              OPENS_COMPLETIONS.test(char) ||
              (WAITS.test(char) && expectsMore(event.target.value, event.target.selectionEnd ?? 0))
            )
              setOpen(true);
            else if (!input.inputType?.startsWith("delete")) setOpen(false);
            setActive(0);
          }
          setCaret(caretOf(event.target));
          props.onChange(event.target.value);
        }}
        onSelect={(event) => setCaret(caretOf(event.currentTarget))}
        onMouseDown={() => setOpen(false)}
        onFocus={props.onUse}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          props.onUse?.();
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            setOpen(false);
            props.onRun();
            return;
          }
          if (event.ctrlKey && event.key === " ") {
            event.preventDefault();
            setCaret(caretOf(event.currentTarget));
            setOpen(true);
            return;
          }
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) setOpen(false);
          if (!showing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((current) => (current + step + items.length) % items.length);
          } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
            event.preventDefault();
            accept(items[Math.min(active, items.length - 1)]);
          } else if (event.key === "Escape") {
            // Closes the list only, not a full view around the editor
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="FQL query"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={showing ? listId : undefined}
        aria-activedescendant={showing ? `${listId}-${active}` : undefined}
        className={`${EDITOR_TEXT} absolute inset-0 h-full w-full resize-none overflow-hidden bg-transparent text-transparent caret-text outline-none selection:bg-sky-200/60`}
      />
      {showing && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Completions"
          // Keeps the caret in the text area while an item is clicked
          onMouseDown={(event) => event.preventDefault()}
          className="absolute z-30 max-h-64 overflow-auto rounded-lg bg-elevated p-1 text-xs shadow-pop"
          style={{ top: position.top, left: position.left, width: COMPLETIONS_WIDTH }}
        >
          {items.map((item, index) => (
            <li
              key={`${item.kind}:${item.label}`}
              id={`${listId}-${index}`}
              ref={index === active ? activeRef : undefined}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onClick={() => accept(item)}
              className={`flex cursor-pointer items-baseline gap-3 rounded px-2 py-1.5 ${index === active ? "bg-raised" : ""}`}
            >
              <span className={`shrink-0 font-mono ${COMPLETION_CLASSES[item.kind]}`}>
                <Matched label={item.label} typed={written} />
              </span>
              {item.detail && <span className="ml-auto truncate text-faint">{item.detail}</span>}
            </li>
          ))}
          {completion?.more ? (
            <li aria-hidden="true" className="px-2 py-1 text-faint">
              {completion.more.toLocaleString()} more. Type to narrow them.
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

function Errors(props: {
  errors: FqlError[];
  /** The editor shows another query now, so these fade until it runs, as results do */
  outdated?: boolean;
  onSelect?: (error: FqlError) => void;
}) {
  if (!props.errors.length) return null;
  return (
    <ul
      className={`space-y-1 rounded-lg bg-rose-50 px-4 py-3 text-ui leading-5 text-rose-800 transition-opacity ${props.outdated ? "opacity-50" : ""}`}
    >
      {props.errors.map((error, index) => {
        const where = `Line ${error.line}, column ${error.column}:`;
        return (
          <li key={index}>
            {/* Selects what the error is about in the editor, once it shows the query that ran */}
            {props.onSelect ? (
              <button
                type="button"
                onClick={() => props.onSelect!(error)}
                data-tip="Select it in the query"
                className="cursor-pointer rounded-sm font-medium underline decoration-rose-300 underline-offset-2 outline-none hover:decoration-rose-600 focus-visible:ring-2 focus-visible:ring-accent"
              >
                {where}
              </button>
            ) : (
              <span className="font-medium">{where}</span>
            )}{" "}
            {error.message}
          </li>
        );
      })}
    </ul>
  );
}

/** The datafiles a report evaluates with, one per environment it reads, or the project's own */
function useDatafiles(wanted: Array<string | null>, setKey?: string) {
  const key = JSON.stringify([setKey, wanted]);
  const [state, setState] = React.useState<{
    key: string;
    datafiles?: Map<string | null, DatafileContent>;
    error?: string;
  }>({ key: "" });
  const revision = useRevision();

  React.useEffect(() => {
    if (!wanted.length) return;
    let active = true;
    Promise.all(wanted.map((environment) => fetchDatafile(environment, setKey)))
      .then((loaded) => {
        if (active)
          setState({
            key,
            datafiles: new Map(wanted.map((environment, index) => [environment, loaded[index]])),
          });
      })
      .catch((reason) => {
        if (active)
          setState({
            key,
            // Only a missing file means an older export, and anything else may pass on a retry
            error:
              reason instanceof CatalogNotFoundError
                ? "This Catalog was exported without datafiles. Export it again with this version to evaluate."
                : "The datafiles did not load. Reload the page to try again.",
          });
      });
    return () => {
      active = false;
    };
  }, [key, revision]);

  return state.key === key ? state : { key, datafiles: undefined, error: undefined };
}

/**
 * Memoised, so typing in the editor never renders the rows again: its props change only when a
 * query runs
 */
const Results = React.memo(function Results(props: {
  report: Report;
  index: CatalogIndex;
  setKey?: string;
  /** A saved query's key, which names a download */
  name?: string;
  /** The query that ran has errors, so these are the last good query's results */
  stale?: boolean;
}) {
  const { report, index, setKey, stale } = props;
  const { manifest } = useCatalog();
  const hasEnvironments = Boolean(manifest.projectConfig.environments?.length);
  const wanted = evaluates(report) ? datafileEnvironments(report, hasEnvironments) : [];
  const { datafiles, error } = useDatafiles(wanted, setKey);
  // Deadlines read against the browser's clock, as everywhere in the Catalog
  const clock = React.useMemo(() => getDeadlineClock(), []);
  const result = React.useMemo(
    () =>
      evaluates(report) && !datafiles
        ? undefined
        : runReport({ report, index, datafiles, hasEnvironments, clock }),
    [report, index, datafiles, hasEnvironments, clock],
  );
  const [why, setWhy] = React.useState<{ title: string; cell: Cell } | null>(null);
  // A new report has new cells, so an open explanation would be about the old one, and errors
  // in the query that ran leave it explaining results no longer current
  React.useEffect(() => setWhy(null), [report]);
  React.useEffect(() => {
    if (stale) setWhy(null);
  }, [stale]);

  if (error) return <EmptyState title="Unable to evaluate" description={error} />;
  if (!result) return <p className="text-sm text-muted">Loading datafiles…</p>;
  if (result.tooMany) {
    return (
      <EmptyState
        title={`${result.tooMany.toLocaleString()} evaluations is more than the page runs at once`}
        description={`It runs up to ${EVALUATION_LIMIT.toLocaleString()}. Narrow the query with WHERE, fewer values, columns or environments.`}
      />
    );
  }
  return (
    <div className="space-y-3">
      <Summary result={result} name={props.name} />
      {result.rows.length === 0 ? (
        <EmptyState title="Nothing matches" />
      ) : (
        <ResultTable
          result={result}
          setKey={setKey}
          onWhy={(title, cell) => setWhy({ title, cell })}
        />
      )}
      {why && (
        <WhyPanel
          title={why.title}
          why={why.cell.why}
          cell={why.cell}
          onClose={() => setWhy(null)}
        />
      )}
    </div>
  );
});

/** Saves text as a file, as a link with `download` does */
function download(fileName: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url));
}

function Summary(props: { result: Result; name?: string }) {
  const { result } = props;
  const [copied, setCopied] = React.useState("");
  const copy = (what: string, text: string) =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(""), 1500);
    });
  // The CSV `query --format=csv` prints, after a byte order mark so a spreadsheet reads it as UTF-8.
  // A saved query names the file by its key.
  const downloadCsv = () =>
    download(`${props.name ?? "query"}.csv`, `\uFEFF${toCsv(result)}\n`, "text/csv;charset=utf-8");
  const { shown, lens, missing } = summaryOf(result);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>
          {shown}
          {result.evaluations ? `, ${result.evaluations.toLocaleString()} evaluations` : ""}
          {lens && (
            <>
              {" "}
              · <span className="font-medium text-text">{lens}</span>
            </>
          )}
        </span>
        <span className="flex gap-3">
          <button
            type="button"
            className="cursor-pointer text-muted hover:text-text"
            onClick={() => copy("link", window.location.href)}
          >
            {copied === "link" ? "Copied" : "Copy link"}
          </button>
          <button
            type="button"
            className="cursor-pointer text-muted hover:text-text"
            onClick={() => copy("markdown", toMarkdown(result))}
          >
            {copied === "markdown" ? "Copied" : "Copy as Markdown"}
          </button>
          <button
            type="button"
            className="cursor-pointer text-muted hover:text-text"
            onClick={downloadCsv}
          >
            Download CSV
          </button>
        </span>
      </div>
      {missing && (
        <p className="text-xs text-muted">
          Some features bucket by <CodeList items={missing} />, which CONTEXT does not give, so they
          read as shares. Add{" "}
          {missing.length === 1 && !/ (and|or) /.test(missing[0]) ? "it" : "them"} to CONTEXT for
          one context’s answer everywhere.
        </p>
      )}
    </div>
  );
}

/** Names in code, joined as a sentence joins them: `a`, `b` and `c` */
function CodeList(props: { items: string[] }) {
  return (
    <>
      {props.items.map((item, index) => (
        <React.Fragment key={item}>
          {index === 0 ? "" : index === props.items.length - 1 ? " and " : ", "}
          <code className="font-mono text-text">{item}</code>
        </React.Fragment>
      ))}
    </>
  );
}

const CELL_PLACEHOLDER = <span className="text-faint">—</span>;

/** Rows a result shows at first, and how many more each frame adds once all are asked for */
const RESULT_ROWS = 500;

/** A property's value, as the lists show the same things */
function ValueView(props: {
  value: ResultValue;
  setKey?: string;
  variations: string[];
  onWhy: (cell: Cell) => void;
}) {
  const { value } = props;
  if (value.cell && value.detail) {
    // A rule, reason, override or share, opening the same explanation as the answer it is about
    return (
      <button
        type="button"
        onClick={() => props.onWhy(value.cell!)}
        className="cursor-pointer rounded text-left font-mono text-xs text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
        data-tip="Why?"
      >
        {value.text || CELL_PLACEHOLDER}
      </button>
    );
  }
  if (value.cell) {
    return (
      <CellView
        cell={value.cell}
        variations={props.variations}
        onClick={() => props.onWhy(value.cell!)}
      />
    );
  }
  if (value.tone) {
    const tone = value.tone === "on" ? "success" : value.tone === "partial" ? "warning" : undefined;
    return <Badge tone={tone}>{value.text}</Badge>;
  }
  if (value.link) {
    return (
      <Link
        to={getEntityRoute(value.link.type, value.link.key, props.setKey)}
        className="font-mono text-ui font-medium text-text underline-offset-2 hover:text-primary hover:underline"
      >
        <EntityKey value={value.link.key} className="[text-wrap:balance]" />
      </Link>
    );
  }
  if (value.list) {
    if (!value.list.length) return CELL_PLACEHOLDER;
    return (
      <span className="flex flex-wrap gap-1">
        {value.list.map((item) => (
          <Badge key={item}>{item}</Badge>
        ))}
      </span>
    );
  }
  if (value.text === "") return CELL_PLACEHOLDER;
  if (value.type === "boolean")
    return value.raw ? (
      <span className="text-success">Yes</span>
    ) : (
      <span className="text-muted">No</span>
    );
  if (value.type === "date") {
    // The day is what a table compares, and the moment shows on hover
    const day = /^\d{4}-\d{2}-\d{2}/.exec(value.text)?.[0];
    return (
      <span className="whitespace-nowrap tabular-nums" data-tip={value.text} data-tip-cut="">
        {day ?? value.text}
      </span>
    );
  }
  if (value.type === "number") return <span className="tabular-nums">{value.text}</span>;
  // One short word, such as an owner like `checkout-team`, is a name, so it never breaks at a hyphen
  const word =
    value.type === "text" && value.text.length <= 40 && !/\s/.test(value.text)
      ? " whitespace-nowrap"
      : "";
  return (
    <span
      className={`${value.type === "text" ? "text-text" : "font-mono text-xs text-text"}${word}`}
    >
      {value.text}
    </span>
  );
}

/** A heading cell. Headings that show keys keep their case, the rest are small capitals. */
const thBase = "border-b border-border px-4 py-2 text-left text-xs font-medium text-faint";
const tdClass = "border-b border-border px-4 py-2 align-top text-ui leading-5";
const sticky = "sticky left-0 bg-elevated";
/** Keys stay wide enough to read, and a long one breaks between its words */
const keyClass = "min-w-[12rem]";
const isKey = (column: ResultColumn) =>
  column.column.expr.kind === "property" && column.column.expr.name === "key";

function Heading(props: { column: ResultColumn; setKey?: string }) {
  const { heading } = props.column;
  if (!heading.entity || props.column.column.alias !== undefined) return <>{heading.text}</>;
  return (
    <>
      <Link
        to={getEntityRoute(heading.entity.type, heading.entity.key, props.setKey)}
        className="font-mono text-ui font-medium text-text underline-offset-2 hover:text-primary hover:underline"
      >
        <EntityKey value={heading.entity.key} />
      </Link>
      <span className="ml-1.5 font-normal text-faint">{heading.detail}</span>
    </>
  );
}

function variationsOf(result: Result) {
  const variations = new Set<string>();
  for (const row of result.rows) {
    for (const value of row.values.flat())
      if (value.cell?.variation) variations.add(value.cell.variation);
  }
  return [...variations];
}

/**
 * The report's rows, columns in SELECT's order after whatever says what each row is about. In a
 * matrix, each read column splits into one per environment, or with BY CONTEXT one per context.
 */
function ResultTable(props: {
  result: Result;
  setKey?: string;
  onWhy: (title: string, cell: Cell) => void;
}) {
  const { result } = props;
  const variations = variationsOf(result);
  // The first rows at once, and the rest a chunk per frame once asked, so thousands of rows
  // never block one task. Asking belongs to the result it was asked for.
  const [asked, setAsked] = React.useState<{ result: Result; rows: number } | null>(null);
  const shownRows = asked?.result === result ? asked.rows : RESULT_ROWS;
  const growing = asked?.result === result && shownRows < result.rows.length;
  React.useEffect(() => {
    if (!growing) return;
    const frame = window.requestAnimationFrame(() =>
      React.startTransition(() => setAsked({ result, rows: shownRows + RESULT_ROWS })),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [growing, result, shownRows]);
  const hidden = result.rows.length - shownRows;
  // A matrix splits each read into a column for each environment, or with BY CONTEXT each context
  const split = result.matrix && result.across.length > 1;
  const headingClass = (column: ResultColumn) =>
    column.heading.entity && column.column.alias === undefined
      ? `${thBase} whitespace-nowrap`
      : thBase;
  const cell = (
    row: ResultRow,
    column: ResultColumn,
    value: ResultValue,
    environment?: string | null,
  ) => (
    <ValueView
      value={value}
      setKey={props.setKey}
      variations={variations}
      onWhy={(evaluated) =>
        props.onWhy(
          [column.heading.text, row.title, environment].filter(Boolean).join(" · "),
          evaluated,
        )
      }
    />
  );

  return (
    <div className="card overflow-x-auto">
      {/* Borders are the cells' own: a pinned cell would paint over ones it shared */}
      <table className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            {result.columns.map((column, index) => (
              <th
                key={index}
                className={`${headingClass(column)} ${index === 0 ? sticky : ""}`}
                rowSpan={split && !column.spread ? 2 : 1}
                colSpan={split && column.spread ? result.across.length : 1}
              >
                <Heading column={column} setKey={props.setKey} />
              </th>
            ))}
          </tr>
          {split && (
            <tr>
              {result.columns.flatMap((column, index) =>
                column.spread
                  ? result.across.map((label) => (
                      <th
                        key={`${index}:${label}`}
                        className={`${thBase} whitespace-nowrap font-medium`}
                      >
                        {label}
                      </th>
                    ))
                  : [],
              )}
            </tr>
          )}
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {result.rows.slice(0, shownRows).map((row) => (
            <tr key={row.id} className="hover:bg-raised/40">
              {result.columns.map((column, index) => {
                const value = row.values[index];
                if (Array.isArray(value)) {
                  return value.map((item, at) => (
                    <td key={`${index}:${at}`} className={tdClass}>
                      {cell(row, column, item, result.across[at])}
                    </td>
                  ));
                }
                return (
                  <td
                    key={index}
                    className={`${tdClass} ${index === 0 ? sticky : ""} ${column.automatic ? "font-mono text-xs" : ""} ${isKey(column) ? keyClass : ""}`}
                  >
                    {cell(row, column, value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && !growing && (
        <div className="flex justify-center border-t border-border p-3">
          <Button onClick={() => setAsked({ result, rows: shownRows + RESULT_ROWS })}>
            Show all {result.rows.length.toLocaleString()} rows
          </Button>
        </div>
      )}
    </div>
  );
}

function CellView(props: { cell: Cell; onClick: () => void; variations: string[] }) {
  const { cell } = props;
  const body =
    cell.tone === "on" ? (
      <Badge tone="success">{cell.text}</Badge>
    ) : cell.tone === "off" ? (
      <Badge>{cell.text}</Badge>
    ) : cell.tone === "partial" ? (
      <Badge tone="info">{cell.text}</Badge>
    ) : cell.variation ? (
      <span className="inline-flex items-center gap-1.5 font-mono text-xs text-text">
        <span
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-sm ${variationColor(props.variations.indexOf(cell.variation))}`}
        />
        {cell.text}
      </span>
    ) : (
      <span className={`font-mono text-xs ${cell.tone === "none" ? "text-muted" : "text-text"}`}>
        {cell.text || "—"}
      </span>
    );
  // A value read at one place in a rollout says so, and Why says how to read one context's
  const varies = cell.why.depends?.length;
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="cursor-pointer rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
      data-tip={varies ? `Varies with ${cell.why.depends!.join(", ")}. Why?` : "Why?"}
    >
      {body}
      {varies ? <span className="ml-1.5 text-2xs font-medium text-faint">varies</span> : null}
    </button>
  );
}

/** Why a cell says what it says, as `evaluate --explain` would put it */
function WhyPanel(props: { title: string; cell: Cell; why: Why; onClose: () => void }) {
  const { why } = props;
  const facts: Array<[string, React.ReactNode]> = [
    ["Answer", props.cell.text],
    [
      "Lens",
      why.lens === "audience"
        ? why.depends?.length
          ? "Everyone matching this row, who fall in different places of the rollouts it depends on."
          : why.missing && why.bucketBy && why.missing !== why.bucketBy
            ? `Everyone matching this row. Without ${why.missing}, part of what this feature buckets by (${why.bucketBy}), a rollout reads as the share it enables.`
            : `Everyone matching this row. Without ${why.bucketBy || "what it buckets by"}, which this feature buckets by, a rollout reads as the share it enables.`
        : why.lens === "context"
          ? why.at !== undefined
            ? `One context, placed at ${why.at}% of the rollout.`
            : `One context, bucketed by its ${why.bucketBy || "own attributes"}.`
          : "Exact. Everyone matching this row gets this value.",
    ],
    ["Reason", <code key="reason">{why.reason}</code>],
  ];
  if (why.forced) facts.push(["Decided by", "A force entry"]);
  if (why.ruleKey) facts.push(["Matched rule", <code key="rule">{why.ruleKey}</code>]);
  if (why.requires?.length) {
    facts.push([
      "Requires",
      <span key="requires" className="flex flex-col gap-0.5">
        {why.requires.map((item) => (
          <span key={`${item.feature}:${item.variation ?? ""}`}>
            <code>{item.feature}</code>
            {item.variation ? (
              <>
                {" "}
                as <code>{item.variation}</code>
              </>
            ) : null}
            , {item.percentage}% of this audience
          </span>
        ))}
      </span>,
    ]);
  }
  if (why.percentage !== undefined)
    facts.push([
      why.requires?.length ? "Share" : "Rule’s rollout",
      `${why.percentage}% of this audience`,
    ]);
  if (why.split) {
    facts.push([
      "Split",
      <span key="split" className="flex flex-col gap-0.5">
        {why.split.map((share) => (
          <span key={share.variation}>
            <code>{share.variation}</code> {share.percentage}%
            {share.value !== undefined ? (
              <>
                , <code>{share.value}</code>
              </>
            ) : null}
          </span>
        ))}
      </span>,
    ]);
  }
  if (why.overrideKey)
    facts.push(["Matched override", <code key="override">{why.overrideKey}</code>]);
  if (why.depends?.length) {
    const features = why.depends;
    facts.push([
      "Varies with",
      <span key="depends">
        {features.map((feature, at) => (
          <React.Fragment key={feature}>
            {at > 0 ? ", " : null}
            <code>{feature}</code>
          </React.Fragment>
        ))}
        . This is the value at one place in{" "}
        {features.length === 1 ? "its rollout" : "their rollouts"}. Write <code>AT</code>, such as{" "}
        <code>AT 75</code>, or a context with what{" "}
        {features.length === 1 ? "it buckets" : "they bucket"} by, to read one context’s.
      </span>,
    ]);
  }

  return (
    <div
      role="dialog"
      aria-label={`Why: ${props.title}`}
      className="fixed bottom-4 right-4 z-40 w-[22rem] max-w-[calc(100vw-2rem)] rounded-lg bg-elevated p-4 shadow-pop"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="caption">Why</div>
          <div className="truncate text-ui font-medium leading-5 text-text">{props.title}</div>
        </div>
        <button
          type="button"
          onClick={props.onClose}
          aria-label="Close"
          className="cursor-pointer rounded px-1.5 text-muted hover:text-text"
        >
          ×
        </button>
      </div>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
        {facts.map(([label, value]) => (
          <React.Fragment key={label}>
            <dt className="text-faint">{label}</dt>
            <dd className="text-text">{value}</dd>
          </React.Fragment>
        ))}
      </dl>
    </div>
  );
}
