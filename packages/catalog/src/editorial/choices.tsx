import * as React from "react";

import {
  areRows,
  CHOICE_CLASS,
  CHOICES_CLASS,
  choicesOf,
  formatValue,
} from "../components/schemaRules";
import { moveItem } from "./arrange";
import {
  followRows,
  followValues,
  listChoices,
  readLines,
  toRows,
  withChoices,
  type Choice,
} from "./choiceModel";
import { INLINE_FIELD_CLASS, TypedText } from "./parts";
import { getChoiceSchema } from "./rules";
import type { Read, Schema } from "./schemas";
import { SortableWord } from "./sortable";
import { ValueInput } from "./valueEditor";
import { guessKind, parseNumber, RemoveWord, TYPED_WORD_CLASS, Word } from "./valueInputs";
import { equal, isObject, type Value } from "./values";

/**
 * The choices of a value, each typed together with what it is called. A file has the two in places
 * of their own, and here they are one thing: what is moved, renamed or taken out is so in both.
 */
export function ChoicesInput(props: {
  label: string;
  schema: Schema;
  /** The whole schema, whose word for what choices can say goes for every part */
  root: Schema;
  onChange: (schema: Schema) => void;
  read: Read;
  /** Just added, for its first one to be typed */
  autoFocus?: boolean;
}) {
  const { label, schema, root, read } = props;
  const written = listChoices(schema)!;
  // Two that are the same for as long as one of them is typed are still two, each with its title
  const latest = React.useRef({ schema, choices: written });
  if (latest.current.schema !== schema && !equal(latest.current.schema, schema)) {
    latest.current = { schema, choices: written };
  }
  const { choices } = latest.current;
  const set = (next: Choice[]) => {
    const changed = withChoices(schema, next);
    latest.current = { schema: changed, choices: next };
    props.onChange(changed);
  };

  const type = schema.type ?? (choices.length > 0 ? guessKind(choices[0].value) : "string");
  const vocabulary = isObject(schema.optionSchema) || isObject(root.optionSchema);
  const isSingles = Array.isArray(schema.oneOf) && !schema.properties;
  if (areRows(choicesOf(schema) || [], vocabulary || isSingles)) {
    const { properties } = getChoiceSchema(schema, root, read);
    return (
      <div className="@container min-w-0 text-xs leading-6">
        <ValueInput
          isPart
          label={label}
          schema={{
            type: "array",
            items: {
              type: "object",
              properties: { value: { type }, ...(properties as Value) },
              required: ["value"],
              ...(vocabulary ? {} : { additionalProperties: {} }),
            },
          }}
          value={toRows(choices)}
          onChange={(rows) => set(followRows(choices, rows as Value[]))}
          read={read}
        />
      </div>
    );
  }
  return <ChoiceWords {...props} type={type} choices={choices} set={set} />;
}

function ChoiceWords(props: {
  label: string;
  type: unknown;
  choices: Choice[];
  set: (choices: Choice[]) => void;
  autoFocus?: boolean;
}) {
  const { label, type, choices, set } = props;
  const [draft, setDraft] = React.useState("");
  const [isTitling, setTitling] = React.useState(false);
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const hasTitles = isTitling || choices.some(({ said }) => said.title !== undefined);
  const isNumber = type === "number" || type === "integer";

  const parse = (text: string): unknown => {
    if (isNumber) return parseNumber(text, type === "integer");
    if (type === "boolean") return { true: true, false: false }[text.toLowerCase()];
    return text;
  };
  /** The title of one of them, or beyond the last one, what adds another */
  const [next, goTo] = React.useState<number>();
  React.useEffect(() => {
    if (next === undefined) return;
    const fields = ref.current?.children[next]?.querySelectorAll("textarea");
    fields?.[fields.length - 1]?.focus();
    goTo(undefined);
  }, [next]);

  const add = (typed: string) => {
    const lines = readLines(typed).map(([text, title]) => ({ value: parse(text), title }));
    const next = lines.filter(
      ({ value }) => value !== undefined && !choices.some((choice) => equal(choice.value, value)),
    );
    setDraft("");
    if (next.length === 0) return;
    if (next.some(({ title }) => title)) setTitling(true);
    set([...choices, ...next.map(({ value, title }) => ({ value, said: title ? { title } : {} }))]);
  };

  return (
    <span ref={ref} className={CHOICES_CLASS}>
      {choices.map((choice, index) => {
        const text = formatValue(choice.value);
        const change = (next: Partial<Choice>) =>
          set(choices.map((each, at) => (at === index ? { ...each, ...next } : each)));
        const remove = () => set(choices.filter((_, at) => at !== index));
        return (
          <SortableWord
            key={index}
            label={text}
            canMove={choices.length > 1}
            onMove={(from, to) => set(moveItem(choices, from, to))}
            className={`${CHOICE_CLASS} ${TYPED_WORD_CLASS}`}
          >
            <Word
              label={`${label} ${index + 1}`}
              value={choice.value}
              kind={isNumber ? "number" : guessKind(choice.value)}
              isWhole={type === "integer"}
              parse={parse}
              onChange={(value) => {
                const values = choices.map((each, at) => (at === index ? value : each.value));
                set(followValues(choices, values));
              }}
              onRemove={remove}
            />
            {hasTitles && (
              <TypedText
                label={`Title of ${text}`}
                value={typeof choice.said.title === "string" ? choice.said.title : ""}
                placeholder="title"
                onChange={(title) => change({ said: { ...choice.said, title } })}
                // With the last one named, another is what comes next
                onDone={(kept) => {
                  if (kept) goTo(index + 1);
                  else (document.activeElement as HTMLElement | null)?.blur();
                }}
                className="font-sans text-muted"
              />
            )}
            <RemoveWord label={text} onRemove={remove} />
          </SortableWord>
        );
      })}
      <span
        onKeyDown={(event) => {
          if (event.key === "Backspace" && draft === "" && choices.length > 0) {
            event.preventDefault();
            set(choices.slice(0, -1));
          }
        }}
        className={`${INLINE_FIELD_CLASS} !mx-0 my-0.5 ${choices.length > 0 ? "with-part" : ""}`}
      >
        <TypedText
          // Several are pasted a line each, with their titles where they have them
          multiline
          label={`Add to ${label}`}
          value={draft}
          placeholder="add"
          onChange={(text) => (text.includes("\n") ? add(text) : setDraft(text))}
          onDone={(kept) => {
            if (!kept) return setDraft("");
            const isNew = draft.trim() !== "";
            add(draft);
            if (isNew && hasTitles) goTo(choices.length);
          }}
          onBlur={() => add(draft)}
          autoFocus={props.autoFocus}
          className="font-mono text-xs leading-5 text-text"
        />
      </span>
    </span>
  );
}
