import * as React from "react";

import { describeCheckLogic, type CheckLogic } from "../components/checkSentence";
import { Icon } from "../components/icons";
import { Operator, ValueTokens } from "../components/trees";
import { EntityKey } from "../components/ui";
import { formatPath } from "../components/valueFormat";
import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { usePasting, useTake } from "./clipboard";
import {
  ADD_CLASS,
  EditArea,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  openInPlace,
  Picker,
  TypedText,
  WITH_ROW_CLASS,
  type Action,
  type Option,
} from "./parts";
import { renameKey } from "./references";
import { getChoices, OPERATOR_HINTS, shapeOf, takesNothing, type Schema } from "./schemas";
import type { Project } from "./shapes";
import { openAt, useConfig, useField, useOpened, useReader, useShown } from "./state";
import {
  beginCheck,
  CHECK_FIELDS,
  getCheckParts,
  inPlace,
  listCheckStarts,
  NEW_CHECK,
  settleCheck,
} from "./testShapes";
import { ValueInput } from "./valueEditor";
import { equal, isObject, omit, stepOf, type Value } from "./values";

/*
 * What one check of an assertion says, changed in the sentence that it is read as. A group of them
 * says how many of them are to hold.
 */

const LOGIC: CheckLogic[] = ["and", "or", "not"];

/** How the checks of a group are taken together, where it is one */
export const getLogic = (check: unknown): CheckLogic | undefined =>
  isObject(check) ? LOGIC.find((each) => each in check) : undefined;

/** With the words in the middle of its line, as wide as they are */
const LINE_CLASS = "flex min-w-0 flex-wrap items-baseline gap-x-1.5";
/** The words of a sentence stand so near that what is around one would be over the next */
const WORD_CLASS = `${INLINE_BUTTON_CLASS} ring-inset`;
const NAME_CLASS = `${WORD_CLASS} font-mono text-xs font-medium leading-[inherit] text-text`;
const WORDS_CLASS = `${WORD_CLASS} text-muted`;

function useProject(set: string | undefined): Project {
  const { index } = useCatalogIndex(useShown().setKey);
  return { index, config: useConfig(), read: useReader(set) };
}

export function CheckControl(props: Places["check"] & React.PropsWithChildren) {
  const { at, ownerVariable, children } = props;
  const field = useField<Value>(at);
  const check = field.value || {};
  const logic = getLogic(check);
  const [open, setOpen] = React.useState<boolean | string>(false);
  // What it is of is asked for as it is read, as that says how it is changed
  const read = useReader(field.definition.set);
  for (const { feature, variable = ownerVariable } of [check, (check.compareTo || {}) as Value]) {
    if (feature) read("feature", String(feature));
    else if (variable && !("segment" in check)) read("variable", String(variable));
  }
  useOpened(at, (hint) => setOpen(hint ?? true));

  if (logic) {
    const { length } = check[logic] as unknown[];
    return (
      <span className="relative inline-flex max-w-full">
        <Picker
          label="What of these has to hold?"
          options={LOGIC.map((each) => ({
            value: each,
            label: describeCheckLogic(each, length),
            detail: each,
            inWords: true,
          }))}
          chosen={[logic]}
          onChoose={(next) => field.update((now) => renameKey(now || {}, logic, next) as Value)}
          className={WORDS_CLASS}
        >
          {children}
        </Picker>
      </span>
    );
  }
  return (
    <EditArea
      label="Edit this check"
      // Its row says that it is another
      field={{ changed: false, added: false, problems: field.problems }}
      open={open !== false}
      autoFocus={open !== false}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpen(true));
        else setOpen(next);
      }}
      className="min-w-0 max-w-full"
      editor={() => (
        <Sentence
          check={check}
          first={typeof open === "string" ? open : undefined}
          ownerVariable={ownerVariable}
          definitionSet={field.definition.set}
          onChange={(next, step = stepOf(check, next)) =>
            field.set(inPlace(check, next, CHECK_FIELDS), step)
          }
        />
      )}
    >
      <div className={LINE_CLASS}>{children}</div>
    </EditArea>
  );
}

interface SentenceProps {
  check: Value;
  /** The part of it that is said first, by its name, where it is a new one */
  first?: string;
  ownerVariable?: string;
  definitionSet?: string;
  onChange: (check: Value, step?: string) => void;
}

const toChoices = (schema: Schema | undefined) => (getChoices(schema) || []).map(String);
const toOptions = (schema: Schema | undefined): Option[] =>
  toChoices(schema).map((value) => ({ value }));

