import { filterItems, type Completion, type CompletionItem } from "../completion";
import {
  completeFql,
  expectsMore as queryExpectsMore,
  type CompletionSource,
} from "../query/complete";
import {
  completeExpression,
  expectsMore as expressionExpectsMore,
  type Names,
} from "./completeExpression";
import { followGrammar, getInputs, type Choice, type Grammar, type Shape } from "./grammar";
import { findPlace, toOffset, toPosition, type FileFormat, type Place } from "./outline";
import { equal, getAt, isObject } from "./values";

/** What a file of the project can say, and the names that its conditions and queries can */
export interface SourceProject {
  grammar: Grammar;
  names: Names;
  query: CompletionSource;
}

/** What an editor of a file offers at the caret, by the place that it is in */
export function completeSource(
  source: string,
  caret: number,
  format: FileFormat,
  project: SourceProject,
): Completion | null {
  const place = findPlace(source, caret, format);
  const shape = place && followGrammar(project.grammar, place.outline.value, place.path);
  if (!place || !shape) return null;
  const { scalar } = place;
  if (!shape.language || !scalar) return completePlace(source, place, shape, format);

  const at = toPosition(scalar, caret);
  const found = completeText(scalar.text, at, place, shape, project);
  // Until it says more than a word, it can still become something else than text
  if (scalar.style !== "block" && at === scalar.text.length && /^[\w./-]*$/.test(scalar.text)) {
    return completePlace(source, place, shape, format, found);
  }
  return (
    found && {
      ...found,
      from: toOffset(scalar, found.from),
      to: Math.max(caret, toOffset(scalar, found.to)),
      items: found.items.map((item) => escapeItem(item, scalar.style)),
    }
  );
}

/** Whether something particular is to be said where the caret is, so that it is offered unasked */
export function sourceExpectsMore(
  source: string,
  caret: number,
  format: FileFormat,
  project: SourceProject,
): boolean {
  const place = findPlace(source, caret, format);
  const shape = place && followGrammar(project.grammar, place.outline.value, place.path);
  if (!place || !shape) return false;
  const { scalar } = place;
  if (shape.language && scalar?.text.trim()) {
    const expects = shape.language === "fql" ? queryExpectsMore : expressionExpectsMore;
    return expects(scalar.text, toPosition(scalar, caret));
  }
  if (place.typed) return false;
  if (!place.isKey || place.quote) return true;
  // A line with nothing on it may stay so, unless it is all there is of what it belongs to
  const said = getAt(place.outline.value, place.path);
  return isObject(said) && Object.keys(said).length === 0 && place.path.length > 0;
}

/** Conditions and questions are offered as where they are edited by themselves */
function completeText(
  text: string,
  at: number,
  { outline, path }: Place,
  { language }: Shape,
  { names, query }: SourceProject,
): Completion | null {
  if (language === "fql") return completeFql(text, at, query);
  const inputs = getInputs(outline.value, path, names.read);
  const found = completeExpression(text, at, { ...names, inputs });
  const word = /[\w./-]+$/.exec(text.slice(0, at))?.[0];
  const { segment = [], attribute = [] } = names.index?.entities || {};
  const isName = [...segment, ...attribute].some(({ key }) => key === word);
  return found && isName ? { ...found, isWhole: true } : found;
}

/** Stands for the caret in what is about to be written */
const CARET = "\uE001";

/** What a text with a place for the caret puts there */
function fill(text: string): Pick<CompletionItem, "insert" | "cursor"> {
  const at = text.indexOf(CARET);
  const insert = text.split(CARET).join("");
  return { insert, cursor: at === -1 ? insert.length : at };
}

const unfill = ({ insert, cursor = insert.length }: CompletionItem) =>
  insert.slice(0, cursor) + CARET + insert.slice(cursor);

type Quote = Place["quote"];

const quoteText = (text: string, quote: Quote) =>
  quote === "'" ? `'${text.replace(/'/g, "''")}'` : JSON.stringify(text);

/** What goes in between quotes that are there already */
const escapeItem = (item: CompletionItem, style: string): CompletionItem => {
  if (style !== "double" && style !== "single") return item;
  const quoted = quoteText(unfill(item), style === "single" ? "'" : '"');
  return { ...item, ...fill(quoted.slice(1, -1)) };
};

