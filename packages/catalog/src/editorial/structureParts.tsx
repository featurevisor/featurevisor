import * as React from "react";

import { Icon } from "../components/icons";
import { getSchemaAnnotations, getTypeName, variantsOf } from "../components/schemaRules";
import { moveItem, moveKey } from "./arrange";
import type { Follow } from "./carry";
import { followValues, listChoices, withChoices } from "./choiceModel";
import { carryField } from "./fieldNames";
import {
  ADD_CLASS,
  ActionMenu,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  Picker,
  TypedText,
  type Action,
} from "./parts";
import {
  inItems,
  inOthers,
  inProperty,
  renameProperty,
  toItem,
  toItemOf,
  type Reshape,
} from "./reshape";
import { MissingInput, ReadInput, useNamed } from "./readInput";
import { isRead } from "./reads";
import { getRuleSchema, getWords, listRules, VOCABULARIES, type Rule } from "./rules";
import { getChoices, getValueKind, type Read, type Schema } from "./schemas";
import { openAt } from "./state";
import { ValueInput } from "./valueEditor";
import { changeAt, getAt, isObject, omit, type Path } from "./values";
import { getItems, KEEP, TypePicker } from "./variables";

/** Not a rule, but as much something to begin with */
export const PROPERTIES = "properties";

export interface Shared {
  /** The whole schema, whose words for annotations go for every part */
  root: Schema;
  /** The same as its file has it */
  was: Schema | undefined;
  /** A schema of the project, which says more than a type does, as forms go by it */
  ofForms: boolean;
  read: Read;
  setKey?: string;
  /** What was only just added, by where it is, which has the keyboard next */
  next?: string;
  setNext: React.Dispatch<React.SetStateAction<string | undefined>>;
}

export const SharedContext = React.createContext<Shared>(undefined!);

/** A place in the structure, and what may be done with what is there */
export interface PartProps {
  /** Where it is in all of the schema, as its file has it */
  at: Path;
  schema: Schema;
  onChange: OnChange;
}

export type OnChange = (
  schema: Schema,
  /** What becomes of the values there, where they do not stay as they are */
  reshape?: Reshape,
  /** What else follows from it, in all of the schema */
  follow?: Follow,
) => void;

/** What is said at a place, such as the title of a property, by which the keyboard goes on to it */
export const idOf = (at: Path, key: string) => [...at, `:${key}`].join("/");

/** A name that is waited for is what a press on its button asks for, rather than the end of it */
export function stayNaming(event: React.MouseEvent) {
  const active = document.activeElement;
  if (active?.getAttribute("aria-label") === NAMING && !(active as HTMLTextAreaElement).value) {
    event.preventDefault();
  }
}

export const NAMING = "Name of the property";

/** Where the name of another property is typed */
export const adding = (at: Path, after = "") => idOf(at, `+${after}`);

/** What a list is told as one with, such as `object[]`, unless it is a list of lists */
export function getFolded(schema: Schema) {
  const items = getItems(schema);
  return items && !getItems(items) ? items : undefined;
}

export const getForms = (schema: Schema) =>
  Array.isArray(schema.oneOf) && !getChoices(schema) ? (schema.oneOf as Schema[]) : undefined;

/** Every schema there is within one */
export function listParts(schema: Schema): Schema[] {
  const properties = isObject(schema.properties) ? Object.values(schema.properties) : [];
  return [schema.items, schema.additionalProperties, ...properties, ...(getForms(schema) || [])]
    .filter((part) => isObject(part) || part === true)
    .flatMap((part) =>
      part === true ? [ANYTHING] : [part as Schema, ...listParts(part as Schema)],
    );
}

export const ANYTHING: Schema = { type: "any" };

export const describeType = (schema: Schema) =>
  schema.type === ANYTHING.type
    ? "anything"
    : String(schema.schema ?? getTypeName(schema) ?? "any");

