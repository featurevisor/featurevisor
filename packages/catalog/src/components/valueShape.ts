/**
 * What a value looks like when it is drawn. It goes by the value alone, so whatever reads one and
 * whatever changes it agree on where each part stands.
 */

export type Entries = Record<string, unknown>;

/** How the parts of a value are laid out: see `getShape` */
export type Shape =
  /** Text, a number and the like */
  | { kind: "plain" }
  /** An object or a list with nothing in it */
  | { kind: "empty" }
  /** A list of plain values */
  | { kind: "words" }
  /** A name and a value on each line */
  | { kind: "rows" }
  /** Objects that are alike, a line each: those of a list, or by their `names` in an object */
  | { kind: "table"; columns: string[]; names?: string[]; nest?: undefined }
  /** The same where each may have more of them within, all by one name */
  | { kind: "table"; columns: string[]; names?: undefined; nest: string }
  /** Any other list, one after another */
  | { kind: "items" };

/** More of them would leave none enough room */
const MOST_COLUMNS = 8;
/** As many characters as a line of a table takes before it reads better one below another */
const MOST_IN_LINE = 240;
/** As much of a table as has to have something in it */
const FILLED = 0.6;
/** What goes in a cell as it is */
const MOST_IN_CELL = 160;
const MOST_WORDS = 8;

export const isPlain = (value: unknown) => value === null || typeof value !== "object";
export const isEntries = (value: unknown): value is Entries =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isNothing = (value: unknown) =>
  value !== null && typeof value === "object" && Object.keys(value).length === 0;
const isWords = (value: unknown): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.every(isPlain);

const lengthOf = (value: unknown) =>
  typeof value === "string" ? value.length : JSON.stringify(value)?.length || 0;

function isCell(value: unknown): boolean {
  if (typeof value === "string") return value.length <= MOST_IN_CELL && !value.includes("\n");
  if (isPlain(value) || isNothing(value)) return true;
  return isWords(value) && value.length <= MOST_WORDS && lengthOf(value) <= MOST_IN_CELL / 2;
}

/** Text that would read as something else, or as nothing at all, without its quotes */
export const needsQuotes = (text: string) =>
  /^(|true|false|null|-?\d+(\.\d+)?|\s.*|.*\s)$/s.test(text);

/** Every key of several objects, each before the one it precedes in any of them, or else last */
export function getColumns(rows: Entries[], without?: string): string[] {
  const columns: string[] = [];
  for (const row of rows) {
    let last = -1;
    const keys = Object.keys(row).filter((key) => key !== without);
    keys.forEach((key, index) => {
      const known = columns.indexOf(key);
      if (known !== -1) return (last = Math.max(last, known));
      const next = keys.slice(index + 1).find((each) => columns.includes(each));
      last = Math.max(last + 1, next === undefined ? columns.length : columns.indexOf(next));
      columns.splice(last, 0, key);
    });
  }
  return columns;
}

/** The columns of objects that are alike enough for a table, if they are */
function getTable(rows: Entries[], nest?: string): string[] | undefined {
  const columns = getColumns(rows, nest);
  if (columns.length === 0 || columns.length > MOST_COLUMNS) return undefined;
  const widths: Entries = {};
  let filled = 0;
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key === nest) continue;
      if (!isCell(row[key])) return undefined;
      widths[key] = Math.max(Number(widths[key] || 0), lengthOf(row[key]));
      filled++;
    }
  }
  const width = Object.values(widths).reduce<number>((sum, each) => sum + Number(each), 0);
  return width <= MOST_IN_LINE && filled >= rows.length * columns.length * FILLED
    ? columns
    : undefined;
}

const isEntriesList = (value: unknown): value is Entries[] =>
  Array.isArray(value) && value.every((item) => isEntries(item) && !isNothing(item));

/** By what name each has more of its own kind within, and all of them, however deep */
function getNested(items: Entries[]): { nest: string; all: Entries[] } | undefined {
  const names = new Set<string>();
  const all: Entries[] = [];
  const visit = (list: Entries[]): boolean =>
    list.every((item) => {
      all.push(item);
      return Object.entries(item).every(([key, value]) => {
        if (isCell(value)) return true;
        names.add(key);
        return isEntriesList(value) && visit(value);
      });
    });
  if (!visit(items) || names.size !== 1) return undefined;
  const [nest] = names;
  // By that name some may have words instead, which are none of its kind
  const isTree = all.every((item) => !(nest in item) || isEntriesList(item[nest]));
  return isTree ? { nest, all } : undefined;
}

/** Objects by name, rather than the properties of one: at least two, each with the same in it */
function getNamed(value: Entries): Shape | undefined {
  const names = Object.keys(value);
  const rows = Object.values(value);
  if (names.length < 2 || !isEntriesList(rows)) return undefined;
  const columns = getTable(rows);
  // One thing in common, or none, is what any two objects may have
  const isAlike = columns?.some((column) => rows.every((row) => column in row));
  return isAlike && (columns!.length > 1 || names.length > 2)
    ? { kind: "table", columns: columns!, names }
    : undefined;
}

export function getShape(value: unknown): Shape {
  if (isPlain(value)) return { kind: "plain" };
  if (isNothing(value)) return { kind: "empty" };
  if (isEntries(value)) return getNamed(value) || { kind: "rows" };
  if (isWords(value)) return { kind: "words" };
  if (!isEntriesList(value)) return { kind: "items" };
  const columns = getTable(value);
  if (columns) return { kind: "table", columns };
  const nested = getNested(value);
  const own = nested && getTable(nested.all, nested.nest);
  return own ? { kind: "table", columns: own, nest: nested.nest } : { kind: "items" };
}