function Sentence(props: SentenceProps) {
  const { check, onChange } = props;
  const project = useProject(props.definitionSet);
  const properties = getCheckParts(project, check, props.ownerVariable);
  const set = (more: Value) => onChange({ ...check, ...more });
  const { variable = props.ownerVariable } = check;
  const isRead = ({ feature, variable = props.ownerVariable }: Value) =>
    feature
      ? project.read("feature", String(feature))
      : !variable || project.read("variable", String(variable));
  const isKnown = isRead(check) && (!isObject(check.compareTo) || isRead(check.compareTo));
  const other = isObject(check.compareTo) ? check.compareTo : undefined;
  const ofOther = (other && shapeOf(properties.compareTo, other)?.properties) as
    | Record<string, Schema>
    | undefined;
  const partsOfOther = other && other.path === undefined ? toOptions(ofOther?.path) : [];
  // Whoever chose one part of it goes on with the next, once that is there
  const ref = React.useRef<HTMLDivElement | null>(null);
  const next = React.useRef(props.first);
  React.useEffect(() => {
    // Which parts there are is only known once what it compares has been read
    if (next.current === undefined || !isKnown) return;
    if (next.current === NEW_CHECK && variable) {
      next.current = "value";
      const first = beginCheck(project, check, props.ownerVariable);
      if (!equal(first, check)) return onChange(first, NEW_CHECK);
    }
    // An object as a whole is only there or not, so it is a part of it that is asked for next,
    // as it is of one that is there to be compared to
    const wanted = next.current === "other" && partsOfOther.length > 0 ? "more" : next.current;
    const place = [wanted === "other" ? "value" : wanted, "more", "operator"]
      .map((name) => ref.current?.querySelector(`[data-name="${name}"]`))
      .find(Boolean);
    if (place?.getAttribute("data-name") === "more") place.querySelector("button")?.focus();
    else focusFirst(place);
    next.current = undefined;
  });

  if ("segment" in check) {
    return (
      <div className={LINE_CLASS}>
        <span className="text-muted">
          Context{" "}
          <Switch
            label="Matches the segment"
            isOn={check.matches !== false}
            onChange={(matches) => set({ matches })}
            words={["matches", "does not match"]}
          />{" "}
          segment
        </span>
        <NamePicker
          label="Which segment?"
          value={check.segment}
          schema={properties.segment}
          kind="segment"
          project={project}
          onChoose={(segment) => set({ segment })}
        />
      </div>
    );
  }

  if ("feature" in check && !("variable" in check)) {
    const say = (said: Value) => {
      next.current = "variable" in said ? "value" : "variation";
      onChange(said);
    };
    return (
      <div ref={ref} className={LINE_CLASS}>
        <OfFeature {...{ check, set, say, onChange, properties, project }} />
      </div>
    );
  }

  const settle = (said: Value) => settleCheck(project, said, check, props.ownerVariable);
  const operator = String(check.operator ?? "");

  return (
    <div ref={ref} className={LINE_CLASS}>
      <Reference
        reference={check}
        ownerVariable={props.ownerVariable}
        properties={properties}
        project={project}
        onChange={(reference) => {
          next.current = "value";
          onChange(settle(reference));
        }}
      />
      <span data-name="operator" className="contents">
        <Picker
          label="How does it compare?"
          options={toOptions(properties.operator).map(({ value }) => ({
            value,
            detail: OPERATOR_HINTS[value as keyof typeof OPERATOR_HINTS],
          }))}
          chosen={[operator]}
          onChoose={(chosen) => {
            next.current = "value";
            onChange(settle({ ...check, operator: chosen }));
          }}
          className={WORD_CLASS}
        >
          <Operator>{operator || "compares to"}</Operator>
        </Picker>
      </span>
      {other ? (
        <span data-name="value" className="contents">
          <Reference
            reference={other}
            ownerVariable={props.ownerVariable}
            properties={ofOther || {}}
            project={project}
            onChange={(compareTo) => {
              next.current = "other";
              set({ compareTo });
            }}
          />
        </span>
      ) : (
        !takesNothing(operator) && (
          <span
            data-name="value"
            className={
              Array.isArray(check.value)
                ? "min-w-0 text-xs"
                : "inline-flex min-w-0 max-w-full rounded bg-slate-100 px-1.5 text-xs leading-5 text-slate-800"
            }
          >
            <ValueInput
              isPart
              isQuiet
              label="value"
              schema={properties.value}
              value={check.value}
              onChange={(value) => set({ value })}
              read={project.read}
            />
          </span>
        )
      )}
      {check.regexFlags !== undefined && (
        <span className="text-muted">
          (flags{" "}
          <span data-name="flags" className="inline-flex">
            <TypedText
              label="flags"
              value={String(check.regexFlags)}
              placeholder="none"
              onChange={(flags) => set({ regexFlags: flags })}
              onBlur={() => check.regexFlags === "" && onChange(omit(check, "regexFlags"))}
              className="font-mono text-xs leading-[inherit]"
            />
          </span>
          )
        </span>
      )}
      <More
        options={[
          ...(!("path" in check) && properties.path
            ? toOptions(properties.path).map((each) => ({
                ...each,
                value: `path:${each.value}`,
                label: each.value,
                detail: "only this part of it",
              }))
            : []),
          ...partsOfOther.map((each) => ({
            ...each,
            value: `other:${each.value}`,
            label: each.value,
            detail: `only this part of ${other?.variable ?? props.ownerVariable}`,
          })),
          ...(properties.compareTo && !other
            ? [
                {
                  value: "other",
                  label: "another variable",
                  detail: "in place of a value",
                  inWords: true,
                  isMode: true,
                },
              ]
            : []),
          ...(other
            ? [{ value: "own", label: "a value", detail: "written here", inWords: true }]
            : []),
          ...(properties.regexFlags && check.regexFlags === undefined
            ? [{ value: "flags", label: "flags", detail: "such as i, for any case" }]
            : []),
        ]}
        others={listOthers(project, check, properties)}
        onChooseOther={(compareTo) => {
          next.current = "other";
          onChange({ ...omit(check, "value"), compareTo });
        }}
        onChoose={(chosen) => {
          next.current = chosen === "flags" ? "flags" : "value";
          if (chosen === "flags") return set({ regexFlags: "i" });
          if (chosen === "own") return onChange(settle(omit(check, "compareTo")));
          if (chosen.startsWith("other:")) {
            return set({ compareTo: { ...other, path: chosen.slice("other:".length) } });
          }
          const said = { ...check, path: chosen.slice("path:".length) };
          // Of all of it there was nothing to ask but whether it is there
          const isBegun = toChoices(properties.operator).includes("equals");
          onChange(isBegun ? settle(said) : beginCheck(project, said, props.ownerVariable));
        }}
      />
    </div>
  );
}

