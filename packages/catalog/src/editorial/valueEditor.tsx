import * as React from "react";
import { createPortal, flushSync } from "react-dom";

import { Breakable } from "../components/breaks";
import { isColor } from "../components/colorSwatch";
import { CompactValue } from "../components/compactValue";
import { Icon } from "../components/icons";
import {
  CORNER_CLASS,
  getCellClass,
  getColumnWidths,
  getIcons,
  isBrief,
  getStep,
  isBase,
  isNumeric,
  ITEM_CLASS,
  itemOf,
  ItemRows,
  ITEMS_CLASS,
  listNested,
  NAME_CLASS,
  NUMBER_CLASS,
  partOf,
  ROW_CLASS,
  ROWS_CLASS,
  TABLE_HEAD_CLASS,
  TABLE_ROW_CLASS,
  TableFrame,
  useMost,
  useValueLook,
  VALUE_FRAME_CLASS,
  ValueCorner,
  WIDE_CLASS,
  type Base,
} from "../components/value";
import {
  getColumns,
  getShape,
  isPlain,
  readJson,
  type Entries,
  type Shape,
  isSame,
} from "../components/valueShape";
import { moveItem } from "./arrange";
import { getLastKey, isMac } from "../platform";
import { DUPLICATE_KEYS, toItems, useItemClip } from "./clipboard";
import { EditIcon } from "./icons";
import {
  ADD_CLASS,
  AddButton,
  Floating,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  isTyping,
  NumberText,
  Picker,
  sayFirst,
  TypedText,
  useFloating,
  type Option,
} from "./parts";
import {
  findBranch,
  getBranches,
  getChoices,
  getFirstItem,
  getFirstValue,
  getProperties,
  getValueKind,
  resolveSchema,
  settleBranch,
  shapeOf,
  type Read,
  type Schema,
} from "./schemas";
import { Grip, useSortable, type Shift } from "./sortable";
import { putInside, putOutside } from "./tree";
import { NameInput } from "./texts";
import {
  BooleanInput,
  ChoiceInput,
  ColorInput,
  MomentInput,
  guessKind,
  JsonInput,
  LooseInput,
  parseNumber,
  PlainList,
  ASIDE,
  RemoveButton,
  ResetButton,
  toBoolean,
} from "./valueInputs";
import { changeAt, getOwn, getText, has, isObject, omit, type Value } from "./values";

export interface ValueInputProps {
  label: string;
  schema: Schema | undefined;
  value: unknown;
  onChange: (value: unknown) => void;
  /** Reads the reusable schemas it may refer to */
  read: Read;
  /** Ready to be typed in or chosen from as it comes, or with `all`, to be typed over */
  autoFocus?: boolean | number | "all";
  /** Has a block of its own, rather than a place in a line */
  block?: boolean;
  /** All there is in its box, as `ValueView` has it */
  isOuter?: boolean;
  /** Within another value, where what can be added to it shows with it alone */
  isPart?: boolean;
  /** One of many alike, such as those of a column */
  isQuiet?: boolean;
  /** How far in its properties stand among the rows it is in. Without those it has rows of its own. */
  depth?: number;
  /** A place on its own line for what adds to it: see `useAdder` */
  adder?: HTMLElement | null;
  /** What stands there for a choice that was not made */
  empty?: React.ReactNode;
  /** What a number is told to be, once something else is typed */
  takes?: string;
  /** What there is without it: see `Base` */
  base?: Base;
}

const isTemplate = (value: unknown) => typeof value === "string" && value.includes("${{");
const takesObject = (schema: Schema | undefined) =>
  ["object", "json", "any", undefined].includes(getValueKind(schema));
const additional = (schema: Schema | undefined) =>
  isObject(schema?.additionalProperties) ? (schema.additionalProperties as Schema) : undefined;
const getRequired = (schema: Schema | undefined) =>
  Array.isArray(schema?.required) ? schema.required.map(String) : [];
const isOpenEnded = (schema: Schema | undefined) =>
  !isObject(schema?.properties) || schema?.additionalProperties !== undefined;
const canSay = (schema: Schema | undefined, name: string) =>
  has(getProperties(schema), name) || isOpenEnded(schema);

/**
 * What changes a value, by what its schema takes: a switch, a list to choose from, a number, a
 * date, text, or an object or a list made of those. Where no schema says so, it goes by the value.
 * Every part of it stands where `ValueParts` has it, so that nothing moves as it opens.
 */
export function ValueInput(props: ValueInputProps) {
  const { value, onChange, label, autoFocus, read, block } = props;
  const resolved = resolveSchema(shapeOf(props.schema, value), read);
  // In a test, what a matrix fills in is written as text, whatever it comes to. An object in place
  // of anything else says where the value comes from, as a limit that a variable sets.
  const isOther = isTemplate(value) || (isObject(value) && !takesObject(resolved));
  const schema = isOther ? undefined : resolved;
  const choices = getChoices(schema);
  const known = getValueKind(schema);
  const kind = known === undefined || known === "any" ? guessKind(value) : known;

  if (getBranches(schema, read)) return <UnionInput {...props} schema={schema!} />;
  if (choices) return <ChoiceInput {...props} schema={schema} choices={choices} />;
  if (kind === "json") return <JsonValueInput {...props} />;
  if (kind === "object" || isObject(value)) return <ObjectInput {...props} schema={schema} />;
  if (kind === "array" || Array.isArray(value)) return <ListInput {...props} schema={schema} />;
  if (kind === "boolean") {
    return <BooleanInput label={label} value={value} onChange={onChange} isQuiet={props.isQuiet} />;
  }
  if ((known === undefined && props.isPart) || known === "any") {
    return <LooseInput label={label} value={value} onChange={onChange} autoFocus={autoFocus} />;
  }
  if (kind === "number") {
    const isWhole = schema?.type === "integer";
    return (
      <NumberText
        label={label}
        value={typeof value === "number" ? value : undefined}
        onChange={onChange}
        parse={(typed) => parseNumber(typed, isWhole)}
        takes={props.takes ?? (isWhole ? "A whole number" : "A number")}
        isAmongOthers={props.isPart}
        autoFocus={autoFocus}
        className="font-mono text-xs leading-[inherit]"
      />
    );
  }
  if (kind === "date") {
    return (
      <MomentInput
        label={label}
        value={value}
        onChange={onChange}
        takes={({ date: "day", "date-time": "time" } as const)[String(schema?.format)] ?? "either"}
        autoFocus={autoFocus}
        isQuiet={props.isQuiet}
      />
    );
  }

  const text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  return (
    <span
      className={
        block
          ? "well typed-block flex px-3 py-1.5 transition-shadow focus-within:ring-1 focus-within:ring-accent"
          : INLINE_FIELD_CLASS
      }
    >
      {isColor(text) && <ColorInput label={label} value={text} onChange={onChange} />}
      <TypedText
        label={label}
        value={text}
        onChange={onChange}
        placeholder={
          getText(schema?.placeholder) ?? (block ? "Empty" : props.isPart ? "empty" : "text")
        }
        multiline={block || props.isPart}
        autoFocus={autoFocus}
        // In a cell it is as bright or as quiet as its column
        className={`font-mono text-xs ${props.isPart ? "leading-[inherit]" : "leading-5"} ${
          block === false && !props.isPart ? "" : "text-text"
        }`}
      />
    </span>
  );
}

