import * as React from "react";

import { CodeEditor } from "../components/codeEditor";
import { ColorSwatch } from "../components/colorSwatch";
import { Icon, KindIcon } from "../components/icons";
import { getWordsClass, isBase, tellBrief, WORD_CLASS, type Base } from "../components/value";
import { isPlain } from "../components/valueShape";
import { moveItem } from "./arrange";
import { highlightSource } from "./highlightSource";
import { EditIcon } from "./icons";
import { canBeMoment, readMoment, toPicked, type Takes } from "./moments";
import {
  Hint,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  isTyping,
  NumberText,
  Picker,
  TypedText,
  WITH_ROW_CLASS,
} from "./parts";
import {
  getChoices,
  getValueKind,
  isChoice,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { SortableWord } from "./sortable";
import { changeAt, equal, getOwn, getText, readLoose, writeLoose } from "./values";

type Focus = boolean | number | "all";

/** A type to go by where no schema gives one */
export function guessKind(value: unknown) {
  if (Array.isArray(value)) return "array";
  if (value !== null && typeof value === "object") return "object";
  const type = typeof value;
  return type === "boolean" || type === "number" ? type : "string";
}

export function parseNumber(typed: string, isWhole: boolean) {
  const text = typed.trim();
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return undefined;
  const number = Number(text);
  // Beyond what a number can hold it would be written down as another one
  if (/^-?\d+$/.test(text) && !Number.isSafeInteger(number)) return undefined;
  return Number.isFinite(number) && (!isWhole || Number.isInteger(number)) ? number : undefined;
}

/** Any plain value, typed as it reads, for what no schema says anything about */
export function LooseInput(props: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  autoFocus?: Focus;
}) {
  const { value, onChange } = props;
  // How it is written, for as long as the value is what that says
  const [written, setWritten] = React.useState<{ text: string; says: unknown }>();
  const typed = written && equal(written.says, value) ? written.text : undefined;
  return (
    <span className={INLINE_FIELD_CLASS}>
      <TypedText
        label={props.label}
        value={typed ?? writeLoose(value)}
        onChange={(text) => {
          const read = readLoose(text);
          // What has parts takes the place of this field, so only once it is all there
          const says = isPlain(read) ? read : text;
          setWritten({ text, says });
          onChange(says);
        }}
        onBlur={() => {
          setWritten(undefined);
          if (typed !== undefined) onChange(readLoose(typed));
        }}
        placeholder="empty"
        autoFocus={props.autoFocus}
        className="font-mono text-xs leading-[inherit] text-text"
      />
    </span>
  );
}

/** How long letters are taken for one word */
const WORD_TIME = 600;

/** What the first letter of a word says for one that is either: `true`, `yes`, `false` or `no` */
export const toBoolean = (letter: string) =>
  ({ t: true, y: true, f: false, n: false })[letter.toLowerCase()];

