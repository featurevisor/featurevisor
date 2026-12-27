import * as React from "react";

import { useCatalogIndex } from "../useCatalogIndex";
import { INLINE_BUTTON_CLASS, Picker, type Option } from "./parts";
import {
  getPart,
  getSource,
  getSourceSchema,
  IF_MISSING,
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
}) {
  const { rule, at, root, value, onChange, read, setKey } = props;
  const { index } = useCatalogIndex(setKey);
  const source = getSource(value);
  const isNumber = rule !== "enum";
  const options: Option[] = React.useMemo(
    () => [
      { value: HERE, label: isNumber ? "a number written here" : "choices written here" },
      ...listSources(index, rule),
    ],
    [index, rule, isNumber],
  );
  const part = isObject(value) ? getPart(value) : {};
  const parts = listPartsOf(
    rule,
    getSourceSchema(source, read),
    read,
    getFieldsAround(root, at, read),
    index,
  );
  const name = source.attribute ?? source.variable;
  const kind = source.attribute === undefined ? "variable" : "attribute";
  const isKeyed = part.key !== undefined;

  return (
    <>
      {name !== undefined && <span>{kind}</span>}
      <Picker
        label={`Find what “${props.label.toLowerCase()}” is read from`}
        options={options}
        chosen={[name === undefined ? HERE : writeSource(source)]}
        initiallyOpen={props.initiallyOpen}
        create={(typed) =>
          isNumber && /^\d+(\.\d+)?$/.test(typed) ? `Write ${typed} here` : undefined
        }
        onChoose={(chosen) => {
          if (chosen === HERE) onChange(name === undefined ? value : props.initial);
          else if (chosen.startsWith("{")) onChange(readFrom(value, JSON.parse(chosen) as Value));
          else onChange(Number(chosen));
        }}
        className={NAME_CLASS}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {source.feature === undefined ? "" : `${String(source.feature)} › `}
          {name === undefined ? String(isNumber ? value : "choose") : getName(String(name), kind)}
        </span>
      </Picker>
      {(parts.length > 0 || Object.keys(part).length > 0) && (
        <Picker
          label="Which of it?"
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
}) {
  const { value, onChange } = props;
  const { ifMissing } = value;
  if (ifMissing === undefined || ifMissing === "fail") return null;
  const isOther = isObject(ifMissing);
  return (
    <>
      <span className="-ml-1">,</span>
      <Picker
        label="And if there is none?"
        options={IF_MISSING}
        chosen={[isOther ? "value" : "skip"]}
        onChoose={(chosen) => onChange(withMissing(value, chosen, props.initial))}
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
        />
      )}
    </>
  );
}