/** Text that is JSON, changed as what it says where that has parts, and as text otherwise */
function JsonValueInput(props: ValueInputProps) {
  const { value, onChange, label } = props;
  const parsed = readJson(value);
  if (!parsed) {
    const isText = typeof value === "string" || value === undefined;
    return (
      <JsonInput
        label={label}
        value={value}
        onChange={onChange}
        autoFocus={props.autoFocus}
        asText={isText}
        isBare={props.isOuter}
      />
    );
  }
  return (
    <ValueInput
      {...props}
      schema={undefined}
      value={parsed}
      onChange={(next) => onChange(writeJson(next, value as string))}
    />
  );
}

/** On as many lines as it had */
function writeJson(value: unknown, before: string) {
  const isLong = before.trim().includes("\n");
  return JSON.stringify(value, null, isLong ? 2 : undefined) + (/\n$/.test(before) ? "\n" : "");
}

/** One of several kinds of value, changed as the one it is, with the others a press away */
function UnionInput(props: ValueInputProps & { schema: Schema }) {
  const { schema, value, read, onChange, adder } = props;
  const branches = getBranches(schema, read)!;
  const chosen = findBranch(schema, value, read);
  const kinds = branches.map(getValueKind);
  const names = (schema.oneOf as Schema[]).map(
    (branch, index) =>
      getText((branch.annotations as Schema | undefined)?.title) ??
      getText(branch.schema) ??
      kinds[index] ??
      `kind ${index + 1}`,
  );
  const input = (
    <ValueInput
      {...props}
      schema={branches[chosen]}
      onChange={(next) => onChange(settleBranch(schema, value, next, read))}
    />
  );
  // Told apart by what they say, they are chosen by saying it
  if (new Set(kinds).size === 1 && kinds[0] === "object") return input;
  const hasParts = isObject(value) || Array.isArray(value);
  const picker = (
    <Picker
      label="What kind of value is it?"
      options={names.map((name, index) => ({ value: String(index), label: name }))}
      chosen={[String(chosen)]}
      onChoose={(next) => {
        if (Number(next) !== chosen) onChange(getFirstValue(branches[Number(next)], read));
      }}
      className={`${INLINE_BUTTON_CLASS} ${props.isPart ? "with-part !mx-0" : ""} shrink-0 font-sans text-xs leading-6 text-faint`}
    >
      {names[chosen]}
      <Icon name="chevronDown" className="h-3 w-3 shrink-0" />
    </Picker>
  );
  if (hasParts && adder) {
    return (
      <>
        {input}
        {createPortal(picker, adder)}
      </>
    );
  }
  return (
    <span
      data-own=""
      className={`flex min-w-0 max-w-full items-start gap-1.5 ${hasParts || props.block ? "w-full" : ""}`}
    >
      <span className={hasParts || props.block ? "grid min-w-0 flex-1" : "flex min-w-0"}>
        {input}
      </span>
      {picker}
    </span>
  );
}

/**
 * How a value is laid out for as long as it is changed. What was a table when it opened stays one,
 * with the columns it had, whatever is emptied or added on the way. One that had nothing in it has
 * a column for whatever an item can say, as nothing else tells what there is to say of it.
 */
function useShape(value: unknown, itemSchema: Schema | undefined, read: Read): Shape {
  const kept = React.useRef<Shape>(undefined);
  const now = getShape(value);
  const before = kept.current;
  if (before?.kind === "empty" && now.kind === "table") {
    const said = [Object.fromEntries(listCells(itemSchema, read).map((key) => [key, 0]))];
    kept.current = { ...now, columns: [...new Set([...getColumns(said), ...now.columns])] };
  } else if (before?.kind === "table" && canBeTable(value, before)) {
    const rows = (before.names ? Object.values(value as Entries) : value) as Entries[];
    const nest = before.nest ?? (now.kind === "table" ? now.nest : undefined);
    const columns = getColumns(
      [Object.fromEntries(before.columns.map((key) => [key, 0])), ...listNested(rows, nest)],
      nest,
    );
    kept.current = before.names
      ? { kind: "table", columns, names: Object.keys(value as Entries) }
      : ({ kind: "table", columns, nest } as Shape);
  } else if (!(before?.kind === "items" && now.kind === "table")) {
    kept.current = now;
  }
  return kept.current!;
}

/** How many properties a first item has a place for, beside which the others are offered */
const MOST_CELLS = 6;

/** What an item can say that fits in the cell of a table, in the order of its schema */
function listCells(itemSchema: Schema | undefined, read: Read): string[] {
  const properties = Object.entries(getProperties(resolveSchema(itemSchema, read)));
  const fits = ([, schema]: [string, Schema]) => {
    const resolved = resolveSchema(schema, read);
    const items = isObject(resolved?.items) ? resolveSchema(resolved.items as Schema, read) : {};
    return ![resolved, items].some((each) => getValueKind(each) === "object");
  };
  return properties
    .filter(fits)
    .slice(0, MOST_CELLS)
    .map(([key]) => key);
}

function canBeTable(value: unknown, before: Shape & { kind: "table" }) {
  const rows = before.names ? isObject(value) && Object.values(value) : value;
  return Array.isArray(rows) && rows.length > 0 && rows.every(isObject);
}

/** A place on the line of a value's name for what adds to it, which has a line of its own otherwise */
export function useAdder(): [HTMLElement | null, React.ReactNode] {
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  return [element, <span ref={setElement} data-adder="" className="inline-flex align-top" />];
}

/** What a value is for, and what it takes, said of its name */
function describe(schema: Schema | undefined) {
  const { type, schema: reference, description } = schema || {};
  const known = getText(reference) ?? getText(type);
  return [getText(description), known].filter(Boolean).join(" · ") || undefined;
}

export const getPartLabel = (label: string, key: string) => `${label} › ${key}`;

const getRowLabel = (label: string, name: string | number) => `${label} ${name}`;

/** Which one of a list it is, and of which list where that is one of several in a value */
function nameItem(noun: string, index: number, label: string) {
  const [, ...parts] = label.split(" › ");
  const list = parts.pop();
  return `${noun} ${index + 1}${list ? ` of ${list}` : ""}`;
}

