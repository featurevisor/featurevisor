import * as React from "react";
import type { Instruction, InstructionIssue } from "@featurevisor/types";
import { useNavigate } from "react-router-dom";

import { Icon, KindIcon } from "../components/icons";
import type { Command } from "../components/search";
import { BUTTON_CLASS, DIALOG_CLASS, OVERLAY_CLASS } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import type { Places } from "../editable";
import { isMac } from "../platform";
import type { CatalogEntityType } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import { refer, type Definition } from "./client";
import { CompositionInput, type Composition } from "./composition";
import { useConditionView } from "../conditionView";
import { getSubjects, startConditions } from "./conditions";
import { INLINE_BUTTON_CLASS, Picker, TypedText, usePressElsewhere } from "./parts";
import { getNoun, getRoute } from "./routes";
import { getFirstValue, type Read, type Schema } from "./schemas";
import { getFirstAssertion, type Project } from "./shapes";
import { drafts, openAt, useConfig, useReader } from "./state";
import { getTypeName, TypePicker } from "./variables";
import { omit, type Value } from "./values";
import { ValueInput } from "./valueInputs";

/** What is to be made, of nothing or of another one like it */
interface Wanted {
  type: CatalogEntityType | "query";
  setKey?: string;
  /** What a test is for, such as `feature:checkout` */
  subject?: string;
  from?: { key: string; value: Value };
  /** What is there already, for a query that was typed before it is kept */
  value?: Value;
}

let wanted: Wanted | undefined;
const listeners = new Set<() => void>();

export function openCreate(next: Wanted | undefined) {
  wanted = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const CREATABLE: CatalogEntityType[] = [
  "feature",
  "variable",
  "attribute",
  "segment",
  "target",
  "schema",
  "test",
];

export function CreateControl({ type, setKey, subject }: Places["create"]) {
  if (!CREATABLE.includes(type)) return null;
  return (
    <button
      type="button"
      className={BUTTON_CLASS}
      onClick={() =>
        openCreate({ type, setKey, subject: subject && `${subject.type}:${subject.key}` })
      }
    >
      <Icon name="plus" className="h-3.5 w-3.5 text-faint" />
      New {getNoun(type)}
    </button>
  );
}

/** For the palette, where making something new is a few letters away from anywhere */
export const getCreateCommands = (setKey?: string): Command[] =>
  CREATABLE.map((type) => ({
    label: `New ${getNoun(type)}`,
    icon: "plus",
    run: () => openCreate({ type, setKey }),
  }));

export function CreateDialog() {
  const now = React.useSyncExternalStore(subscribe, () => wanted);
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
      return kind === "scenario" ? assertion : { ...test, assertions: [assertion] };
    }
    default:
      return {};
  }
}

const getDefault = (schema: Schema, read: Read) =>
  schema.defaultValue ?? getFirstValue(schema, read);

