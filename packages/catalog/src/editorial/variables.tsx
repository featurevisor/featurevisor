import * as React from "react";

import { fitsCell } from "../components/valuePieces";
import { TypeBadge } from "../components/schemaRules";
import { isBase } from "../components/value";
import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { subjectOf, type Definition } from "./client";
import { EditIcon } from "./icons";
import { takeValue, useClip } from "./clipboard";
import { ChangeMark } from "./marks";
import {
  EditArea,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  isOnlySettled,
  openInPlace,
  type Option,
  Picker,
  Problems,
  useKeyboardBack,
  WITH_ROW_CLASS,
} from "./parts";
import { getRoot } from "./references";
import {
  askForSchemas,
  getChoices,
  getFirstValue,
  getValueKind,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { listInputs } from "./rules";
import {
  drafts,
  openAt,
  useConfig,
  useField,
  useOpened,
  useRead,
  useReader,
  useShown,
  useWhose,
  valueOf,
} from "./state";
import { getMutatedSchema } from "./places";
import { carryInto, carryIntoSchema, carryIntoTest, expectReshaped, type Follow } from "./carry";
import {
  changeSchema,
  inItems,
  toItem,
  toItemOf,
  toType,
  withRequired,
  withType,
  type Reshape,
} from "./reshape";
import { findTests, useExpecting } from "./testsOf";
import { Rest, getOffset } from "./texts";
import { equal, isObject, stepOf, type Value } from "./values";
import { LargeValue, ValueFrame, ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";

/** The schema of whatever stands at a place, going by what it is a value of */
export function useSchemaAt(at: Path): { schema: Schema | undefined; read: Read } {
  const found = useSchemaOf(at);
  askForSchemas(found.schema, found.read);
  return found;
}

function useSchemaOf(at: Path): { schema: Schema | undefined; read: Read } {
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
const isOptional = (at: Path, isCell: boolean | undefined) =>
  at[0] === "metadata" ||
  at[at.length - 1] === "disabledValue" ||
  // Where it has a row of its own, that has a menu for it
  (isCell && at[at.length - 2] === "variables") ||
  (at.includes("issues") && ["path", "params"].includes(String(at[at.length - 1])));

/** Whether a value is what a row says of a variable, or what some of its people get */
const isInRow = (at: Path) =>
  ["variables", "overrides", "variableOverrides"].some((list) => at.includes(list));

/** As with a value that has parts, no line of text runs under what its row has at its end */
const LINE_ENDS_CLASS = "[.card_&]:pr-[calc(var(--menu,0rem)+var(--corner,0rem))]";

/** A value, changed by what it is: a press for a switch, a list for a choice, or typed */
export function ValueControl(props: Places["value"] & { children?: React.ReactNode }) {
  const { at, label, cell, base } = props;
  // In a cell it is told already
  const own = useWhose(at);
  const whose = cell ? "" : own;
  const field = useField(at);
  // What it says is as quiet as where it is read, for as long as it is what there is without it
  const isSame = isBase(base, field.value) || undefined;
  const { schema, read } = useSchemaAt(at);
  // One that was only just set has something in it to type over
  const [open, setOpen] = React.useState<boolean | number | "all">(false);
  const cellRef = React.useRef<HTMLSpanElement | null>(null);
  useOpened(at, () => {
    setOpen("all");
    // What is in a cell is a control as it is, unless it opened as something of its own
    if (!cell) return;
    window.setTimeout(() => {
      if (document.activeElement === document.body) focusFirst(cellRef.current);
    });
  });
  const back = useKeyboardBack(open !== false);
  const change = (value: unknown) => field.set(value, stepOf(field.value, value));
  const resolved = resolveSchema(schema, read);
  const kind = getValueKind(resolved);
  const isLarge =
    kind === "object" ||
    kind === "array" ||
    kind === "json" ||
    (field.value !== null && typeof field.value === "object");
  const was = field.original === undefined ? undefined : JSON.stringify(field.original);
  const { place } = useClip({
    at,
    label,
    // What is one of a row's settings is copied as that, with who else gets another
    read: isLarge && field.value !== undefined && !isInRow(at) ? () => field.value : undefined,
    take: (piece, isItem) => {
      const taken = isLarge && takeValue(field.value, schema, read, label, change)(piece, isItem);
      return taken ? { ...taken, run: () => (taken.run(), { at }) } : undefined;
    },
  });
  const canRemove = isOptional(at, cell) && field.value !== undefined;
  const remove = canRemove && (
    <RemoveButton
      label={cell ? `Back to the default for ${label}` : `Remove ${label}`}
      tip={cell ? "Back to the default" : undefined}
      onClick={() => field.set(undefined)}
    />
  );
  const input = (
    <ValueInput
      label={label}
      schema={schema}
      value={field.value}
      onChange={change}
      read={read}
      block={!cell}
      autoFocus={open}
      base={base}
    />
  );

  if (cell) {
    return (
      <span
        ref={cellRef}
        data-in-reading=""
        className="group/row relative flex min-w-0 items-start gap-0.5"
      >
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
            aria-label={`Set ${label}${whose}`}
            onClick={() => {
              field.set(resolved?.defaultValue ?? getFirstValue(schema, read));
              // Here, or where it has more room once there is one
              openAt(at);
            }}
            className={INLINE_BUTTON_CLASS}
          >
            {props.children}
          </button>
        ) : isLarge || !fitsCell(field.value) ? (
          <LargeValue
            label={label}
            schema={schema}
            value={field.value}
            onChange={change}
            read={read}
            base={base}
            initiallyOpen={Boolean(open)}
          />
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
      <div
        className={`group/row relative w-full min-w-0 ${LINE_ENDS_CLASS} ${remove ? "[--corner:1.75rem]" : ""}`}
      >
        <div className="min-w-0">
          <Rest
            field={field}
            label={`Edit ${label}${whose}`}
            says={field.value}
            buttonRef={back}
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
        {remove && (
          <span className="absolute -top-0.5 right-0 flex [.card_&]:right-[var(--menu,0rem)]">
            {remove}
          </span>
        )}
      </div>
    );
  }
  if (!isLarge) {
    return (
      <div
        data-same={isSame}
        className={`group/row relative w-full text-xs leading-6 ${LINE_ENDS_CLASS}`}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget) || isOnlySettled()) return;
          setOpen(false);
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
    // What takes it away is in the corner of its box, with what else there is
    <div
      {...place}
      className={`group/row relative w-full min-w-0 ${remove ? "[--corner:1.5rem]" : ""}`}
    >
      <EditArea
        label={`Edit ${label}${whose}`}
        field={field}
        open={Boolean(open)}
        autoFocus={open === "all"}
        setOpen={(next, event) => {
          if (next && event) openInPlace(event, () => setOpen(true));
          else setOpen(next);
        }}
        className="min-w-0"
        editor={() => (
          <ValueFrame
            label={label}
            schema={schema}
            value={field.value}
            onChange={change}
            read={read}
            base={base}
          />
        )}
      >
        {field.value === undefined ? <span className="text-faint">none</span> : props.children}
      </EditArea>
      {remove && (
        // Beside its name where that is above it, as the first line of a table is taken from end to end
        <span className="absolute right-2 top-2 flex items-center [.card_&]:right-[var(--menu,0rem)] [.card_&]:top-0 [.card_&]:@max-lg:!-top-5 [.card_&]:@max-lg:h-5">
          {remove}
        </span>
      )}
    </div>
  );
}

const TYPES: Option[] = [
  { value: "string", detail: "text, or one of some words" },
  { value: "boolean", detail: "true or false" },
  { value: "integer", detail: "a whole number" },
  { value: "number", detail: "with decimals" },
  { value: "object", detail: "named properties" },
  // What each of its items is comes next, in the same list
  { value: "array", detail: "a list", isMode: true },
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

/** Instead of what each item of a list is, for one that is none after all */
const NO_LIST: Option = { value: "single", label: "not a list", detail: "only one of them" };

/** What a list has in it, where it is said in its own schema */
export const getItems = (schema: Schema) =>
  schema.type === "array" && isObject(schema.items) ? (schema.items as Schema) : undefined;

/** Whether it is an object, or a list of them, that has no properties yet to say anything with */
export const isBlank = (schema: Schema) => {
  const { type, properties } = getItems(schema) ?? schema;
  return type === "object" && equal(properties, {});
};

/** What a type goes by in the list of them */
export function getTypeName({ schema, type, compose, oneOf }: Schema) {
  if (compose !== undefined) return typeof compose === "string" ? "alias" : "composed";
  return String(schema ?? type ?? (oneOf ? "oneOf" : ""));
}

/**
 * The type of something, or a schema of the project that says what it is. Of a list it is what each
 * item is, as that is what there is left to say of one.
 */
export function TypePicker(props: {
  schema: Schema;
  /** What its file says of it so far, which is so again once it is of that type again */
  was?: Schema;
  /** With what becomes of the values there are of it */
  onChange: (schema: Schema, reshape: Reshape) => void;
  read: Read;
  setKey?: string;
  /** Attributes come from the application, which has no text to decode as JSON */
  withJson?: boolean;
  withSchemas?: boolean;
  withComposed?: boolean;
  withAnything?: boolean;
  initiallyOpen?: boolean;
  /** Also for choosing what it is already, with what it is now */
  onChosen?: (type: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  const { withJson, withSchemas = true, read, onChange } = props;
  const { index } = useCatalogIndex(props.setKey);
  const items = getItems(props.schema);
  const schema = items ?? props.schema;
  const options = [
    ...(props.withAnything ? [ANYTHING] : []),
    ...TYPES.filter(({ value }) =>
      value === "json" ? withJson && !items : value !== "array" || !items,
    ),
    SEVERAL,
    ...(items ? [NO_LIST] : props.withComposed ? COMPOSED : []),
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
      label={items ? "What is each item?" : "What kind of value is it?"}
      options={options}
      chosen={[chosen]}
      initiallyOpen={props.initiallyOpen}
      onChoose={(next) => {
        props.onChosen?.(next);
        if (next === chosen) return;
        if (next === NO_LIST.value) return onChange(toItem(props.schema), toItemOf(schema, read));
        const was = props.was && items ? (getItems(props.was) ?? props.was) : props.was;
        const changed = withType(schema, next, read, was);
        const reshape = toType(changed, read);
        if (items) onChange({ ...props.schema, items: changed }, inItems(reshape));
        else onChange(changed, reshape);
      }}
      className={props.className || INLINE_BUTTON_CLASS}
    >
      {props.children}
    </Picker>
  );
}

/**
 * Changes a schema along with every value there is of it: in its file, wherever it is named, and
 * where tests expect one
 */
export function useSchemaChange(at: Path, read: Read) {
  const { detail, setKey } = useShown();
  const file = useField<Value>([]);
  const { index } = useCatalogIndex(setKey);
  const expect = useExpecting();
  return (schema: Schema, reshape?: Reshape, step?: string, follow?: Follow) => {
    const { definition } = file;
    file.update((now) => changeSchema(now, at, schema, reshape ?? KEEP, read), step);
    if (detail.type !== "schema") {
      const name = at.length > 0 ? String(at[at.length - 1]) : undefined;
      expect(definition, expectReshaped(name, withRequired(reshape ?? KEEP, schema, read)));
      return;
    }
    if (!reshape) return;
    // What goes by it is elsewhere, and only right once it says the same
    const { set } = definition;
    const { features = [], variables = [] } = detail.relationships || {};
    const others = [
      ...features.map((key): Definition => ({ kind: "feature", key, set })),
      ...variables.map((key): Definition => ({ kind: "variable", key, set })),
      // Through which some of them do
      ...(index?.entities.schema || []).map(
        ({ key }): Definition => ({ kind: "schema", key, set }),
      ),
    ].filter(({ kind, key }) => kind !== "schema" || key !== definition.key);
    const now = (kind: Definition["kind"], key: string) => valueOf(drafts.get({ kind, key, set }));
    const withTests = findTests([definition, ...others], setKey).then((tests) => [
      ...others,
      ...tests,
    ]);
    void drafts.follow(definition, withTests, (value, { kind }) => {
      if (kind === "schema") {
        return follow ? carryIntoSchema(value, definition.key, follow, now) : value;
      }
      if (kind !== "test") return carryInto(value, definition.key, reshape, now);
      const subject = subjectOf({ kind, key: "", set }, value);
      const file = now(subject.kind, subject.key);
      return file
        ? carryIntoTest(value, file, definition.key, reshape, now, Boolean(follow))
        : value;
    });
  };
}

/** For a value there is no more to do about than what its schema asks for by now */
export const KEEP: Reshape = (part) => part;

export function TypeControl({ at, children }: Places["type"] & React.PropsWithChildren) {
  const { detail, setKey } = useShown();
  const field = useField<Schema>(at);
  const read = useReader(field.definition.set);
  const change = useSchemaChange(at, read);
  const [opened, setOpened] = React.useState(0);
  useOpened([...at, "type"], () => setOpened((now) => now + 1));
  const schema = field.value || {};
  const isReference = typeof schema.schema === "string";
  const picker = (
    <TypePicker
      key={opened}
      initiallyOpen={opened > 0}
      schema={schema}
      was={field.original}
      onChange={(next, reshape) => {
        change(next, reshape);
        // Neither of these says anything until its properties do, or where it comes from
        if (isBlank(next) || next.oneOf) {
          openAt([...at, "structure"], isBlank(next) ? "properties" : undefined);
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