function ObjectInput(props: ValueInputProps) {
  const { schema, onChange, read, depth } = props;
  const value = isObject(props.value) ? props.value : {};
  const shape = useShape(value, additional(schema), read);
  // The property that was only just asked for
  const [asked, setAsked] = React.useState<string>();
  if (shape.kind === "table") return <TableInput {...props} value={value} shape={shape} />;

  const properties = getProperties(schema);
  const required = getRequired(schema);
  // As its file has it, then what is still to be said
  const keys = [
    ...Object.keys(value),
    ...required.filter((key) => has(properties, key) && !has(value, key)),
  ];
  const rows = (
    <Rows
      {...props}
      keys={keys}
      value={value}
      properties={properties}
      required={required}
      asked={asked}
    />
  );
  const adder = (
    <PropertyAdder
      label={props.label}
      schema={schema}
      keys={keys}
      read={read}
      place={props.adder}
      onAdd={(key, first) => {
        setAsked(key);
        onChange({ ...value, [key]: first });
      }}
    />
  );
  if (depth !== undefined) {
    return (
      <>
        {rows}
        {adder}
      </>
    );
  }
  return (
    <div className={`${ROWS_CLASS} w-full`}>
      {rows}
      <div className="col-span-full pt-1 empty:hidden">{adder}</div>
    </div>
  );
}

/** Offers to add what is typed, unless there is one by that name */
const toCreate = (taken: string[]) => (typed: string) =>
  taken.includes(typed) ? undefined : `Add ${typed}`;

/** Properties that are left out are offered by name, as many as can be read at a glance */
const MOST_OFFERED = 6;

/** Goes on in what was just said for the first time, by its name in all of the value */
export function sayPart(within: Element | null | undefined, name: string) {
  // The parts of an object are on lines of their own, below its name
  const [own, part] = [name, getPartLabel(name, "")].map((label) => CSS.escape(label));
  const lines = () => [
    ...(within?.querySelectorAll(`[data-name="${own}"], [data-name^="${part}"]`) || []),
  ];
  const goOn = () => lines().some((line) => sayFirst(line));
  if (goOn()) return;
  requestAnimationFrame(() => {
    // What adds to an object that has nothing yet is only there once its place is
    if (goOn()) return;
    // A list that has something from the start is there to have more
    const adder = lines()[0]?.querySelector<HTMLElement>("[aria-haspopup][data-tip]");
    adder?.focus();
    adder?.click();
  });
}

/** What an object does not say yet, a press away each, and another name where it takes any */
function PropertyAdder(props: {
  /** What the object is called, as others in the same value may have the same properties */
  label: string;
  schema: Schema | undefined;
  keys: string[];
  read: Read;
  /** Beside its name, for an object among others */
  place?: HTMLElement | null;
  onAdd: (key: string, first: unknown) => void;
}) {
  const { schema, keys, read, place } = props;
  const properties = getProperties(schema);
  const left = Object.keys(properties).filter((key) => !keys.includes(key));
  const isOpen = isOpenEnded(schema);
  // Whoever added it says what it is next
  const added = React.useRef<{ name: string; within: Element | null | undefined }>(undefined);
  const last = React.useRef<string>(undefined);
  const ref = React.useRef<HTMLSpanElement | null>(null);
  React.useEffect(() => {
    // Taken back, it is offered again, from where whoever has no pointer goes on
    if (last.current && !added.current && !keys.includes(last.current)) {
      const again = `[aria-label="Add ${CSS.escape(last.current)}"]`;
      const around = place || ref.current;
      last.current = undefined;
      if (getLastKey() === undefined || document.activeElement !== document.body) return;
      (around?.querySelector<HTMLElement>(again) ?? around?.querySelector("button"))?.focus();
    }
    if (!added.current) return;
    const { name, within } = added.current;
    added.current = undefined;
    sayPart(within, name);
  });
  if ((left.length === 0 && !isOpen) || schema?.isAddedOtherwise) return null;

  const add = (key: string) => {
    last.current = key;
    // Found before it is added, as nothing is offered any more once the last one is
    added.current = {
      name: getPartLabel(props.label, key),
      within: (place || ref.current)?.closest("[data-value], [role=group]"),
    };
    props.onAdd(key, getFirstValue(getOwn(properties, key) ?? additional(schema), read));
  };
  const isIcon = Boolean(place) && keys.length > 0;
  const picker = (label: string, options: string[]) => (
    <Picker
      label="Which property?"
      options={options.map((key) => ({
        value: key,
        detail: getText(properties[key]?.description),
      }))}
      create={isOpen ? toCreate(keys) : undefined}
      empty="Type its name"
      onChoose={add}
      tip={isIcon ? label : undefined}
      className={isIcon ? `with-part ${ICON_BUTTON_CLASS}` : place ? OFFER_CLASS : ADD_CLASS}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
      {!isIcon && label}
    </Picker>
  );
  if (place) return createPortal(picker("Add property", left), place);

  const offered = left.slice(0, MOST_OFFERED);
  const others = left.slice(MOST_OFFERED);
  return (
    <span ref={ref} className="-ml-1.5 flex flex-wrap items-center gap-x-1">
      {offered.map((key) => (
        <button
          key={key}
          type="button"
          aria-label={`Add ${key}`}
          data-tip={describe(properties[key])}
          onClick={() => add(key)}
          className={OFFER_CLASS}
        >
          <Icon name="plus" className="h-3 w-3" />
          <span className="font-mono text-xs">{key}</span>
        </button>
      ))}
      {others.length > 0
        ? // Whoever looks for one by its name finds it here, whichever are offered beside it
          picker(`${others.length} more`, left)
        : isOpen && picker(left.length > 0 ? "Another" : "Add property", [])}
    </span>
  );
}

const OFFER_CLASS =
  "inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 font-sans text-xs text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text pointer-coarse:h-10";

function Rows(
  props: ValueInputProps & {
    keys: string[];
    value: Value;
    properties: Record<string, Schema>;
    required: string[];
    asked?: string;
  },
) {
  const { value, properties, schema, onChange, depth = 0 } = props;
  const [keys, more] = useMost(props.keys, 200);
  return (
    <>
      {keys.map((key) => (
        <Property
          key={key}
          name={key}
          isAsked={props.asked === key}
          depth={depth}
          label={getPartLabel(props.label, key)}
          schema={getOwn(properties, key) ?? additional(schema)}
          value={value[key]}
          onChange={(next) => onChange(changeAt(value, [key], () => next))}
          onRemove={
            props.required.includes(key) || !has(value, key)
              ? undefined
              : () => onChange(changeAt(value, [key], () => undefined))
          }
          onRename={
            has(properties, key) ? undefined : (name) => onChange(renameKey(value, key, name))
          }
          taken={Object.keys(value)}
          read={props.read}
          base={partOf(props.base, key)}
        />
      ))}
      {more && <div className={ROW_CLASS}>{more}</div>}
    </>
  );
}