/** One of the things a value has in it, and what can be done with it */
export interface Inner extends PartProps {
  name: string;
  /** By a name that can be another, rather than by what it is */
  isNamed?: boolean;
  taken?: string[];
  onRename?: (name: string) => void;
  isRequired?: boolean;
  onRequire?: (isRequired: boolean) => void;
  /** The others that ask for it once they are there */
  requiredWith?: string[];
  onRequireWith?: (others: string[]) => void;
  onMove?: (from: number, to: number) => void;
  onRemove?: () => void;
  /** Takes anything as well, as what goes by any other name may */
  withAnything?: boolean;
}

const getOrder = (schema: Schema): string[] | undefined => {
  const order = getSchemaAnnotations(schema)?.order;
  return Array.isArray(order) ? order.map(String) : undefined;
};

const getOwn = (schema: Schema) =>
  (isObject(schema.properties) ? schema.properties : {}) as Record<string, Schema>;

/** The names of its properties as forms have them: in the order it asks for, then as written */
function listNames(schema: Schema): string[] {
  const names = Object.keys(getOwn(schema));
  const order = (getOrder(schema) ?? []).filter((name) => names.includes(name));
  return [...new Set([...order, ...names])];
}

/** An order with some of the names in it another way around, and what else it names left alone */
function reorder(order: string[], names: string[]): string[] {
  const left = [...names];
  const next = order.map((name) => (names.includes(name) ? left.shift()! : name));
  return [...next, ...left];
}

const withOrder = (schema: Schema, change: (order: string[]) => string[]): Schema => {
  const order = getOrder(schema);
  const annotations = schema.annotations as Schema;
  return order ? { ...schema, annotations: { ...annotations, order: change(order) } } : schema;
};

/** What a list is of */
export const getItemsPart = ({ at, schema, onChange }: PartProps, items: Schema): PartProps => ({
  at: [...at, "items"],
  schema: items,
  onChange: (changed, reshape, follow) =>
    onChange({ ...schema, items: changed }, reshape && inItems(reshape), follow),
});

/** One more in a list, after one that is in it or else at its end */
function insertAfter(all: string[], after: string | undefined, name: string) {
  const at = after === undefined ? -1 : all.indexOf(after);
  return at === -1 ? [...all, name] : [...all.slice(0, at + 1), name, ...all.slice(at + 1)];
}

