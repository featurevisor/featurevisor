import * as React from "react";

import { fitsCell } from "../components/valuePieces";
import { Icon } from "../components/icons";
import { isOrdered, readChange, type Change } from "../components/changes";
import { getMutationEntries } from "../components/mutationPath";
import { Missing, Place, Removed, Sign, useDefinition, useMissing } from "../components/mutations";
import { TypeBadge } from "../components/schemaRules";
import {
  CHANGE_CLASS,
  CHANGES_CLASS,
  isBase,
  NAME_CLASS,
  NUMBER_CLASS,
  NUMBERED_CHANGES_CLASS,
  partAt,
  tellBrief,
  WIDE_CHANGE_CLASS,
  type Base,
} from "../components/value";
import { isLarge as hasLines } from "../components/valueShape";
import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { moveItem } from "./arrange";
import { writeChanges } from "./asChanges";
import type { Definition } from "./client";
import { EditIcon } from "./icons";
import { ChangeMark, type Marked } from "./marks";
import {
  ADD_CLASS,
  EditArea,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  openInPlace,
  Picker,
  Problems,
  WITH_ROW_CLASS,
  type Option,
} from "./parts";
import { getOwnChanges, getSetting, withOwnChanges, withSetting } from "./ownSettings";
import { getRoot } from "./references";
import {
  getChoices,
  getFirstValue,
  getValueKind,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { getMutatedRuleSchema, listInputs, listRulePaths } from "./rules";
import { Grip, useSortable } from "./sortable";
import {
  drafts,
  openAt,
  useConfig,
  useField,
  useOpened,
  useReached,
  useRead,
  useReader,
  useShown,
  valueOf,
} from "./state";
import { getFirstChange, getMutatedSchema, offerPlaces } from "./places";
import { carryInto } from "./carry";
import { changeSchema, inItems, toItem, toItemOf, toType, withType, type Reshape } from "./reshape";
import { NameInput, Rest, getOffset } from "./texts";
import { fromPointer } from "./patch";
import { changeAt, equal, isObject, stepOf, type Value } from "./values";
import { LargeValue, useAdder, ValueFrame, ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";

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
const isOptional = (at: Path, isCell: boolean | undefined) =>
  at[0] === "metadata" ||
  at[at.length - 1] === "disabledValue" ||
  // Where it has a row of its own, that has a menu for it
  (isCell && at[at.length - 2] === "variables") ||
  (at.includes("issues") && ["path", "params"].includes(String(at[at.length - 1])));

/** A value, changed by what it is: a press for a switch, a list for a choice, or typed */
export function ValueControl(props: Places["value"] & { children?: React.ReactNode }) {
  const { at, label, cell, base } = props;
  const field = useField(at);
  // What it says is as quiet as where it is read, for as long as it is what there is without it
  const isSame = isBase(base, field.value) || undefined;
  const { schema, read } = useSchemaAt(at);
  // One that was only just set has something in it to type over
  const [open, setOpen] = React.useState<boolean | number | "all">(false);
  useOpened(at, () => setOpen("all"));
  const change = (value: unknown) => field.set(value, stepOf(field.value, value));
  const resolved = resolveSchema(schema, read);
  const kind = getValueKind(resolved);
  const isLarge =
    kind === "object" ||
    kind === "array" ||
    kind === "json" ||
    (field.value !== null && typeof field.value === "object");
  const was = field.original === undefined ? undefined : JSON.stringify(field.original);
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
        data-same={isSame}
        className="group/row relative w-full text-xs leading-6"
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
    // What takes it away is in the corner of its box, with what else there is
    <div className={`group/row relative w-full min-w-0 ${remove ? "[--corner:1.5rem]" : ""}`}>
      <EditArea
        label={`Edit ${label}`}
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

/** Changes a schema along with every value there is of it, in its file and wherever it is named */
export function useSchemaChange(at: Path, read: Read) {
  const { detail, setKey } = useShown();
  const file = useField<Value>([]);
  const { index } = useCatalogIndex(setKey);
  return (schema: Schema, reshape?: Reshape, step?: string) => {
    file.update((now) => changeSchema(now, at, schema, reshape ?? KEEP, read), step);
    if (detail.type !== "schema" || !reshape) return;
    // What goes by it is elsewhere, and only right once it says the same
    const { definition } = file;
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
    void drafts.follow(definition, others, (value, { kind }) =>
      kind === "schema" ? value : carryInto(value, definition.key, reshape, now),
    );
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

/** What an override changes of a value, or a row of the feature of the variable it is `of` */
function useOwnChanges(at: Path, of?: string) {
  const mutation = useField(at);
  const row = useField<Value>(at.slice(0, -1));
  const definition = useDefinition();
  if (of === undefined) {
    return {
      field: mutation as Marked,
      changes: getMutationEntries(mutation.value) as Change[],
      put: (changes: Change[], step?: string) =>
        mutation.set(writeChanges(changes, Array.isArray(mutation.value)), step),
    };
  }
  const setting = getSetting(definition, row.value, of);
  const was = getSetting(definition, row.original, of);
  const changes = getOwnChanges(setting);
  const keys = setting.entries.map(({ key }) => key);
  const put = (next: Change[], step?: string) =>
    row.update(
      (now) => withSetting(definition, now || {}, of, withOwnChanges(setting, next)),
      step && `${of} ${step}`,
    );
  return {
    field: {
      changed: row.changed && !equal(getOwnChanges(was), changes),
      added: getOwnChanges(was).length === 0,
      savedAt: row.savedAt,
      putBack: () => put(getOwnChanges(was)),
      problems: mutation.problems.filter(({ path = "" }) =>
        fromPointer(path).some((part) => keys.includes(part)),
      ),
    } as Marked,
    changes,
    put,
  };
}

/** The changes made to a value, one after another: where, and what is there then */
export function MutationControl(props: Places["mutation"] & React.PropsWithChildren) {
  const { at, of } = props;
  const { field, changes, put } = useOwnChanges(at, of);
  const [open, setOpen] = React.useState(false);
  // Which of them is to be said next, by where it goes
  const [wanted, setWanted] = React.useState<string>();
  const isEmpty = changes.length === 0;
  useOpened(of === undefined ? at : [...at, of, "mutate"], (path) => {
    setWanted(path);
    setOpen(true);
  });
  if (isEmpty && of !== undefined && !open) return null;
  return (
    <EditArea
      label="Edit these changes"
      field={field}
      // One without any does not say what it is for
      open={open || isEmpty}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpen(true));
        else setOpen(next);
        if (!next) setWanted(undefined);
      }}
      editor={() => (
        <ChangesEditor
          at={at}
          of={of}
          changes={changes}
          base={props.base}
          wanted={wanted}
          put={(next, step) => {
            // Open for having nothing in it so far, it stays that way with the first of them
            setOpen(true);
            put(next, step);
          }}
        />
      )}
    >
      {props.children}
    </EditArea>
  );
}

/** What a list of changes can lead to: parts of a value, or the rules of a schema */
function useChangeable(at: Path, of?: string) {
  const { detail } = useShown();
  const page = useRead();
  const value = useSchemaAt(
    of === undefined ? [...at.slice(0, -1), "value"] : ["variablesSchema", of],
  );
  const { read } = value;
  if (detail.type === "schema") {
    const own = at.slice(0, Math.max(0, at.indexOf("mutations")));
    const schema = page(own) as Schema | undefined;
    const root = (page([]) || {}) as Schema;
    return {
      read,
      options: listRulePaths(schema, read),
      getSchema: (path: string) => getMutatedRuleSchema(schema, path, root, read),
      getFirst: (path: string) =>
        getFirstValue(getMutatedRuleSchema(schema, path, root, read), read),
    };
  }
  return {
    read,
    options: offerPlaces(value.schema, read),
    getSchema: (path: string) => getMutatedSchema(value.schema, path, read),
    getFirst: (path: string) => getFirstChange(value.schema, path, read),
  };
}

/** A change on the line that it is read on: see `ChangeLine` */
function ChangeRow(props: {
  path: string;
  onRename: (path: string) => void;
  /** Those of the others, where none can go to the same place */
  taken?: string[];
  /** Where another order would come to something else */
  number: number | undefined;
  /** Where there are others that it may be moved before or after */
  onMove?: (from: number, to: number) => void;
  onRemove: () => void;
  schema: Schema | undefined;
  value: unknown;
  onChange: (value: unknown) => void;
  read: Read;
  autoFocus: boolean;
  /** What it does not find, where that has it do nothing */
  missing: string | undefined;
  /** What the value is that it changes */
  base: Base | undefined;
}) {
  const { path, number, value, onRemove, onRename, onMove, missing } = props;
  const [isNaming, setNaming] = React.useState(false);
  const { item, grip } = useSortable({ label: path, look: "loose", onMove: onMove ?? (() => {}) });
  const [adder, adderPlace] = useAdder();
  const { deed, place } = readChange(path);
  const isWide = hasLines(value);
  const base = partAt(props.base, path);
  const remove = (className?: string) => (
    <RemoveButton
      ofPart
      label={`Remove ${path}`}
      // Without it there is what there was
      tip={base?.value === undefined ? undefined : `Back to ${tellBrief(base.value)}`}
      onClick={onRemove}
      className={className}
    />
  );
  return (
    <li
      {...item}
      data-part="property"
      data-same={isBase(base, value) || undefined}
      className={`relative ${CHANGE_CLASS}`}
    >
      {onMove && <Grip {...grip} className="-left-4" />}
      {number !== undefined && <span className={NUMBER_CLASS}>{number}.</span>}
      <span data-own="" className={`${NAME_CLASS} ${place || isNaming ? "pr-3" : ""}`}>
        {isNaming ? (
          <span className="text-text">
            <NameInput
              label="Where the change goes"
              value={path}
              taken={props.taken}
              onDone={(name) => {
                setNaming(false);
                if (name) onRename(name);
              }}
            />
          </span>
        ) : (
          <button
            type="button"
            data-set=""
            aria-label={`Change ${path}`}
            onClick={() => setNaming(true)}
            className={`${INLINE_BUTTON_CLASS} [overflow-wrap:anywhere]`}
          >
            <span className="min-w-0">
              <Place path={path} />
            </span>
          </button>
        )}
        {isWide && adderPlace}
      </span>
      <Sign deed={deed} className="pr-2.5" />
      <div data-own="" className={isWide ? WIDE_CHANGE_CLASS : "flex min-w-0 items-start"}>
        <div className="min-w-0">
          {deed === "remove" ? (
            <Removed />
          ) : (
            <ValueInput
              isPart
              label={path}
              schema={props.schema}
              value={value}
              onChange={props.onChange}
              read={props.read}
              adder={adder}
              autoFocus={props.autoFocus ? "all" : false}
              base={base}
            />
          )}
          {missing && <Missing>{missing}</Missing>}
        </div>
        {!isWide && remove("-mr-7 ml-1")}
      </div>
      {isWide && (
        <span data-own="" className="absolute right-0 top-0 [ol>li>&]:-right-7">
          {remove()}
        </span>
      )}
    </li>
  );
}

function ChangesEditor(props: {
  at: Path;
  of?: string;
  changes: Change[];
  put: (changes: Change[], step?: string) => void;
  base?: Base;
  wanted?: string;
}) {
  const { at, of, changes, put } = props;
  const { options, getSchema, getFirst, read } = useChangeable(at, of);
  const getMissing = useMissing();
  const variable = of ?? (at.includes("variableOverrides") ? String(at[at.length - 3]) : undefined);
  const ref = useReached<HTMLDivElement>([...at, of ?? "", "add"], () => ":scope > button");
  const [added, setAdded] = React.useState(props.wanted);
  React.useEffect(() => {
    const index = changes.map(([path]) => path).lastIndexOf(added ?? "");
    const line = ref.current?.querySelectorAll(":scope > ol > li")[index];
    // One with parts has no field of its own that took the keyboard as it came
    if (line && !line.contains(document.activeElement)) focusFirst(line.lastElementChild);
  }, [added]);
  // A schema's changes are told apart by where they go, and none of them waits for another
  const isUnordered = useShown().detail.type === "schema";
  const paths = changes.map(([path]) => path);
  const hasNumbers = !isUnordered && isOrdered(paths);
  // Those in `variables` have a key each
  const isFree = (path: string) => of === undefined || !paths.includes(path);

  return (
    <div ref={ref}>
      <ol className={`mb-1 empty:hidden ${hasNumbers ? NUMBERED_CHANGES_CLASS : CHANGES_CLASS}`}>
        {changes.map(([path, value], index) => (
          <ChangeRow
            key={index}
            path={path}
            onRename={(name) => put(changeAt(changes, [index, 0], () => name) as Change[])}
            taken={of === undefined ? undefined : paths}
            number={hasNumbers ? index + 1 : undefined}
            onMove={
              changes.length > 1 && !isUnordered
                ? (from, to) => put(moveItem(changes, from, to))
                : undefined
            }
            onRemove={() => put(changes.filter((_, position) => position !== index))}
            schema={getSchema(path)}
            value={value}
            onChange={(next) => {
              const step = stepOf(value, next);
              put(
                changeAt(changes, [index, 1], () => next) as Change[],
                step && `change ${index} ${step}`,
              );
            }}
            read={read}
            autoFocus={added === path && index === paths.lastIndexOf(path)}
            missing={getMissing(path, variable)}
            base={props.base}
          />
        ))}
      </ol>
      <Picker
        label="What changes?"
        options={options.filter(({ value }) => isFree(value))}
        create={(typed) =>
          isFree(typed) && getSchema(typed) !== undefined ? `Change ${typed}` : undefined
        }
        empty="Type where, such as labels.title"
        // Without any it was opened to add the first
        initiallyOpen={of !== undefined && changes.length === 0}
        onChoose={(path) => {
          setAdded(path);
          put([...changes, [path, getFirst(path)]]);
        }}
        className={`-ml-1.5 ${ADD_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a change
      </Picker>
    </div>
  );
}
