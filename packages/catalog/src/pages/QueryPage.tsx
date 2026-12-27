import * as React from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { DatafileContent } from "@featurevisor/types";

import { CatalogNotFoundError, fetchDatafile } from "../api";
import { useCatalog, useRevision } from "../context/CatalogContext";
import { decodeRouteSegment, getEntityRoute } from "../entityTypes";
import { FullViewDialog, useFocusOnClose, useFullView } from "../components/fullView";
import { isMac } from "../platform";
import { Icon } from "../components/icons";
import { CodeEditor } from "../components/codeEditor";
import { variationColor } from "../components/variations";
import {
  Badge,
  Button,
  EmptyState,
  EntityKey,
  Message,
  PageHeader,
  PageSkeleton,
  pillClass,
} from "../components/ui";
import { formatDate, formatFullTimestamp, formatTime } from "../dates";
import { getDeadlineClock } from "../metadata";
import { Editable, useQueryDraft, useUnsaved, type Unsaved } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import type { CatalogIndex } from "../types";
import type { Cell, Why } from "../query/engine";
import { completeFql } from "../query/complete";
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
import { orderFql, orderOf, orderWords, startsDescending } from "../query/order";
import { evaluates, type Report, type ReportColumn } from "../query/report";
import { useCompletionSource } from "../query/useCompletionSource";
import { summaryOf } from "../query/summary";
import { QueryCheatSheet } from "./QueryCheatSheet";
import { highlight } from "./queryHighlight";
import {
  EVALUATION_LIMIT,
  datafileEnvironments,
  runReport,
  type Result,
  type ResultColumn,
  type ResultRow,
  type ResultValue,
} from "../query/run";
import { isChanged, runUnsaved } from "../query/unsaved";