/** Among what a test can be of, for one that is about no single definition */
const SCENARIO = "scenario:";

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
  const lanes = manifest.projectConfig.environmentSets
    ? manifest.projectConfig.environments
    : undefined;
  const set = lanes ? lanes[0] : props.setKey;
  const { index } = useCatalogIndex(props.setKey);
  const read = useReader(set);
  const [key, setKey] = React.useState(from ? `${from.key}Copy` : "");
  const [description, setDescription] = React.useState(String(from?.value.description ?? ""));
  const [asked, setAsked] = React.useState<Asked>({
    schema: { type: "string", ...(type === "variable" ? { defaultValue: "" } : {}) },
    subject: props.subject,
  });
  const [problems, setProblems] = React.useState<InstructionIssue[]>([]);
  const [isTried, setTried] = React.useState(false);
  const [isSaving, setSaving] = React.useState(false);
  const noun = getNoun(type);
  const noteInside = usePressElsewhere(true, onClose);
  const formRef = React.useRef<HTMLFormElement | null>(null);

  const project = { index, config, read };
  const isScenario = type === "test" && asked.subject === SCENARIO;
  // A scenario has nothing else to say what it is about
  const isDescribed = DESCRIBED.includes(type) || isScenario;
  const [view] = useConditionView();
  const start =
    type === "segment" && asked.subject
      ? startConditions(asked.subject, index, { ...config, view })
      : undefined;
  // A test goes by what it tests, where nobody says otherwise
  const name =
    key ||
    (type === "test" && asked.subject && !isScenario
      ? getTestKey(asked.subject, config?.namespaceCharacter)
      : "");
  const definition: Definition = { kind: isScenario ? "scenario" : type, key: name, set };
  const value: Value = {
    ...(isDescribed && description ? { description } : {}),
    ...(from
      ? omit(from.value, "description")
      : props.value || getStart(type, asked, project, start?.isWhole ? start.conditions : "*")),
  };
  const instruction = JSON.stringify({ op: "create", ...refer(definition), value });

  React.useEffect(() => {
    if (!name) return setProblems([]);
    let active = true;
    const timer = window.setTimeout(async () => {
      const response = await drafts.run([JSON.parse(instruction) as Instruction], {
        set,
        dryRun: true,
      });
      if (active) setProblems(response.errors);
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [instruction, name, set]);

  async function create() {
    setTried(true);
    if (!name || isSaving) return;
    setSaving(true);
    const response = await drafts.run([JSON.parse(instruction) as Instruction], {
      set,
      isTold: true,
    });
    setSaving(false);
    if (!response.ok) return setProblems(response.errors);
    onClose();
    drafts.setNotice({
      text: `Created ${response.changes[0]?.file ?? name}`,
      undo: async () => {
        await drafts.run([{ op: "delete", ...refer(definition) } as Instruction], { set });
        navigate(-1);
      },
    });
    if (start && !start.isWhole) openAt(["conditions"], asked.subject);
    if (type === "test") openAt(isScenario ? [] : ["assertions", 0]);
    navigate(getRoute(type, name, props.setKey));
  }

  /** Enter goes on to what is not said yet, and creates it from there */
  function goOn() {
    const next =
      isDescribed && !description
        ? formRef.current?.querySelector<HTMLElement>("[aria-label=Description]")
        : undefined;
    if (next) next.focus();
    else void create();
  }

  const shown = problems.filter((problem) => isTried || !isAboutMissing(problem));

  return (
    <div className={OVERLAY_CLASS}>
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-label={`New ${noun}`}
        onPointerDownCapture={noteInside}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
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
          {type === "test" && !from && (
            <Ask label="Of">
              <Picker
                label="What does it test?"
                options={[
                  ...getSubjects(index).filter(({ kind }) => kind !== "attribute"),
                  { value: SCENARIO, label: "a scenario", detail: "several of them together" },
                ]}
                chosen={asked.subject ? [asked.subject] : []}
                initiallyOpen={!asked.subject}
                onChoose={(subject) => setAsked({ ...asked, subject })}
                className={CHOICE_CLASS}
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
              placeholder={PLACEHOLDERS[type] ?? "key"}
              autoFocus={type !== "test" || asked.subject ? "all" : undefined}
              onChange={(text) => setKey(text.replace(/\s+/g, "-"))}
              onDone={(kept) => (kept ? goOn() : onClose())}
              className="w-full"
            />
          </div>
          {isDescribed && (
            <div className="text-ui leading-5 text-text">
              <TypedText
                label="Description"
                value={description}
                placeholder="What is it for?"
                onChange={setDescription}
                onDone={(kept) => (kept ? void create() : onClose())}
                className="w-full"
              />
            </div>
          )}
          {!from && (type === "attribute" || type === "variable" || type === "schema") && (
            <Ask label="Type">
              <TypePicker
                schema={asked.schema}
                onChange={(schema) => setAsked({ ...asked, schema })}
                read={read}
                setKey={props.setKey}
                withJson={type === "variable"}
                withSchemas={type === "variable"}
                withComposed={type === "variable"}
                className={CHOICE_CLASS}
              >
                {getTypeName(asked.schema)}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </TypePicker>
            </Ask>
          )}
          {!from && asked.schema.compose !== undefined && (
            <Ask label="Of">
              <CompositionInput
                value={asked.schema.compose as Composition}
                onChange={(compose) => setAsked({ ...asked, schema: { compose } })}
                setKey={props.setKey}
              />
            </Ask>
          )}
          {!from && type === "variable" && asked.schema.compose === undefined && (
            <Ask label="Default">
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
          {!from && type === "segment" && (
            <Ask label="Goes by">
              <Picker
                label="What tells its people apart?"
                options={getSubjects(index)}
                chosen={asked.subject ? [asked.subject] : []}
                onChoose={(subject) => setAsked({ ...asked, subject })}
                className={CHOICE_CLASS}
              >
                {asked.subject ? asked.subject.split(":").slice(1).join(":") : "choose"}
                <Icon name="chevronDown" className="h-3 w-3 text-faint" />
              </Picker>
            </Ask>
          )}
        </div>
        <div className="flex min-h-13 items-center gap-3 border-t border-border py-2.5 pl-5 pr-3">
          <p
            role={shown.length > 0 ? "alert" : undefined}
            className={`min-w-0 flex-1 text-xs leading-4 [overflow-wrap:anywhere] ${
              shown.length > 0 ? "text-danger" : "text-faint"
            }`}
          >
            {shown[0]?.message ??
              (isTried && !name
                ? "It needs a key."
                : lanes
                  ? `Starts in ${set}.`
                  : type === "feature"
                    ? "Off for everyone until its rules say otherwise."
                    : "")}
          </p>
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

const PLACEHOLDERS: Partial<Record<Wanted["type"], string>> = {
  feature: "key, such as newCheckout",
  variable: "key, such as supportEmail",
  attribute: "key, such as country",
  segment: "key, such as germany",
  target: "key, such as web",
  schema: "key, such as address",
  test: "key, or as what it tests",
  query: "key, such as rollouts.inProgress",
};

const CHOICE_CLASS = `${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`;
const QUIET_CLASS =
  "h-8 cursor-pointer rounded-md px-3 text-ui font-medium text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent";
export const PRIMARY_CLASS =
  "pressable inline-flex h-8 cursor-pointer items-center gap-2 rounded-md bg-accent px-3 text-ui font-medium text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-elevated disabled:opacity-60 dark:text-slate-950";

function Ask(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-6 items-start gap-4 text-ui">
      <span className="caption w-14 shrink-0 leading-6">{props.label}</span>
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
