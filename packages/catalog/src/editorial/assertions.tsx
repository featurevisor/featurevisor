import * as React from "react";

import { DEFAULTS, EXPECTED, takePart, withPart, type PartOf } from "../components/assertionParts";
import { Icon } from "../components/icons";
import { ValueParts } from "../components/value";
import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { isValueOf, takeValue, useClip } from "./clipboard";
import { ChangeMark, type Marked } from "./marks";
import {
  AddButton,
  EditArea,
  Floating,
  focusAdder,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  NumberText,
  openInPlace,
  OptionList,
  Picker,
  Problems,
  useFloating,
  WITH_ROW_CLASS,
  type Option,
} from "./parts";
import { listVaried, vary, withMatrix } from "./matrix";
import {
  askForSchemas,
  getChoices,
  getFirstValue,
  getPropertySchema,
  listFields,
  resolveSchema,
  shapeOf,
  type Schema,
} from "./schemas";
import { getFirstAssertion, type Project } from "./shapes";
import {
  openAt,
  useConfig,
  useField,
  useOpened,
  useRead,
  useReader,
  useShown,
  type Field,
} from "./state";
import { ASSERTION_FIELDS, getAssertionSchema, getPartSchema, NEW_CHECK } from "./testShapes";
import { Rest } from "./texts";
import { getPartLabel, ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";
import { equal, getAt, isObject, stepOf, type Value } from "./values";

const isTemplate = (value: unknown): value is string =>
  typeof value === "string" && value.includes("${{");
const isEmpty = (value: unknown) =>
  (isObject(value) && Object.keys(value).length === 0) ||
  (Array.isArray(value) && value.length === 0);

/** One situation of the spec on a page, and what its spec lets it say */
function useAssertion(at: Path) {
  const field = useField<Value>(at);
  const page = useRead();
  const test = useField<Value>([]).value || {};
  const { index } = useCatalogIndex(useShown().setKey);
  const config = useConfig();
  const read = useReader(field.definition.set);
  const project: Project = { index, config, read };
  const value = field.value || {};

  // All that decides how it is changed is asked for as it is read
  const kind = ["feature", "variable", "schema"].find((each) => each in test);
  const subject = kind && read(kind as "feature", String(test[kind]));
  if (kind === "feature") askForSchemas({ properties: subject?.variablesSchema }, read);
  else askForSchemas(subject, read);
  for (const attribute of Object.keys(value.context || {})) read("attribute", attribute);

  const child = at.indexOf("children");
  /** The most of what one of a large project may say takes a while, so only once it is asked for */
  const getProperties = (): Record<string, Schema> => {
    const root = child === -1 ? value : page(at.slice(0, child));
    const whole = getAssertionSchema(project, test, isObject(root) ? root : {});
    const { properties } = whole as { properties: Record<string, Schema> };
    if (child === -1) return properties;
    return shapeOf(properties.children.items as Schema, value)!.properties as typeof properties;
  };
  // What a matrix fills in, each by the name it has there
  const { matrix } = (child === -1 ? value : (page(at.slice(0, child)) as Value)) || {};
  const names = isObject(matrix) ? Object.keys(matrix) : [];
  /** What a part of it may say, with the fields of a schema by their paths */
  const getSchema = (of: PartOf) =>
    getPartSchema(getProperties(), of, kind === "schema" ? listFields(subject, read) : undefined);
  return { field, value, test, project, getProperties, getSchema, names };
}

/** Whether a part of an assertion is another than it was, and what is wrong with it */
function getMark(field: Field<Value>, of: PartOf): Marked {
  const fields = typeof of === "string" ? [of] : Object.values(of);
  const before = field.original || {};
  return {
    changed:
      field.changed && fields.some((name) => !equal((field.value || {})[name], before[name])),
    added: field.added || fields.every((name) => before[name] === undefined),
    problems: field.problems.filter(({ path = "" }) =>
      fields.some((name) => path.split("/").includes(name)),
    ),
    savedAt: field.savedAt,
    putBack: () =>
      field.update((now) => withPart(now || {}, of, takePart(before, of), ASSERTION_FIELDS)),
  };
}

/** What a part of an assertion goes by where it is opened from elsewhere */
const getPartName = (of: PartOf) =>
  typeof of === "string" ? of : of === EXPECTED ? "expected" : "defaults";

export function AssertionControl(props: Places["assertion"] & React.PropsWithChildren) {
  return props.inLine ? <FactControl {...props} /> : <PartControl {...props} />;
}

/** Where a situation is evaluated, chosen or typed among the words it is read in */
function FactControl({ at, of, label, children }: Places["assertion"] & React.PropsWithChildren) {
  const { field, value, test, getProperties, names } = useAssertion(at);
  const name = String(of);
  const [open, setOpen] = React.useState(false);
  useOpened([...at, name], () => setOpen(true));
  const current = value[name];
  const set = (next: unknown, step?: string) =>
    field.update((now) => withPart(now || {}, of, next, ASSERTION_FIELDS), step);
  const mark = getMark(field, of);
  const was = field.original?.[name];
  const canRemove = name === "target" || (name === "at" && !("feature" in test));
  const templates = names.map((each) => ({
    value: `\${{ ${each} }}`,
    label: each,
    detail: "from the matrix",
  }));

  if (name === "at" && !isTemplate(current)) {
    return (
      <span className="group/row relative inline-flex items-baseline">
        {open ? (
          <span
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
            className="inline-flex items-baseline"
          >
            <ChangeMark field={mark} was={was === undefined ? undefined : `${was}%`} />
            <NumberText
              label={label}
              value={typeof current === "number" ? current : undefined}
              onChange={(next) => set(next, "text")}
              parse={parseShare}
              takes="0 to 100"
              suffix="%"
              autoFocus="all"
            />
            {canRemove && (
              <RemoveButton
                label={`Remove the ${label}`}
                onClick={() => set(undefined)}
                className="-my-1"
              />
            )}
          </span>
        ) : (
          <Rest
            field={mark}
            was={was === undefined ? undefined : `${was}%`}
            label={`Edit ${label}`}
            onOpen={() => setOpen(true)}
          >
            {children}
          </Rest>
        )}
      </span>
    );
  }
  const choices = name === "at" ? [] : getChoices(getProperties()[name]) || [];
  return (
    <span className="relative inline-flex max-w-full">
      <ChangeMark field={mark} was={typeof was === "string" ? was : undefined} />
      <Picker
        label={name === "environment" ? "Where is it evaluated?" : `Which ${label}?`}
        options={[
          ...choices.map((choice) => ({ value: String(choice) })),
          ...templates,
          ...(name === "at" ? [{ value: "number", label: "a number of its own" }] : []),
          ...(canRemove ? [{ value: "", label: "none", detail: `with no ${label}` }] : []),
        ]}
        chosen={current === undefined ? [] : [String(current)]}
        onChoose={(chosen) => {
          if (chosen !== "number") return set(chosen || undefined);
          set(50);
          openAt([...at, name]);
        }}
        className={INLINE_BUTTON_CLASS}
      >
        {children}
      </Picker>
      <Problems field={mark} />
    </span>
  );
}

const parseShare = (typed: string) => {
  const share = Number(typed);
  return /\d/.test(typed) && share >= 0 && share <= 100 ? share : undefined;
};

/** What a situation gives or expects, read until it is pressed and then changed where it stands */
function PartControl({ at, of, label, children }: Places["assertion"] & React.PropsWithChildren) {
  const { field, value, getSchema, project } = useAssertion(at);
  const { read } = project;
  const [open, setOpen] = React.useState<boolean | string>(false);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const part = takePart(value, of);
  const isNothing = isEmpty(part ?? {});
  /** Of nothing yet, what is to be the first is asked for right away, where the rest is as well */
  const askForFirst = () => {
    const more = ref.current?.closest("section")?.querySelector<HTMLElement>("[data-more]");
    more?.click();
    return Boolean(more);
  };
  useOpened([...at, getPartName(of)], (hint) => {
    if (hint !== undefined || !isNothing || !askForFirst()) setOpen(hint ?? true);
  });
  const set = (next: unknown, step?: string) =>
    field.update(
      (now) =>
        of === "matrix" && isObject(next)
          ? withMatrix(now || {}, next, ASSERTION_FIELDS)
          : withPart(now || {}, of, next, ASSERTION_FIELDS),
      step,
    );
  const change = (next: unknown) => {
    set(next, stepOf(part, next));
    if (of === "matrix" && isEmpty(next)) leave();
  };
  /** A part that is there no more has the keyboard go on from what it was a part of */
  const leave = () => {
    const row = ref.current?.closest("[data-row]");
    requestAnimationFrame(() => row?.querySelector<HTMLElement>("h3 button")?.focus());
  };
  const mark = getMark(field, of);

  React.useEffect(() => {
    // Whoever said that there is one more thing to it says what that is next
    if (typeof open !== "string") return;
    const name = (JSON.parse(open) as string[]).reduce(getPartLabel, label);
    // The parts of an object are on lines of their own, below its name
    const [own, inner] = [name, getPartLabel(name, "")].map((each) => CSS.escape(each));
    const line = ref.current?.querySelector(`[data-name="${own}"], [data-name^="${inner}"]`);
    if (of !== "matrix") {
      // What adds to an object that has nothing yet is only there once its place is
      if (!focusFirst(line)) requestAnimationFrame(() => focusFirst(line));
      return;
    }
    // What it is besides its first value, which is there already
    focusAdder(line);
    // Only as it opens, whatever becomes of it since
  }, [open, label, of]);

  const isLarge = isObject(part) || Array.isArray(part);
  const { place } = useClip({
    at: [...at, getPartName(of)],
    label,
    read: isLarge ? () => part : undefined,
    take: (piece, isItem) => {
      const schema = getSchema(of);
      const said = typeof of !== "string" && isObject(piece) ? takePart(piece, of) : {};
      // Lines of a file join what there is, and all of it as it is read here takes the place of that
      const own = isEmpty(said) ? piece : { ...(isObject(part) ? part : {}), ...(said as Value) };
      const taken =
        // What some of it is to be is said of that alone
        isObject(own) && isObject(part) && !isItem && isValueOf(schema, own, read)
          ? { label: `as the ${label}`, run: () => set(own) }
          : takeValue(part, schema, read, label, set)(own, isItem);
      return taken && { ...taken, run: () => (taken.run(), { at }) };
    },
  });

  const area = (
    <div ref={ref} {...place}>
      <EditArea
        label={`Edit the ${label}`}
        field={mark}
        open={open !== false}
        autoFocus={typeof open === "string"}
        setOpen={(next, event) => {
          if (next && isNothing && askForFirst()) return;
          if (next && event) return openInPlace(event, () => setOpen(true));
          setOpen(next);
          // One that was added and then left alone never was
          if (!next && !["context", "value"].includes(getPartName(of)) && isEmpty(part)) {
            set(undefined);
            if (typeof of === "string") leave();
          }
        }}
        editor={() => (
          <ValueInput
            label={label}
            // What else it may say is offered beside its title, where nothing moves for it
            schema={
              isObject(part)
                ? { ...resolveSchema(getSchema(of), read), isAddedOtherwise: true }
                : getSchema(of)
            }
            value={part ?? (of === "context" ? {} : part)}
            onChange={change}
            read={read}
          />
        )}
      >
        {children ?? (part !== undefined && <ValueParts value={part} />)}
      </EditArea>
    </div>
  );
  if (children) return area;
  // Those who only read it see what each case has of it instead
  return part === undefined ? null : (
    <section className="pb-3 pl-4 pr-18 pt-2.5 @md:pl-[2.375rem]">
      <div className="part-title mb-1.5 flex items-center gap-1">
        <h4 className="caption first-letter:uppercase">{label}</h4>
        <AssertionSetter at={at} first="matrix" />
      </div>
      {area}
    </section>
  );
}

const WHERE = ["environment", "target", "at"];
const NAMES: Record<string, string> = {
  at: "bucket",
  checks: "a check",
  defaults: "a default",
  stickyFeatures: "sticky features",
  stickyVariables: "sticky variables",
};

/** What is chosen in a list of its own, by the part that it is of: what adds to that, and what it asks */
const LISTS: Record<string, { of: PartOf; add: string; asks: string; detail?: string }> = {
  checks: { of: "checks", add: "Add a check", asks: "A check of what?", detail: "of anything" },
  matrix: {
    of: "matrix",
    add: "Vary something else",
    asks: "What has several values?",
    detail: "for each of several values",
  },
  context: { of: "context", add: "Add an attribute", asks: "Which attribute?" },
  stickyFeatures: { of: "stickyFeatures", add: "Add a feature", asks: "Which feature?" },
  stickyVariables: { of: "stickyVariables", add: "Add a variable", asks: "Which variable?" },
  defaults: {
    of: DEFAULTS,
    add: "Add a default",
    asks: "Of what?",
    detail: "in case there is no value",
  },
  value: { of: "value", add: "Add a field", asks: "Which field?" },
  expected: { of: EXPECTED, add: "Expect something else", asks: "What is expected?" },
};
type Mode = keyof typeof LISTS;

/**
 * All that a situation does not say yet, each a press away or a few letters. Beside the title of a
 * part it is what else that part may say, which is the `first` list and the only one there.
 */
export function AssertionSetter({ at, first }: { at: Path; first?: Mode }) {
  const floating = useFloating();
  const label = first ? LISTS[first].add : "Set or expect something else";
  return (
    <>
      <button
        {...floating.button}
        aria-label={label}
        data-tip={label}
        data-more={first}
        className={`${ICON_BUTTON_CLASS} ${first ? "with-part -my-1" : WITH_ROW_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
      </button>
      <Floating {...floating.layer} label={label} align={first ? undefined : "right"} isSteady>
        <AssertionSetterList at={at} first={first} onDone={() => floating.layer.onClose(true)} />
      </Floating>
    </>
  );
}

/** Beside the title of a part, for what else that may say */
export const MoreControl = ({ at, of }: Places["more"]) => (
  <AssertionSetter at={at} first={getPartName(of)} />
);

function AssertionSetterList(props: { at: Path; first?: Mode; onDone: () => void }) {
  const { at, first: start, onDone } = props;
  const { field, value, getProperties, getSchema, project } = useAssertion(at);
  const { read } = project;
  const [mode, setMode] = React.useState(start);
  const properties = getProperties();
  const has = (name: string) => value[name] !== undefined;
  const set = (of: PartOf, next: unknown, step?: string) =>
    field.update((now) => withPart(now || {}, of, next, ASSERTION_FIELDS), step);

  /** What a part does not say yet, with the variables among it by their own names */
  const listLeft = (of: PartOf, detail?: string): Option[] => {
    const part = takePart(value, of);
    const said = isObject(part) ? part : {};
    const listOf = (schema: Schema | undefined, own: Value, path: string[]): Option[] =>
      Object.entries((resolveSchema(schema, read)?.properties as Record<string, Schema>) || {})
        .filter(([name, each]) => each && !(name in own))
        .map(([name, each]) => ({
          value: JSON.stringify([...path, name]),
          label: name,
          detail: detail ?? (typeof each.description === "string" ? each.description : undefined),
        }));
    if (typeof of === "string") return listOf(getSchema(of), said, []);
    const { variables, ...others } = getSchema(of)?.properties as Record<string, Schema>;
    return [
      ...listOf({ properties: others }, said, []),
      ...listOf(variables, (said.variables as Value) || {}, ["variables"]).map((each) => ({
        ...each,
        detail: detail && `${detail} variable`,
        kind: "variable" as const,
      })),
    ];
  };
  /** Says the first of it, for the rest to be said where it stands from then on */
  const add = (of: PartOf, path: string[]) => {
    const part = takePart(value, of);
    const said = isObject(part) ? part : {};
    const [name, inner] = path;
    const isYes = of === EXPECTED && ["enabled", "matches", "valid"].includes(name);
    const schema = getPropertySchema(getSchema(of), path, read);
    const first = isYes || (schema?.defaultValue ?? getFirstValue(schema, read));
    const own = inner === undefined ? first : { ...((said[name] as Value) || {}), [inner]: first };
    set(of, { ...said, [name]: own });
    openAt([...at, getPartName(of)], JSON.stringify(path));
  };

  const starts =
    mode === "checks"
      ? ((
          (properties.checks?.items as Schema)?.starts as () => Array<Option & { first: unknown }>
        )?.() ?? [])
      : [];
  const varied = mode === "matrix" ? listVaried(value) : [];
  const listOptions = (): Option[] => {
    if (mode === "checks") return starts;
    if (mode === "matrix") {
      return varied.map(({ at: place, name }) => ({
        value: name,
        label: place.length > 1 ? place.slice(1).join(".") : (NAMES[place[0]] ?? place[0]),
        detail: `${getAt(value, place)}${place[0] === "at" ? "%" : ""}`,
      }));
    }
    if (mode) return listLeft(LISTS[mode].of);
    const isOffered = (name: string) =>
      name === "defaults" ? listLeft(DEFAULTS).length > 0 : Boolean(properties[name]);
    const toList = (name: string): Option[] =>
      isOffered(name)
        ? [
            {
              value: name,
              label: NAMES[name] ?? name,
              detail: LISTS[name].detail ?? String(properties[name]?.description ?? ""),
              inWords: true,
              isMode: true,
            },
          ]
        : [];
    return [
      ...listLeft(EXPECTED, "expected"),
      ...toList("checks"),
      ...WHERE.filter((name) => properties[name] && !has(name)).map((name) => ({
        value: name,
        label: NAMES[name] ?? name,
        detail: String(properties[name].description ?? ""),
        inWords: true,
      })),
      ...["context", "stickyFeatures", "stickyVariables"].flatMap(toList),
      ...(properties.children
        ? [
            {
              value: "child",
              label: "a child instance",
              detail: "that goes on from this one",
              inWords: true,
            },
          ]
        : []),
      ...(properties.description && !has("description")
        ? [
            {
              value: "description",
              label: "description",
              detail: "what it is about",
              inWords: true,
            },
          ]
        : []),
      ...["matrix", "defaults"].flatMap(toList),
    ];
  };

  /** Whether any name will do, besides those that there are */
  const isOpenEnded =
    mode === "matrix" ||
    (mode !== undefined &&
      mode !== "checks" &&
      isObject(resolveSchema(getSchema(LISTS[mode].of), read)?.additionalProperties));
  const taken = mode ? takePart(value, LISTS[mode].of) : undefined;
  return (
    <OptionList
      key={mode}
      label={mode ? LISTS[mode].asks : "What else does it say?"}
      options={listOptions()}
      within={
        mode && mode !== start
          ? { label: NAMES[mode] ?? mode, onLeave: () => setMode(undefined) }
          : undefined
      }
      create={
        isOpenEnded
          ? (typed) => (isObject(taken) && typed in taken ? undefined : `Name it ${typed}`)
          : undefined
      }
      empty={
        mode === "matrix"
          ? "Type a name to fill in with braces"
          : isOpenEnded
            ? "Type its name"
            : mode && "It says all there is to say"
      }
      onChoose={(chosen) => {
        if (!mode && chosen in LISTS) return setMode(chosen);
        onDone();
        if (mode === "matrix") {
          const one = varied.find(({ name }) => name === chosen);
          field.update((now = {}) =>
            one
              ? vary(now, one, ASSERTION_FIELDS)
              : withMatrix(
                  now,
                  { ...(isObject(now.matrix) ? now.matrix : {}), [chosen]: [] },
                  ASSERTION_FIELDS,
                ),
          );
          return openAt([...at, "matrix"], JSON.stringify([chosen]));
        }
        if (mode === "checks") {
          const list = (value.checks as unknown[]) || [];
          const first = starts.find((start) => start.value === chosen)?.first;
          set("checks", [...list, first], NEW_CHECK);
          return openAt([...at, "checks", list.length], NEW_CHECK);
        }
        // Those that are there go by where they are, and one that is typed by its name
        const toPath = () => (chosen[0] === "[" ? (JSON.parse(chosen) as string[]) : [chosen]);
        if (mode) return add(LISTS[mode].of, toPath());
        if (chosen[0] === "[") return add(EXPECTED, toPath());
        if (chosen === "description") return openAt([...at, "description"]);
        if (chosen === "child") {
          const list = (value.children as unknown[]) || [];
          set("children", [...list, { context: {} }]);
          return openAt([...at, "children", list.length, "context"]);
        }
        set(chosen, chosen === "at" ? 50 : getFirstValue(properties[chosen], read));
        openAt([...at, chosen]);
      }}
    />
  );
}

/** Another situation, evaluated where the last one is */
export function AddAssertion({ at, first }: Places["add"]) {
  const list = useField<Value[]>(at);
  const test = useField<Value>([]).value || {};
  const config = useConfig();
  const read = useReader(list.definition.set);
  const items = Array.isArray(list.value) ? list.value : [];
  const { index } = useCatalogIndex(useShown().setKey);
  const { environment, target, at: bucket } = items[items.length - 1] || {};
  const like = Object.entries({ environment, target, at: bucket }).filter(
    ([, value]) => value !== undefined && !String(value).includes("${{"),
  );
  return (
    <AddButton
      first={first}
      className={first ? "" : "-ml-1.5"}
      onClick={() => {
        const next = {
          ...getFirstAssertion(test, { index, config, read }),
          ...Object.fromEntries(like),
        };
        list.set([...items, next]);
        // What it is about is said first, as with any other
        openAt([...at, items.length, "description"]);
      }}
    >
      Add an assertion
    </AddButton>
  );
}

/** Another instance that goes on from the same one */
export function AddChild({ at }: Places["add"]) {
  const list = useField<Value[]>(at);
  const items = Array.isArray(list.value) ? list.value : [];
  return (
    <AddButton
      className="-ml-1.5"
      onClick={() => {
        list.set([...items, { context: {} }]);
        openAt([...at, items.length, "context"]);
      }}
    >
      Add a child instance
    </AddButton>
  );
}
