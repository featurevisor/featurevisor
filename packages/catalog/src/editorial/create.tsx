import * as React from "react";
import type { Instruction, InstructionIssue } from "@featurevisor/types";
import { useLocation, useNavigate } from "react-router-dom";

import { Icon, KindIcon } from "../components/icons";
import type { Command } from "../components/search";
import { keepTabWithin } from "../components/tabOrder";
import { BUTTON_CLASS, DIALOG_CLASS, Message, OVERLAY_CLASS } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import type { Places } from "../editable";
import { entityTypeToPath } from "../entityTypes";
import { joinWords } from "../environmentSets";
import { getLastKey, isMac } from "../platform";
import type { CatalogEntityType } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import { refer, testOf, type Definition } from "./client";
import { CompositionInput, type Composition } from "./composition";
import { useConditionView } from "../conditionView";
import { ConditionTree } from "../components/trees";
import { useSameSegment } from "./sameSegment";
import { checkExpression, tellFinding } from "./checkExpression";
import { getSubjects, startConditions, startTyped } from "./conditions";
import { isExpression } from "./names";
import { getRequiredMetadata } from "./metadataFields";
import { INLINE_BUTTON_CLASS, Picker, TypedText, usePressElsewhere, type Option } from "./parts";
import { getNoun, getRoute } from "./routes";
import { getChoices, getFirstValue, type Read, type Schema } from "./schemas";
import {
  expectOtherwise,
  getFirstAssertion,
  getMissingAttributes,
  oneOfTags,
  type Project,
} from "./shapes";
import { drafts, openAt, useConfig, useReader, useTargets } from "./state";
import { listCheckStarts } from "./testShapes";
import { goesByTags, isSelectable, selects } from "./targets";
import { changeSchema } from "./reshape";
import { getItems, getTypeName, isBlank, TypePicker } from "./variables";
import { omit, type Value } from "./values";
import { ValueInput } from "./valueEditor";
import { PlainList } from "./valueInputs";
import { getWanted, isKey, openCreate, subscribe, type Wanted } from "./wanted";

export const CREATABLE: CatalogEntityType[] = [
  "feature",
  "variable",
  "attribute",
  "segment",
  "target",
  "schema",
  "test",
];

export function CreateControl({ type, setKey, subject, name }: Places["create"]) {
  if (!CREATABLE.includes(type) || (name !== undefined && !isKey(name))) return null;
  return (
    <button
      type="button"
      className={BUTTON_CLASS}
      onClick={() =>
        openCreate({ type, setKey, name, subject: subject && `${subject.type}:${subject.key}` })
      }
    >
      <Icon name="plus" className="h-3.5 w-3.5 text-faint" />
      New {getNoun(type)}
      {name && <span className="max-w-[16rem] truncate font-mono text-xs">{name}</span>}
    </button>
  );
}

/** For the palette, where making something new is a few letters away from anywhere */
export const getCreateCommands = (setKey?: string, name?: string): Command[] =>
  CREATABLE.map((type) => ({
    label: `New ${getNoun(type)}`,
    besides: "add create",
    icon: { kind: type },
    run: () => openCreate({ type, setKey, name }),
  }));

export function CreateDialog() {
  const now = React.useSyncExternalStore(subscribe, getWanted);
  return now ? (
    <Dialog
      key={`${now.type}/${now.from?.key || ""}`}
      {...now}
      onClose={() => openCreate(undefined)}
    />
  ) : null;
}

/** What each kind asks for, on top of a key and a description */
interface Asked {
  schema: Schema;
  subject?: string;
  /** What a scenario checks to begin with */
  check?: string;
  tags?: string[];
  metadata: Value;
}

