import * as React from "react";
import { createPortal } from "react-dom";

import { CodeEditor, type CodeSegment } from "../components/codeEditor";
import { ColorSwatch, isColor } from "../components/colorSwatch";
import { Icon } from "../components/icons";
import { TOKEN_CLASSES } from "../components/trees";
import { moveItem } from "./arrange";
import {
  ADD_CLASS,
  AddButton,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  NumberText,
  Picker,
  TypedText,
  WITH_ROW_CLASS,
  type Option,
} from "./parts";
import {
  findBranch,
  getBranches,
  getChoices,
  getFirstValue,
  getValueKind,
  isChoice,
  resolveSchema,
  shapeOf,
  type Read,
  type Schema,
} from "./schemas";
import { SortableRow, SortableWord } from "./sortable";
import { changeAt, equal, isObject } from "./values";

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
  /** Within another value, where what can be added to it takes less room */
  isPart?: boolean;
  /** Beside the name of this value, for what adds to it: see `useAdder` */
  adder?: HTMLElement | null;
  /** What stands there for a choice that was not made */
  empty?: React.ReactNode;
}

/**
 * What changes a value, by what its schema takes: a switch, a list to choose from, a number, a
 * date, text, or an object or a list made of those. Without a schema that says so, it is JSON.
 */