/** Text that YAML would read as something else, or as the start of it, without its quotes */
const IS_PLAIN = /^[A-Za-z_$/(.][^\n]*$/;
const NOT_PLAIN = /^(?:true|false|null|yes|no|on|off|~)$|:(?:\s|$)|\s#|\s$/i;

/** Writes what is chosen the way that the file has it, from a column on */
function createWriter(format: FileFormat, column: number, isInline: boolean, quote?: Quote) {
  const isJson = format === "json";
  const line = (more = 0) => `\n${" ".repeat(column + more)}`;

  function writeText(text: string, own = quote): string {
    if (isJson || own) return quoteText(text, own);
    const isPlain =
      IS_PLAIN.test(text) && !NOT_PLAIN.test(text) && !(isInline && /[,[\]{}]/.test(text));
    return isPlain ? text : JSON.stringify(text);
  }

  const writeValue = (value: unknown) =>
    typeof value === "string" ? writeText(value) : JSON.stringify(value);

  /** What follows a key, up to where something is to be said of it */
  function lead(shape: Shape): string {
    const isText = Boolean(shape.language);
    const isOpen = !isText && !shape.values && Boolean(shape.keys || shape.others || shape.items);
    const isList = isOpen && !shape.keys && !shape.others;
    if (isJson) {
      if (!isOpen) return isText ? ` "${CARET}"` : ` ${CARET}`;
      const [start, end] = isList ? "[]" : "{}";
      return ` ${start}${line(2)}${CARET}${line()}${end}`;
    }
    if (!isOpen || isInline) return ` ${CARET}`;
    return `${line(2)}${isList ? "- " : ""}${CARET}`;
  }

  const writeKey = (name: string, shape: Shape) => `${writeText(name)}:${lead(shape)}`;

  /** All that something cannot go without, with the caret at the first that is still to be said */
  const writeAll = (names: string[], keys: Record<string, Grammar>) =>
    names
      .map((name) => {
        const shape = keys[name](undefined);
        const { start } = shape;
        if (start) return `${writeText(name)}: ${start}`;
        const said = start === "" ? (isJson ? ` "${CARET}"` : ` ${CARET}`) : lead(shape);
        return `${writeText(name)}:${said}`;
      })
      .join(isJson ? `,${line()}` : line())
      // What there is no caret for ends its line
      .replace(/(\uE001[^]*)/, (rest) => CARET + rest.slice(1).split(CARET).join(""))
      .replace(/\n +(?=\n|$)/g, "");

  /** Something among others in a list, which needs its dash unless it is in brackets */
  const writeItem = (text: string) => (isJson || isInline ? text : `- ${text}`);

  return { writeText, writeValue, writeKey, writeAll, writeItem, line, isJson };
}

type Writer = ReturnType<typeof createWriter>;

function completePlace(
  source: string,
  place: Place,
  shape: Shape,
  format: FileFormat,
  text?: Completion | null,
): Completion | null {
  const { outline, path, typed, own, quote, beside, isKey, scalar } = place;
  const said = getAt(outline.value, path);
  const isInline = beside === "brackets";
  const lineStart = source.lastIndexOf("\n", place.from - 1) + 1;
  const indent = /^[ ]*/.exec(source.slice(lineStart))![0].length;
  const createAt = (column: number) =>
    createWriter(format, format === "json" ? indent : column, isInline, quote);
  const writer = createAt(place.column);

  // What is chosen brings quotes of its own
  let from = quote ? place.from - 1 : place.from;
  let to = place.isClosed ? place.to + 1 : place.to;
  let items: CompletionItem[] = [];

  if (isKey && Array.isArray(said)) {
    // A word below the items of a list is one of them, once it has its dash
    items = listItems(shape, said, createAt(place.column + 2));
  } else if (isKey) {
    items = listKeys(shape, said, writer, { own, hasColon: place.hasColon });
  } else {
    if (scalar?.style === "block") return null;
    const last = path[path.length - 1];
    const list = typeof last === "number" ? getAt(outline.value, path.slice(0, -1)) : undefined;
    const others = Array.isArray(list) ? list.filter((_, at) => at !== last) : [];
    const values = [
      ...listValues(shape, others, writer),
      ...(text?.items || []).map((item) => ({
        ...item,
        ...(writer.isJson || quote ? fill(quoteText(unfill(item), quote)) : {}),
      })),
    ];
    if (writer.isJson) {
      items = [...values, ...listWhole(shape, undefined, writer)];
    } else if (isInline || quote) {
      items = values;
    } else if (beside === "key") {
      const below = createAt(place.owner + 2);
      const inBelow = typed
        ? []
        : tellApart(
            listKeys(shape, undefined, below),
            shape.values ? [] : listItems(shape, [], createAt(place.owner + 4)),
          );
      items = values;
      if (inBelow.length > 0) {
        // Said on the lines below, so that nothing is left behind the colon
        from = source.slice(0, from).trimEnd().length;
        items = [
          ...values.map((item) => putBefore(item, " ")),
          ...inBelow.map((item) => putBefore(item, below.line())),
        ];
      }
    } else {
      const inList = beside === "nothing" ? listItems(shape, [], createAt(place.column + 2)) : [];
      items = [
        ...(inList.length > 0 && !shape.language ? [] : values),
        ...tellApart(listKeys(shape, undefined, writer), inList),
      ];
    }
  }

  if (writer.isJson) {
    // Between two things there is a comma, which is easily forgotten
    const before = source.slice(0, from);
    const isAfter = !/(?:^|[[{,:])$/.test(before.trimEnd());
    const isBefore = /^\s*[^\s\]},:]/.test(source.slice(to)) && !place.hasColon;
    if (isAfter) {
      const gap = before.slice(before.trimEnd().length);
      from -= gap.length;
      items = items.map((item) => putBefore(item, `,${gap}`));
    }
    if (isBefore) items = items.map((item) => ({ ...item, ...fill(`${unfill(item)},`) }));
  }

  const found = filterItems(typed ? items.filter((item) => !isMany(item)) : items, typed);
  // A key that is written in full still needs its colon, and what follows it
  const whole = isKey && !place.hasColon && items.find(({ label }) => label === typed);
  return {
    from,
    to: Math.max(from, to),
    typed,
    ...found,
    ...(whole && { items: [whole, ...found.items] }),
    // A number is one already, whatever else begins with it
    isWhole: !whole && Boolean(found.isWhole || text?.isWhole || /^-?\d/.test(typed)),
  };
}

/** Where there can be one of something or a list of them, those that start a list show their dash */
const tellApart = (keys: CompletionItem[], items: CompletionItem[]): CompletionItem[] => [
  ...keys,
  ...(keys.length > 0 ? items.map((item) => ({ ...item, label: `- ${item.label}` })) : items),
];

/** Several keys at once are for where there is nothing yet, and not for who types one of them */
const isMany = ({ label }: CompletionItem) => label.includes(", ");

const putBefore = (item: CompletionItem, before: string): CompletionItem => ({
  ...item,
  ...fill(before + unfill(item)),
});

function listValues(shape: Shape, others: unknown[], { writeValue }: Writer): CompletionItem[] {
  return (shape.values?.() || [])
    .filter(({ value }) => !others.some((each) => equal(each, value)))
    .map(({ value, about, kind, icon }: Choice) => ({
      label: typeof value === "object" ? JSON.stringify(value) : String(value),
      ...fill(writeValue(value)),
      detail: about || undefined,
      kind: kind ?? (typeof value === "string" ? "value" : "constant"),
      ...(icon && { icon }),
    }));
}

/** What a list can have next: something to choose, or the start of something with parts */
function listItems(shape: Shape, others: unknown[], writer: Writer): CompletionItem[] {
  const item = shape.items?.(undefined);
  if (!item) return [];
  return [
    ...listValues(item, others, writer),
    ...listWhole(item, undefined, writer),
    ...(writer.isJson ? [] : listKeys(item, undefined, writer, { isPart: true })),
  ].map((each) => ({ ...each, ...fill(writer.writeItem(unfill(each))) }));
}

/** All that something new cannot go without, in one */
function listWhole(shape: Shape, said: unknown, writer: Writer): CompletionItem[] {
  const keys = shape.keys?.() || {};
  const missing = (shape.needs || []).filter(
    (key) => key in keys && !(isObject(said) && key in said),
  );
  if (missing.length < (writer.isJson ? 1 : 2)) return [];
  const { isJson, line } = writer;
  const inner = isJson ? undefined : writer.writeAll(missing, keys);
  return [
    {
      label: missing.join(", "),
      ...fill(
        inner ??
          `{${line(2)}${writer.writeAll(missing, keys).split(line()).join(line(2))}${line()}}`,
      ),
      detail: "all it needs",
      kind: "key",
      chain: true,
    },
  ];
}

/** The keys that an object has not got yet, with what it cannot go without before all others */
function listKeys(
  shape: Shape,
  said: unknown,
  writer: Writer,
  place: { own?: string; hasColon?: boolean; isPart?: boolean } = {},
): CompletionItem[] {
  const keys = shape.keys?.() || {};
  const has = isObject(said) ? Object.keys(said).filter((key) => key !== place.own) : [];
  const missing = (shape.needs || []).filter((key) => key in keys && !has.includes(key));
  const names = [...missing, ...Object.keys(keys).filter((key) => !missing.includes(key))];
  const isNew = has.length === 0 && !place.hasColon && !place.isPart;
  return [
    ...(isNew ? listWhole(shape, said, writer).filter(() => !writer.isJson) : []),
    ...names
      .filter((key) => !has.includes(key))
      .map((key): CompletionItem => {
        const inner = keys[key](undefined);
        return {
          label: key,
          ...fill(place.hasColon ? writer.writeText(key) : writer.writeKey(key, inner)),
          detail: inner.about || undefined,
          kind: shape.isNamed ? "attribute" : "key",
          chain: !place.hasColon,
        };
      }),
  ];
}