/** True or false, which the other one is always a press away from. Typing says it as well. */
export function BooleanInput(props: {
  label: string;
  value: unknown;
  onChange: (value: boolean) => void;
  /** Among many of them, where what is on stands out from what is not */
  isQuiet?: boolean;
}) {
  const isOn = props.value === true;
  const typed = React.useRef<number>(undefined);
  return (
    <button
      type="button"
      role="switch"
      onKeyDown={(event) => {
        if (isTyping(event)) {
          const isNew = Date.now() - (typed.current ?? 0) > WORD_TIME;
          const said = isNew ? toBoolean(event.key) : undefined;
          typed.current = Date.now();
          event.stopPropagation();
          if (said !== undefined && said !== isOn) props.onChange(said);
        } else if (event.key === "Enter" && typed.current !== undefined) {
          // Done with what was typed, as it is in a field, rather than the other one after all
          event.preventDefault();
          typed.current = undefined;
        }
      }}
      onBlur={() => (typed.current = undefined)}
      aria-checked={isOn}
      aria-label={props.label}
      data-tip={`Change to ${!isOn}`}
      onClick={() => props.onChange(!isOn)}
      className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-[inherit] ${props.isQuiet && !isOn ? "text-faint" : ""}`}
    >
      {String(isOn)}
    </button>
  );
}

/** One of the only values there are */
export function ChoiceInput(props: {
  label: string;
  schema: Schema | undefined;
  choices: unknown[];
  value: unknown;
  onChange: (value: unknown) => void;
  autoFocus?: Focus;
  /** What stands there for a choice that was not made */
  empty?: React.ReactNode;
  /** In a cell that has nothing, and need not have anything */
  isUnsaid?: boolean;
  /** In a column, which is as wide as what it says */
  isQuiet?: boolean;
}) {
  const { choices, value } = props;
  const texts = choices.map((choice) =>
    typeof choice === "string" ? choice : JSON.stringify(choice),
  );
  const chosen = choices.findIndex((choice) => equal(choice, value));
  if (choices.length === 1 && chosen === 0) {
    return <span className="font-mono text-xs leading-[inherit]">{texts[0]}</span>;
  }
  return (
    <Picker
      label={props.label}
      options={texts.map((text) => ({ value: text }))}
      chosen={chosen < 0 ? [] : [texts[chosen]]}
      onChoose={(text) =>
        props.onChange(texts.includes(text) ? choices[texts.indexOf(text)] : text)
      }
      missing={getText(props.schema?.missing)}
      create={props.schema?.isOpen ? (typed) => `Use ${typed}` : undefined}
      initiallyOpen={Boolean(props.autoFocus) && value === undefined}
      className={`${INLINE_BUTTON_CLASS} ${
        props.isUnsaid ? "with-cell font-sans" : "font-mono text-xs leading-[inherit]"
      } ${isChoice(choices, value) || (props.schema?.isOpen && value) ? "" : "text-faint"}`}
    >
      {props.isUnsaid ? (
        "set"
      ) : value === undefined || (value === "" && chosen < 0) ? (
        (props.empty ?? "choose")
      ) : (
        <span className="min-w-0 truncate">
          <ColorSwatch value={value} />
          {typeof value === "string" ? value : JSON.stringify(value)}
        </span>
      )}
      {!props.isUnsaid && (
        <Icon
          name="chevronDown"
          className={`choice-mark h-3 w-3 shrink-0 text-faint ${props.isQuiet ? "-mr-4" : ""}`}
        />
      )}
    </Picker>
  );
}

/** A time in the hours of whoever reads it, as a field of the browser takes one */
const toLocal = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString();

/**
 * The browser's own field for a moment, in the time and the order that its reader has them in. For
 * one that is read in words rather than as its file has it, such as when something is due.
 */
export function DateInput(props: {
  label: string;
  value: unknown;
  onChange: (value: string) => void;
}) {
  const time = Date.parse(typeof props.value === "string" ? props.value : "");
  // What the field has while it is typed in, until something else becomes the value
  const [last, setLast] = React.useState<{ typed: string; value: unknown }>();

  return (
    <span
      className={`${INLINE_FIELD_CLASS} flex-wrap items-baseline gap-x-1 text-xs leading-[inherit]`}
    >
      <input
        type="datetime-local"
        aria-label={props.label}
        value={
          last && last.value === props.value
            ? last.typed
            : Number.isNaN(time)
              ? ""
              : toLocal(time).slice(0, 16)
        }
        onChange={(event) => {
          const typed = event.target.value;
          // Taken apart, or with only the first digits of its year, it is no date to write down
          const isWhole = /^[1-9]/.test(typed);
          const value = isWhole ? `${new Date(typed).toISOString().slice(0, 16)}:00Z` : props.value;
          setLast({ typed, value });
          if (isWhole) props.onChange(value as string);
        }}
        onBlur={() => setLast(undefined)}
        // Touched anywhere it opens the same as its icon does
        className="bg-transparent font-mono text-text outline-none dark:[color-scheme:dark] pointer-coarse:[&::-webkit-calendar-picker-indicator]:hidden"
      />
    </span>
  );
}

/**
 * A day or a moment as its file has it, typed as any text is. Beside it the browser's own picker,
 * for whoever would rather point at one.
 */
export function MomentInput(props: {
  label: string;
  value: unknown;
  onChange: (value: string) => void;
  takes: Takes;
  autoFocus?: Focus;
  /** In a cell, which has no room of its own for what is beside it */
  isQuiet?: boolean;
}) {
  const { takes, value } = props;
  const picker = React.useRef<HTMLInputElement | null>(null);
  // Along with what it came to, as it gives way once something else is there
  const [last, setLast] = React.useState<{ text: string; value: unknown }>();
  const typed = last && last.value === value ? last.text : undefined;
  const isRefused = typed !== undefined && !canBeMoment(typed, takes);
  const example = takes === "day" ? "2027-01-31" : "2027-01-31T10:00:00Z";
  const label = takes === "day" ? "Choose a day" : "Choose a day and time";
  return (
    <span className="relative inline-flex max-w-full items-baseline gap-1 font-mono text-xs leading-[inherit]">
      <span
        className={`${INLINE_FIELD_CLASS} relative ${isRefused ? "focus-within:!ring-danger" : ""}`}
      >
        <TypedText
          label={props.label}
          value={typed ?? (value === undefined ? "" : String(value))}
          placeholder={example}
          autoFocus={props.autoFocus}
          invalid={isRefused}
          onChange={(text) => {
            const next = readMoment(text, takes) ?? value;
            setLast({ text, value: next });
            if (next !== value) props.onChange(next as string);
          }}
          onBlur={() => setLast(undefined)}
        />
        {isRefused && <Hint>As in {example}</Hint>}
      </span>
      <span
        className={`choice-mark relative self-center transition-opacity ${props.isQuiet ? "-mr-6" : ""}`}
      >
        {/* Where what it opens stands */}
        <input
          ref={picker}
          type={takes === "day" ? "date" : "datetime-local"}
          tabIndex={-1}
          aria-hidden="true"
          value={toPicked(String(value ?? ""), takes)}
          onChange={({ target }) => {
            const next = readMoment(target.value, takes);
            if (next) props.onChange(next);
          }}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0 dark:[color-scheme:dark]"
        />
        <button
          type="button"
          aria-label={label}
          data-tip={label}
          onClick={() => picker.current?.showPicker()}
          className={`relative ${ICON_BUTTON_CLASS} !h-5 !w-5`}
        >
          <KindIcon kind="deadlines" className="h-3.5 w-3.5" />
        </button>
      </span>
    </span>
  );
}

/** A colour is its swatch, which opens the browser's own way to choose another */
export function ColorInput(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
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

export function RemoveButton(props: {
  label: string;
  /** Where the one who points at it sees what it is about */
  tip?: string;
  onClick: () => void;
  className?: string;
  /** Shows with the part that is pointed at, and with none of those around it: see `with-part` */
  ofPart?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      data-tip={props.tip ?? props.label}
      onClick={props.onClick}
      {...(props.ofPart ? ASIDE : undefined)}
      className={`${ICON_BUTTON_CLASS} ${props.ofPart ? "with-part" : WITH_ROW_CLASS} ${props.className || ""}`}
    >
      <Icon name="close" className="h-3.5 w-3.5" />
    </button>
  );
}

/**
 * What can be done with one part of a value, at the end of its line. Tab goes from value to value,
 * so these are left to → and to the keys that cut and repeat.
 */
export const ASIDE = { tabIndex: -1, "data-action": "" };

/** Brings back what there is without it, where that is something else */
export function ResetButton(props: {
  label: string;
  base: Base | undefined;
  value: unknown;
  onReset: (value: unknown) => void;
}) {
  const { base, value } = props;
  if (!base || base.value === undefined || isBase(base, value)) return null;
  return (
    <button
      type="button"
      aria-label={`${props.label} as it is ${base.when}`}
      data-put-back=""
      data-tip={`Back to ${tellBrief(base.value)}`}
      onClick={() => props.onReset(base.value)}
      {...ASIDE}
      className={`${ICON_BUTTON_CLASS} with-part`}
    >
      <EditIcon name="undo" className="h-3.5 w-3.5" />
    </button>
  );
}

/** One of a list, typed over as what it is. Emptied, it is one less. */
export function Word(props: {
  label: string;
  value: unknown;
  kind: string;
  isWhole: boolean;
  parse: (text: string) => unknown;
  onChange: (value: unknown) => void;
  onRemove: () => void;
}) {
  const { label, value, onChange } = props;
  const isEmptied = React.useRef(false);
  if (props.kind === "number" && typeof value === "number") {
    return (
      <NumberText
        label={label}
        value={value}
        onChange={onChange}
        parse={(typed) => parseNumber(typed, props.isWhole)}
        takes={props.isWhole ? "A whole number" : "A number"}
        className="!m-0 !p-0 !ring-0"
      />
    );
  }
  if (typeof value === "boolean") {
    return <BooleanInput label={label} value={value} onChange={onChange} />;
  }
  return (
    <TypedText
      label={label}
      value={typeof value === "string" ? value : JSON.stringify(value)}
      placeholder={'""'}
      onChange={(text) => {
        isEmptied.current = text === "";
        const next = props.parse(text);
        if (next !== undefined) onChange(next);
      }}
      onBlur={() => {
        if (isEmptied.current) props.onRemove();
        isEmptied.current = false;
      }}
    />
  );
}

/** Takes a word out, from its corner, where it is over neither its own letters nor the next one's */
export const RemoveWord = (props: { label: string; onRemove: () => void }) => (
  <button
    type="button"
    aria-label={`Remove ${props.label}`}
    onClick={props.onRemove}
    {...ASIDE}
    className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded text-faint outline-none hover:text-text focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:-my-2.5 pointer-coarse:h-10 pointer-coarse:w-10 pointer-fine:absolute pointer-fine:-right-2 pointer-fine:-top-2 pointer-fine:z-10 pointer-fine:h-4 pointer-fine:w-4 pointer-fine:rounded-full pointer-fine:bg-elevated pointer-fine:opacity-0 pointer-fine:shadow-pop pointer-fine:before:absolute pointer-fine:before:-inset-1 pointer-fine:before:content-[''] pointer-fine:group-hover/word:opacity-100"
  >
    <Icon name="close" className="h-3 w-3" />
  </button>
);

/** Around a word that is typed in and dragged */
export const TYPED_WORD_CLASS =
  "group/word pointer-coarse:pr-0 focus-within:ring-1 focus-within:ring-accent";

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
  autoFocus?: Focus;
  /** Among other values, where a way to add to it shows with it alone: see `with-part` */
  isPart?: boolean;
  base?: Base;
}) {
  const { items, onChange, read, adder = "Add a value" } = props;
  const schema = resolveSchema(props.schema, read);
  const choices = getChoices(schema);
  const known = getValueKind(schema);
  // Without a schema it goes by what is there, as long as that is all alike
  const guessed = items.length > 0 ? guessKind(items[0]) : "string";
  const kind = known ?? (items.every((item) => guessKind(item) === guessed) ? guessed : "any");
  const [draft, setDraft] = React.useState("");
  const offered = choices ?? props.suggestions;
  const adderClass = props.isPart && items.length > 0 ? "with-part" : "";
  // A comma may well be a part of what is said in a sentence
  const hasSentences = items.some((item) => typeof item === "string" && /,|.{40}/.test(item));
  const separator = hasSentences ? /\n/ : /[,\n]/;

  /** What was typed, as the list has its values */
  const parse = (text: string): unknown => {
    if (kind === "number") return parseNumber(text, schema?.type === "integer");
    if (kind === "boolean") return getOwn({ true: true, false: false }, text.toLowerCase());
    if (kind === "any") return readLoose(text);
    // A place in a list among names
    if (Array.isArray(schema?.type) && /^\d+$/.test(text)) return Number(text);
    return text;
  };
  const add = (typed: string) => {
    const parts = typed
      .split(separator)
      .map((part) => part.trim())
      .filter(Boolean);
    const next = parts
      .map(parse)
      .filter((value) => value !== undefined && !isChoice(items, value))
      .filter((value, index, all) => all.findIndex((each) => equal(each, value)) === index);
    if (next.length > 0) onChange([...items, ...next]);
    // What is none of its kind stays, to be typed over
    setDraft(parts.filter((part) => parse(part) === undefined).join(" "));
  };
  const isRefused = draft.trim() !== "" && parse(draft.trim()) === undefined;
  const texts = items.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
  const others = Array.isArray(props.base?.value) ? props.base.value : [];

  return (
    <span className={getWordsClass(items)}>
      {items.map((_, index) => (
        <SortableWord
          key={index}
          label={texts[index]}
          isSame={isChoice(others, items[index])}
          canMove={items.length > 1}
          onMove={(from, to) => onChange(moveItem(items, from, to))}
          className={`${WORD_CLASS} ${TYPED_WORD_CLASS}`}
        >
          {offered ? (
            <span className="min-w-0 [overflow-wrap:anywhere]">{texts[index]}</span>
          ) : (
            <Word
              label={`${props.label} ${index + 1}`}
              value={items[index]}
              kind={known ?? guessKind(items[index])}
              isWhole={schema?.type === "integer"}
              parse={known === undefined || known === "any" ? String : parse}
              onChange={(next) => onChange(changeAt(items, [index], () => next) as unknown[])}
              onRemove={() => onChange(items.filter((_, at) => at !== index))}
            />
          )}
          <RemoveWord
            label={texts[index]}
            onRemove={() => onChange(items.filter((_, position) => position !== index))}
          />
        </SortableWord>
      ))}
      {offered ? (
        <Picker
          several
          label={adder}
          // With nothing in it yet, it says in words what an icon does beside what is there
          tip={items.length > 0 ? adder : undefined}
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
          missing={getText((schema as Schema | undefined)?.missing)}
          create={choices ? undefined : (typed) => `Add ${typed}`}
          initiallyOpen={Boolean(props.autoFocus) && items.length === 0}
          className={
            items.length > 0
              ? `${ICON_BUTTON_CLASS} ${adderClass}`
              : `${INLINE_BUTTON_CLASS} text-xs leading-[inherit] text-faint`
          }
        >
          {items.length > 0 ? <Icon name="plus" className="h-3.5 w-3.5" /> : "choose"}
        </Picker>
      ) : (
        <span
          onKeyDown={(event) => {
            if (event.key === "Backspace" && draft === "" && items.length > 0) {
              event.preventDefault();
              onChange(items.slice(0, -1));
            }
          }}
          className={`${INLINE_FIELD_CLASS} !mx-0 my-0.5 ${adderClass} ${isRefused ? "ring-1 ring-danger focus-within:!ring-danger" : ""}`}
        >
          <TypedText
            // So that several lines are pasted as such, each of which is one more
            multiline
            invalid={isRefused}
            label={`Add to ${props.label}`}
            value={draft}
            placeholder="add"
            onChange={(text) => (separator.test(text) ? add(text) : setDraft(text))}
            onDone={(kept) => {
              if (!kept) return draft === "" ? "leave" : setDraft("");
              add(draft);
            }}
            onBlur={() => add(draft)}
            autoFocus={Boolean(props.autoFocus) && items.length === 0}
            className="font-mono text-xs leading-5 text-text"
          />
        </span>
      )}
    </span>
  );
}

const highlightJson = (text: string) => highlightSource(text, "json");

/** Anything at all, as JSON. It is kept whenever it can be read, and says when it cannot. */
export function JsonInput(props: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  autoFocus?: Focus;
  /** The value is the text, rather than what the text says */
  asText?: boolean;
  /** Within a box that is there already */
  isBare?: boolean;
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
        className={
          props.isBare ? "" : "well transition-shadow focus-within:ring-1 focus-within:ring-accent"
        }
        textClassName={`text-xs leading-5 ${props.isBare ? "" : "px-4 py-3"}`}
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