/** Whether a feature is on, and which variation it gives */
function OfFeature(props: {
  check: Value;
  set: (more: Value) => void;
  /** With more of it, where the keyboard goes on in what was added */
  say: (check: Value) => void;
  onChange: (check: Value) => void;
  properties: Record<string, Schema>;
  project: Project;
}) {
  const { check, set, say, onChange, properties, project } = props;
  const { enabled, variation } = check;
  const hasVariation = "variation" in check;
  const names = toOptions(properties.variation);
  return (
    <>
      <NamePicker
        label="Which feature?"
        value={check.feature}
        schema={properties.feature}
        kind="feature"
        project={project}
        onChoose={(feature) =>
          // Another one has other variations
          onChange(omit({ ...check, feature, enabled: enabled ?? true }, "variation"))
        }
      />
      {enabled !== undefined && !hasVariation && (
        <Switch
          label="Is enabled"
          isOn={enabled !== false}
          onChange={(next) => set({ enabled: next })}
          words={["is enabled", "is disabled"]}
        />
      )}
      {enabled !== undefined && hasVariation && (
        <Picker
          label="Is it enabled?"
          options={[
            { value: "true", label: "is enabled" },
            { value: "false", label: "is disabled" },
            { value: "", label: "either way", detail: "only its variation is checked" },
          ]}
          chosen={[String(enabled)]}
          onChoose={(next) =>
            next ? set({ enabled: next === "true" }) : onChange(omit(check, "enabled"))
          }
          className={WORDS_CLASS}
        >
          {enabled ? "is enabled" : "is disabled"}
        </Picker>
      )}
      {hasVariation && (
        <span data-name="variation" className="contents">
          <Picker
            label="Which variation?"
            options={[
              ...names,
              { value: "none", label: "no variation", detail: "it is given none", inWords: true },
              ...(enabled === undefined
                ? []
                : [{ value: "", label: "any", detail: "only being enabled is checked" }]),
            ]}
            chosen={[variation === null ? "none" : String(variation)]}
            onChoose={(next) =>
              next === ""
                ? onChange(omit(check, "variation"))
                : set({ variation: next === "none" ? null : next })
            }
            className={`${WORDS_CLASS} !gap-1.5`}
          >
            {variation === null ? (
              `${enabled === undefined ? "has" : "with"} no variation`
            ) : (
              <>
                {enabled === undefined ? "has variation" : "with variation"}
                <ValueTokens value={variation} />
              </>
            )}
          </Picker>
        </span>
      )}
      <More
        options={[
          ...(hasVariation
            ? []
            : [
                ...names.map(({ value }) => ({
                  value: `variation:${value}`,
                  label: value,
                  detail: "with this variation",
                })),
                { value: "none", label: "no variation", detail: "with none", inWords: true },
              ]),
          ...(enabled === undefined
            ? [{ value: "enabled", label: "enabled", detail: "or not" }]
            : []),
          ...toOptions(properties.variable).map(({ value }) => ({
            value: `variable:${value}`,
            label: value,
            detail: "what this variable is, instead",
            kind: "variable" as const,
          })),
        ]}
        onChoose={(chosen) => {
          const name = chosen.slice(chosen.indexOf(":") + 1);
          if (chosen === "enabled") return set({ enabled: true });
          if (chosen === "none") return say({ ...check, variation: null });
          if (chosen.startsWith("variation:")) return say({ ...check, variation: name });
          say(beginCheck(project, { ...omit(check, "enabled", "variation"), variable: name }));
        }}
      />
    </>
  );
}