/** The least a definition of a kind has in it, which its page takes from there */
function getStart(
  type: Wanted["type"],
  asked: Asked,
  project: Project,
  conditions: unknown,
): Value {
  const { config, read } = project;
  switch (type) {
    case "feature": {
      const everyone = [{ key: "everyone", conditions: "*", percentage: 0 }];
      const { environments } = config || {};
      return {
        bucketBy: config?.defaultBucketBy ?? "userId",
        rules: Array.isArray(environments)
          ? Object.fromEntries(environments.map((environment) => [environment, everyone]))
          : everyone,
      };
    }
    case "segment":
      return { conditions };
    case "attribute":
      return omit(asked.schema, "defaultValue");
    case "variable":
      return "compose" in asked.schema
        ? asked.schema
        : { ...asked.schema, defaultValue: getDefault(asked.schema, read) };
    case "schema":
      return omit(asked.schema, "defaultValue");
    case "test": {
      const [kind, ...rest] = (asked.subject || "feature:").split(":");
      const test = { [kind]: rest.join(":") };
      const assertion = getFirstAssertion(test, project);
      if (kind !== "scenario") return { ...test, assertions: [assertion] };
      const first = listCheckStarts(project).find(({ value }) => value === asked.check);
      return { ...assertion, checks: first ? [first.first] : [] };
    }
    default:
      return {};
  }
}

function tellType(schema: Schema): string {
  const items = getItems(schema);
  if (items) return `${tellType(items)}[]`;
  return schema.oneOf ? "one of several" : getTypeName(schema);
}

const getDefault = (schema: Schema, read: Read) =>
  schema.defaultValue ?? getFirstValue(schema, read);

/** One of others takes theirs, and an object has none to say before its properties */
const hasDefault = (schema: Schema) => schema.compose === undefined && !isBlank(schema);
/** What another one is more likely to be typed for than taken as it is */
const isTypedIn = ({ type }: Schema) => ["string", "integer", "number"].includes(String(type));