export function ValueInput(props: ValueInputProps) {
  const { value, onChange, label, autoFocus, read, block } = props;
  const resolved = resolveSchema(shapeOf(props.schema, value), read);
  // In a test, what a matrix fills in is written as text, whatever it comes to. An object in place
  // of anything else says where the value comes from, as a limit that a variable sets.
  const isOther = isTemplate(value) || (isObject(value) && !takesObject(resolved));
  const schema = isOther ? undefined : resolved;
  const choices = getChoices(schema);
  const kind = getValueKind(schema) ?? guessKind(value);

  if (getBranches(schema, read)) return <UnionInput {...props} schema={schema!} />;
  if (choices) return <ChoiceInput {...props} schema={schema} choices={choices} />;
  if (kind === "boolean") return <BooleanInput label={label} value={value} onChange={onChange} />;
  if (kind === "number") {
    const isWhole = schema?.type === "integer";
    return (
      <NumberText
        label={label}
        value={typeof value === "number" ? value : undefined}
        onChange={onChange}
        parse={(typed) => parseNumber(typed, isWhole)}
        takes={isWhole ? "A whole number" : "A number"}
        autoFocus={autoFocus}
        className="font-mono text-xs leading-5"
      />
    );
  }
  if (kind === "date") {
    return <DateInput {...props} withTime={schema?.format !== "date"} />;
  }
  const saysParts = isObject(schema?.properties) || isObject(schema?.additionalProperties);
  if (kind === "object" && (saysParts || isFlat(value))) {
    return <ObjectInput {...props} schema={schema} />;
  }
  if (kind === "array" && (isObject(schema?.items) || isPlainList(value))) {
    return <ListInput {...props} schema={schema} />;
  }
  const isLarge = isObject(value) || Array.isArray(value);
  if (isLarge || kind === "object" || kind === "array" || kind === "json" || kind === "any") {
    return (
      <JsonInput
        label={label}
        value={value}
        onChange={onChange}
        autoFocus={Boolean(autoFocus)}
        asText={kind === "json" && !isLarge}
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
        placeholder={block ? "Empty" : "text"}
        multiline={block}
        autoFocus={autoFocus}
        // In a cell it is as bright or as quiet as its column
        className={`font-mono text-xs leading-5 ${block === false ? "" : "text-text"}`}
      />
    </span>
  );
}

/** One of several kinds of value, changed as the one it is, with the others a press away */
function UnionInput(props: ValueInputProps & { schema: Schema }) {
  const { schema, value, read, onChange } = props;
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
  const input = <ValueInput {...props} schema={branches[chosen]} />;
  // Told apart by what they say, they are chosen by saying it
  if (new Set(kinds).size === 1 && kinds[0] === "object") return input;
  const isWide = props.block || kinds[chosen] === "object" || kinds[chosen] === "array";
  return (
    <span className={`flex min-w-0 max-w-full items-start gap-1.5 ${isWide ? "w-full" : ""}`}>
      <span className={isWide ? "grid min-w-0 flex-1" : "flex min-w-0"}>{input}</span>
      <Picker
        label="What kind of value is it?"
        options={names.map((name, index) => ({ value: String(index), label: name }))}
        chosen={[String(chosen)]}
        onChoose={(next) => {
          if (Number(next) !== chosen) onChange(getFirstValue(branches[Number(next)], read));
        }}
        className={`${INLINE_BUTTON_CLASS} ${WITH_ROW_CLASS} text-xs leading-5 text-faint ${props.block ? "self-center" : ""}`}
      >
        {names[chosen]}
        <Icon name="chevronDown" className="h-3 w-3 shrink-0" />
      </Picker>
    </span>
  );
}

/** A type to go by where no schema gives one */
function guessKind(value: unknown) {
  if (Array.isArray(value)) return "array";
  if (value !== null && typeof value === "object") return "object";
  const type = typeof value;
  return type === "boolean" || type === "number" ? type : "string";
}

const takesObject = (schema: Schema | undefined) =>
  ["object", "json", "any", undefined].includes(getValueKind(schema));
const isTemplate = (value: unknown) => typeof value === "string" && value.includes("${{");
const isPlain = (value: unknown) => value === null || typeof value !== "object";
const isFlat = (value: unknown) => isObject(value) && Object.values(value).every(isPlain);
const isPlainList = (value: unknown) => Array.isArray(value) && value.every(isPlain);

function parseNumber(typed: string, isWhole: boolean) {
  const text = typed.trim();
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return undefined;
  const number = Number(text);
  // Beyond what a number can hold it would be written down as another one
  if (/^-?\d+$/.test(text) && !Number.isSafeInteger(number)) return undefined;
  return Number.isFinite(number) && (!isWhole || Number.isInteger(number)) ? number : undefined;
}

/** True or false, which the other one is always a press away from */
export function BooleanInput(props: {
  label: string;
  value: unknown;
  onChange: (value: boolean) => void;
}) {
  const isOn = props.value === true;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={props.label}
      data-tip={`Change to ${!isOn}`}
      onClick={() => props.onChange(!isOn)}
      className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-5 text-text`}
    >
      {String(isOn)}
    </button>
  );
}

function ChoiceInput(props: ValueInputProps & { choices: unknown[] }) {
  const { choices, value } = props;
  const texts = choices.map((choice) =>
    typeof choice === "string" ? choice : JSON.stringify(choice),
  );
  const chosen = choices.findIndex((choice) => equal(choice, value));
  if (choices.length === 1 && chosen === 0) {
    return <span className="font-mono text-xs leading-5 text-text">{texts[0]}</span>;
  }
  return (
    <Picker
      label={props.label}
      options={texts.map((text) => ({ value: text }))}
      chosen={chosen < 0 ? [] : [texts[chosen]]}
      onChoose={(text) =>
        props.onChange(texts.includes(text) ? choices[texts.indexOf(text)] : text)
      }
      create={props.schema?.isOpen ? (typed) => `Use ${typed}` : undefined}
      initiallyOpen={Boolean(props.autoFocus) && value === undefined}
      className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-5 ${
        isChoice(choices, value) ? "text-text" : "text-faint"
      }`}
    >
      {value === undefined || (value === "" && chosen < 0) ? (
        (props.empty ?? "choose")
      ) : (
        <span className="min-w-0 truncate">
          <ColorSwatch value={value} />
          {typeof value === "string" ? value : JSON.stringify(value)}
        </span>
      )}
      <Icon name="chevronDown" className="h-3 w-3 shrink-0 text-faint" />
    </Picker>
  );
}

/** A time in the hours of whoever reads it, as a field of the browser takes one */
const toLocal = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString();

/**
 * The browser's own picker, which knows how its reader writes dates. The file has them in UTC, and
 * so has the field unless what is beside it is in the reader's own time.
 */
