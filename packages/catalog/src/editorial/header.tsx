import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { useNavigate } from "react-router-dom";

import type { Command } from "../components/search";
import { BUTTON_CLASS } from "../components/ui";
import { useOptionalCatalog } from "../context/CatalogContext";
import { getInheritedFrom, type InheritEnvironments } from "../environmentInheritance";
import { isMac } from "../platform";
import type { EntityDetail } from "../types";
import { useShownSummary } from "../pages/entityDetail/summary";
import { idOf, type Definition } from "./client";
import { useOffer } from "./commands";
import { openCreate } from "./wanted";
import { ActionMenu, Floating, INLINE_FIELD_CLASS, TypedText, type Action } from "./parts";
import { getListRoute, getNoun, getRoute } from "./routes";
import { useSwitch } from "./rollout";
import { openAdding } from "./rows";
import { getExposeActions, getPromotableActions } from "./settings";
import {
  drafts,
  openAt,
  useChange,
  useNotice,
  useCurrentFile,
  useField,
  useFiles,
  useOpened,
  useShown,
} from "./state";
import { useGoToTab } from "./tabs";
import { getUsers } from "./told";
import { omit, plural, type Value } from "./values";
import { archive, remove, rename, tryRename } from "./whole";

const TITLE = ["key"];

/** What a name is besides one in the project's own files, where nothing here can write it along */
const NAMED_ELSEWHERE: Partial<Record<EntityDetail["type"], string>> = {
  // Which is what users are bucketed by, together with what the feature says
  feature:
    "Applications have to ask for it by the new name too, and a rollout then reaches other users.",
  variable: "Applications have to ask for it by the new name too.",
  attribute: "Applications have to send it by the new name too.",
};

/** Files that are written along with one, in words */
const others = (count: number) => (count > 0 ? `, along with ${plural(count, "other file")}` : "");

/**
 * A definition's key, typed over in the title. Everything that refers to it is written along with
 * it, so this is done at once rather than kept for later, and says how much it would change first.
 */