/** What is inside a value: its properties, any others it takes, and its forms */
export function getInside({ at, schema, onChange }: PartProps) {
  const properties = getOwn(schema);
  const names = listNames(schema);
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const forms = getForms(schema);
  const others = schema.additionalProperties;
  const put = (change: Schema, reshape?: Reshape, follow?: Follow) =>
    onChange(
      Object.fromEntries(
        Object.entries({ ...schema, ...change }).filter(([, value]) => value !== undefined),
      ),
      reshape,
      follow,
    );
  const withRequired = (list: string[]) => ({ required: list.length > 0 ? list : undefined });
  const asked = (isObject(schema.dependentRequired) ? schema.dependentRequired : {}) as Record<
    string,
    string[]
  >;

  const named = names.map(
    (name): Inner => ({
      at: [...at, "properties", name],
      name,
      isNamed: true,
      schema: properties[name],
      onChange: (changed, reshape, follow) =>
        put(
          { properties: { ...properties, [name]: changed } },
          reshape && inProperty(name, reshape),
          follow,
        ),
      taken: names,
      onRename: (to) => {
        const rename = (each: string) => (each === name ? to : each);
        put(
          {
            properties: Object.fromEntries(
              Object.entries(properties).map(([each, property]) => [rename(each), property]),
            ),
            ...withRequired(required.map(rename)),
          },
          renameProperty(name, to),
          (root, base = []) => carryField(root, [...base, ...at], name, to),
        );
      },
      isRequired: required.includes(name),
      onRequire: (isRequired) =>
        put(
          withRequired(isRequired ? [...required, name] : required.filter((each) => each !== name)),
          KEEP,
        ),
      requiredWith: Object.keys(asked).filter((each) => asked[each]?.includes?.(name)),
      onRequireWith: (others) => {
        const all = [...new Set([...Object.keys(asked), ...others])].map((each) => {
          const rest = (asked[each] ?? []).filter((field) => field !== name);
          return [
            each,
            others.includes(each)
              ? asked[each]?.includes(name)
                ? asked[each]
                : [...rest, name]
              : rest,
          ] as const;
        });
        const left = Object.fromEntries(all.filter(([, list]) => list.length > 0));
        put({ dependentRequired: Object.keys(left).length > 0 ? left : undefined }, KEEP);
      },
      onMove:
        names.length > 1
          ? (from, to) => {
              const moved = moveItem(names, from, to);
              if (getOrder(schema))
                return onChange(withOrder(schema, () => reorder(getOrder(schema)!, moved)));
              put({ properties: moveKey(properties, from, to) }, undefined, (root) =>
                // Of a form, what it is a form of may have an order for the fields of all of them
                at[at.length - 2] === "oneOf"
                  ? (changeAt(root, at.slice(0, -2), (holder) =>
                      withOrder(holder as Schema, (order) =>
                        order.some((name) => names.includes(name)) ? reorder(order, moved) : order,
                      ),
                    ) as Schema)
                  : root,
              );
            }
          : undefined,
      onRemove: () =>
        put(
          {
            properties: omit(properties, name),
            ...withRequired(required.filter((each) => each !== name)),
          },
          renameProperty(name, undefined),
          (root, base = []) => carryField(root, [...base, ...at], name, undefined),
        ),
    }),
  );

  const other: Inner | undefined =
    others !== undefined && others !== false
      ? {
          at: [...at, "additionalProperties"],
          name: names.length > 0 ? "any other name" : "any name",
          schema: others === true ? ANYTHING : (others as Schema),
          withAnything: true,
          onChange: (changed, reshape, follow) =>
            put(
              { additionalProperties: changed.type === ANYTHING.type ? true : changed },
              reshape && inOthers(names, reshape),
              follow,
            ),
          onRemove: () => put({ additionalProperties: undefined }),
        }
      : undefined;

  const variants = variantsOf(schema);
  const formed = (forms ?? []).map(
    (form, index): Inner => ({
      at: [...at, "oneOf", index],
      name: variants
        ? `when ${variants.key} is ${String(variants.branches[index][0])}`
        : `form ${index + 1}`,
      schema: form,
      // Which values are of this form is not known, so they are left as they are
      onChange: (changed, _, follow) =>
        put({ oneOf: changeAt(forms, [index], () => changed) }, undefined, follow),
      onRemove: () => {
        const left = forms!.filter((_, position) => position !== index);
        // One that is left is what it always is
        if (left.length > 1 || schema.type) put({ oneOf: left });
        else onChange({ ...omit(schema, "oneOf"), ...left[0] });
      },
    }),
  );

  return {
    names,
    named,
    other,
    forms: formed,
    /** Another property, after one of them or at the end, as in their order where that has all */
    add: (name: string, after?: string) => {
      const isComplete = names.every((each) => getOrder(schema)?.includes(each));
      const own = Object.keys(properties);
      const order = (all: string[]) => insertAfter(all, after, name);
      put({
        properties: Object.fromEntries(
          order(own).map((each) => [each, properties[each] ?? { type: "string" }]),
        ),
        ...(isComplete ? { annotations: withOrder(schema, order).annotations } : {}),
      });
    },
  };
}

/** A list says what it is a list of, and is one for as long as it has its brackets */
export function TypeCell(
  props: PartProps & {
    label: string;
    was?: Schema;
    withAnything?: boolean;
    initiallyOpen?: boolean;
    onChosen?: (type: string) => void;
  },
) {
  const { schema, onChange } = props;
  const { read, setKey, was: root } = React.useContext(SharedContext);
  const was = props.was ?? (getAt(root, props.at) as Schema | undefined);
  const items = getItems(schema);
  if (items) {
    return (
      <>
        <TypeCell
          {...props}
          schema={items}
          was={was && (getItems(was) ?? was)}
          onChange={(changed, reshape) =>
            onChange({ ...schema, items: changed }, reshape && inItems(reshape))
          }
          withAnything={false}
        />
        <button
          type="button"
          aria-label={`${props.label} is no list`}
          data-tip="No list, but one of them"
          onClick={() => onChange(toItem(schema), toItemOf(items, read))}
          className={`${INLINE_BUTTON_CLASS} !mx-0 !px-0 font-mono text-muted`}
        >
          []
        </button>
      </>
    );
  }
  return (
    <TypePicker
      schema={schema}
      was={was}
      onChange={onChange}
      read={read}
      setKey={setKey}
      withAnything={props.withAnything}
      initiallyOpen={props.initiallyOpen}
      onChosen={props.onChosen}
      className={`${INLINE_BUTTON_CLASS} font-mono ${typeof schema.schema === "string" ? "text-primary" : "text-muted"}`}
    >
      {describeType(schema)}
    </TypePicker>
  );
}

