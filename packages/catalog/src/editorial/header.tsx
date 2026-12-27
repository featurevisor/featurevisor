import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { useNavigate } from "react-router-dom";

import type { Command } from "../components/search";
import { BUTTON_CLASS } from "../components/ui";
import { isMac } from "../platform";
import type { EntityDetail } from "../types";
import { useShownSummary } from "../pages/entityDetail/summary";
import { definitionOf, type Definition } from "./client";
import { useOffer } from "./commands";
import { openCreate } from "./wanted";
import { ActionMenu, Floating, INLINE_FIELD_CLASS, TypedText, type Action } from "./parts";
import { getListRoute, getNoun, getRoute } from "./routes";
import { useSwitch } from "./rollout";
import { getExposeActions, getPromotableActions } from "./settings";
import {
  drafts,
  openAt,
  useChange,
  useCurrentFile,
  useField,
  useFiles,
  useOpened,
  useShown,
} from "./state";
import { omit, type Value } from "./values";
import { remove, rename, tryRename } from "./whole";

const TITLE = ["key"];
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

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
  const [check, setCheck] = React.useState<{ problem?: string; files?: number }>();
  useOpened(TITLE, () => setTyped(detail.key));

  React.useEffect(() => {
    setCheck(undefined);
    if (!typed || typed === detail.key) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const { errors, files: count } = await tryRename(files, typed);
      if (active) setCheck({ problem: errors[0]?.message, files: count });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [typed, detail.key]);

  if (typed === undefined) return props.children;

  async function finish(kept: boolean) {
    if (!kept || !typed || typed === detail.key) return setTyped(undefined);
    const { ok, errors, files: count, undo } = await rename(files, typed);
    if (!ok) return setCheck({ problem: errors[0]?.message });
    const renamed = files.map((file) => ({ ...file, key: typed }));
    // What is unsaved stays so, by the new name
    files.forEach((file, index) => drafts.forget(file)(renamed[index]));
    drafts.setNotice({
      text: `Renamed to ${typed}${others(count - 1)}`,
      isApart: true,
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
      {typed !== detail.key && check && (
        <span
          role="status"
          className={`absolute left-0 top-full z-10 mt-1.5 w-max max-w-[min(28rem,90vw)] rounded-md bg-elevated px-2.5 py-1.5 font-sans text-xs font-normal leading-4 tracking-normal shadow-pop ${
            check.problem ? "text-danger" : "text-muted"
          }`}
        >
          {check.problem ?? `Enter renames it${others((check.files || 1) - 1)}`}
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
  const anchor = React.useRef<HTMLSpanElement | null>(null);
  const [users, setUsers] = React.useState<InstructionIssue[]>();

  const noun = getNoun(detail.type);
  const toggle = (key: string, value: boolean) =>
    change([], (now) => (value ? { ...(now as Value), [key]: true } : omit(now as Value, key)));
  const canBeDeprecated = detail.type === "feature" || detail.type === "variable";
  const canBeArchived = ["feature", "variable", "segment", "attribute"].includes(detail.type);

  async function deleteFrom(chosen: Definition[]) {
    const specs = (detail.tests || []).map(({ key }) => key);
    const { ok, errors, files: count, undo } = await remove(chosen, specs);
    if (!ok) return setUsers(errors);
    const putBack = chosen.map((file) => drafts.forget(file));
    drafts.setNotice({
      text: `Deleted ${detail.key}${others(count - 1)}`,
      isApart: true,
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
  const switches = (detail.environments?.length ? detail.environments : [undefined])
    // Of many, the one where it is urgent. Each of the others has its own beside its rules.
    .filter((environment) => !isMany || environment === production)
    .map((environment) => switchIn(environment))
    .filter((action) => action !== undefined);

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
    ...switches,
    canBeDeprecated && {
      label: entity.deprecated === true ? "No longer deprecated" : "Mark as deprecated",
      run: () => toggle("deprecated", entity.deprecated !== true),
    },
    canBeArchived && {
      label: entity.archived === true ? "Bring back from the archive" : "Archive",
      detail:
        entity.archived === true ? undefined : "Keeps the file, and leaves it out of datafiles",
      run: () => toggle("archived", entity.archived !== true),
    },
    // With environments this is said of each, beside its rules
    ...(detail.type === "feature" && !detail.environments?.length
      ? getExposeActions(entity.expose, {
          tags: (entity.tags as string[]) || [],
          write: (expose) => change(["expose"], () => expose),
          edit: () => openAt(["expose"]),
        })
      : []),
    ...getPromotableActions(entity, files[0]?.set, (update) =>
      change([], (now) => update(now as Value)),
    ),
    {
      label: "Delete",
      detail: detail.tests?.length
        ? `Along with ${plural(detail.tests.length, "test")}`
        : undefined,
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
  useOffer(
    "definition",
    actions.flatMap((action) => (action ? toCommands(action, detail) : [])),
  );

  return (
    <span ref={anchor} className="inline-flex">
      <ActionMenu
        label={`More for this ${noun}`}
        align="right"
        actions={[
          // What was saved can be gone back from as well, when no bar has it any more
          !entry?.draft &&
            drafts.getSteps(files).back && {
              label: "Undo the last change",
              detail: "Shows it before anything is saved",
              keys: isMac() ? "⌘Z" : "Ctrl Z",
              run: () => drafts.undo(files),
            },
          ...actions,
        ]}
        className={`${BUTTON_CLASS} !w-8 !px-0 justify-center text-faint aria-expanded:bg-raised`}
      />
      <Floating
        open={users !== undefined}
        onClose={() => setUsers(undefined)}
        anchor={anchor}
        align="right"
        label={`Why this ${noun} stays`}
        className="w-80"
      >
        <InUse
          noun={noun}
          problems={users || []}
          onChoose={(user) => {
            setUsers(undefined);
            navigate(getRoute(user.kind, user.key, setKey));
          }}
        />
      </Floating>
    </span>
  );
}

/** The same from the palette, where what an inner menu has is said in full */
function toCommands(action: Action, { type, key }: Pick<EntityDetail, "type" | "key">): Command[] {
  const { label, run, actions, disabled, tone } = action;
  if (disabled) return [];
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
  problems: InstructionIssue[];
  onChoose: (user: Definition) => void;
}) {
  const users = new Map<string, Definition>();
  for (const problem of props.problems) {
    const user = definitionOf(problem);
    if (user) users.set(`${user.kind}:${user.key}`, user);
  }
  if (users.size === 0) {
    return <p className="p-4 text-ui text-text">{props.problems[0]?.message}</p>;
  }
  return (
    <>
      <p className="border-b border-border px-4 py-3 text-ui leading-5 text-text">
        It is used by {plural(users.size, "definition")}. Once they no longer need it, this{" "}
        {props.noun} can be deleted.
      </p>
      <ul className="overflow-y-auto p-1">
        {[...users.values()].map((user) => (
          <li key={`${user.kind}:${user.key}`}>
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