/** The same object with another name for one of its values, which stays where it is */
const renameKey = (value: Value, from: string, to: string): Value =>
  Object.fromEntries(Object.entries(value).map(([key, each]) => [key === from ? to : key, each]));

/** A name that was given rather than one a schema has, which can be another */
function PartName(props: {
  name: string;
  tip?: string;
  taken: string[];
  onRename?: (name: string) => void;
}) {
  const { name, onRename } = props;
  const [isNaming, setNaming] = React.useState(false);
  if (!onRename) {
    return (
      <span data-tip={props.tip}>
        <Breakable name={name} />
      </span>
    );
  }
  if (isNaming) {
    return (
      <NameInput
        label="Its name"
        value={name}
        taken={props.taken}
        onDone={(next) => {
          setNaming(false);
          if (next) onRename(next);
        }}
        className="text-text"
      />
    );
  }
  return (
    <button
      type="button"
      data-tip="Rename"
      data-renames=""
      aria-label={`Rename ${name}`}
      onClick={() => setNaming(true)}
      className={`${INLINE_BUTTON_CLASS} [overflow-wrap:anywhere]`}
    >
      <Breakable name={name} />
    </button>
  );
}

function Property(
  props: ValueInputProps & {
    name: string;
    isAsked?: boolean;
    depth: number;
    taken: string[];
    onRemove?: () => void;
    onRename?: (name: string) => void;
  },
) {
  const { name, isAsked, depth, taken, onRemove, onRename, ...input } = props;
  const { value, base } = props;
  const { place } = useAsked(value, onRemove, isAsked);
  const [adder, adderPlace] = useAdder();
  const { kind } = getShape(value);
  // An object has its own properties below its name, on the same lines
  const hasRows = isObject(value) && kind !== "table";
  const isWide = kind === "table" || kind === "items";
  return (
    <>
      <div {...place} data-part="property" data-name={props.label} className={ROW_CLASS}>
        <span className={NAME_CLASS} style={getStep(depth)}>
          <PartName name={name} tip={describe(props.schema)} taken={taken} onRename={onRename} />
        </span>
        <div
          data-own={isWide ? undefined : ""}
          className={`flex min-w-0 items-start ${isWide ? `py-1 ${WIDE_CLASS}` : ""} ${hasRows ? "-ml-1.5 self-center" : ""}`}
        >
          {hasRows ? (
            adderPlace
          ) : (
            <div
              data-same={isBase(base, value) || undefined}
              className={isWide ? "min-w-0 flex-1" : "min-w-0"}
            >
              {value === undefined ? (
                <Unsaid {...input} />
              ) : (
                <ValueInput {...input} isPart adder={adder} />
              )}
            </div>
          )}
          {/* Takes no room, as what is beside it must not move */}
          <span className={`flex w-0 shrink-0 ${hasRows ? "" : "ml-1"}`}>
            <ResetButton label={name} base={base} value={value} onReset={input.onChange} />
            {onRemove && <RemoveButton ofPart label={`Remove ${name}`} onClick={onRemove} />}
          </span>
        </div>
      </div>
      {hasRows && <ValueInput {...input} depth={depth + 1} isPart adder={adder} />}
    </>
  );
}

/**
 * What was only just asked for is taken back by Escape, and a text is not there either until
 * something is typed in it
 */
function useAsked(value: unknown, remove: (() => void) | undefined, initially = false) {
  const first = React.useRef<{ value: unknown } | undefined>(initially ? { value } : undefined);
  // Once something was said it stays, also with nothing in it
  if (first.current && !isSame(first.current.value, value)) first.current = undefined;
  const place = {
    onBlur: ({ currentTarget, relatedTarget }: React.FocusEvent) => {
      if (!first.current || !remove || currentTarget.contains(relatedTarget)) return;
      // Another window has it, which leaves the field in use
      if (currentTarget.contains(document.activeElement)) return;
      first.current = undefined;
      if (value === "") remove();
    },
    onKeyDownCapture: (event: React.KeyboardEvent) => {
      const { currentTarget, target } = event;
      if (event.key !== "Escape" || !first.current || !remove) return;
      // What opened from it closes first
      if (!currentTarget.contains(target as Node)) return;
      event.stopPropagation();
      first.current = undefined;
      flushSync(remove);
      if (currentTarget.isConnected) focusFirst(currentTarget);
    },
  };
  return { place, ask: (next: unknown) => void (first.current = { value: next }) };
}

/** Where something could be said and is not, which typing says as well as a press */
function Unsaid(
  props: Pick<ValueInputProps, "label" | "schema" | "onChange" | "read"> & {
    onAsk?: (first: unknown) => void;
  },
) {
  const { label, read, onChange } = props;
  const schema = resolveSchema(shapeOf(props.schema, undefined), read);
  const choices = getBranches(schema, read) ? undefined : getChoices(schema);
  // Nothing is said until one of them is chosen
  if (choices && choices.length > 1) {
    return <ChoiceInput {...{ label, schema, choices, onChange }} value={undefined} isUnsaid />;
  }
  const ask = (place: Element | null, first = getFirstValue(schema, read) ?? "") => {
    props.onAsk?.(first);
    flushSync(() => onChange(first));
    return focusFirst(place);
  };
  return (
    <button
      type="button"
      data-set=""
      aria-label={`Set ${label}`}
      onClick={(event) => ask(event.currentTarget.parentElement)}
      onKeyDown={(event) => {
        if (!isTyping(event) && !/^[^\s\w]$/.test(event.key)) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        // The key goes on to what has the keyboard by then, but for one that is a word by itself
        const isEither = getValueKind(schema) === "boolean";
        ask(event.currentTarget.parentElement, isEither ? toBoolean(event.key) : undefined);
      }}
      className={`${INLINE_BUTTON_CLASS} with-cell font-sans text-faint`}
    >
      set
    </button>
  );
}

/** Plain values one after another, objects that are alike as a table, or anything else in turn */
function ListInput(props: ValueInputProps) {
  const { schema, read, onChange, label } = props;
  const items = Array.isArray(props.value) ? (props.value as unknown[]) : [];
  const itemSchema = isObject(schema?.items) ? (schema.items as Schema) : undefined;
  const kind = getValueKind(resolveSchema(itemSchema, read));
  const shape = useShape(items, itemSchema, read);
  const takesParts = kind === "object" || kind === "array";

  if (shape.kind === "words" || (shape.kind === "empty" && !takesParts)) {
    return (
      <PlainList
        label={label}
        schema={itemSchema ?? (items.length > 0 ? undefined : { type: "string" })}
        items={items}
        onChange={onChange}
        read={read}
        base={props.base}
        suggestions={Array.isArray(schema?.suggestions) ? schema.suggestions : undefined}
        autoFocus={props.autoFocus}
        isPart={props.isPart}
      />
    );
  }
  if (shape.kind === "table") return <TableInput {...props} value={items} shape={shape} />;
  return <ItemsInput {...props} items={items} itemSchema={itemSchema} />;
}