export function DateInput(props: {
  label: string;
  value: unknown;
  onChange: (value: string) => void;
  withTime?: boolean;
  isLocal?: boolean;
  autoFocus?: boolean | number | "all";
}) {
  const { withTime = true, isLocal } = props;
  const text = typeof props.value === "string" ? props.value : "";
  const time = Date.parse(text);
  const iso = Number.isNaN(time) ? "" : isLocal ? toLocal(time) : new Date(time).toISOString();
  // What the field has while it is typed in, until something else becomes the value
  const [last, setLast] = React.useState<{ typed: string; value: unknown }>();

  return (
    <span className={`${INLINE_FIELD_CLASS} items-baseline gap-1 text-xs leading-5`}>
      <input
        type={withTime ? "datetime-local" : "date"}
        aria-label={props.label}
        autoFocus={Boolean(props.autoFocus)}
        value={last && last.value === props.value ? last.typed : iso.slice(0, withTime ? 16 : 10)}
        onChange={(event) => {
          const typed = event.target.value;
          // Taken apart, or with only the first digits of its year, it is no date to write down
          const isWhole = /^[1-9]/.test(typed);
          const day = isWhole && isLocal ? new Date(typed).toISOString().slice(0, 16) : typed;
          const value = !isWhole ? props.value : withTime ? `${day}:00Z` : day;
          setLast({ typed, value });
          if (isWhole) props.onChange(value as string);
        }}
        onBlur={() => setLast(undefined)}
        className="bg-transparent font-mono text-text outline-none dark:[color-scheme:dark]"
      />
      {withTime && !isLocal && <span className="text-faint">UTC</span>}
    </span>
  );
}

/** A colour is its swatch, which opens the browser's own way to choose another */
function ColorInput(props: { label: string; value: string; onChange: (value: string) => void }) {
  const isHex = /^#[0-9a-f]{6}$/i.test(props.value);
  if (!isHex) return <ColorSwatch value={props.value} />;
  return (
    <label className="relative inline-flex cursor-pointer items-center self-start leading-5">
      <ColorSwatch value={props.value} />
      <input
        type="color"
        aria-label={`${props.label}, as a colour`}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
      <span className="w-0">{"\u200b"}</span>
    </label>
  );
}

/** Each property on a line of its own, and those that are left out a press away */
function ObjectInput(props: ValueInputProps) {
  const { schema, read, onChange } = props;
  const value = isObject(props.value) ? props.value : {};
  const properties = (isObject(schema?.properties) ? schema.properties : {}) as Record<
    string,
    Schema
  >;
  const required = Array.isArray(schema?.required) ? schema.required.map(String) : [];
  const [added, setAdded] = React.useState<string>();
  // In the order its schema has them, then whatever else there is
  const keys = [
    ...Object.keys(properties).filter((key) => key in value || required.includes(key)),
    ...Object.keys(value).filter((key) => !(key in properties)),
  ];
  const left = Object.keys(properties).filter((key) => !keys.includes(key));
  const isOpenEnded = !isObject(schema?.properties) || schema?.additionalProperties !== undefined;

  const isIcon = Boolean(props.isPart) && keys.length > 0;
  const add = (left.length > 0 || isOpenEnded) && (
    <Picker
      label="Add a property"
      options={left.map((key) => ({
        value: key,
        detail: getText(properties[key]?.description),
      }))}
      create={isOpenEnded ? (typed) => `Add ${typed}` : undefined}
      empty="Type its name"
      onChoose={(key) => {
        setAdded(key);
        onChange({
          ...value,
          [key]: getFirstValue(properties[key] ?? additional(schema), read),
        });
      }}
      tip={isIcon ? "Add property" : undefined}
      className={isIcon ? `with-part ${ICON_BUTTON_CLASS}` : `-ml-1.5 ${ADD_CLASS}`}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
      {!isIcon && "Add property"}
    </Picker>
  );

  return (
    <div className="@container w-full min-w-0 space-y-1">
      {keys.map((key) => (
        <Property
          key={key}
          name={key}
          label={`${props.label} › ${key}`}
          schema={properties[key] ?? additional(schema)}
          value={value[key]}
          onChange={(next) => onChange(changeAt(value, [key], () => next))}
          onRemove={
            required.includes(key)
              ? undefined
              : () => onChange(changeAt(value, [key], () => undefined))
          }
          read={read}
          autoFocus={added === key}
        />
      ))}
      {isIcon && props.adder ? createPortal(add, props.adder) : add}
    </div>
  );
}