/** Everyone who owns something, most of it first */
function getOwnersOf(index: Project["index"]): string[] {
  const counts = new Map<string, number>();
  for (const { owners } of Object.values(index?.entities || {}).flat())
    for (const owner of owners || []) counts.set(owner, (counts.get(owner) || 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a).map(([owner]) => owner);
}

/** Among what a test can be of, for one that is about no single definition */
const SCENARIO = "scenario:";

/** What a test can be of, with what most of them are of first */
const getTestable = (index: Project["index"]): Option[] => [
  ...(["feature", "variable", "segment", "schema"] as const).flatMap((kind) =>
    (index?.entities[kind] || [])
      .filter(({ archived }) => !archived)
      .map(({ key, description }) => ({
        value: `${kind}:${key}`,
        label: key,
        detail: description,
        kind,
      })),
  ),
  { value: SCENARIO, label: "a scenario", detail: "several of them together" },
];

/** Kinds whose files say what they are for, or lint asks why they do not */
const DESCRIBED: Array<Wanted["type"]> = [
  "feature",
  "variable",
  "attribute",
  "segment",
  "target",
  "schema",
  "query",
];

/**
 * Asks for as little as makes a definition, says at once what is wrong with it, and lands on its
 * page, which is where everything else is said.
 */
function Dialog(props: Wanted & { onClose: () => void }) {
  const { type, from, onClose } = props;
  const { manifest } = useCatalog();
  const config = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const lanes = manifest.projectConfig.environmentSets
    ? manifest.projectConfig.environments
    : undefined;
  // Asked for from a page about all of them, it goes to the first unless another one is chosen
  const isSetAsked = manifest.sets && !lanes && props.setKey === undefined;
  const [setKey, chooseSet] = React.useState(isSetAsked ? manifest.setKeys[0] : props.setKey);
  const set = lanes ? lanes[0] : setKey;
  const { index } = useCatalogIndex(setKey);
  const read = useReader(set);
  const [key, setText] = React.useState(from ? `${from.key}Copy` : props.name || "");
  const [description, setDescription] = React.useState(String(from?.value.description ?? ""));
  const [asked, setAsked] = React.useState<Asked>({
    schema: { type: "string", ...(type === "variable" ? { defaultValue: "" } : {}) },
    subject: props.subject,
    metadata: {},
  });
  const [problems, setProblems] = React.useState<InstructionIssue[]>([]);
  const [isTried, setTried] = React.useState(false);
  const [isSaving, setSaving] = React.useState(false);
  const noun = getNoun(type);
  const noteInside = usePressElsewhere(true, onClose);
  const formRef = React.useRef<HTMLFormElement | null>(null);
  const passed = React.useRef(new Set<Element>());

  // The keyboard goes back to what opened it, where that is still there
  const [opener] = React.useState(() => document.activeElement as HTMLElement | null);
  React.useEffect(
    () => () => {
      if (document.activeElement === document.body) opener?.focus();
    },
    [opener],
  );

  const project = { index, config, read };
  const isScenario = type === "test" && asked.subject === SCENARIO;
  const starts = isScenario ? listCheckStarts(project).filter(({ kind }) => kind) : [];
  const firstCheck = starts.find(({ value }) => value === asked.check);
  // A scenario has nothing else to say what it is about
  const isDescribed = DESCRIBED.includes(type) || isScenario;
  const [view] = useConditionView();
  const { subject } = asked;
  const start =
    type !== "segment"
      ? undefined
      : props.conditions !== undefined
        ? { conditions: props.conditions, isWhole: true }
        : subject && isExpression(subject)
          ? startTyped(subject, { ...config })
          : subject
            ? startConditions(subject, index, { ...config, view })
            : undefined;
  // What cannot be read would be left out of it, and that is everyone
  const unread =
    subject && isExpression(subject) && start && !start.isWhole
      ? tellFinding(checkExpression(subject, { index }, { ...config })[0])
      : undefined;
  const same = useSameSegment(start?.isWhole ? start.conditions : undefined, set);
  // A test goes by what it tests, where nobody says otherwise
  const name =
    key ||
    (type === "test" && asked.subject && !isScenario
      ? getTestKey(asked.subject, config?.namespaceCharacter)
      : "");

  const targets = useTargets(set);
  const isTarget = type === "target";
  const tagSchema =
    !from && (isTarget || (isSelectable(type) && targets && goesByTags(targets)))
      ? oneOfTags(config?.tags)
      : undefined;
  // Where there is one tag to have, everything has it
  const tags = !tagSchema
    ? []
    : (asked.tags ?? (!isTarget && config?.tags.length === 1 ? config.tags : []));
  const metadata = from
    ? []
    : getRequiredMetadata(
        config,
        type === "query" ? "queries" : entityTypeToPath[type],
        getOwnersOf(index),
      );
  const unsaid = metadata.map(([field]) => field).filter((field) => !(field in asked.metadata));
  const definition: Definition = { kind: isScenario ? "scenario" : type, key: name, set };
  const value: Value = {
    ...(isDescribed && description ? { description } : {}),
    ...(Object.keys(asked.metadata).length > 0 ? { metadata: asked.metadata } : {}),
    ...(tags.length === 0 ? {} : isTarget && tags.length === 1 ? { tag: tags[0] } : { tags }),
    ...(from
      ? omit(from.value, "description")
      : props.value || getStart(type, asked, project, start?.isWhole ? start.conditions : "*")),
  };
  // The first feature of a project comes with what it buckets by, which nothing asked for before
  const missing = type === "feature" ? getMissingAttributes(value.bucketBy, index) : [];
  const alongside = missing.map((attribute) => ({
    op: "create",
    attribute,
    value: { description: "What users are bucketed by", type: "string" },
  })) as Instruction[];
  const toCreate = (written: Value) =>
    [{ op: "create", ...refer(definition), value: written }, ...alongside] as Instruction[];
  const instructions = JSON.stringify(toCreate(value));

  React.useEffect(() => {
    if (!name) return setProblems([]);
    let active = true;
    const timer = window.setTimeout(async () => {
      const response = await drafts.run(JSON.parse(instructions) as Instruction[], {
        set,
        dryRun: true,
      });
      if (active) setProblems(response.errors);
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [instructions, name, set]);

  async function create() {
    setTried(true);
    if (isSaving) return;
    if (!name) return focus("Key");
    if (unread || unsaid.length > 0) return goTo(getUnsaid().find(isNeeded));
    setSaving(true);
    // One that is only begun expects what is so, rather than fail before anything is said in it
    const isBegun = type === "test" && !from && !props.value;
    const tried =
      isBegun &&
      (await drafts.run([...toCreate(value), ...testOf(definition)], { set, dryRun: true }));
    const isOtherwise = tried && tried.errors.some(({ code }) => code === "tests_failed");
    const response = await drafts.run(toCreate(isOtherwise ? expectOtherwise(value) : value), {
      set,
      isTold: true,
    });
    setSaving(false);
    if (!response.ok) {
      setProblems(response.errors);
      if (response.errors[0]?.path === "/description") focus("Description");
      return;
    }
    onClose();
    // One that is of everyone until it says who it is of, or has no parts yet, has that said first
    const isUnsaid = type === "segment" ? !start?.isWhole : Boolean(value.oneOf) || isBlank(value);
    const isStaying = Boolean(props.onCreated) && !isUnsaid;
    // Whatever was unsaved of one that had this name before is not about this one
    drafts.forget(definition);
    let page = "";
    // A project that is kept elsewhere has none
    const files = response.changes.flatMap(({ file }) => file ?? []);
    drafts.setNotice({
      text: `Created ${joinWords(files) || name}`,
      isWritten: true,
      isApart: true,
      isNew: true,
      undo: async () => {
        const made = [refer(definition), ...missing.map((attribute) => ({ attribute }))];
        const gone = made.map((each) => ({ op: "delete", ...each })) as Instruction[];
        const { ok } = await drafts.run(gone, { set });
        // By then somebody may be on another page, which stays
        const isThere = page !== "" && `${window.location.href}/`.startsWith(`${page}/`);
        if (ok && isThere) navigate(location, { replace: true });
      },
    });
    props.onCreated?.(name);
    if (isStaying) return;
    if (type === "segment" && isUnsaid) openAt(["conditions"], asked.subject);
    // What a scenario is about and checks was asked for, so who it is for comes next
    if (type === "test") openAt(isScenario ? ["context"] : ["assertions", 0]);
    // Neither of these says anything until more is said of it
    if (isBlank(value)) openAt(["structure"], "properties");
    if (value.oneOf) openAt(["structure"]);
    navigate(getRoute(type, name, setKey));
    page = window.location.href;
  }

  const focus = (label: string) =>
    formRef.current?.querySelector<HTMLElement>(`[aria-label=${label}]`)?.focus();

  const isUnread = (row: HTMLElement) => row.dataset.unsaid === "unread";
  const isNeeded = (row: HTMLElement) => row.dataset.unsaid === "needed" || isUnread(row);
  const getUnsaid = () => [
    ...(formRef.current?.querySelectorAll<HTMLElement>("[data-unsaid]") || []),
  ];

  function goTo(row: HTMLElement | undefined) {
    const control = row?.querySelector<HTMLElement>("textarea, button");
    control?.focus();
    if (control?.hasAttribute("aria-haspopup")) control.click();
  }

  /**
   * Enter goes on to what is not said yet, once to each, and creates it from there. What cannot be
   * read comes first, and once that was tried what it needs. After a choice it ends on the button
   * instead, as nobody meant to be done by choosing.
   */
  function goOn(isChoice = false) {
    const rows = getUnsaid();
    const next =
      rows.find(isUnread) ||
      (isTried && rows.find(isNeeded)) ||
      rows.find((row) => !passed.current.has(row));
    if (!next) {
      if (isChoice) formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
      else void create();
      return;
    }
    passed.current.add(next);
    goTo(next);
  }

  /** Once what was chosen is on the page, for whoever got here with the keyboard */
  function goOnFromChoice() {
    if (getLastKey() !== undefined) window.setTimeout(() => goOn(true));
  }

  const takers =
    isSelectable(type) && targets?.length && (name || tagSchema)
      ? targets.filter((target) => selects(target, type, name, value)).map(({ key }) => key)
      : undefined;
  /** What it starts as, where that could surprise */
  function getNote() {
    if (missing.length > 0) {
      return `Comes with the attribute ${missing.join(" and ")}, to bucket users by.`;
    }
    if (takers && tagSchema && tags.length === 0) {
      const most = takers.length > 3 ? [...takers.slice(0, 2), "others"] : takers;
      return most.length > 0
        ? `Goes to ${joinWords(most)} only, until it has a tag.`
        : "No application gets it until it has a tag.";
    }
    if (takers?.length === 0) return "In no target, so no application gets it.";
    if (lanes) return `Starts in ${set}.`;
    if (from) return "";
    if (type === "feature") return "Off for everyone until its rules say otherwise.";
    if (type === "segment" && !start) return "Everyone until its conditions say otherwise.";
    if (isTarget && tags.length === 0) return "Takes everything until it selects by something.";
    return "";
  }

  const shown = unread
    ? unread
    : isTried
      ? !name
        ? "It needs a key."
        : unsaid.length > 0
          ? `It needs ${unsaid.join(" and ")}, which this project requires.`
          : isScenario && !from && !firstCheck
            ? "It needs something to check."
            : problems[0]?.message
      : problems.find((problem) => !isAboutMissing(problem))?.message;

  return (
    <div role="dialog" aria-modal="true" aria-label={`New ${noun}`} className={OVERLAY_CLASS}>
      <form
        ref={formRef}
        onPointerDownCapture={noteInside}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          keepTabWithin(event, formRef.current);
          if (event.key === "Enter" && (isMac() ? event.metaKey : event.ctrlKey)) {
            event.preventDefault();
            void create();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
        className={`${DIALOG_CLASS} max-w-lg`}
      >
        <div className="space-y-4 p-5">
          <p className="caption flex items-center gap-1.5">
            <KindIcon kind={type} className="h-3.5 w-3.5" />
            {from ? `New ${noun}, from ${from.key}` : `New ${noun}`}
          </p>
          {isSetAsked && (
            <Ask label="Set">
              <Picker
                label="Which set is it for?"
                options={manifest.setKeys.map((value) => ({ value }))}
                chosen={[setKey!]}
                onChoose={(next) => {
                  chooseSet(next);
                  // What it was to be of is in the other one
                  setAsked({ ...asked, subject: undefined });
                }}
                className={`${CHOICE_CLASS} text-text`}
              >
                {setKey}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </Picker>
            </Ask>
          )}
          {type === "test" && !from && (
            <Ask label="Of">
              <Picker
                label="What does it test?"
                options={getTestable(index)}
                chosen={asked.subject ? [asked.subject] : []}
                initiallyOpen={!asked.subject}
                onChoose={(subject) => {
                  setAsked({ ...asked, subject });
                  // Any other goes by what it tests
                  if (subject === SCENARIO && !key) window.setTimeout(() => focus("Key"));
                  else goOnFromChoice();
                }}
                className={`${CHOICE_CLASS} ${asked.subject ? "text-text" : "text-faint"}`}
              >
                {isScenario
                  ? "a scenario"
                  : asked.subject
                    ? asked.subject.split(":").slice(1).join(":")
                    : "choose"}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </Picker>
            </Ask>
          )}
          <div className="font-mono text-lead leading-6 text-text">
            <TypedText
              label="Key"
              value={key}
              placeholder={name || PLACEHOLDERS[isScenario ? "scenario" : type]}
              autoFocus={
                (type === "test" && !asked.subject) || (props.name && isDescribed)
                  ? undefined
                  : "all"
              }
              onChange={(text) => setText(text.replace(/\s+/g, "-"))}
              onDone={(kept) => (kept ? goOn() : onClose())}
              className="w-full"
            />
          </div>
          {isDescribed && (
            <div data-unsaid={description ? undefined : ""} className="text-ui leading-5 text-text">
              <TypedText
                label="Description"
                value={description}
                placeholder="What is it for?"
                multiline
                // The next to say, for one that was named before it got here
                autoFocus={Boolean(props.name)}
                onChange={setDescription}
                onDone={(kept) => (kept ? goOn() : onClose())}
                className="w-full"
              />
            </div>
          )}
          {isScenario && !from && (
            <Ask label="Checks" isUnsaid={!asked.check} isNeeded>
              <Picker
                label="What does it check first?"
                options={starts}
                chosen={asked.check ? [asked.check] : []}
                onChoose={(check) => {
                  setAsked({ ...asked, check });
                  goOnFromChoice();
                }}
                className={`${CHOICE_CLASS} ${firstCheck ? "text-text" : "text-faint"}`}
              >
                {firstCheck?.label ?? "choose the first"}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </Picker>
            </Ask>
          )}
          {!from && (type === "attribute" || type === "variable" || type === "schema") && (
            <Ask label="Type" isUnsaid={!props.value}>
              <TypePicker
                schema={asked.schema}
                // Of a list it asks next what is in it
                onChosen={(chosen) => chosen !== "array" && goOnFromChoice()}
                onChange={(next, reshape) => {
                  const schema = changeSchema(asked.schema, [], next, reshape, read);
                  setAsked({ ...asked, schema });
                }}
                read={read}
                setKey={setKey}
                withJson={type === "variable"}
                withSchemas={type === "variable"}
                withComposed={type === "variable"}
                className={`${CHOICE_CLASS} text-text`}
              >
                {tellType(asked.schema)}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </TypePicker>
            </Ask>
          )}
          {!from && asked.schema.compose !== undefined && (
            <Ask label="Of">
              <CompositionInput
                value={asked.schema.compose as Composition}
                onChange={(compose) => setAsked({ ...asked, schema: { compose } })}
                setKey={setKey}
              />
            </Ask>
          )}
          {!from && type === "variable" && hasDefault(asked.schema) && (
            <Ask label="Default" isUnsaid={isTypedIn(asked.schema)} onDone={goOn}>
              <ValueInput
                label="Default value"
                schema={asked.schema}
                value={getDefault(asked.schema, read)}
                onChange={(defaultValue) =>
                  setAsked({ ...asked, schema: { ...asked.schema, defaultValue } })
                }
                read={read}
              />
            </Ask>
          )}
          {!from && type === "segment" && props.conditions !== undefined && (
            <Ask label="Who">
              <div className="max-h-40 min-w-0 flex-1 overflow-y-auto text-xs leading-6">
                <ConditionTree isBare conditions={props.conditions as never} setKey={setKey} />
              </div>
            </Ask>
          )}
          {!from && type === "segment" && props.conditions === undefined && (
            <Ask label="Who" isUnsaid={!asked.subject} isUnread={unread !== undefined}>
              <Picker
                label="Who is in it?"
                options={getSubjects(index)}
                // One that cannot be read is gone on with as it was typed
                typed={unread && asked.subject}
                create={(typed) => (isExpression(typed) ? `Where ${typed}` : undefined)}
                chosen={asked.subject ? [asked.subject] : []}
                onChoose={(subject) => {
                  setAsked({ ...asked, subject });
                  goOnFromChoice();
                }}
                className={`${CHOICE_CLASS} ${asked.subject ? "text-text" : "text-faint"}`}
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {!asked.subject
                    ? "choose, or type a condition"
                    : isExpression(asked.subject)
                      ? asked.subject
                      : asked.subject.split(":").slice(1).join(":")}
                </span>
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </Picker>
            </Ask>
          )}
          {tagSchema && (
            <Ask label="Tags" isUnsaid={tags.length === 0} onDone={goOn}>
              <PlainList
                label="Tags"
                adder="Add a tag"
                schema={tagSchema}
                items={tags}
                onChange={(next) => setAsked({ ...asked, tags: next as string[] })}
                read={read}
              />
            </Ask>
          )}
          {metadata.map(([field, schema]) => (
            <Ask
              key={field}
              label={field === "owner" ? "Owner" : field}
              isUnsaid={asked.metadata[field] === undefined}
              isNeeded
              onDone={goOn}
            >
              <ValueInput
                label={field === "owner" ? "Whose is it?" : field}
                schema={schema}
                value={asked.metadata[field]}
                onChange={(next) => {
                  const others = omit(asked.metadata, field);
                  setAsked({
                    ...asked,
                    metadata: next === "" ? others : { ...others, [field]: next },
                  });
                  if (getChoices(schema)) goOnFromChoice();
                }}
                read={read}
              />
            </Ask>
          ))}
        </div>
        <div className="flex min-h-13 items-center gap-3 border-t border-border py-2.5 pl-5 pr-3">
          <p
            role={shown ? "alert" : undefined}
            className={`min-w-0 flex-1 text-xs leading-4 [overflow-wrap:anywhere] ${
              shown ? "text-danger" : "text-faint"
            }`}
          >
            {(shown && <Message>{shown}</Message>) ||
              (same ? (
                <>
                  <span className="font-mono text-muted">{same}</span> has the same conditions
                  already.
                </>
              ) : (
                getNote()
              ))}
          </p>
          {same && !shown && (
            <button
              type="button"
              onClick={() => {
                onClose();
                if (props.onCreated) props.onCreated(same);
                else navigate(getRoute(type, same, setKey));
              }}
              className={BUTTON_CLASS}
            >
              {props.onCreated ? "Use it" : "Open it"}
            </button>
          )}
          <button type="button" onClick={onClose} className={QUIET_CLASS}>
            Cancel
          </button>
          <button type="submit" disabled={isSaving} className={PRIMARY_CLASS}>
            Create
          </button>
        </div>
      </form>
    </div>
  );
}

const PLACEHOLDERS: Record<string, string> = {
  feature: "key, such as newCheckout",
  variable: "key, such as supportEmail",
  attribute: "key, such as country",
  segment: "key, such as germany",
  target: "key, such as web",
  schema: "key, such as address",
  test: "key, or as what it tests",
  scenario: "key, such as guestCheckout",
  query: "key, such as rollouts.inProgress",
};

const CHOICE_CLASS = `${INLINE_BUTTON_CLASS} font-mono text-xs leading-6`;
/** What there is to do beside the one thing that is mostly done */
export const QUIET_CLASS =
  "h-8 cursor-pointer rounded-md px-3 text-ui font-medium text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent";
export const PRIMARY_CLASS =
  "pressable inline-flex h-8 cursor-pointer items-center gap-2 rounded-md bg-primary px-3 text-ui font-medium text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-elevated disabled:opacity-60 dark:text-slate-950";

function Ask(props: {
  label: string;
  /** Enter stops here on its way to creating it */
  isUnsaid?: boolean;
  /** It cannot be created without */
  isNeeded?: boolean;
  /** Something was said, and it cannot be read */
  isUnread?: boolean;
  /** Enter where it was typed in, or in a list once enough was chosen from it */
  onDone?: (isChoice: boolean) => void;
  children: React.ReactNode;
}) {
  const unsaid = !props.isUnsaid ? undefined : props.isNeeded ? "needed" : "";
  return (
    <div
      data-unsaid={props.isUnread ? "unread" : unsaid}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
        const { target } = event;
        const isList =
          target instanceof HTMLInputElement &&
          !target.value &&
          !target.hasAttribute("aria-activedescendant");
        if (isList || target instanceof HTMLTextAreaElement) props.onDone?.(isList);
      }}
      className="flex min-h-6 items-start gap-4 text-ui"
    >
      <span className="caption w-16 shrink-0 leading-6 [overflow-wrap:anywhere]">
        {props.label}
      </span>
      <span className="flex min-h-6 min-w-0 flex-1 items-center">{props.children}</span>
    </div>
  );
}

/** Not worth saying to someone who has not got there yet */
const isAboutMissing = ({ message }: InstructionIssue) =>
  /required|missing|empty|^It needs/i.test(message);

const getTestKey = (subject: string, separator = ".") => {
  const [kind, ...rest] = subject.split(":");
  return `${kind}s${separator}${rest.join(":")}`;
};