export type OnAdd = (key: string, initial: unknown) => void;

/** What a schema does not say of its values yet */
export function getRuleActions(
  schema: Schema,
  root: Schema,
  ofForms: boolean,
  onAdd: OnAdd,
): Action[] {
  return [
    ...listRules(schema).could.filter((rule) => ofForms || !rule.ofForms),
    ...(ofForms && schema === root
      ? VOCABULARIES.filter(({ key }) => schema[key] === undefined)
      : []),
  ].map(({ key, label, initial }) => ({ label, word: key, run: () => onAdd(key, initial) }));
}

/** The same for a part, where a list and what is in it are on one line */
export function getPartActions(
  schema: Schema,
  root: Schema,
  ofForms: boolean,
  onAdd: (key: string, initial: unknown, inItems?: boolean) => void,
): Action[] {
  const items = getFolded(schema);
  return [
    ...(items
      ? getRuleActions(items, root, ofForms, (key, initial) => onAdd(key, initial, true)).map(
          (action) => ({ ...action, label: `Each item: ${lower(action.label)}` }),
        )
      : []),
    ...getRuleActions(schema, root, ofForms, onAdd),
  ];
}

export const lower = (text: string) => text[0].toLowerCase() + text.slice(1);

export const describeAdding = (schema: Schema, ofForms: boolean) =>
  ofForms
    ? "Add a rule or a text"
    : schema.type === "array"
      ? "Limit how many"
      : "Limit its values";

/** The same for an attribute, among the details its page offers */
export function getLimitActions(schema: Schema, onAdd: OnAdd): Action | false {
  if (getValueKind(schema) === "object") {
    return { label: "Properties", run: () => openAt(["structure"], PROPERTIES) };
  }
  const actions = getRuleActions(schema, schema, false, onAdd);
  return actions.length > 0 && { label: describeAdding(schema, false), actions };
}

/** For saying what a schema does not say of its values yet */
export function RuleMenu(props: { schema: Schema; root: Schema; ofForms: boolean; onAdd: OnAdd }) {
  const { schema, root, ofForms, onAdd } = props;
  const actions = getRuleActions(schema, root, ofForms, onAdd);
  if (actions.length === 0) return null;
  return (
    <ActionMenu label="Say more of its values" className={ADD_CLASS} actions={actions}>
      <Icon name="plus" className="h-3.5 w-3.5" />
      {describeAdding(schema, ofForms)}
    </ActionMenu>
  );
}

/** What none of the forms takes yet, as two that take the same value rule each other out */
export function getOtherType(schema: Schema, forms: Schema[]) {
  const taken = forms.map(({ type }) => type);
  const types = ["string", "integer", "boolean", "object"];
  return schema.type ?? types.find((type) => !taken.includes(type)) ?? "object";
}

/** These are schemas themselves, and have lines of their own */
const isPart = (key: string, schema: Schema) =>
  key === "additionalProperties" || (key === "oneOf" && getForms(schema) !== undefined);

/** Whether a rule has parts of its own, rather than being told in a few words */
const isLong = (key: string, value: unknown) =>
  key === "oneOf" || (isObject(value) && !isRead(key, value));