/** A place beside a value's name for what adds to it, which has a line of its own otherwise */
export function useAdder(): [HTMLElement | null, React.ReactNode] {
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  return [element, <span ref={setElement} data-adder="" className="inline-flex align-top" />];
}

function Property(props: ValueInputProps & { name: string; onRemove?: () => void }) {
  const { name, onRemove, ...input } = props;
  const { value } = props;
  const [adder, adderPlace] = useAdder();
  // What has parts of its own goes below its name, unless there is room beside it, which one
  // thing after another soon runs out of
  const isDeep = value !== null && typeof value === "object" && !isPlainList(value);
  const isBeside = isDeep && !Array.isArray(value);
  return (
    <div
      data-part="property"
      data-deep={isBeside || undefined}
      className="grid min-w-0 grid-cols-[minmax(4rem,8rem)_minmax(0,1fr)_1.5rem] items-start gap-x-4 gap-y-0.5 @lg:grid-cols-[minmax(6rem,11rem)_minmax(0,1fr)_1.5rem]"
    >
      <span
        className={`min-w-0 font-mono text-xs leading-6 text-muted [overflow-wrap:anywhere] ${isDeep ? "col-span-2" : ""} ${isBeside ? "@lg:col-span-1" : ""}`}
      >
        {name}
        {isBeside && adderPlace}
      </span>
      <span
        className={`flex min-h-6 min-w-0 items-center ${isDeep ? "order-1 col-span-3" : ""} ${isBeside ? "border-l border-edge pl-3 @lg:order-none @lg:col-span-1 @lg:border-0 @lg:pl-0" : ""}`}
      >
        <ValueInput isPart {...input} adder={adder} />
      </span>
      {onRemove && <RemoveButton ofPart label={`Remove ${name}`} onClick={onRemove} />}
    </div>
  );
}

const additional = (schema: Schema | undefined) =>
  isObject(schema?.additionalProperties) ? (schema.additionalProperties as Schema) : undefined;
const getText = (value: unknown) => (typeof value === "string" ? value : undefined);

export function RemoveButton(props: {
  label: string;
  onClick: () => void;
  className?: string;
  /** Shows with the part that is pointed at, and with none of those around it: see `with-part` */
  ofPart?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      data-tip={props.label}
      onClick={props.onClick}
      className={`${ICON_BUTTON_CLASS} ${props.ofPart ? "with-part" : WITH_ROW_CLASS} ${props.className || ""}`}
    >
      <Icon name="close" className="h-3.5 w-3.5" />
    </button>
  );
}

/** Values one after another, or objects each in a block */
function ListInput(props: ValueInputProps) {
  const { schema, read, onChange, label } = props;
  const items = Array.isArray(props.value) ? props.value : [];
  const itemSchema = isObject(schema?.items) ? (schema.items as Schema) : { type: "string" };
  const kind = getValueKind(resolveSchema(itemSchema, read));
  const noun = getText(schema?.noun) ?? "item";

  if (kind !== "object" && kind !== "array" && isPlainList(items)) {
    return (
      <PlainList
        label={label}
        schema={itemSchema}
        items={items}
        onChange={onChange}
        read={read}
        suggestions={Array.isArray(schema?.suggestions) ? schema.suggestions : undefined}
        autoFocus={props.autoFocus}
      />
    );
  }

  return (
    <div className="w-full min-w-0 space-y-3">
      {items.map((item, index) => (
        <ListItem
          key={index}
          noun={`${noun} ${index + 1}`}
          canMove={items.length > 1}
          onMove={(from, to) => onChange(moveItem(items, from, to))}
          onRemove={() => onChange(items.filter((_, position) => position !== index))}
          label={`${label} ${index + 1}`}
          schema={itemSchema}
          value={item}
          onChange={(next) => onChange(changeAt(items, [index], () => next))}
          read={read}
        />
      ))}
      {typeof itemSchema.starts === "function" ? (
        <StartPicker
          noun={noun}
          starts={itemSchema.starts()}
          onChoose={(first) => onChange([...items, first])}
        />
      ) : (
        <AddButton
          className="-ml-1.5"
          onClick={() => onChange([...items, getFirstValue(itemSchema, read)])}
        >
          Add {noun}
        </AddButton>
      )}
    </div>
  );
}