/** Whether a value has parts that stand on lines of their own, and so needs all the room there is */
export const isLarge = (value: unknown) =>
  ["table", "items", "rows"].includes(getShape(value).kind);

/** What an object goes by among others, by the likeliest of names for it */
const NAMES = ["key", "id", "slug", "code", "name", "kind", "type", "label", "title", "value"];

/** The property that tells the items of a list apart, where one of them does */
export function getIdentity(items: unknown[]): string | undefined {
  if (items.length === 0 || !items.every(isEntries)) return undefined;
  return NAMES.find((name) => {
    const values = items.map((item) => (item as Entries)[name]);
    return (
      values.every((value) => value !== undefined && isPlain(value)) &&
      new Set(values).size === values.length
    );
  });
}

/** What an object is called among others, or the text of anything plain */
function getName(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isEntries(value)) return JSON.stringify(value);
  const name = NAMES.find((each) => value[each] !== undefined && isPlain(value[each]));
  return name ? String(value[name]) : "another";
}

/** One way in which a value is not what another is: another value somewhere, or more or less there */
export interface Difference {
  /** Where, with items of a list by what they go by. Empty for the value itself. */
  path: string[];
  value?: unknown;
  with?: string[];
  without?: string[];
  /** For a change that does nothing, what it does not find */
  missing?: string;
}

export const isSame = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (isPlain(left) || isPlain(right) || Array.isArray(left) !== Array.isArray(right)) return false;
  const [mine, others] = [left as Entries, right as Entries];
  const keys = Object.keys(mine);
  return (
    keys.length === Object.keys(others).length &&
    keys.every((key) => key in others && isSame(mine[key], others[key]))
  );
};

/** Which items a list has besides, and which it lacks, along with what those in both differ by */
function compareNamed(
  names: string[],
  others: string[],
  path: string[],
  compare: (name: string) => Difference[],
): Difference[] {
  const added = names.filter((name) => !others.includes(name));
  const left = others.filter((name) => !names.includes(name));
  return [
    ...(added.length > 0 ? [{ path, with: added }] : []),
    ...names.filter((name) => others.includes(name)).flatMap(compare),
    ...(left.length > 0 ? [{ path, without: left }] : []),
  ];
}

/**
 * What a value says that another does not, part by part. Lists are told apart by what their items
 * go by, so one that is not there is one that is left out, rather than all after it being others.
 */
export function getDifferences(value: unknown, other: unknown, path: string[] = []): Difference[] {
  if (isSame(value, other)) return [];
  const whole = [{ path, value }];
  if (isEntries(value) && isEntries(other)) {
    const left = Object.keys(other).filter((key) => !(key in value));
    return [
      ...Object.keys(value).flatMap((key) =>
        getDifferences(value[key], other[key], [...path, key]),
      ),
      ...(left.length > 0 ? [{ path, without: left }] : []),
    ];
  }
  if (!Array.isArray(value) || !Array.isArray(other) || !value.length || !other.length)
    return whole;
  let differences: Difference[] = [];
  if (value.every(isPlain) && other.every(isPlain)) {
    differences = compareNamed(value.map(getName), other.map(getName), path, () => []);
  } else {
    const identity = getIdentity([...value]);
    if (!identity || getIdentity([...other]) !== identity) return whole;
    const byName = (items: unknown[]) =>
      Object.fromEntries(items.map((item) => [String((item as Entries)[identity]), item]));
    const [mine, others] = [byName(value), byName(other)];
    differences = compareNamed(Object.keys(mine), Object.keys(others), path, (name) =>
      getDifferences(mine[name], others[name], [...path, name]),
    );
  }
  // Only the order is another, or how often one is there
  return differences.length > 0 ? differences : whole;
}

const OPERATION = /:(append|prepend|appendUnique|removeValue|after|before|remove)$/;

/** The same for a change that is made to a value, such as `items[key=card].fee` or `tags:append` */
export function readMutation(key: string, value: unknown): Difference {
  const operation = OPERATION.exec(key)?.[1];
  const path = key
    .replace(OPERATION, "")
    .split(/\.(?![^[]*\])|(?=\[)/)
    .filter(Boolean)
    .map((part) => part.replace(/^\[[^=\]]+=(.*)\]$/, "$1"));
  switch (operation) {
    case undefined:
      return { path, value };
    case "removeValue":
      return { path, without: [getName(value)] };
    case "remove":
      return { path: path.slice(0, -1), without: path.slice(-1) };
    case "after":
    case "before":
      return { path: path.slice(0, -1), with: [getName(value)] };
    default:
      return { path, with: [getName(value)] };
  }
}

/** With more digits than a number can hold, which would come to be another one */
function losesDigits(json: string) {
  const numbers = json.replace(/"(?:[^"\\]|\\.)*"/g, "").match(/\d[\d.]{15,}/g) || [];
  return numbers.some((number) => String(Number(number)) !== number);
}

/** What text says that is JSON, as variables of that type have it, where that has parts */
export function readJson(value: unknown): Entries | unknown[] | undefined {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value) || losesDigits(value)) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Entries) : undefined;
  } catch {
    return undefined;
  }
}
