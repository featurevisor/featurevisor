import * as React from "react";

import { useCatalogIndex } from "../useCatalogIndex";
import { INLINE_BUTTON_CLASS, Picker, type Option } from "./parts";
import {
  ANY_VALUE,
  dropUnfit,
  getPart,
  getSource,
  getSourceSchema,
  IF_MISSING,
  isReadable,
  getFieldsAround,
  listPartsOf,
  listSources,
  readFrom,
  withMissing,
  write,
  writeSource,
} from "./reads";
import type { Read, Schema } from "./schemas";
import { ValueInput } from "./valueEditor";
import { isObject, type Path, type Value } from "./values";

const HERE = "here";
const isDigits = (typed: string) => /^\d+(\.\d+)?$/.test(typed);
const NAME_CLASS = `${INLINE_BUTTON_CLASS} font-mono text-xs text-text`;

/**
 * Where a limit is read from, in the words that its page has for it: `variable deliveryServices by
 * field country`. Typing a number in place of a name has it written here again.
 */
export function ReadInput(props: {
  label: string;
  rule: string;
  at: Path;
  root: Schema;
  value: unknown;
  onChange: (value: unknown) => void;
  read: Read;
  setKey?: string;
  /** What it is written as where it is read no longer */
  initial: unknown;
  initiallyOpen?: boolean;
  /** What was typed where it was written before */
  typed?: string;
  /** With something chosen by then or not */
  onClosed?: () => void;
  /** The fields that it can be read from as well */
  inputs?: Record<string, Schema>;
  /** What stands there while nothing is chosen */
  empty?: React.ReactNode;
}) {
  const { rule, at, root, value, onChange, read, setKey, inputs } = props;
  const { index } = useCatalogIndex(setKey);
  const source = getSource(value);
  const isAny = rule === ANY_VALUE;
  const isNumber = rule !== "enum" && !isAny;
  const here = isAny ? "a value written here" : isNumber ? "a number written here" : undefined;
  const options: Option[] = React.useMemo(
    () => [
      { value: HERE, label: here ?? "choices written here", inWords: true },
      ...listSources(index, rule, inputs),
    ],
    [index, rule, here, inputs],
  );
  const part = isObject(value) ? getPart(value) : {};
  const around = inputs ?? getFieldsAround(root, at, read);
  const parts = listPartsOf(rule, getSourceSchema(source, read), read, around, index);
  // Of an object that was only just chosen there is still to say which of it
  const [isAsking, setAsking] = React.useState(false);
  const name = source.input ?? source.attribute ?? source.variable;
  const [kind] = ["input", "attribute", "variable"].filter((each) => source[each] !== undefined);
  const isKeyed = part.key !== undefined;

  return (
    <>
      {name !== undefined && <span>{kind === "input" ? "field" : kind}</span>}
      <Picker
        label={`Find what “${props.label.toLowerCase()}” is read from`}
        options={dropUnfit(options, rule, read, around, index)}
        typed={props.typed}
        chosen={name !== undefined ? [writeSource(source)] : props.empty ? [] : [HERE]}
        initiallyOpen={props.initiallyOpen}
        onClosed={props.onClosed}
        create={(typed) =>
          isAny || (isNumber && isDigits(typed)) ? `Write ${typed} here` : undefined
        }
        onChoose={(chosen) => {
          const isListed = options.some((option) => option.value === chosen);
          setAsking(isListed && chosen !== HERE);
          if (chosen === HERE) onChange(name === undefined ? value : props.initial);
          else if (isListed) onChange(readFrom(value, JSON.parse(chosen) as Value));
          else onChange(isDigits(chosen) ? Number(chosen) : chosen);
        }}
        className={NAME_CLASS}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {source.feature === undefined ? "" : `${String(source.feature)} › `}
          {name === undefined
            ? (props.empty ?? String(isNumber ? value : "choose"))
            : getName(String(name), kind)}
        </span>
      </Picker>
      {(parts.length > 0 || Object.keys(part).length > 0) && (
        <Picker
          key={writeSource(source)}
          label="Which of it?"
          initiallyOpen={isAsking && Object.keys(part).length === 0}
          options={parts}
          chosen={[write(part)]}
          onChoose={(chosen) => onChange(readFrom(value, source, JSON.parse(chosen) as Value))}
          className={`${NAME_CLASS} ${isKeyed ? "" : "!-ml-2"}`}
        >
          {isKeyed ? <KeyOf value={part.key as Value} /> : `.${String(part.path ?? "choose")}`}
        </Picker>
      )}
    </>
  );
}

/**
 * What is typed where a limit is a number: a name is that of what it is read from instead, which
 * Enter then finds.
 */
export function useNamed(rule: string, value: unknown) {
  const [typed, setTyped] = React.useState<string>();
  const [hasLeft, setLeft] = React.useState(false);
  const isLimit = typeof value === "number" && isReadable(rule);
  return {
    typed,
    /** Once there was a look elsewhere, the number has the keyboard again where nothing was chosen */
    hasLeft,
    leave: () => {
      setTyped(undefined);
      setLeft(true);
    },
    takes: isLimit ? "A number, or Enter to read it from elsewhere" : undefined,
    onKeyDownCapture: (event: React.KeyboardEvent) => {
      const { target, key } = event;
      if (key !== "Enter" || !isLimit || !(target instanceof HTMLTextAreaElement)) return;
      const name = target.value.trim();
      if (!/^\p{L}/u.test(name)) return;
      event.preventDefault();
      event.stopPropagation();
      setTyped(name);
      setLeft(false);
    },
  };
}

const getName = (name: string, kind: string) => (kind === "attribute" ? name.split(".")[0] : name);

function KeyOf({ value }: { value: Value }) {
  const [kind] = ["input", "attribute", "variable"].filter((each) => value[each] !== undefined);
  return (
    <span className="min-w-0">
      <span className="font-sans text-ui text-muted">
        by {kind === "input" ? "field" : (kind ?? "")}
      </span>{" "}
      {String(value[kind] ?? "choose")}
    </span>
  );
}

/** What goes while there is nothing to read, where that is anything but failing */
export function MissingInput(props: {
  value: Value;
  onChange: (value: Value) => void;
  /** What the rule takes */
  schema: Schema | undefined;
  initial: unknown;
  read: Read;
  /** Whether what goes instead was only just asked for */
  isNew?: boolean;
}) {
  const { value, onChange } = props;
  const { ifMissing } = value;
  const [isChosen, setChosen] = React.useState(false);
  if (ifMissing === undefined || ifMissing === "fail") return null;
  const isOther = isObject(ifMissing);
  return (
    <>
      <span className="-ml-1">,</span>
      <Picker
        label="And if there is none?"
        options={IF_MISSING}
        chosen={[isOther ? "value" : "skip"]}
        onChoose={(chosen) => {
          setChosen(chosen === "value");
          onChange(withMissing(value, chosen, props.initial));
        }}
        className={INLINE_BUTTON_CLASS}
      >
        {isOther ? "or else" : "if there is one"}
      </Picker>
      {isOther && (
        <ValueInput
          isPart
          label="What goes instead"
          schema={props.schema}
          value={ifMissing.value}
          onChange={(next) => onChange({ ...value, ifMissing: { value: next } })}
          read={props.read}
          autoFocus={isChosen || props.isNew ? "all" : undefined}
        />
      )}
    </>
  );
}