/** `?view=full` opens the full view */
const FULL_VIEW_PARAM = "view";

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
  // Where definitions can be changed, what is typed over a saved query is a draft of it
  const kept = useQueryDraft(savedKey, setKey);
  // For as long as that is still being read, what is there stays
  const isReading = kept !== undefined && kept.text === undefined;
  const written =
    queryOf(location) ?? kept?.text ?? saved?.query ?? (isReading ? undefined : FIRST_QUERY);
  const [draft, setDraft] = React.useState(written ?? FIRST_QUERY);
  const [ran, setRan] = React.useState(draft);
  // The cheat sheet, and what to give focus back to once it closes
  const [helping, setHelping] = React.useState(false);
  const helpOpener = React.useRef<HTMLElement | null>(null);
  useDocumentTitle("Query", setKey);

  // A link or Back changes the URL, which the editor then shows. The URL also echoes what the
  // editor ran, and copying that back could replace what was typed since and move the caret to
  // the end, so the page skips a query it is already showing the results of.
  const shown = React.useRef(ran);
  shown.current = ran;
  const typed = React.useRef(draft);
  typed.current = draft;
  // The saved query that was typed over before it was read
  const early = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (written === undefined || (early.current !== null && early.current === savedKey)) return;
    // A draft is as it was typed, apart from any space at its end
    if (written === shown.current || written === typed.current.trimEnd()) return;
    setDraft(written);
    setRan(written);
  }, [written]);

  const where = React.useRef(location);
  where.current = location;
  const keeping = React.useRef(kept);
  keeping.current = kept;
  React.useEffect(() => {
    if (isReading) return;
    if (early.current !== null && early.current === savedKey) kept?.change(typed.current);
    early.current = null;
  }, [isReading, savedKey]);
  const type = (query: string) => {
    setDraft(query);
    if (isReading) early.current = savedKey;
    else kept?.change(query);
  };
  const typing = React.useRef(type);
  typing.current = type;
  const run = React.useCallback(
    (query: string, isAnother = false) => {
      setRan(query);
      shown.current = query;
      // The URL goes on naming the saved query that this is a draft of
      if (keeping.current && !isAnother) return;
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
    if (written !== undefined && new URLSearchParams(location.search).has("q")) run(written);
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
  // What completions offer beyond the index loads once the editor is first used. Opening the page
  // to read results fetches none of it.
  const [editorUsed, setEditorUsed] = React.useState(false);
  const completions = useCompletionSource(editorUsed, index, environments, setKey);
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
  const complete = React.useCallback(
    (query: string, caret: number) => completeFql(query, caret, completions),
    [completions],
  );
  // A heading writes ORDER BY for its column, which also says how it is written
  const order = React.useCallback(
    (column: ReportColumn, descending: boolean) => {
      const query = orderFql(typed.current, column, descending);
      typing.current(query);
      run(query);
    },
    [run],
  );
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
      <CodeEditor
        label="FQL query"
        value={draft}
        onChange={type}
        onSubmit={() => run(draft)}
        highlight={highlight}
        complete={complete}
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
          <Results
            report={report}
            index={index}
            setKey={setKey}
            name={saved?.key}
            stale={stale}
            onOrder={order}
          />
        </div>
      )}
    </>
  );
  // An example replaces what is typed, and runs at once
  const choose = (query: string) => {
    setDraft(query);
    run(query, true);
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
    <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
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
      <Editable kind="query" saved={kept && savedKey!} text={draft} setKey={setKey} />
    </div>
  );
  // A link naming a saved query this set does not keep says so, above the query it shows instead
  const missing = savedKey && !saved && !kept && (
    <p role="status" className="text-ui text-muted">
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
        <div className="flex items-start justify-between gap-3">
          {menus}
          <div className="flex shrink-0 items-center gap-2">
            {help}
            <button
              ref={expandRef}
              type="button"
              onClick={open}
              aria-label="Open the query in a full view"
              data-tip="Full view"
              className={`${TOOL_BUTTON_CLASS} [&>svg]:h-3.5 [&>svg]:w-3.5`}
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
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
            <div className="flex items-start justify-between gap-3">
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
            <Message>{error.message}</Message>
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
  onOrder: (column: ReportColumn, descending: boolean) => void;
}) {
  const { report, index, setKey, stale } = props;
  const { manifest } = useCatalog();
  const hasEnvironments = Boolean(manifest.projectConfig.environments?.length);
  const wanted = evaluates(report) ? datafileEnvironments(report, hasEnvironments) : [];
  const { datafiles, error } = useDatafiles(wanted, setKey);
  // Deadlines read against the browser's clock, as everywhere in the Catalog
  const clock = React.useMemo(() => getDeadlineClock(), []);
  const unsaved = useUnsaved(wanted, setKey);
  const next = unsaved?.datafiles;
  const { result, changed } = React.useMemo((): { result?: Result; changed?: number } => {
    if (!evaluates(report)) return { result: runReport({ report, index, hasEnvironments, clock }) };
    if (!datafiles) return {};
    const input = { report, index, datafiles, hasEnvironments, clock };
    return next ? runUnsaved(input, next) : { result: runReport(input) };
  }, [report, index, datafiles, next, hasEnvironments, clock]);
  const [onlyChanged, setOnlyChanged] = React.useState(false);
  const shown = React.useMemo(
    // Once nothing is different there is nothing to show only, and all of it is back
    () =>
      result && changed && onlyChanged
        ? { ...result, rows: result.rows.filter(isChanged) }
        : result,
    [result, changed, onlyChanged],
  );
  const [why, setWhy] = React.useState<{ title: string; cell: Cell } | null>(null);
  // A new report has new cells, so an open explanation would be about the old one, and errors
  // in the query that ran leave it explaining results no longer current
  React.useEffect(() => setWhy(null), [report]);
  React.useEffect(() => {
    if (stale) setWhy(null);
  }, [stale]);

  if (error) return <EmptyState title="Unable to evaluate" description={error} />;
  if (!result || !shown) return <p className="text-ui text-muted">Loading datafiles…</p>;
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
      <div className="space-y-1">
        <Summary result={shown} name={props.name} />
        {unsaved && (
          <WithUnsaved unsaved={unsaved} changed={changed} setKey={setKey}>
            {/* Where every row is a changed one, the two would be the same */}
            {!result.rows.every(isChanged) && (
              <button
                type="button"
                aria-pressed={onlyChanged}
                onClick={() => setOnlyChanged(!onlyChanged)}
                className="cursor-pointer rounded-sm text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
              >
                {onlyChanged ? "Show every row" : "Show only what changes"}
              </button>
            )}
          </WithUnsaved>
        )}
      </div>
      {shown.rows.length === 0 ? (
        <EmptyState title="Nothing matches" />
      ) : (
        <ResultTable
          report={report}
          result={shown}
          setKey={setKey}
          onOrder={props.onOrder}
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
          {result.rows.length > 0 && (
            <>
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
            </>
          )}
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

/** The way to a definition with something unsaved in it, and how many more there are */
function UnsavedNames({ of, setKey }: { of: Unsaved["definitions"]; setKey?: string }) {
  const [first, ...others] = of;
  return (
    <>
      <Link
        to={getEntityRoute(first.type, first.key, setKey)}
        className="rounded-sm font-mono text-text underline decoration-line underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent"
      >
        {first.key}
      </Link>
      {others.length > 0 && ` and ${others.length} more`}
    </>
  );
}

/**
 * What unsaved changes there are, and what becomes of the answers with them. Until that is known,
 * and where there is a problem with them, it says that the answers are those of what is saved.
 */
function WithUnsaved(props: {
  unsaved: Unsaved;
  changed?: number;
  setKey?: string;
  /** What can be done about the answers that change, where any do */
  children?: React.ReactNode;
}) {
  const { unsaved, changed = 0, setKey } = props;
  const { definitions, datafiles, isReady, wrong, undecided } = unsaved;
  const names = <UnsavedNames of={definitions} setKey={setKey} />;
  return (
    <p role="status" className="text-xs text-muted">
      {definitions.length === 0 ? (
        "These are the saved values."
      ) : datafiles ? (
        <>
          With what is unsaved in {names}
          {!isReady
            ? ", as it was before the last change."
            : changed === 0
              ? ", which changes none of these answers."
              : `, which changes ${changed === 1 ? "one answer" : `${changed.toLocaleString()} answers`}. `}
          {isReady && changed > 0 && props.children}
        </>
      ) : isReady ? (
        <>
          These are the saved values, as there is a problem with what is unsaved in{" "}
          {wrong ? <UnsavedNames of={[wrong]} setKey={setKey} /> : names}.
        </>
      ) : (
        <>These are the saved values, until they are here with what is unsaved in {names}.</>
      )}
      {undecided.length > 0 && (
        <>
          {" "}
          What is unsaved in <UnsavedNames of={undecided} setKey={setKey} /> is not in them, as{" "}
          {undecided.length === 1 ? "its file" : "their files"} changed as well.
        </>
      )}
    </p>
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
  if (value.was) {
    const { was, ...now } = value;
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="sr-only">Now</span>
        <span className="font-mono text-xs text-faint">{was.text || "—"}</span>
        <Icon name="arrowRight" className="h-3 w-3 text-faint" />
        <span className="sr-only">then</span>
        <ValueView {...props} value={now} />
      </span>
    );
  }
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
    // The day is what a table compares, and the time tells those of one day apart
    return (
      <time
        dateTime={value.text}
        data-tip={formatFullTimestamp(value.text)}
        className="whitespace-nowrap tabular-nums"
      >
        {formatDate(value.text)}
        <span className="text-faint">, {formatTime(value.text)}</span>
      </time>
    );
  }
  if (value.type === "number") return <span className="tabular-nums">{value.text}</span>;
  // A name stays on one line: a person's, or one word such as `checkout-team`, with its hyphen
  const word =
    value.type === "text" && value.text.length <= (/\s/.test(value.text) ? 24 : 40)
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
const tdClass = "border-b border-border px-4 py-2 align-baseline text-ui leading-5";
const sticky = "sticky left-0 bg-elevated";
/** Keys stay wide enough to read, and a long one breaks between its words */
const keyClass = "min-w-[12rem] max-w-[22rem]";
const isKey = (column: ResultColumn) =>
  column.column.expr.kind === "property" && column.column.expr.name === "key";

function Heading(props: {
  column: ResultColumn;
  order: ReturnType<typeof orderOf>;
  onOrder?: (column: ReportColumn, descending: boolean) => void;
  setKey?: string;
}) {
  const { order, onOrder } = props;
  const { heading, column } = props.column;
  if (!heading.entity || column.alias !== undefined) {
    if (!onOrder) return <>{heading.text}</>;
    const descending = order ? order === "ascending" : startsDescending(column);
    return (
      <button
        type="button"
        onClick={() => onOrder(column, descending)}
        data-tip={orderWords(column, descending)}
        className={`-mx-1 inline-flex cursor-pointer items-center gap-1 rounded px-1 outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent ${order ? "text-text" : ""}`}
      >
        {heading.text}
        {order && (
          <Icon
            name="arrowRight"
            className={`h-3 w-3 ${order === "ascending" ? "-rotate-90" : "rotate-90"}`}
          />
        )}
      </button>
    );
  }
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
  report: Report;
  result: Result;
  setKey?: string;
  onOrder: (column: ReportColumn, descending: boolean) => void;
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
    <div className="card scrolls-aside">
      {/* Borders are the cells' own: a pinned cell would paint over ones it shared */}
      <table className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            {result.columns.map((column, index) => (
              <th
                key={index}
                className={`${headingClass(column)} ${index === 0 ? sticky : ""}`}
                aria-sort={orderOf(props.report, column.column) ?? undefined}
                rowSpan={split && !column.spread ? 2 : 1}
                colSpan={split && column.spread ? result.across.length : 1}
              >
                <Heading
                  column={column}
                  order={orderOf(props.report, column.column)}
                  // A column of its own for each environment or context has no one order
                  onOrder={column.spread ? undefined : props.onOrder}
                  setKey={props.setKey}
                />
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