function ListItem(
  props: ValueInputProps & {
    noun: string;
    canMove: boolean;
    onMove: (from: number, to: number) => void;
    onRemove: () => void;
  },
) {
  const { noun, canMove, onMove, onRemove, ...input } = props;
  const [adder, adderPlace] = useAdder();
  return (
    <SortableRow
      label={noun}
      canMove={canMove}
      onMove={onMove}
      part="item"
      className="ml-4 flex items-start border-l border-edge pl-3"
    >
      <div className="min-w-0 flex-1">
        <ValueInput isPart {...input} adder={adder} />
      </div>
      {/* Apart from what removes a property, which can be right beside it */}
      <span data-actions="" className="ml-2 flex">
        {adderPlace}
        <RemoveButton ofPart label={`Remove ${noun}`} onClick={onRemove} />
      </span>
    </SortableRow>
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

/**
 * Words, numbers and the like in a row. Each can be typed over or dragged to another place, and one
 * emptied is one less.
 * Pasting several, separated by commas or lines, adds them all.
 */
export function PlainList(props: {
  label: string;
  schema: Schema | undefined;
  items: unknown[];
  onChange: (items: unknown[]) => void;
  read: Read;
  /** Values likely to be wanted, though others are as good */
  suggestions?: unknown[];
  /** What adding one is called, where they have a name */
  adder?: string;
  autoFocus?: boolean | number | "all";
}) {
  const { items, onChange, read, adder = "Add a value" } = props;
  const schema = resolveSchema(props.schema, read);
  const choices = getChoices(schema);
  const kind = getValueKind(schema) ?? guessKind(items[0]);
  const [draft, setDraft] = React.useState("");
  const offered = choices ?? props.suggestions;

  /** What was typed, as the list has its values */
  const parse = (text: string): unknown => {
    if (kind === "number") return parseNumber(text, schema?.type === "integer");
    if (kind === "boolean") return { true: true, false: false }[text.toLowerCase()];
    // A place in a list among names
    if (Array.isArray(schema?.type) && /^\d+$/.test(text)) return Number(text);
    return text;
  };
  const add = (typed: string) => {
    const parts = typed
      .split(/[,\n]/)
      .map((part) => part.trim())
      .filter(Boolean);
    const next = parts.map(parse).filter((value) => value !== undefined && !isChoice(items, value));
    if (next.length > 0) onChange([...items, ...next]);
    // What is none of its kind stays, to be typed over
    setDraft(parts.filter((part) => parse(part) === undefined).join(" "));
  };
  const isRefused = draft.trim() !== "" && parse(draft.trim()) === undefined;
  const texts = items.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));

  return (
    <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
      {items.map((_, index) => (
        <SortableWord
          key={index}
          label={texts[index]}
          canMove={items.length > 1}
          onMove={(from, to) => onChange(moveItem(items, from, to))}
          className="inline-flex max-w-full items-center rounded bg-raised pl-1.5 font-mono text-xs leading-6 text-text focus-within:ring-1 focus-within:ring-accent"
        >
          {offered ? (
            <span className="min-w-0 [overflow-wrap:anywhere]">{texts[index]}</span>
          ) : (
            <TypedText
              label={`${props.label} ${index + 1}`}
              value={texts[index]}
              onChange={(text) => {
                const next = parse(text);
                if (next !== undefined) onChange(changeAt(items, [index], () => next) as unknown[]);
              }}
              onBlur={() => {
                if (texts[index] === "") onChange(items.filter((_, at) => at !== index));
              }}
            />
          )}
          <button
            type="button"
            aria-label={`Remove ${texts[index]}`}
            onClick={() => onChange(items.filter((_, position) => position !== index))}
            className="inline-flex h-6 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-faint outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10 pointer-coarse:w-10"
          >
            <Icon name="close" className="h-3 w-3" />
          </button>
        </SortableWord>
      ))}
      {offered ? (
        <Picker
          several
          label={adder}
          tip={adder}
          options={offered.map((choice) => ({ value: String(choice) }))}
          chosen={texts}
          onChoose={(text) => {
            const value = offered.find((choice) => String(choice) === text) ?? parse(text);
            if (value === undefined) return;
            onChange(
              isChoice(items, value)
                ? items.filter((item) => !equal(item, value))
                : [...items, value],
            );
          }}
          create={choices ? undefined : (typed) => `Add ${typed}`}
          initiallyOpen={Boolean(props.autoFocus) && items.length === 0}
          className={`${ICON_BUTTON_CLASS}`}
        >
          <Icon name="plus" className="h-3.5 w-3.5" />
        </Picker>
      ) : (
        <span
          onKeyDown={(event) => {
            if (event.key === "Backspace" && draft === "" && items.length > 0) {
              event.preventDefault();
              onChange(items.slice(0, -1));
            }
          }}
          className={`${INLINE_FIELD_CLASS} !mx-0 ${isRefused ? "ring-1 ring-danger focus-within:!ring-danger" : ""}`}
        >
          <TypedText
            // So that several lines are pasted as such, each of which is one more
            multiline
            invalid={isRefused}
            label={`Add to ${props.label}`}
            value={draft}
            placeholder="add"
            onChange={(text) => (/[,\n]/.test(text) ? add(text) : setDraft(text))}
            onDone={(kept) => (kept ? add(draft) : setDraft(""))}
            onBlur={() => add(draft)}
            autoFocus={Boolean(props.autoFocus) && items.length === 0}
            className="font-mono text-xs leading-6 text-text"
          />
        </span>
      )}
    </span>
  );
}