/** Has the keyboard go on in one of a list's items once it is drawn, such as one just added */
function useNextItem<Element extends HTMLElement>() {
  const ref = React.useRef<Element | null>(null);
  const next = React.useRef<number>(undefined);
  React.useLayoutEffect(() => {
    const index = next.current;
    if (index === undefined) return;
    next.current = undefined;
    const items = ref.current?.querySelectorAll(":scope > [data-sort]");
    const item = items?.[Math.min(index, items.length - 1)];
    if (item) focusFirst(item);
  });
  return [ref, (index: number) => (next.current = index)] as const;
}

const copy = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

/** What can be done with an item, beside it, with the arrow keys leading from one to the next */
function ItemActions(props: {
  noun: string;
  onCopy?: () => void;
  onNest?: () => void;
  onRemove?: () => void;
  children?: React.ReactNode;
  className?: string;
}) {
  const { noun, onCopy, onNest, onRemove } = props;
  const button = (label: string, icon: React.ReactNode, onClick: () => void, keys?: string) => (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      data-tip-keys={keys && (isMac() ? [...keys].join(" ") : keys)}
      {...ASIDE}
      onClick={onClick}
      className={`${ICON_BUTTON_CLASS} with-part`}
    >
      {icon}
    </button>
  );
  return (
    <span
      data-own=""
      onKeyDown={(event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        const actions = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-action]"),
        ];
        const next = step && actions[actions.indexOf(event.target as HTMLElement) + step];
        if (!next) return;
        event.preventDefault();
        next.focus();
      }}
      className={`flex ${props.className || ""}`}
    >
      {props.children}
      {onNest &&
        button(`Add one inside ${noun}`, <EditIcon name="nest" className="h-3.5 w-3.5" />, onNest)}
      {onCopy &&
        button(
          `Duplicate ${noun}`,
          <EditIcon name="duplicate" className="h-3.5 w-3.5" />,
          onCopy,
          DUPLICATE_KEYS,
        )}
      {onRemove &&
        button(`Remove ${noun}`, <Icon name="close" className="h-3.5 w-3.5" />, onRemove)}
    </span>
  );
}

function ItemsInput(props: ValueInputProps & { items: unknown[]; itemSchema?: Schema }) {
  const { items, itemSchema, read, onChange, label } = props;
  const [ref, goTo] = useNextItem<HTMLOListElement>();
  const noun = getText(props.schema?.noun) ?? "item";
  const [shown, more, showAll] = useMost(items, 50);
  const insert = (index: number, ...more: unknown[]) => {
    const place = ref.current?.parentElement;
    showAll();
    onChange([...items.slice(0, index), ...more, ...items.slice(index)]);
    goTo(index);
    // The first of them may have the list be laid out as another
    if (items.length === 0) {
      requestAnimationFrame(() => focusFirst(place?.querySelector("[data-sort]")));
    }
  };
  return (
    <ol ref={ref} className={`${ITEMS_CLASS} w-full`}>
      {shown.map((item, index) => (
        <Item
          key={index}
          noun={nameItem(noun, index, label)}
          number={index + 1}
          canMove={items.length > 1}
          onMove={(from, to) => onChange(moveItem(items, from, to))}
          onCopy={() => insert(index + 1, copy(item))}
          onRemove={() => onChange(items.filter((_, position) => position !== index))}
          insert={(piece) => {
            const more = toItems(piece, itemSchema, read, item);
            return more && { count: more.length, run: () => insert(index + 1, ...more) };
          }}
          label={`${label} ${index + 1}`}
          schema={itemSchema}
          value={item}
          onChange={(next) => onChange(changeAt(items, [index], () => next))}
          read={read}
          base={itemOf(props.base, items, index)}
        />
      ))}
      {more && <li className="col-span-full pt-1">{more}</li>}
      <li className={`col-span-full ${items.length > 0 ? "border-t border-border pt-1.5" : ""}`}>
        {typeof itemSchema?.starts === "function" ? (
          <StartPicker
            noun={noun}
            starts={itemSchema.starts()}
            onChoose={(first) => insert(items.length, first)}
          />
        ) : (
          <AddButton
            className="-ml-1.5"
            onClick={() => insert(items.length, getFirstItem(itemSchema, items, read))}
          >
            Add {noun}
          </AddButton>
        )}
      </li>
    </ol>
  );
}

function Item(
  props: ValueInputProps & {
    noun: string;
    number: number;
    canMove: boolean;
    onMove: (from: number, to: number) => void;
    onCopy: () => void;
    onRemove: () => void;
    insert: Parameters<typeof useItemClip>[0]["insert"];
  },
) {
  const { noun, number, canMove, onMove, onCopy, onRemove, insert, ...input } = props;
  const clip = useItemClip({
    label: noun,
    read: () => [props.value],
    remove: onRemove,
    insert,
  });
  const { item, grip } = useSortable({ label: noun, onMove, look: "loose" });
  const [adder, adderPlace] = useAdder();
  const hasRows = isObject(props.value) && getShape(props.value).kind !== "table";
  return (
    <li
      {...item}
      {...clip}
      data-part="item"
      data-same={isBase(props.base, props.value) || undefined}
      className={ITEM_CLASS}
    >
      {canMove && <Grip {...grip} className="-left-4" />}
      <span className={NUMBER_CLASS}>{number}</span>
      {hasRows ? (
        <ItemRows>
          <ValueInput {...input} isPart depth={0} adder={adder} />
        </ItemRows>
      ) : (
        <div className="col-span-2 min-w-0">
          <ValueInput {...input} isPart adder={adder} />
        </div>
      )}
      <ItemActions
        noun={noun}
        onCopy={onCopy}
        onRemove={onRemove}
        className="absolute -right-18 top-2 w-18 justify-end [li:first-child>&]:top-0"
      >
        {adderPlace}
      </ItemActions>
    </li>
  );
}

/** One more of a list, by what it is about */
function StartPicker(props: {
  noun: string;
  starts: Array<Option & { first: unknown }>;
  onChoose: (first: unknown) => void;
}) {
  return (
    <Picker
      label={`What is the ${props.noun} about?`}
      options={props.starts}
      onChoose={(chosen) =>
        props.onChoose(props.starts.find(({ value }) => value === chosen)!.first)
      }
      className={`-ml-1.5 ${ADD_CLASS}`}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
      Add {props.noun}
    </Picker>
  );
}

type TableShape = Extract<Shape, { kind: "table" }>;