/** What is said of a value, and where it is a list on the same line, of what is in it */
export function listOwnRules({ at, schema, onChange }: PartProps, areLong: boolean) {
  const items = at.length === 0 ? undefined : getFolded(schema);
  const subjects = [
    { at, schema, onChange, isOfItems: false },
    ...(items
      ? [
          {
            at: [...at, "items"],
            schema: items,
            onChange: (changed: Schema) => onChange({ ...schema, items: changed }),
            isOfItems: true,
          },
        ]
      : []),
  ];
  return subjects.flatMap((subject) =>
    listRules(subject.schema)
      .has.filter(
        ({ key }) => !isPart(key, subject.schema) && isLong(key, subject.schema[key]) === areLong,
      )
      .map((rule) => ({
        ...subject,
        rule,
        set: (value: unknown) => subject.onChange(withRule(subject.schema, rule.key, value)),
      })),
  );
}

/** A schema that says something else of its values, or nothing more */
export function withRule(schema: Schema, key: string, value: unknown): Schema {
  if (value === undefined) return omit(schema, key);
  // What its choices are called goes with them
  const isOther = key === "enum" && Array.isArray(value) && Array.isArray(schema.enum);
  return isOther
    ? withChoices(schema, followValues(listChoices(schema)!, value))
    : { ...schema, [key]: value };
}

const isNothing = (value: unknown) => value === "" || (Array.isArray(value) && value.length === 0);

/** As far from the next one as the dot between them takes when they are read, with that same dot */
const APART_CLASS =
  "[&:not(:last-child)]:mr-4 [&:not(:last-child)]:after:absolute [&:not(:last-child)]:after:left-full [&:not(:last-child)]:after:w-4 [&:not(:last-child)]:after:text-center [&:not(:last-child)]:after:text-faint [&:not(:last-child)]:after:content-['·']";

/** Its limits, in the words that its page has for them */
export function Rules(props: PartProps & { isAlone?: boolean; without?: string }) {
  // As its page has them, where choices come last
  const rules = listOwnRules(props, false)
    .filter(({ rule }) => rule.key !== props.without)
    .sort((a, b) => Number(a.rule.key === "enum") - Number(b.rule.key === "enum"));
  const { root, read, next } = React.useContext(SharedContext);
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const latest = React.useRef(rules);
  React.useEffect(() => {
    latest.current = rules;
  });
  // One that was added and left without a word says nothing, and is none
  const leave = () =>
    setTimeout(() => {
      const active = document.activeElement;
      const layer = active?.closest("[role=dialog]");
      const hasLeft = !ref.current?.contains(active) && !(layer && !layer.contains(ref.current));
      const empty = latest.current.find(({ schema, rule }) => isNothing(schema[rule.key]));
      if (hasLeft) empty?.set(undefined);
    });
  if (rules.length === 0) return null;
  return (
    <span
      ref={ref}
      onBlur={leave}
      className={`flex min-w-0 flex-wrap items-baseline gap-y-0.5 text-ui leading-5 text-muted ${props.isAlone ? "" : "mr-4"}`}
    >
      {rules.map(({ at, schema, rule, set, isOfItems }) => {
        const [before, after] = getWords(rule, schema);
        const value = schema[rule.key];
        return (
          <span
            key={idOf(at, rule.key)}
            data-cell=""
            className={`relative inline-flex min-w-0 max-w-full items-baseline gap-x-1 ${
              isRead(rule.key, value) ? "flex-wrap" : ""
            } ${
              // The first of a range, which goes on with the other
              before || rule.key === "enum" || rule.options ? APART_CLASS : "mr-1"
            }`}
          >
            {before && `${isOfItems ? "each " : ""}${before}`}
            {/* That it is so goes without saying, where that is all it can be */}
            {(value !== true || rule.key === "const") && (
              <RuleInput {...{ at, schema, rule, set }} value={value} />
            )}
            {after && (value === 1 ? after.replace(/s$/, "") : after)}
            {isRead(rule.key, value) && (
              <MissingInput
                value={value}
                onChange={set}
                schema={getRuleSchema(rule.key, schema, root, read)}
                initial={rule.initial}
                read={read}
                isNew={next === toMissingId(at, rule.key)}
              />
            )}
            <button
              type="button"
              aria-label={`Remove “${lower(rule.label)}”`}
              data-tip="Remove"
              onClick={() => set(undefined)}
              className="with-cell in-hand absolute left-full top-0.5 z-10 inline-flex h-5 w-4 cursor-pointer items-center justify-center rounded bg-elevated text-faint outline-none hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Icon name="close" className="h-3 w-3" />
            </button>
          </span>
        );
      })}
    </span>
  );
}