const JSON_TOKEN =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\s+|.)/g;

export function highlightJson(text: string): CodeSegment[] {
  return [...text.matchAll(JSON_TOKEN)].map((match) => {
    const [whole, string, colon, number, constant, punctuation] = match;
    const className = string
      ? colon
        ? TOKEN_CLASSES.name
        : TOKEN_CLASSES.string
      : number || constant
        ? TOKEN_CLASSES.constant
        : punctuation
          ? TOKEN_CLASSES.punctuation
          : undefined;
    return { text: whole, className };
  });
}

/** Anything at all, as JSON. It is kept whenever it can be read, and says when it cannot. */
export function JsonInput(props: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  autoFocus?: boolean | number | "all";
  /** The value is the text, rather than what the text says */
  asText?: boolean;
}) {
  const { asText } = props;
  const [typed, setTyped] = React.useState<string>();
  const written = React.useMemo(() => {
    if (props.value === undefined) return "";
    return asText ? String(props.value) : JSON.stringify(props.value, null, 2);
  }, [props.value, asText]);
  const text = typed ?? written;
  const isWrong = typed !== undefined && parseJson(typed) === undefined;
  // What was typed gives way once something else changed the value
  const latest = React.useRef(props.value);
  React.useEffect(() => {
    if (!equal(latest.current, props.value)) setTyped(undefined);
    latest.current = props.value;
  }, [props.value]);

  return (
    <div className="w-full min-w-0">
      <CodeEditor
        label={props.label}
        value={text}
        highlight={highlightJson}
        autoFocus={Boolean(props.autoFocus)}
        className="well transition-shadow focus-within:ring-1 focus-within:ring-accent"
        textClassName="px-4 py-3 text-xs leading-5"
        onChange={(next) => {
          setTyped(next);
          const parsed = parseJson(next);
          if (!parsed) return;
          latest.current = asText ? next : parsed.value;
          props.onChange(latest.current);
        }}
      />
      {isWrong && <p className="mt-1 text-xs text-muted">Not valid JSON yet, so not kept.</p>}
    </div>
  );
}

function parseJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}