/** What every line of a table goes by */
interface TableOf {
  columns: string[];
  numeric: boolean[];
  /** What an item goes by, which may be one of several, or its own where they have names */
  schemaOf: (item: Value, name?: string) => Schema | undefined;
  /** What it comes to be once something in it is another, which may make it another of several */
  settle: (before: Value, after: Value) => Value;
  read: Read;
  /** By what name an item has more of them within, where it can */
  nest?: string;
  noun: string;
  /** For objects by name: what each is called, and what may be done about that */
  names?: string[];
  onRename?: (index: number, name: string) => void;
  isFixed?: (name: string) => boolean;
  canStay?: (name: string) => boolean;
}

/** What one of them goes by, where they may be one of several kinds */
function findSchema(schema: Schema | undefined, item: Value, read: Read): Schema | undefined {
  const resolved = resolveSchema(schema, read);
  const branches = getBranches(resolved, read);
  return branches ? branches[findBranch(resolved!, item, read)] : resolved;
}

/** What the items of a list go by, which may each be one of several kinds */
function goBy(schema: Schema | undefined, read: Read): Pick<TableOf, "schemaOf" | "settle"> {
  const itemSchema = resolveSchema(schema, read);
  const branches = getBranches(itemSchema, read);
  return {
    schemaOf: (item) => findSchema(itemSchema, item, read),
    settle: (before, after) =>
      branches ? (settleBranch(itemSchema!, before, after, read) as Value) : after,
  };
}

/** Where a schema has items hold others like themselves, the name it has for that */
function getNest(schema: Schema | undefined, read: Read): string | undefined {
  const properties = getProperties(schema);
  const nested = Object.keys(properties).filter((key) => {
    const list = resolveSchema(properties[key], read);
    const inner = getProperties(resolveSchema(list?.items as Schema | undefined, read));
    return (
      getValueKind(list) === "array" && Object.keys(inner).some((name) => has(properties, name))
    );
  });
  return nested.length === 1 ? nested[0] : undefined;
}

/**
 * One more line of a table, with what it cannot do without and what it goes by. The rest has a
 * place to be said in, where nothing is better than whatever would stand for it.
 */
function getFirstLine(schema: Schema | undefined, items: Value[], read: Read): Value {
  const item = getFirstItem(schema, items, read) as Value;
  const said = findSchema(schema, item, read);
  const [properties, required] = [getProperties(said), getRequired(said)];
  const canWait = (key: string) => has(properties, key) && !required.includes(key);
  return Object.fromEntries(
    Object.entries(item).filter(([key], index) => index === 0 || !canWait(key)),
  );
}

/** Objects that are alike, a line each and all of it to be typed in */
function TableInput(props: ValueInputProps & { shape: TableShape }) {
  const { schema, read, onChange, label } = props;
  const { names } = props.shape;
  // What was asked for has its column before anything is said in it
  const [asked, setAsked] = React.useState<string[]>([]);
  const columns = [...new Set([...props.shape.columns, ...asked])];
  const value = props.value as Value | Value[];
  const items = (names ? Object.values(value) : value) as Value[];
  const properties = names ? getProperties(schema) : {};
  const itemSchema = resolveSchema(
    names ? (additional(schema) ?? properties[names[0]]) : (schema?.items as Schema | undefined),
    read,
  );
  const nest = props.shape.nest ?? (names ? undefined : getNest(itemSchema, read));
  const everything = listNested(items, nest);
  const numeric = columns.map((column) => isNumeric(everything, column));
  const noun = getText(schema?.noun) ?? "item";
  const required = getRequired(schema);
  const branches = getBranches(itemSchema, read);
  const by = goBy(itemSchema, read);
  const schemaOf = (item: Value, name?: string) =>
    name !== undefined && has(properties, name)
      ? resolveSchema(properties[name], read)
      : by.schemaOf(item);
  const [shown, more, showAll] = useMost(items, 50);
  const setItems = (next: Value[]) => {
    if (next.length > items.length) showAll();
    onChange(names ? Object.fromEntries(next.map((item, index) => [names[index], item])) : next);
  };
  const schemas =
    names || branches ? shown.map((item, index) => schemaOf(item, names?.[index])) : [itemSchema];
  const own: Record<string, Schema> = Object.assign({}, ...schemas.map(getProperties));
  const left = Object.keys(own).filter((key) => !columns.includes(key) && key !== nest);
  const canSayAnything = schemas.some(isOpenEnded);
  const canAddColumn = left.length > 0 || canSayAnything;
  const [ref, goTo] = useNextItem<HTMLDivElement>();
  const table: TableOf = {
    columns,
    numeric,
    ...by,
    schemaOf,
    read,
    nest,
    noun,
    names,
    isFixed: (name) => has(properties, name),
    canStay: (name) => required.includes(name),
    onRename: (index, name) => onChange(renameKey(value as Value, names![index], name)),
  };

  return (
    <div className="w-full min-w-0">
      <TableFrame
        label={label}
        template={getColumnWidths(columns, everything, names && "max-content")}
        isPinned={isBrief(names ?? everything.map((item) => item[columns[0]]))}
        isOuter={props.isOuter}
      >
        <div role="row" className={TABLE_HEAD_CLASS}>
          {names && (
            <span role="columnheader" aria-label="Name" className={getCellClass(false, true)} />
          )}
          {columns.map((column, position) => (
            <span
              key={column}
              role="columnheader"
              data-tip={describe(own[column])}
              className={getCellClass(numeric[position], !names && position === 0)}
            >
              {column}
            </span>
          ))}
          {canAddColumn && (
            // Over a first column that stays in view, which reaches as far as this
            <span className="relative z-[3] -my-1 -ml-6 self-center">
              <Picker
                label="Add a property to one of them"
                tip="Add another property"
                options={left.map((key) => ({
                  value: key,
                  detail: getText(own[key]?.description),
                }))}
                create={canSayAnything ? toCreate([...columns, nest ?? ""]) : undefined}
                empty="Type its name"
                onChoose={(key) => {
                  const at = shown.findIndex((item, index) =>
                    canSay(schemaOf(item, names?.[index]), key),
                  );
                  flushSync(() => setAsked([...asked, key]));
                  const cell = getPartLabel(getRowLabel(label, names?.[at] ?? at + 1), key);
                  const place = ref.current?.querySelector(`[data-name="${CSS.escape(cell)}"]`);
                  const control = sayFirst(place);
                  if (!control?.matches("[data-set]")) return;
                  control.click();
                  // What has parts of its own is said in a layer of its own
                  sayFirst(place);
                }}
                className={`${ICON_BUTTON_CLASS} focus-visible:ring-inset`}
              >
                <Icon name="plus" className="h-3.5 w-3.5" />
              </Picker>
            </span>
          )}
        </div>
        <TableRows
          innerRef={ref}
          goTo={goTo}
          table={table}
          label={label}
          items={shown}
          onChange={(next) => setItems([...next, ...items.slice(shown.length)])}
          onRemoveNamed={
            names &&
            ((index) => onChange(changeAt(value, [names[index]], () => undefined) as Value))
          }
          depth={0}
          base={props.base}
        />
        {more && <div className="col-span-full border-t border-border px-4 py-1.5">{more}</div>}
      </TableFrame>
      <div className={`empty:hidden ${props.isOuter ? "-mb-1 mt-4 [.card_&]:mt-1" : "pt-0.5"}`}>
        {names ? (
          <NameAdder
            noun={noun}
            taken={names}
            offered={Object.keys(properties).filter((name) => !names.includes(name))}
            canName={isOpenEnded(schema)}
            onAdd={(name) => {
              showAll();
              onChange({ ...(value as Value), [name]: getFirstLine(itemSchema, items, read) });
              goTo(items.length);
            }}
          />
        ) : (
          <AddButton
            className="-ml-1.5"
            onClick={() => {
              setItems([...items, getFirstLine(itemSchema, items, read)]);
              goTo(items.length);
            }}
          >
            Add {noun}
          </AddButton>
        )}
      </div>
    </div>
  );
}