export function KeyControl(props: { children?: React.ReactNode }) {
  const { detail, setKey } = useShown();
  const files = useFiles();
  const navigate = useNavigate();
  const [typed, setTyped] = React.useState<string>();
  const [check, setCheck] = React.useState<{ problem?: string; files?: number; left?: string }>();
  const isRenaming = React.useRef(false);
  useOpened(TITLE, () => setTyped(detail.key));

  React.useEffect(() => {
    setCheck(undefined);
    if (!typed || typed === detail.key) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const { errors, files: count, left } = await tryRename(files, typed);
      if (active) setCheck({ problem: errors[0]?.message, files: count, left });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [typed, detail.key]);

  if (typed === undefined) return props.children;

  async function finish(kept: boolean) {
    if (isRenaming.current) return;
    if (!kept || !typed || typed === detail.key) return setTyped(undefined);
    isRenaming.current = true;
    const { ok, errors, files: count, left, undo } = await rename(files, typed);
    isRenaming.current = false;
    if (!ok) return setCheck({ problem: errors[0]?.message });
    const renamed = files.map((file) => ({ ...file, key: typed }));
    // What is unsaved stays so, by the new name
    files.forEach((file, index) => drafts.forget(file)(renamed[index]));
    drafts.setNotice({
      text: `Renamed to ${typed}${others(count - 1)}${left ? `, but not ${left}` : ""}`,
      isApart: true,
      isWritten: true,
      undo: async () => {
        if (!(await undo())) return;
        renamed.forEach((file, index) => drafts.forget(file)(files[index]));
        navigate(getRoute(detail.type, detail.key, setKey), { replace: true });
      },
    });
    setTyped(undefined);
    navigate(getRoute(detail.type, typed, setKey), { replace: true });
  }

  return (
    <span className="relative inline-flex min-w-0 max-w-full align-top">
      <span
        className={`${INLINE_FIELD_CLASS} ${check?.problem ? "focus-within:!ring-danger" : ""}`}
      >
        <TypedText
          label="Key"
          value={typed}
          autoFocus="all"
          invalid={Boolean(check?.problem)}
          onChange={(text) => setTyped(text.replace(/\s+/g, "-"))}
          onDone={(kept) => void finish(kept)}
          onBlur={() => void finish(false)}
        />
      </span>
      {typed && typed !== detail.key && (
        <span
          role="status"
          // Above the tabs, which stay in sight on their own layer
          className={`absolute left-0 top-full z-[21] mt-1.5 w-max max-w-[min(28rem,90vw)] rounded-md bg-elevated px-2.5 py-1.5 font-sans text-xs font-normal leading-4 tracking-normal shadow-pop ${
            check?.problem ? "text-danger" : "text-muted"
          }`}
        >
          {check?.problem ?? (
            <>
              {/* How many others are written takes a moment to know, where there are a lot */}
              Enter renames it{others((check?.files || 1) - 1)}
              {check?.left && (
                <span className="mt-1 block text-warning">Left to you: {check.left}.</span>
              )}
              {NAMED_ELSEWHERE[detail.type] && (
                <span className="mt-1 block text-warning">{NAMED_ELSEWHERE[detail.type]}</span>
              )}
            </>
          )}
        </span>
      )}
    </span>
  );
}

/** What can be done with a definition as a whole */
export function ActionsControl() {
  const { value: entity } = useField<Value>([]);
  return entity && <DefinitionActions entity={entity} />;
}

function DefinitionActions({ entity }: { entity: Value }) {
  const { detail, setKey } = useShown();
  const { entry } = useCurrentFile();
  const files = useFiles();
  const change = useChange();
  const navigate = useNavigate();
  const goToTab = useGoToTab();
  const anchor = React.useRef<HTMLSpanElement | null>(null);
  const [stays, setStays] = React.useState<{ problems: InstructionIssue[]; until: string }>();

  const noun = getNoun(detail.type);
  const toggle = (key: string, value: boolean) =>
    change([], (now) => (value ? { ...(now as Value), [key]: true } : omit(now as Value, key)));
  const canBeDeprecated = detail.type === "feature" || detail.type === "variable";
  const canBeArchived = ["feature", "variable", "segment", "attribute"].includes(detail.type);

  const specs = (detail.tests || []).map(({ key }) => key);

  /** At once, as what was to test it is deleted along with that */
  async function archiveWithSpecs() {
    const { ok, errors, undo } = await archive(files, specs);
    if (!ok) return setStays({ problems: errors, until: "archived" });
    drafts.setNotice({
      text: `Archived ${detail.key}, and deleted ${plural(specs.length, "test")}`,
      isApart: true,
      isWritten: true,
      undo,
    });
  }

  async function deleteFrom(chosen: Definition[]) {
    const { ok, errors, files: count, left, undo } = await remove(chosen, specs);
    if (!ok) return setStays({ problems: errors, until: "deleted" });
    const putBack = chosen.map((file) => drafts.forget(file));
    drafts.setNotice({
      text: `Deleted ${detail.key}${others(count - 1)}${left ? `. Still named by ${left}` : ""}`,
      isApart: true,
      isWritten: true,
      undo:
        undo &&
        (async () => {
          if (!(await undo())) return;
          putBack.forEach((put) => put());
          navigate(getRoute(detail.type, detail.key, setKey));
        }),
    });
    if (chosen.length === files.length) navigate(getListRoute(detail.type, setKey));
  }

  const switchIn = useSwitch();
  const { environmentStatusEnvironment: production } = useShownSummary(detail, setKey) || {};
  const isMany = (detail.environments?.length || 0) > 2;
  const switches = (detail.environments?.length ? detail.environments : [undefined]).flatMap(
    (environment) => {
      const action = switchIn(environment);
      // Of many, the one where it is urgent. Each of the others has its own beside its rules.
      return action ? [{ action, isInMenu: !isMany || environment === production }] : [];
    },
  );

  const actions: Array<Action | false> = [
    { label: "Rename", run: () => openAt(TITLE) },
    {
      label: "Duplicate",
      run: () =>
        openCreate({
          type: detail.type,
          setKey,
          from: { key: detail.key, value: entry?.draft?.value ?? entity },
        }),
    },
    ...switches.filter(({ isInMenu }) => isInMenu).map(({ action }) => action),
    canBeDeprecated && {
      label: entity.deprecated === true ? "No longer deprecated" : "Mark as deprecated",
      run: () => toggle("deprecated", entity.deprecated !== true),
    },
    canBeArchived && {
      label: entity.archived === true ? "Bring back from the archive" : "Archive",
      detail:
        entity.archived === true
          ? undefined
          : specs.length > 0
            ? `Leaves it out of datafiles, and deletes its ${specs.length === 1 ? "test" : plural(specs.length, "test")}`
            : "Keeps the file, and leaves it out of datafiles",
      run: () =>
        entity.archived !== true && specs.length > 0
          ? void archiveWithSpecs()
          : toggle("archived", entity.archived !== true),
    },
    // With environments this is said of each, beside its rules
    ...(detail.type === "feature" && !detail.environments?.length
      ? getExposeActions(entity.expose, {
          tags: (entity.tags as string[]) || [],
          write: (expose) => change(["expose"], () => expose),
          edit: () => {
            goToTab(["rules"]);
            openAt(["expose"]);
          },
        })
      : []),
    ...getPromotableActions(entity, files[0]?.set, (update) =>
      change([], (now) => update(now as Value)),
    ),
    {
      label: "Delete",
      detail: specs.length > 0 ? `Along with ${plural(specs.length, "test")}` : undefined,
      tone: "danger",
      ...(files.length > 1
        ? {
            actions: [
              { label: "Everywhere", run: () => void deleteFrom(files) },
              ...files.map((file) => ({
                label: `In ${file.set} only`,
                run: () => void deleteFrom([file]),
              })),
            ],
          }
        : { run: () => void deleteFrom(files) }),
    },
  ];
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  useOffer("definition", [
    ...listAdditions(detail, inherit).map(
      ({ label, at }): Command => ({
        label,
        besides: "new create",
        icon: { kind: detail.type },
        group: detail.key,
        run: () => {
          goToTab(at);
          openAdding(at);
        },
      }),
    ),
    ...[
      ...switches.filter(({ isInMenu }) => !isInMenu).map(({ action }) => action),
      ...actions,
    ].flatMap((action) => (action ? toCommands(action, detail) : [])),
  ]);

  // What was renamed or made is told for a moment only, which this has it drawn after
  useNotice();
  const done = drafts.getDone();

  return (
    <span ref={anchor} className="inline-flex">
      <ActionMenu
        label={`More for this ${noun}`}
        align="right"
        actions={[
          // What was saved can be gone back from as well, when no bar has it any more
          !entry?.draft &&
            (done?.isLast || drafts.getSteps(files).back) && {
              label: "Undo the last change",
              detail: done?.isLast ? done.text : "Shows it before anything is saved",
              keys: isMac() ? "⌘Z" : "Ctrl Z",
              run: () => (done?.isLast ? drafts.takeBack(done) : drafts.undo(files)),
            },
          ...actions,
        ]}
        className={`${BUTTON_CLASS} !w-8 !px-0 justify-center text-faint aria-expanded:bg-raised`}
      />
      <Floating
        open={stays !== undefined}
        onClose={() => setStays(undefined)}
        anchor={anchor}
        align="right"
        label={`Why this ${noun} stays`}
        className="w-80"
      >
        <InUse
          noun={noun}
          until={stays?.until}
          problems={stays?.problems || []}
          onChoose={(user) => {
            setStays(undefined);
            navigate(getRoute(user.kind, user.key, setKey));
          }}
        />
      </Floating>
    </span>
  );
}

/** What a definition can have one more of, wherever on its page that is */
function listAdditions(detail: EntityDetail, inherit?: InheritEnvironments) {
  const { type, environments = [], entity } = detail;
  const inEach = (label: string, list: "rules" | "overrides") =>
    environments.length === 0
      ? [{ label, at: [list] }]
      : environments
          // One that goes by those of another is changed there
          .filter((name) => !getInheritedFrom((entity as Value)[list], name, inherit))
          .map((name) => ({ label: `${label} in ${name}`, at: [list, name] }));
  if (type === "feature") {
    const { variations } = entity as Value;
    return [
      ...inEach("Add a rule", "rules"),
      {
        label: Array.isArray(variations) ? "Add a variation" : "Split into variations",
        at: ["variations"],
      },
      { label: "Add a variable", at: ["variablesSchema"] },
    ];
  }
  if (type === "variable") return inEach("Add an override", "overrides");
  return type === "test" ? [{ label: "Add an assertion", at: ["assertions"] }] : [];
}

/** The same from the palette, where what an inner menu has is said in full */
function toCommands(action: Action, { type, key }: Pick<EntityDetail, "type" | "key">): Command[] {
  const { label, run, actions, tone } = action;
  const inner = (actions || []).flatMap((each) => toCommands(each, { type, key }));
  return [
    ...(run ? [{ label, run, tone, icon: { kind: type }, group: key }] : []),
    ...inner.map((each) => ({
      ...each,
      tone,
      label: `${label}: ${each.label[0].toLowerCase()}${each.label.slice(1)}`,
    })),
  ];
}

/** Who still refers to a definition, each a press away from where that can be changed */
function InUse(props: {
  noun: string;
  /** What it can be once nothing needs it any more */
  until: string | undefined;
  problems: InstructionIssue[];
  onChoose: (user: Definition) => void;
}) {
  const users = getUsers(props.problems);
  if (users.length === 0) {
    return <p className="p-4 text-ui text-text">{props.problems[0]?.message}</p>;
  }
  return (
    <>
      <p className="border-b border-border px-4 py-3 text-ui leading-5 text-text">
        It is used by {plural(users.length, "definition")}. Once they no longer need it, this{" "}
        {props.noun} can be {props.until}.
      </p>
      <ul className="overflow-y-auto p-1">
        {users.map((user) => (
          <li key={idOf(user)}>
            <button
              type="button"
              onClick={() => props.onChoose(user)}
              className="flex w-full cursor-pointer items-baseline gap-2.5 rounded px-3 py-1.5 text-left outline-none hover:bg-raised focus-visible:bg-raised"
            >
              <span className="min-w-0 font-mono text-xs leading-5 text-text [overflow-wrap:anywhere]">
                {user.key}
              </span>
              <span className="text-xs text-faint">{user.kind}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