/** Which variable is read, and what of it */
function Reference(props: {
  reference: Value;
  ownerVariable?: string;
  properties: Record<string, Schema>;
  project: Project;
  onChange: (reference: Value) => void;
}) {
  const { reference, ownerVariable, properties, project, onChange } = props;
  const isOfFeature = "feature" in reference;
  const variable = reference.variable ?? (isOfFeature ? undefined : ownerVariable);
  const { path } = reference;
  const without = (more: Value) => omit({ ...reference, ...more }, "path");
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline">
      {isOfFeature && (
        <>
          <NamePicker
            label="Which feature?"
            value={reference.feature}
            schema={properties.feature}
            kind="feature"
            project={project}
            onChoose={(feature) => {
              const own = project.read("feature", feature)?.variablesSchema;
              const [first] = isObject(own) ? Object.keys(own) : [];
              onChange(without({ feature, ...(first ? { variable: first } : {}) }));
            }}
          />
          <span className="whitespace-pre font-mono text-xs font-medium text-faint"> › </span>
        </>
      )}
      <NamePicker
        label="Which variable?"
        value={variable}
        schema={properties.variable}
        kind={isOfFeature ? undefined : "variable"}
        project={project}
        onChoose={(next) => onChange(without({ variable: next }))}
        className={path === undefined ? "" : "!mr-0 !pr-0"}
      />
      {path !== undefined && (
        <Picker
          label="Which part of it?"
          options={[
            ...toOptions(properties.path),
            { value: "", label: "all of it", detail: "rather than a part", inWords: true },
          ]}
          chosen={typeof path === "string" ? [path] : []}
          create={(typed) => `The part ${typed}`}
          onChoose={(next) =>
            onChange(next ? { ...reference, path: next } : omit(reference, "path"))
          }
          // Right after the name it is a part of, whose last letter it would cover
          className={`${NAME_CLASS} !ml-0 !pl-0`}
        >
          <span className="font-normal">{formatPath(path as string)}</span>
        </Picker>
      )}
    </span>
  );
}

/** A definition by its name, among all others of its kind with what each is about */
function NamePicker(props: {
  label: string;
  value: unknown;
  schema: Schema | undefined;
  kind?: "feature" | "segment" | "variable";
  project: Project;
  onChoose: (key: string) => void;
  className?: string;
}) {
  const { label, value, schema, kind, project, onChoose } = props;
  const entities = kind ? project.index?.entities[kind] : undefined;
  return (
    <Picker
      label={label}
      options={toOptions(schema).map((option) => ({
        ...option,
        detail: entities?.find(({ key }) => key === option.value)?.description,
      }))}
      chosen={value === undefined ? [] : [String(value)]}
      onChoose={onChoose}
      className={`${NAME_CLASS} ${props.className || ""}`}
    >
      <span className="min-w-0">
        {value ? <EntityKey value={String(value)} /> : <span className="text-faint">choose</span>}
      </span>
    </Picker>
  );
}

