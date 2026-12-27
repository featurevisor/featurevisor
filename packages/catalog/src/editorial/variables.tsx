import * as React from "react";

import { CompactValue, fitsCell } from "../components/compactValue";
import { Icon } from "../components/icons";
import { TypeBadge } from "../components/schemaRules";
import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { EditIcon } from "./icons";
import { ChangeMark } from "./marks";
import {
  ADD_CLASS,
  EditArea,
  Floating,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  Picker,
  Problems,
  useFloating,
  WITH_ROW_CLASS,
  type Option,
} from "./parts";
import { getRoot } from "./references";
import {
  getChoices,
  getFirstValue,
  getPropertySchema,
  getValueKind,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { getMutatedRuleSchema, listInputs, listRulePaths } from "./rules";
import {
  openAt,
  useConfig,
  useField,
  useOpened,
  useReached,
  useRead,
  useReader,
  useShown,
  type Field,
} from "./state";
import { NameInput, Rest, getOffset } from "./texts";
import { changeAt, isObject, omit } from "./values";
import { RemoveButton, ValueInput } from "./valueInputs";

/** Where a mutation goes in a value: `a.b[0].c:append` changes the `c` of an item in `b` of `a` */
function getMutatedSchema(schema: Schema | undefined, key: string, read: Read): Schema | undefined {
  const [path, operation] = key.split(":");
  const parts = path.split(/\.|(?=\[)/).filter(Boolean);
  let current = resolveSchema(schema, read);
  for (const part of parts) {
    current = part.startsWith("[")
      ? resolveSchema(current?.items as Schema | undefined, read)
      : getPropertySchema(current, [part], read);
  }
  // One item, or one more property, is what these take
  return operation && operation !== "remove" && current?.items
    ? resolveSchema(current.items as Schema, read)
    : current;
}

/** The schema of whatever stands at a place, going by what it is a value of */
export function useSchemaAt(at: Path): { schema: Schema | undefined; read: Read } {
  const config = useConfig();
  const page = useRead();
  const read = useReader(useField(at).definition.set);
  const schemas = () => (page(["variablesSchema"]) || {}) as Record<string, Schema>;
  const last = String(at[at.length - 1]);
  const mutate = at.lastIndexOf("mutate");
  const override = at.indexOf("variableOverrides");
  const own = override === -1 ? undefined : schemas()[getRoot(String(at[override + 1]))];

  let schema: Schema | undefined;
  const issues = at.indexOf("issues");
  if (issues !== -1 && last === "path") {
    // An issue is reported on a field of the object it is about
    const own = page(at.slice(0, issues)) as Schema | undefined;
    return { schema: { type: "string", enum: listInputs(own, read) }, read };
  }
  if (at[0] === "expose") {
    const tags = (page(["tags"]) as string[] | undefined) || [];
    return { schema: { type: "array", items: { type: "string" }, suggestions: tags }, read };
  }
  if (issues !== -1 && last === "params") {
    return { schema: { type: "object", additionalProperties: {} }, read };
  }
  if (at[0] === "metadata") schema = getMetadataSchema(config?.metadataSchema, last);
  else if (at[0] === "variablesSchema") schema = schemas()[String(at[1])];
  else if (override !== -1) schema = own;
  else if (at.includes("variables")) {
    const root = getRoot(last);
    schema = getMutatedSchema(schemas()[root], last.slice(root.length), read);
  } else schema = page([]) as Schema | undefined;
  if (mutate !== -1) schema = getMutatedSchema(schema, last, read);
  return { schema, read };
}

function getMetadataSchema(schema: unknown, key: string) {
  if (!isObject(schema)) return undefined;
  const properties = isObject(schema.properties) ? schema.properties : schema;
  return isObject(properties[key]) ? (properties[key] as Schema) : undefined;
}

/** What may be left out again, where the rest of its line has a default to go by without it */
const isOptional = (at: Path) =>
  at[0] === "metadata" ||
  at[at.length - 1] === "disabledValue" ||
  at[at.length - 2] === "variables" ||
  (at.includes("issues") && ["path", "params"].includes(String(at[at.length - 1])));

/** A value, changed by what it is: a press for a switch, a list for a choice, or typed */
export function ValueControl(props: Places["value"] & { children?: React.ReactNode }) {
  const { at, label, cell } = props;
  const field = useField(at);
  const { schema, read } = useSchemaAt(at);
  // One that was only just set has something in it to type over
  const [open, setOpen] = React.useState<boolean | number | "all">(false);
  useOpened(at, () => setOpen("all"));
  const change = (value: unknown) => field.set(value, "value");
  const resolved = resolveSchema(schema, read);
  const kind = getValueKind(resolved);
  const isLarge =
    kind === "object" ||
    kind === "array" ||
    kind === "json" ||
    (field.value !== null && typeof field.value === "object");
  const was = field.original === undefined ? undefined : JSON.stringify(field.original);
  const canRemove = isOptional(at) && field.value !== undefined;
  // All there is to say of what is taken away is where it is, which its name does
  if (/:remove$/.test(String(at[at.length - 1]))) return props.children;
  const remove = canRemove && (
    <RemoveButton
      label={cell ? "Back to the default" : `Remove ${label}`}
      onClick={() => field.set(undefined)}
    />
  );
  // In the corner of a box rather than beside it, which stays as wide as the others
  const removeInside = canRemove && <span className="absolute right-1.5 top-1.5">{remove}</span>;
  const input = (
    <ValueInput
      label={label}
      schema={schema}
      value={field.value}
      onChange={change}
      read={read}
      block={!cell}
      autoFocus={open}
    />
  );

  if (cell) {
    return (
      <span className="group/row relative flex min-w-0 items-start gap-0.5">
        <ChangeMark field={field} was={was} />
        {field.value === undefined && getChoices(resolved) ? (
          <ValueInput
            label={label}
            schema={schema}
            value={undefined}
            onChange={change}
            read={read}
            empty={props.children}
          />
        ) : field.value === undefined ? (
          <button
            type="button"
            aria-label={`Set ${label}`}
            onClick={() => {
              field.set(resolved?.defaultValue ?? getFirstValue(schema, read));
              setOpen("all");
            }}
            className={INLINE_BUTTON_CLASS}
          >
            {props.children}
          </button>
        ) : isLarge || !fitsCell(field.value) ? (
          <LargeCell label={label} value={field.value} initiallyOpen={Boolean(open)}>
            <ValueInput
              label={label}
              schema={schema}
              value={field.value}
              onChange={change}
              read={read}
              block
            />
          </LargeCell>
        ) : (
          input
        )}
        {/* Taller than a line, which its row is not to be for it */}
        {remove && <span className="-my-0.5 flex">{remove}</span>}
      </span>
    );
  }

  // Text reads as it does without an editor until it is pressed, links and all. The rest is as
  // good as a control as it is as text.
  const isText = !isLarge && (kind === undefined || kind === "string" || kind === "semver");
  if (isText && !getChoices(resolved) && typeof field.value === "string" && open === false) {
    return (
      <div className="group/row relative w-full min-w-0">
        <div className="min-w-0">
          <Rest
            field={field}
            label={`Edit ${label}`}
            block
            onOpen={(event) => setOpen(getOffset(event, field.value) ?? true)}
          >
            {field.value === "" ? (
              <span className="text-xs leading-5 text-faint">empty</span>
            ) : (
              props.children
            )}
          </Rest>
        </div>
        {/* On the text's own line, which is less tall than it is */}
        {remove && <span className="absolute -top-0.5 right-0 flex">{remove}</span>}
      </div>
    );
  }
  if (!isLarge) {
    return (
      <div
        className="group/row relative w-full"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}
      >
        <ChangeMark field={field} was={was} />
        <div className="flex min-w-0 items-start gap-1">
          <div className="min-w-0 flex-1">
            <div className="inline-flex w-full min-w-0">{input}</div>
          </div>
          {remove && <span className="-my-0.5 flex">{remove}</span>}
        </div>
        <Problems field={field} />
      </div>
    );
  }
  return (
    <div className="group/row relative w-full min-w-0">
      <EditArea
        label={`Edit ${label}`}
        field={field}
        open={Boolean(open)}
        autoFocus={open === "all"}
        setOpen={setOpen}
        className="min-w-0"
        editor={() =>
          kind === "json" || (kind === "object" && !isObject(resolved?.properties)) ? (
            input
          ) : (
            <div className="well px-4 py-3 text-xs">{input}</div>
          )
        }
      >
        {field.value === undefined ? <span className="text-faint">none</span> : props.children}
      </EditArea>
      {removeInside}
    </div>
  );
}

/** A value too large for its cell, as short as there is room for, and in full in a layer over it */
function LargeCell(props: {
  label: string;
  value: unknown;
  initiallyOpen: boolean;
  children: React.ReactNode;
}) {
  const floating = useFloating(props.initiallyOpen);
  return (
    <>
      <button {...floating.button} aria-label={props.label} className={INLINE_BUTTON_CLASS}>
        {/* On lines as high as those around it, which it would not have as an item of its own */}
        <span className="min-w-0">
          <CompactValue value={props.value} />
        </span>
      </button>
      <Floating
        {...floating.layer}
        label={props.label}
        className="w-[28rem] max-w-[calc(100vw-1rem)]"
      >
        <p className="caption border-b border-border px-4 py-2 font-mono">{props.label}</p>
        <div className="overflow-y-auto p-4">{props.children}</div>
      </Floating>
    </>
  );
}

const TYPES: Option[] = [
  { value: "string", detail: "text, or one of some words" },
  { value: "boolean", detail: "true or false" },
  { value: "integer", detail: "a whole number" },
  { value: "number", detail: "with decimals" },
  { value: "object", detail: "named properties" },
  { value: "array", detail: "a list" },
  { value: "json", detail: "anything, kept as text" },
];

const SEVERAL: Option = {
  value: "oneOf",
  label: "one of several",
  detail: "each another kind of value",
};
const ANYTHING: Option = { value: "any", label: "anything", detail: "whatever it is" };

/** Instead of a type, for a variable that takes its value from others */
const COMPOSED: Option[] = [
  { value: "composed", detail: "made of other variables and features" },
  { value: "alias", detail: "what another variable comes to" },
];

/** What is said of a value that is a variable's own, and not of one it takes from others */
const OF_ITS_OWN = ["defaultValue", "useDefaultWhenDisabled"];

/** What only says something of the type that is left */
const OF_A_TYPE = [
  "compose",
  "type",
  "schema",
  "enum",
  "const",
  "oneOf",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "additionalProperties",
];

/** The same schema for another type, with a default that is one of its values */
export function withType(schema: Schema, chosen: string, read: Read): Schema {
  if (chosen === "composed" || chosen === "alias") {
    const compose = chosen === "alias" ? "" : {};
    return { compose, ...omit(schema, ...OF_A_TYPE, ...OF_ITS_OWN) };
  }
  const isReference = chosen.startsWith("schema:");
  const next: Schema = {
    ...(isReference
      ? { schema: chosen.slice("schema:".length) }
      : chosen === "oneOf"
        ? { oneOf: [{ type: schema.type ?? "string" }, { type: "integer" }] }
        : { type: chosen }),
    ...omit(schema, ...OF_A_TYPE),
  };
  if (chosen === "array") next.items = { type: "string" };
  if (chosen === "object") next.properties = {};
  for (const key of ["defaultValue", "disabledValue"]) {
    const isMissing = key === "defaultValue" && schema.compose !== undefined;
    if (key in schema || isMissing) next[key] = getFirstValue(next, read);
  }
  return next;
}

/** What a type goes by in the list of them */
export function getTypeName({ schema, type, compose, oneOf }: Schema) {
  if (compose !== undefined) return typeof compose === "string" ? "alias" : "composed";
  return String(schema ?? type ?? (oneOf ? "oneOf" : ""));
}

/** The type of something, or a schema of the project that says what it is */
export function TypePicker(props: {
  schema: Schema;
  onChange: (schema: Schema) => void;
  read: Read;
  setKey?: string;
  /** Attributes come from the application, which has no text to decode as JSON */
  withJson?: boolean;
  withSchemas?: boolean;
  withComposed?: boolean;
  withAnything?: boolean;
  initiallyOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const { schema, withJson, withSchemas = true } = props;
  const { index } = useCatalogIndex(props.setKey);
  const options = [
    ...(props.withAnything ? [ANYTHING] : []),
    ...TYPES.filter(({ value }) => withJson || value !== "json"),
    SEVERAL,
    ...(props.withComposed ? COMPOSED : []),
    ...(withSchemas ? index?.entities.schema || [] : []).map(
      ({ key, description }): Option => ({
        value: `schema:${key}`,
        label: key,
        detail: description ?? "schema",
        kind: "schema",
      }),
    ),
  ];
  const chosen =
    typeof schema.schema === "string" ? `schema:${schema.schema}` : getTypeName(schema);
  return (
    <Picker
      label="What kind of value is it?"
      options={options}
      chosen={[chosen]}
      initiallyOpen={props.initiallyOpen}
      onChoose={(next) => {
        if (next !== chosen) props.onChange(withType(schema, next, props.read));
      }}
      className={props.className || INLINE_BUTTON_CLASS}
    >
      {props.children}
    </Picker>
  );
}

export function TypeControl({ at, children }: Places["type"] & React.PropsWithChildren) {
  const { detail, setKey } = useShown();
  const field = useField<Schema>(at);
  const read = useReader(field.definition.set);
  const [opened, setOpened] = React.useState(0);
  useOpened([...at, "type"], () => setOpened((now) => now + 1));
  const schema = field.value || {};
  const isReference = typeof schema.schema === "string";
  const picker = (
    <TypePicker
      key={opened}
      initiallyOpen={opened > 0}
      schema={schema}
      onChange={(next) => {
        field.set(next);
        // Neither of these says anything until its properties do, or where it comes from
        if (next.type === "object" || next.oneOf) {
          openAt([...at, "structure"], next.type === "object" ? "properties" : undefined);
        }
        if (next.compose !== undefined) openAt(["compose"]);
      }}
      read={read}
      setKey={setKey}
      withJson={detail.type === "feature" || detail.type === "variable"}
      withSchemas={detail.type !== "attribute"}
      withComposed={detail.type === "variable"}
      className={isReference ? `${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}` : undefined}
    >
      {isReference ? (
        <EditIcon name="pencil" className="h-3.5 w-3.5" />
      ) : (
        children || <TypeBadge>type</TypeBadge>
      )}
    </TypePicker>
  );
  // A schema's name leads to it, so what changes it stands beside it
  return isReference ? (
    <span className="group/row inline-flex min-w-0 items-center gap-0.5">
      {children}
      {picker}
    </span>
  ) : (
    picker
  );
}

type Change = [key: string, value: unknown];

/** As one object, or as a list of them where an order has to be kept that keys alone would lose */
function readChanges(value: unknown): Change[] {
  return (Array.isArray(value) ? value : [value]).flatMap((each) =>
    isObject(each) ? Object.entries(each) : [],
  );
}

function writeChanges(changes: Change[], before: unknown): unknown {
  const isRepeated = new Set(changes.map(([key]) => key)).size !== changes.length;
  return Array.isArray(before) || isRepeated
    ? changes.map(([key, value]) => ({ [key]: value }))
    : Object.fromEntries(changes);
}

/** The changes an override makes to a value, one after another: where, and what is there then */
export function MutationControl({ at, children }: Places["mutation"] & React.PropsWithChildren) {
  const field = useField(at);
  const [open, setOpen] = React.useState(false);
  const changes = readChanges(field.value);
  const isEmpty = changes.length === 0;
  return (
    <EditArea
      label="Edit these changes"
      field={field}
      open={open || isEmpty}
      setOpen={setOpen}
      editor={() => (
        <ChangesEditor
          at={at}
          changes={changes}
          field={{
            ...field,
            // Open for having nothing in it so far, it stays that way with the first of them
            set: (value, step) => {
              setOpen(true);
              field.set(value, step);
            },
          }}
        />
      )}
    >
      {children}
    </EditArea>
  );
}

/** What a list of changes can lead to: parts of a value, or the rules of a schema */
function useChangeable(at: Path) {
  const { detail } = useShown();
  const page = useRead();
  const value = useSchemaAt(at.slice(0, -1).concat("value"));
  const { read } = value;
  if (detail.type === "schema") {
    const own = at.slice(0, Math.max(0, at.indexOf("mutations")));
    const schema = page(own) as Schema | undefined;
    const root = (page([]) || {}) as Schema;
    return {
      read,
      options: listRulePaths(schema, read),
      getSchema: (path: string) => getMutatedRuleSchema(schema, path, root, read),
    };
  }
  return {
    read,
    options: listPaths(value.schema, read),
    getSchema: (path: string) => getMutatedSchema(value.schema, path, read),
  };
}

function ChangesEditor(props: { at: Path; field: Field; changes: Change[] }) {
  const { at, field, changes } = props;
  const { options, getSchema, read } = useChangeable(at);
  const ref = useReached<HTMLDivElement>(at, () => ":scope > button");
  const [naming, setNaming] = React.useState<number>();
  const [added, setAdded] = React.useState<number>();
  const put = (next: Change[], step?: string) => field.set(writeChanges(next, field.value), step);

  return (
    <div ref={ref} className="space-y-1.5">
      {changes.map(([key, value], index) => (
        <div
          key={index}
          className="group/row grid min-w-0 items-start gap-x-4 gap-y-0.5 text-xs @lg:grid-cols-[minmax(7rem,14rem)_minmax(0,1fr)_1.5rem]"
        >
          {naming === index ? (
            <span className="font-mono leading-6 text-text">
              <NameInput
                label="Where the change goes"
                value={key}
                onDone={(name) => {
                  setNaming(undefined);
                  if (name) put(changeAt(changes, [index, 0], () => name) as Change[]);
                }}
              />
            </span>
          ) : (
            <button
              type="button"
              aria-label={`Change ${key}`}
              onClick={() => setNaming(index)}
              className={`${INLINE_BUTTON_CLASS} justify-self-start font-mono leading-6 text-muted [overflow-wrap:anywhere]`}
            >
              {key}
            </button>
          )}
          <span className="flex min-h-6 min-w-0 items-center">
            <ValueInput
              label={key}
              schema={getSchema(key)}
              value={value}
              onChange={(next) =>
                put(changeAt(changes, [index, 1], () => next) as Change[], `change ${index}`)
              }
              read={read}
              autoFocus={added === index}
            />
          </span>
          <RemoveButton
            label={`Remove ${key}`}
            onClick={() => put(changes.filter((_, position) => position !== index))}
          />
        </div>
      ))}
      <Picker
        label="What changes?"
        options={options}
        create={(typed) => `Change ${typed}`}
        empty="Type where, such as labels.title"
        onChoose={(key) => {
          setAdded(changes.length);
          put([...changes, [key, getFirstValue(getSchema(key), read)]]);
        }}
        className={`-ml-1.5 ${ADD_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a change
      </Picker>
    </div>
  );
}

/** Where a value can be changed, with what can be done to a list as well as putting another there */
function listPaths(schema: Schema | undefined, read: Read, prefix = "", depth = 3): Option[] {
  const resolved = resolveSchema(schema, read);
  if (!resolved || depth === 0) return [];
  if (getValueKind(resolved) === "array") {
    return [
      { value: `${prefix}:append`, detail: "one more at the end" },
      { value: `${prefix}:prepend`, detail: "one more at the start" },
      { value: `${prefix}:appendUnique`, detail: "one more, unless it is there" },
      { value: `${prefix}:removeValue`, detail: "without one of them" },
    ];
  }
  if (!isObject(resolved.properties)) return [];
  return Object.entries(resolved.properties as Record<string, Schema>).flatMap(
    ([key, property]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      const type = resolveSchema(property, read)?.type;
      return [
        { value: path, detail: typeof type === "string" ? type : undefined },
        ...listPaths(property, read, path, depth - 1),
      ];
    },
  );
}