/** A limit that is about to be read from elsewhere, for `next` */
const describing = (at: Path) => idOf(at, "description");
/** Whether something is being said of any of them, which takes the column for it */
export const isDescribing = (next: string | undefined) => Boolean(next?.endsWith(":description"));

/** What one is about, for as long as it is asked for or says anything */
export function Description(props: PartProps & { name: string; className?: string }) {
  const { at, name, schema, onChange } = props;
  const { next, setNext } = React.useContext(SharedContext);
  const id = describing(at);
  return (
    <span
      className={INLINE_FIELD_CLASS}
      // While it is changed it stays, also with nothing in it for a moment
      onFocus={() => setNext(id)}
      onBlur={() => setNext((now) => (now === id ? undefined : now))}
      onKeyDownCapture={(event) => {
        // With nothing said there is nothing to take back but the asking
        if (event.key !== "Escape" || schema.description !== undefined) return;
        event.stopPropagation();
        setNext(undefined);
        const row = event.currentTarget.closest("[data-part]");
        row?.querySelector<HTMLElement>('[aria-label^="More for"]')?.focus();
      }}
    >
      <TypedText
        multiline
        label={`Description of ${name}`}
        value={String(schema.description ?? "")}
        placeholder="description"
        autoFocus={next === id}
        onChange={(text) =>
          onChange(text ? { ...schema, description: text } : omit(schema, "description"))
        }
        className={props.className}
      />
    </span>
  );
}

/** Whether there is a place for that, and what asks for it otherwise */
export function useDescription({ at, schema }: PartProps) {
  const { next, setNext } = React.useContext(SharedContext);
  const isThere = schema.description !== undefined || next === describing(at);
  return [
    isThere,
    !isThere && { label: "Add a description", run: () => setNext(describing(at)) },
  ] as const;
}

export const toReadId = (at: Path, key: string) => idOf(at, `${key}/read`);
/** The value that goes while there is nothing there to read */
export const toMissingId = (at: Path, key: string) => idOf(at, `${key}/missing`);

const NUMBER_CLASS = "contents [&_*]:!font-sans [&_*]:!text-ui";

export function RuleInput(props: {
  at: Path;
  schema: Schema;
  rule: Rule;
  value: unknown;
  set: (value: unknown) => void;
  adder?: HTMLElement | null;
}) {
  const { at, schema, rule, value } = props;
  const { root, read, setKey, next, setNext } = React.useContext(SharedContext);
  const named = useNamed(rule.key, value);
  const isNew = next === idOf(at, rule.key);
  if (rule.options) {
    return (
      <Picker
        label={rule.label}
        options={rule.options}
        chosen={[String(value)]}
        onChoose={props.set}
        initiallyOpen={isNew}
        className={INLINE_BUTTON_CLASS}
      >
        {rule.options.find((option) => option.value === value)?.label ?? String(value)}
      </Picker>
    );
  }
  const isAsked = named.typed !== undefined || next === toReadId(at, rule.key);
  if (isAsked || isRead(rule.key, value)) {
    return (
      <ReadInput
        label={rule.label}
        rule={rule.key}
        at={at}
        root={root}
        value={value}
        onChange={props.set}
        onClosed={() => {
          if (!isAsked) return;
          named.leave();
          setNext((now) => (now === toReadId(at, rule.key) ? undefined : now));
        }}
        read={read}
        setKey={setKey}
        initial={rule.initial}
        initiallyOpen={isAsked}
        typed={named.typed}
      />
    );
  }
  const taken = getRuleSchema(rule.key, schema, root, read);
  return (
    // A number is a word of its sentence
    <span
      className={typeof value === "number" ? NUMBER_CLASS : "contents"}
      onKeyDownCapture={named.onKeyDownCapture}
    >
      <ValueInput
        isPart
        adder={props.adder}
        label={rule.label}
        schema={taken}
        value={value}
        onChange={props.set}
        read={read}
        autoFocus={isNew || named.hasLeft ? "all" : undefined}
        takes={named.takes}
      />
    </span>
  );
}