/** One of two ways to say it, which a press turns into the other */
function Switch(props: {
  label: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  words: [string, string];
}) {
  const { isOn, words } = props;
  const [now, other] = isOn ? words : [words[1], words[0]];
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={props.label}
      data-tip={`Change to “${other}”`}
      onClick={() => props.onChange(!isOn)}
      className={WORDS_CLASS}
    >
      {now}
    </button>
  );
}

type Other = Option & { reference: Value };

/** What it can be compared to in place of a value: what is nearest to it first */
function listOthers({ index }: Project, check: Value, properties: Record<string, Schema>): Other[] {
  const { feature } = check;
  const list = (kind: "feature" | "variable") =>
    (index?.entities[kind] || []).filter(({ archived }) => !archived);
  return [
    ...(feature === undefined ? [] : toChoices(properties.variable)).map((variable) => ({
      value: `own:${variable}`,
      label: variable,
      detail: `of ${feature}`,
      reference: { feature, variable },
    })),
    ...list("variable").map(({ key, description }) => ({
      value: `variable:${key}`,
      label: key,
      detail: description,
      kind: "variable" as const,
      reference: { variable: key },
    })),
    ...list("feature")
      .filter(({ key }) => key !== feature)
      .map(({ key }) => ({
        value: `feature:${key}`,
        label: key,
        detail: "a variable of this feature",
        kind: "feature" as const,
        reference: { feature: key },
      })),
  ];
}

/** What else it can say, at the end of its sentence */
function More(props: {
  options: Option[];
  onChoose: (value: string) => void;
  /** What it is compared to, once that is chosen from the first list */
  others?: Other[];
  onChooseOther?: (reference: Value) => void;
}) {
  const { others = [] } = props;
  const [isOther, setOther] = React.useState(false);
  if (props.options.length === 0) return null;
  return (
    <span data-name="more" className="contents">
      <Picker
        label={isOther ? "Which variable?" : "What else of it?"}
        tip="Say more of it"
        options={isOther ? others : props.options}
        within={isOther ? { label: "another variable", onLeave: () => setOther(false) } : undefined}
        onClosed={() => setOther(false)}
        onChoose={(chosen) => {
          if (chosen === "other") return setOther(true);
          const other = others.find(({ value }) => value === chosen);
          if (isOther && other) props.onChooseOther?.(other.reference);
          else props.onChoose(chosen);
        }}
        className={`self-center ${ICON_BUTTON_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
      </Picker>
    </span>
  );
}

/** One more check, of anything that the project has: at the end of a list, or `beside` a group */
export function AddCheck({ at, beside }: Places["add"] & { beside?: boolean }) {
  const list = useField<unknown[]>(at);
  const project = useProject(list.definition.set);
  const items = Array.isArray(list.value) ? list.value : [];
  const starts = listCheckStarts(project);
  const pasting = usePasting(useTake(at, "check"));
  return (
    <Picker
      label="A check of what?"
      tip={beside ? "Add a check to these" : undefined}
      align={beside ? "right" : undefined}
      options={[...pasting.options, ...starts]}
      onPaste={pasting.onPaste}
      onChoose={(chosen) => {
        if (pasting.choose(chosen)) return;
        list.set([...items, starts.find(({ value }) => value === chosen)?.first], NEW_CHECK);
        openAt([...at, items.length], NEW_CHECK);
      }}
      className={beside ? `${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}` : `-ml-1.5 mt-0.5 ${ADD_CLASS}`}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
      {!beside && "Add a check"}
    </Picker>
  );
}

/** What else can be made of a check, as a whole */
export function getCheckActions(
  at: Path,
  check: Value,
  list: { update: (change: (now: unknown[] | undefined) => unknown[]) => void },
): Action[] {
  const index = Number(at[at.length - 1]);
  const put = (...next: unknown[]) =>
    list.update((now = []) => [...now.slice(0, index), ...next, ...now.slice(index + 1)]);
  const logic = getLogic(check);
  if (logic) {
    return [
      {
        label: "Take them out of the group",
        detail: "Each has to hold by itself then",
        run: () => put(...(check[logic] as unknown[])),
      },
    ];
  }
  return [
    {
      label: "Make it one of several",
      detail: "Of which one has to hold",
      run: () => put({ or: [check] }),
    },
    {
      label: "Expect the opposite",
      detail: "That it does not hold",
      run: () => put({ not: [check] }),
    },
  ];
}