/** One more by name, which is said first as nothing can be kept without it */
function NameAdder(props: {
  noun: string;
  taken: string[];
  offered: string[];
  canName: boolean;
  onAdd: (name: string) => void;
}) {
  const { noun, offered } = props;
  if (!props.canName && offered.length === 0) return null;
  return (
    <Picker
      label={`What is the ${noun} called?`}
      options={offered.map((name) => ({ value: name }))}
      create={props.canName ? toCreate(props.taken) : undefined}
      empty="Type its name"
      onChoose={props.onAdd}
      className={`-ml-1.5 ${ADD_CLASS}`}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
      Add {noun}
    </Picker>
  );
}

interface TableRowsProps {
  table: TableOf;
  label: string;
  items: Value[];
  onChange: (items: Value[]) => void;
  onRemoveNamed?: (index: number) => void;
  depth: number;
  /** Puts one after the item that these are in */
  onLift?: (index: number) => void;
  innerRef?: React.Ref<HTMLDivElement>;
  goTo?: (index: number) => void;
  base?: Base;
}

function TableRows(props: TableRowsProps) {
  const { items, onChange, onLift, table, depth } = props;
  const { nest } = table;
  const [ownRef, goToOwn] = useNextItem<HTMLDivElement>();
  const goTo = props.goTo ?? goToOwn;
  const set = (next: Value[], focused?: number) => {
    onChange(next);
    if (focused !== undefined) goTo(focused);
  };
  const insert = (after: number, more: Value[]) =>
    set([...items.slice(0, after + 1), ...more, ...items.slice(after + 1)], after + 1);
  const shift: Shift | undefined =
    nest === undefined || table.names
      ? undefined
      : {
          can: (from, to, by) =>
            by < 0
              ? Boolean(onLift)
              : by > 0 && to > 0 && canHold(table, moveItem(items, from, to)[to - 1], items[from]),
          run: (from, to, by) =>
            by < 0 ? onLift!(from) : onChange(putInside(items, nest, from, to)),
        };
  return (
    <div
      ref={props.innerRef ?? ownRef}
      role="rowgroup"
      className="col-span-full grid grid-cols-subgrid"
    >
      {items.map((item, index) => {
        const name = table.names?.[index];
        const canGo = name === undefined || !table.canStay?.(name);
        return (
          <TableRow
            key={index}
            table={table}
            label={getRowLabel(props.label, name ?? index + 1)}
            index={index}
            item={item}
            depth={depth}
            base={name === undefined ? itemOf(props.base, items, index) : partOf(props.base, name)}
            canMove={(items.length > 1 || Boolean(onLift)) && name === undefined}
            onMove={(from, to) => onChange(moveItem(items, from, to))}
            shift={shift}
            onLift={(position, isKeptEmpty) =>
              onChange(putOutside(items, nest!, index, position, isKeptEmpty))
            }
            onChange={(next) => onChange(changeAt(items, [index], () => next) as Value[])}
            onCopy={name === undefined ? () => insert(index, [copy(item) as Value]) : undefined}
            insert={(piece) => {
              const more = toItems(piece, table.schemaOf(item, name), table.read, item);
              if (!more || name !== undefined) return undefined;
              return { count: more.length, run: () => insert(index, more as Value[]) };
            }}
            onRemove={
              canGo
                ? () =>
                    props.onRemoveNamed
                      ? props.onRemoveNamed(index)
                      : onChange(items.filter((_, position) => position !== index))
                : undefined
            }
          />
        );
      })}
    </div>
  );
}

function TableRow(props: {
  table: TableOf;
  label: string;
  index: number;
  item: Value;
  depth: number;
  canMove: boolean;
  onMove: (from: number, to: number) => void;
  shift: Shift | undefined;
  onLift: (position: number, isKeptEmpty: boolean) => void;
  onChange: (item: Value) => void;
  onCopy?: () => void;
  onRemove?: () => void;
  insert: Parameters<typeof useItemClip>[0]["insert"];
  base?: Base;
}) {
  const { table, label, index, item, depth, onChange, base } = props;
  const { columns, numeric, read, nest, names } = table;
  const schema = table.schemaOf(item, names?.[index]);
  const properties = getProperties(schema);
  const required = getRequired(schema);
  const { item: sorted, grip } = useSortable({ label, onMove: props.onMove, shift: props.shift });
  const inner = nest !== undefined && Array.isArray(item[nest]) ? (item[nest] as Value[]) : [];
  // Those within may be of another kind than what they are in, and hold no more of them
  const within = nest === undefined ? undefined : getWithin(schema, nest, read);
  const [innerRef, goToInner] = useNextItem<HTMLDivElement>();
  const noun = names?.[index] ?? `${table.noun} ${index + 1}`;
  const clip = useItemClip({
    label: noun,
    read: () => (names ? { [names[index]]: item } : [item]),
    remove: props.onRemove,
    insert: props.insert,
  });
  const canName = names && !table.isFixed?.(names[index]);
  const setInner = (next: Value[]) =>
    onChange(
      changeAt(item, [nest!], () =>
        next.length > 0 || required.includes(nest!) ? next : undefined,
      ) as Value,
    );

  return (
    <div {...sorted} {...clip} className="relative col-span-full grid grid-cols-subgrid">
      {props.canMove && <Grip {...grip} className="in-table" dotsClassName="mt-1.5" />}
      <div role="row" data-part="row" className={TABLE_ROW_CLASS}>
        {names && (
          <span role="rowheader" className={`${getCellClass(false, true)} font-mono text-muted`}>
            <PartName
              name={names[index]}
              taken={names}
              onRename={canName ? (name) => table.onRename!(index, name) : undefined}
            />
          </span>
        )}
        {columns.map((column, position) => (
          <TableCell
            key={column}
            name={column}
            label={getPartLabel(label, column)}
            schema={getOwn(properties, column) ?? additional(schema)}
            value={item[column]}
            isLeftOut={!has(item, column)}
            canSay={canSay(schema, column)}
            isRequired={required.includes(column)}
            isNumeric={numeric[position]}
            isFirst={!names && position === 0}
            style={position === 0 && depth > 0 ? getStep(depth) : undefined}
            read={read}
            base={partOf(base, column)}
            onChange={(next) =>
              onChange(table.settle(item, changeAt(item, [column], () => next) as Value))
            }
          />
        ))}
        <ItemActions
          noun={noun}
          className="-my-1 self-center"
          onCopy={props.onCopy}
          onRemove={props.onRemove}
          onNest={
            nest === undefined || !canSay(schema, nest)
              ? undefined
              : () => {
                  const like = inner.length > 0 ? inner : [omit(item, nest)];
                  setInner([...inner, getFirstLine(within, like, read)]);
                  goToInner(inner.length);
                }
          }
        />
      </div>
      {inner.length > 0 && (
        <TableRows
          innerRef={innerRef}
          goTo={goToInner}
          table={{ ...table, ...goBy(within, read) }}
          label={label}
          items={inner}
          onChange={setInner}
          onLift={(position) => props.onLift(position, required.includes(nest!))}
          depth={depth + 1}
          base={partOf(base, nest!)}
        />
      )}
    </div>
  );
}

