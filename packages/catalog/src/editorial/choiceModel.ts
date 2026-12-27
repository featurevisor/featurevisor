import { variantsOf } from "../components/schemaRules";
import type { Schema } from "./schemas";
import { changeAt, equal, isObject, omit, type Value } from "./values";

/**
 * The choices of a value, each with what it is called. A schema has them in one of three ways: as
 * an `enum` with their titles in the `options` beside it, as a `oneOf` with one value each, or as
 * the forms that an object takes. To whoever changes them they are one list all the same.
 */
export interface Choice {
  value: unknown;
  /** Its title and whatever else describes it */
  said: Value;
  /** Which form it is of, where it has more to it than being one */
  form?: Schema;
}

const saidOf = (value: unknown): Value =>
  isObject(value) && isObject(value.annotations) ? value.annotations : {};

/** An option goes by its value, as text */
const toKey = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** One value each, which is all that such a form says of what it takes */
const isSingle = (form: unknown): form is Schema => isObject(form) && "const" in form;

export function listChoices(schema: Schema): Choice[] | undefined {
  if (Array.isArray(schema.enum)) {
    const { options } = saidOf(schema);
    return schema.enum.map((value) => {
      const said = isObject(options) ? options[toKey(value)] : undefined;
      return { value, said: isObject(said) ? said : {} };
    });
  }
  const forms = schema.oneOf;
  if (Array.isArray(forms) && forms.length > 0 && forms.every(isSingle)) {
    return forms.map((form) => ({ value: form.const, said: saidOf(form), form }));
  }
  return variantsOf(schema)?.branches.map(([value, form]) => ({
    value,
    said: omit(saidOf(form), "order"),
    form,
  }));
}

/** The same with other values, each with what was said of it where it was there before */
export function followValues(choices: Choice[], values: unknown[]): Choice[] {
  const changed = values.filter((value, index) => !equal(value, choices[index]?.value));
  // One that is typed over is the same one throughout, whatever others it is like on the way
  const isTyped = values.length === choices.length && changed.length === 1;
  const left = [...choices];
  return values.map((value, index) => {
    if (isTyped) return { ...choices[index], value };
    const at = left.findIndex((choice) => equal(choice.value, value));
    return at === -1 ? { value, said: {} } : left.splice(at, 1)[0];
  });
}

/** What is left of what is said once what says nothing is out of it */
const without = (value: Value, key: string, next: Value) => {
  if (Object.keys(next).length === 0) return omit(value, key);
  return { ...value, [key]: next };
};

const toSaid = (said: Value) =>
  Object.fromEntries(Object.entries(said).filter(([, each]) => each !== "" && each !== undefined));

/** A form that says no more yet than which one it is */
const getFirstForm = (key: string, value: unknown): Schema => ({
  type: "object",
  properties: { [key]: { type: typeof value } },
  required: [key],
});

export function withChoices(schema: Schema, choices: Choice[]): Schema {
  if (Array.isArray(schema.enum)) {
    const before = schema.enum;
    const values = choices.map(({ value }) => value);
    const options: Value = {};
    for (const { value, said } of choices) {
      const kept = toSaid(said);
      if (Object.keys(kept).length > 0) options[toKey(value)] ??= kept;
    }
    let annotations = without(saidOf(schema), "options", options);
    // What it is to begin with is one of them, whatever that is called by now
    const at = before.findIndex((value) => equal(value, annotations.default));
    if (at !== -1 && !values.some((value) => equal(value, before[at]))) {
      annotations =
        values.length === before.length
          ? { ...annotations, default: values[at] }
          : omit(annotations, "default");
    }
    return without({ ...schema, enum: values }, "annotations", annotations);
  }

  const key = variantsOf(schema)?.key;
  const forms = choices.map(({ value, said, form }) => {
    const { order } = saidOf(form);
    const annotations = { ...toSaid(said), ...(order === undefined ? {} : { order }) };
    const at = key === undefined ? ["const"] : ["properties", key, "const"];
    const first = key === undefined ? {} : getFirstForm(key, value);
    return without(changeAt(form ?? first, at, () => value) as Value, "annotations", annotations);
  });
  return { ...schema, oneOf: forms };
}

/** As rows of a table, for those that say more than what they are called */
export const toRows = (choices: Choice[]): Value[] =>
  choices.map(({ value, said }) => ({ value, ...said }));

export function followRows(choices: Choice[], rows: Value[]): Choice[] {
  const followed = followValues(
    choices,
    rows.map(({ value }) => value),
  );
  return followed.map((choice, index) => ({ ...choice, said: omit(rows[index], "value") }));
}

/**
 * Several of them as they come from a sheet or from a file, one on each line: `nl` by itself,
 * `nl: Netherlands`, or the two in cells beside each other
 */
export function readLines(text: string): Array<[value: string, title?: string]> {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^- /, ""))
    .filter(Boolean)
    .map((line) => {
      const [, value, title] = /^(.*?)(?:\t|: +)(.*)$/.exec(line) ?? [];
      return value ? [value.trim(), title.trim().replace(/^(["'])(.*)\1$/, "$2")] : [line];
    });
}