/** What an item says under one name, or a place to say it */
function TableCell(
  props: ValueInputProps & {
    name: string;
    isLeftOut: boolean;
    canSay: boolean;
    isRequired: boolean;
    isNumeric: boolean;
    isFirst: boolean;
    style?: React.CSSProperties;
  },
) {
  const { name, isLeftOut, isNumeric, isFirst, style, ...cell } = props;
  const { value } = cell;
  const remove = props.isRequired ? undefined : () => cell.onChange(undefined);
  const { place, ask } = useAsked(value, remove);
  return (
    <span
      {...place}
      role="cell"
      data-cell=""
      data-name={cell.label}
      data-same={isBase(cell.base, value) || undefined}
      // With nothing left in it to delete, it goes itself
      onKeyDown={(event) => {
        const { currentTarget: cell, target } = event;
        const isDelete = event.key === "Backspace" || event.key === "Delete";
        if (isLeftOut || !remove || !isDelete || event.repeat) return;
        // What opened from it is not in it
        if ((target as HTMLInputElement).value || !cell.contains(target as Node)) return;
        event.preventDefault();
        flushSync(remove);
        focusFirst(cell);
      }}
      // A few words take lines of their own, which what leaves them out would come below
      className={`${getCellClass(isNumeric, isFirst)} ${Array.isArray(value) ? "flex items-start" : ""}`}
      style={style}
    >
      {isLeftOut ? (
        props.canSay && (
          <Unsaid
            {...cell}
            schema={cell.schema ?? { type: isNumeric ? "number" : "string" }}
            onAsk={ask}
          />
        )
      ) : hasParts(value) ? (
        <LargeValue {...cell} />
      ) : (
        <ValueInput {...cell} isPart isQuiet block={false} />
      )}
      {!isLeftOut && remove && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Leave out ${name}`}
          aria-keyshortcuts="Delete"
          data-tip={`Leave out ${name}`}
          onClick={remove}
          className="with-cell in-hand -mr-6 ml-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded align-middle text-faint outline-none hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Icon name="minus" className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

/** What an item holds under a name goes by, where that is a list */
const getWithin = (schema: Schema | undefined, nest: string, read: Read) =>
  resolveSchema(getProperties(schema)[nest], read)?.items as Schema | undefined;

/** Whether an item may be put in another, with all that it holds itself */
function canHold({ nest, read, schemaOf }: TableOf, holder: Value, item: Value): boolean {
  const schema = schemaOf(holder);
  if (!canSay(schema, nest!)) return false;
  const inner = Array.isArray(item[nest!]) ? (item[nest!] as Value[]) : [];
  if (inner.length === 0) return true;
  const within = goBy(getWithin(schema, nest!, read), read);
  return canSay(within.schemaOf(item), nest!);
}

/** Too much for a cell, other than words */
const hasParts = (value: unknown) => {
  const { kind } = getShape(value);
  return kind !== "plain" && kind !== "words" && !(Array.isArray(value) && value.length === 0);
};

/** A value too large for its place, as short as there is room for, and in full in a layer over it */
export function LargeValue(props: Omit<ValueInputProps, "block"> & { initiallyOpen?: boolean }) {
  const { initiallyOpen, ...input } = props;
  const floating = useFloating(initiallyOpen);
  const { kind } = getShape(readJson(props.value) ?? props.value);
  const isWide = kind === "table" || kind === "items";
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
        className={`${isWide ? "w-[44rem]" : "w-[32rem]"} max-w-[calc(100vw-1rem)]`}
      >
        <p className="caption border-b border-border px-4 py-2 font-mono">{props.label}</p>
        <div className="min-h-0 overflow-y-auto">
          <ValueFrame {...input} isFloating />
        </div>
      </Floating>
    </>
  );
}

/** A value with parts while it is changed, in the box that it is read in, as parts or as JSON */
export function ValueFrame(
  props: ValueInputProps & {
    isFloating?: boolean;
    /** What else stands there */ corner?: React.ReactNode;
  },
) {
  const { isFloating, corner, ...input } = props;
  const { value, onChange, label } = props;
  const [look] = useValueLook();
  const isText = typeof value === "string";
  const isOneBlock =
    isText && !readJson(value) && getValueKind(resolveSchema(props.schema, props.read)) !== "json";
  if (isOneBlock) {
    return (
      <div className={isFloating ? "p-4" : ""}>
        <ValueInput {...input} block />
      </div>
    );
  }
  const isWritten = look === "json" || (isText && !readJson(value));
  const isPlainList = Array.isArray(value) && value.every(isPlain) && value.length > 0;
  return (
    <div
      data-value=""
      style={getIcons((isPlainList ? 0 : 2) + (corner ? 1 : 0))}
      className={
        isFloating
          ? "group/value @container relative px-4 py-3"
          : `${VALUE_FRAME_CLASS} ${isWritten ? "transition-shadow focus-within:ring-1 focus-within:ring-accent" : ""}`
      }
    >
      {isWritten && !isPlainList ? (
        <JsonInput
          isBare
          label={label}
          value={value}
          onChange={onChange}
          autoFocus={props.autoFocus}
          asText={isText}
        />
      ) : (
        <ValueInput {...input} isOuter={!isFloating} />
      )}
      {isPlainList ? (
        corner && <div className={CORNER_CLASS}>{corner}</div>
      ) : (
        <ValueCorner value={value} isKept>
          {corner}
        </ValueCorner>
      )}
    </div>
  );
}
