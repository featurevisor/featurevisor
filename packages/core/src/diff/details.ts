import { isDeepStrictEqual } from "node:util";

import { ENVIRONMENT_KEYS, writesEnvironment } from "../config/environmentSettings";
import { DEADLINE_FIELDS } from "../metadata";
import { lineEdits } from "../rewrite/diff";
import { alignLines } from "./align";
import {
  built,
  conditionLines,
  describeConditions,
  sameConditions,
  withBuiltConditions,
  type ConditionsView,
} from "./conditions";
import { ENTITY_SHAPES, titleOf, type Brief, type BriefWords, type Shape } from "./shapes";
import { textStyle, type DiffStyle } from "./style";
import {
  blockLines,
  fitsOnOneLine,
  inline,
  nameOf,
  type Stringify,
  type ValueFormat,
  without,
} from "./values";

/** A line of a value written as a block: kept, removed or added */
export interface DiffLine {
  kind: " " | "-" | "+";
  text: string;
}

/** Authored identities for readable reports, separate from positional JSON field changes. */
export interface DiffDetail {
  label: string;
  kind: "added" | "removed" | "changed" | "reordered";
  before?: unknown;
  after?: unknown;
  position?: number;
  /** An item of a list or a map, whose changes read as `<label> updated` */
  item?: boolean;
  children?: DiffDetail[];
  /** The values on one line each, as the report writes them */
  text?: { before?: string; after?: string };
  /** A value too long for one line, as its lines, the changed ones with a few around them */
  lines?: DiffLine[];
  /** Names added to and removed from a list whose order means nothing */
  items?: { added: string[]; removed: string[] };
}

/** How diff reads and writes a project's definitions */
export interface DiffView extends ConditionsView {
  /** Writes a long value as a block, in the project's own format */
  stringify?: Stringify;
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value: RecordValue, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const field = (value: RecordValue, key: string) => (own(value, key) ? value[key] : undefined);

/** Keys in the order given, then the after side's own, then keys only the before side has */
function keysOf(order: readonly string[], before: RecordValue, after: RecordValue): string[] {
  const keys = new Set(order.filter((key) => own(before, key) || own(after, key)));
  for (const key of [...Object.keys(after), ...Object.keys(before)]) keys.add(key);
  return Array.from(keys);
}

const VALUE: Shape = { kind: "value" };

/** Lines kept around a change in a block */
const CONTEXT = 3;

/** The lines of two blocks that changed, with up to three lines around each change */
export function lineDiff(before: string[], after: string[]): DiffLine[] {
  const edits = lineEdits(before, after, alignLines);
  const near = edits.map((_, index) =>
    edits
      .slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1)
      .some((edit) => edit.kind !== " "),
  );
  const lines: DiffLine[] = [];
  edits.forEach((edit, index) => {
    if (near[index]) lines.push({ kind: edit.kind, text: edit.line });
    // lines left out, before, between or after the changes, show once as ⋯
    else if (index === 0 || near[index - 1]) lines.push({ kind: " ", text: "⋯" });
  });
  return lines;
}

function wordsFor(view: DiffView): BriefWords {
  return {
    conditions: (value) => describeConditions(value, view),
    value: (value, format) => inline(value, format),
  };
}

const group = (label: string, children: DiffDetail[], item = false): DiffDetail[] =>
  children.length ? [{ label, kind: "changed", children, ...(item ? { item } : {}) }] : [];

/** A value changed: on one line when both sides fit, otherwise as a line diff of blocks */
function changedValue(
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
  format?: ValueFormat,
): DiffDetail[] {
  const text = { before: inline(before, format), after: inline(after, format) };
  // values a format writes alike, such as userId and [userId] as names, read as written
  if (format && text.before === text.after) return changedValue(label, before, after, view);
  const multiline = (value: unknown) => typeof value === "string" && value.includes("\n");
  if (
    fitsOnOneLine(text.before) &&
    fitsOnOneLine(text.after) &&
    !multiline(before) &&
    !multiline(after)
  ) {
    return [{ label, kind: "changed", before, after, text }];
  }
  const lines = lineDiff(blockLines(before, view.stringify), blockLines(after, view.stringify));
  // blocks alike line for line, such as text differing only in its final line break, read
  // as their quoted values, which show the difference
  if (lines.every((line) => line.kind === " ")) {
    return [
      {
        label,
        kind: "changed",
        before,
        after,
        text: { before: inline(before), after: inline(after) },
      },
    ];
  }
  return [{ label, kind: "changed", before, after, lines }];
}

function changedConditions(
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (sameConditions(before, after, view)) return [];
  const outlines = { before: conditionLines(before, view), after: conditionLines(after, view) };
  // One condition each side reads on one line, and more as an outline showing what changed.
  if (outlines.before.length === 1 && outlines.after.length === 1) {
    const text = {
      before: describeConditions(before, view),
      after: describeConditions(after, view),
    };
    if (fitsOnOneLine(text.before) && fitsOnOneLine(text.after)) {
      return [{ label, kind: "changed", before, after, text }];
    }
  }
  const lines = lineDiff(outlines.before, outlines.after);
  return [{ label, kind: "changed", before, after, lines }];
}

const scalar = (value: unknown) => value === null || typeof value !== "object";

function changedNames(
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (!Array.isArray(before) || !Array.isArray(after) || ![...before, ...after].every(scalar)) {
    return changedValue(label, before, after, view, "names");
  }
  // compared by value, so 1 and "1" differ though they read alike, and written as names
  const identity = (item: unknown) => JSON.stringify(item);
  const previous = new Set(before.map(identity));
  const next = new Set(after.map(identity));
  const added = after.filter((item) => !previous.has(identity(item)));
  const removed = before.filter((item) => !next.has(identity(item)));
  if (added.length || removed.length) {
    // names bare when every item is one, otherwise values, so 1 and "1" never read alike
    const strings = [...before, ...after].every((item) => typeof item === "string");
    const names = (items: unknown[]) =>
      items.map((item) => inline(item, strings ? "names" : "value"));
    return [
      {
        label,
        kind: "changed",
        before,
        after,
        items: { added: names(added), removed: names(removed) },
      },
    ];
  }
  // the same names with some repeated a different number of times is a changed value
  const sorted = (items: unknown[]) => items.map(identity).sort();
  if (!isDeepStrictEqual(sorted(before), sorted(after))) {
    return changedValue(label, before, after, view, "names");
  }
  return [
    {
      label,
      kind: "reordered",
      before,
      after,
      text: { before: inline(before, "names"), after: inline(after, "names") },
    },
  ];
}

/** The field `about` names an item by, which its fields then leave out */
function subjectOf(item: unknown): string[] {
  if (!record(item)) return [];
  const key = ["feature", "segment", "variable", "schema"].find(
    (name) => typeof item[name] === "string",
  );
  return key ? [key] : [];
}

/** What the item at a position is about, for lists matched by position */
function about(item: unknown): string {
  if (!record(item)) return "";
  for (const key of ["feature", "segment", "variable", "schema"]) {
    if (typeof item[key] === "string") return ` (${key} ${nameOf(item[key])})`;
  }
  const where = [
    typeof item.environment === "string" ? item.environment : undefined,
    typeof item.at === "number" ? `at ${item.at}` : undefined,
  ].filter(Boolean);
  return where.length ? ` (${where.join(", ")})` : "";
}

type ListShape = Extract<Shape, { kind: "list" }>;

/** A value's leaves, by their path, to measure how alike two items are */
function leaves(value: unknown, path = "", into = new Map<string, string>()) {
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) leaves(child, `${path}/${key}`, into);
  } else into.set(path, JSON.stringify(value));
  return into;
}

/** How alike two items are, from 0 to 1: the share of their leaves both hold */
function likeness(left: Map<string, string>, right: Map<string, string>): number {
  let same = 0;
  for (const [path, value] of left) if (right.get(path) === value) same++;
  return left.size + right.size ? (2 * same) / (left.size + right.size) : 1;
}

/** Items at least this alike are one item changed, and less alike ones one removed and one added */
const ALIKE = 0.5;

/** The most pairs of items one gap weighs, about 2 MB of tables */
const MOST_PAIRS_WEIGHED = 250_000;

/**
 * Items without an identity, paired as a text diff pairs lines: equal items first, then
 * between them the most alike, in order. An item inserted or removed then changes no other.
 * Each pair is [before index, after index], one side missing for an item added or removed.
 */
function pairs(
  before: unknown[],
  after: unknown[],
  /** An item as it is compared, such as with its conditions as the trees they build */
  comparable: (value: unknown) => unknown = (value) => value,
): Array<[number?, number?]> {
  const forms = { before: before.map(comparable), after: after.map(comparable) };
  const matched = alignLines(
    forms.before.map((value) => JSON.stringify(value)),
    forms.after.map((value) => JSON.stringify(value)),
  );
  const result: Array<[number?, number?]> = [];
  // leaves only for items left between equal ones, measured once each
  const previous: Array<Map<string, string> | undefined> = [];
  const next: Array<Map<string, string> | undefined> = [];
  let i = 0;
  let j = 0;
  const gap = (endI: number, endJ: number) => {
    const rows = endI - i;
    const columns = endJ - j;
    // a gap too large to weigh every pair is paired by position, as lines are without a diff
    if (rows * columns > MOST_PAIRS_WEIGHED) {
      for (let offset = 0; offset < Math.max(rows, columns); offset++) {
        result.push([
          offset < rows ? i + offset : undefined,
          offset < columns ? j + offset : undefined,
        ]);
      }
      i = endI;
      j = endJ;
      return;
    }
    const width = columns + 1;
    const alike = new Float64Array(rows * columns);
    for (let row = 0; row < rows; row++) {
      const left = (previous[i + row] ??= leaves(forms.before[i + row]));
      for (let column = 0; column < columns; column++) {
        const right = (next[j + column] ??= leaves(forms.after[j + column]));
        alike[row * columns + column] = likeness(left, right);
      }
    }
    // the best total likeness pairing items in order, from each corner to the end of the gap
    const best = new Float64Array((rows + 1) * width);
    const paired = (row: number, column: number) => {
      const score = alike[row * columns + column];
      return score >= ALIKE ? score + best[(row + 1) * width + column + 1] : 0;
    };
    for (let row = rows - 1; row >= 0; row--) {
      for (let column = columns - 1; column >= 0; column--) {
        best[row * width + column] = Math.max(
          best[(row + 1) * width + column],
          best[row * width + column + 1],
          paired(row, column),
        );
      }
    }
    let row = 0;
    let column = 0;
    while (row < rows && column < columns) {
      const score = paired(row, column);
      if (score > 0 && best[row * width + column] === score) {
        result.push([i + row++, j + column++]);
      } else if (best[(row + 1) * width + column] >= best[row * width + column + 1]) {
        result.push([i + row++, undefined]);
      } else {
        result.push([undefined, j + column++]);
      }
    }
    while (row < rows) result.push([i + row++, undefined]);
    while (column < columns) result.push([undefined, j + column++]);
    i = endI;
    j = endJ;
  };
  matched.forEach((to, from) => {
    if (to === -1) return;
    gap(from, to);
    result.push([from, to]);
    i = from + 1;
    j = to + 1;
  });
  gap(before.length, after.length);
  return result;
}

/** Each item's identity on both sides, or undefined to match them by position */
function identities(
  shape: ListShape,
  before: unknown[],
  after: unknown[],
):
  | { label: (id: string) => string; ids: (items: unknown[]) => string[]; field: string }
  | undefined {
  const by = (fieldName: string, quote = false) => {
    const ids = (items: unknown[]) =>
      items.map((item) => (record(item) ? item[fieldName] : undefined)) as string[];
    const valid = (items: unknown[]) => {
      const values = ids(items);
      return (
        values.every((value) => typeof value === "string" && value !== "") &&
        new Set(values).size === values.length
      );
    };
    if (!valid(before) || !valid(after)) return undefined;
    return {
      ids,
      field: fieldName,
      label: (id: string) => `${shape.noun} ${quote ? JSON.stringify(id) : nameOf(id)}`,
    };
  };
  switch (shape.identity) {
    case "key":
    case "optionalKey":
      return by("key");
    case "value":
      return by("value");
    case "assertion":
      return by("key") ?? by("description", true);
    default:
      return undefined;
  }
}

/**
 * An item's label on its own, by its identity when it has one, otherwise by its position, and
 * the field it is named by, which its description leaves out
 */
function itemLabel(shape: ListShape, item: unknown, index: number): [string, string[]] {
  const fieldName =
    shape.identity === "value" ? "value" : shape.identity === "position" ? undefined : "key";
  const id = fieldName && record(item) ? item[fieldName] : undefined;
  if (typeof id === "string" && id) return [`${shape.noun} ${nameOf(id)}`, [fieldName!]];
  if (shape.identity === "assertion" && record(item) && typeof item.description === "string") {
    return [`${shape.noun} ${JSON.stringify(item.description)}`, ["description"]];
  }
  return [`${shape.noun} ${index + 1}${about(item)}`, subjectOf(item)];
}

/** Items of a list: matched by identity, or by position */
function changedList(
  shape: ListShape,
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    return changedValue(label, before, after, view);
  }
  const children: DiffDetail[] = [];
  const matched = identities(shape, before, after);
  if (matched) {
    const previous = new Map(matched.ids(before).map((id, index) => [id, before[index]]));
    const nextIds = matched.ids(after);
    const next = new Map(nextIds.map((id, index) => [id, after[index]]));
    for (const id of previous.keys()) {
      if (!next.has(id)) {
        children.push(
          describeAs(
            "removed",
            shape.item,
            matched.label(id),
            previous.get(id),
            view,
            shape.brief,
            [matched.field],
          ),
        );
      }
    }
    nextIds.forEach((id, index) => {
      const itemLabel = matched.label(id);
      if (!previous.has(id)) {
        children.push({
          ...describeAs("added", shape.item, itemLabel, next.get(id), view, shape.brief, [
            matched.field,
          ]),
          position: index + 1,
        });
      } else {
        children.push(
          ...item(compare(shape.item, itemLabel, previous.get(id), next.get(id), view)),
        );
      }
    });
    // An item whose identity alone changed, in the same place, reads as renamed.
    renames(children, matched.field, previous, next, nextIds, Array.from(previous.keys()), shape);
    // An insertion shifts positions, but only a change in relative order reorders existing items.
    const kept = (ids: string[], other: Map<string, unknown>) => ids.filter((id) => other.has(id));
    const order = {
      before: kept(Array.from(previous.keys()), next),
      after: kept(nextIds, previous),
    };
    if (!isDeepStrictEqual(order.before, order.after)) {
      children.push({
        label: `${shape.noun} order`,
        kind: "reordered",
        before: Array.from(previous.keys()),
        after: nextIds,
        text: {
          before: Array.from(previous.keys()).map(nameOf).join(", "),
          after: nextIds.map(nameOf).join(", "),
        },
      });
    }
  } else {
    // Lists whose items need an identity say so when they fall back to positions.
    const explained = shape.identity === "key" || shape.identity === "value";
    // An item that moved says where it was, so it never shares a number with one removed.
    const name = (index: number, value: unknown, was = index) => {
      const at = was === index ? `${index + 1}` : `${was + 1}, now ${index + 1}`;
      return explained ? `${shape.noun} at position ${at}` : `${shape.noun} ${at}${about(value)}`;
    };
    // items alike once their conditions are built pair, so a condition written another way
    // changes no item
    const comparable = (value: unknown) => withBuiltShape(shape.item, value, view);
    for (const [from, to] of pairs(before, after, comparable)) {
      if (from === undefined) {
        children.push({
          ...describeAs(
            "added",
            shape.item,
            name(to!, after[to!]),
            after[to!],
            view,
            shape.brief,
            explained ? [] : subjectOf(after[to!]),
          ),
          position: to! + 1,
        });
      } else if (to === undefined) {
        children.push(
          describeAs(
            "removed",
            shape.item,
            name(from, before[from]),
            before[from],
            view,
            shape.brief,
            explained ? [] : subjectOf(before[from]),
          ),
        );
      } else {
        children.push(
          ...item(compare(shape.item, name(to, after[to], from), before[from], after[to], view)),
        );
      }
    }
    if (explained && children.length) {
      label += " (compared by position: missing or duplicate identities)";
    }
  }
  return group(label, children);
}

/**
 * A removed and an added item at the same position, alike in everything but their identity,
 * become one detail: `Rule renamed: 1 → everyone`.
 */
function renames(
  children: DiffDetail[],
  identity: string,
  previous: Map<string, unknown>,
  next: Map<string, unknown>,
  nextIds: string[],
  previousIds: string[],
  shape: ListShape,
) {
  const bare = (value: unknown) => (record(value) ? without(value, identity) : value);
  nextIds.forEach((id, index) => {
    const old = previousIds[index];
    if (old === undefined || previous.has(id) || next.has(old)) return;
    if (!isDeepStrictEqual(bare(previous.get(old)), bare(next.get(id)))) return;
    const removed = children.findIndex(
      (detail) => detail.kind === "removed" && detail.before === previous.get(old),
    );
    const added = children.findIndex(
      (detail) => detail.kind === "added" && detail.after === next.get(id),
    );
    if (removed === -1 || added === -1) return;
    children[added] = {
      label: `${shape.noun} renamed`,
      kind: "changed",
      before: old,
      after: id,
      text: { before: nameOf(old), after: nameOf(id) },
    };
    children.splice(removed, 1);
  });
}

/** A list or map item's changes, which read as `<label> updated` */
const item = (details: DiffDetail[]): DiffDetail[] =>
  details.map((detail) => (detail.children ? { ...detail, item: true } : detail));

/** Variable mutations: a map of paths, or a list matched whole, since a path can repeat */
function changedMutations(
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (Array.isArray(before) !== Array.isArray(after)) {
    return group(label, [
      ...changedValue(
        "Form",
        Array.isArray(before) ? "list" : "map",
        Array.isArray(after) ? "list" : "map",
        view,
      ),
      ...changedValue("Entries", before, after, view),
    ]);
  }
  if (!Array.isArray(before) || !Array.isArray(after)) {
    if (!record(before) || !record(after)) return changedValue(label, before, after, view);
    return compare({ kind: "dict", value: VALUE }, label, before, after, view);
  }
  const remaining = [...before];
  const reordered =
    before.length === after.length &&
    after.every((entry) => {
      const index = remaining.findIndex((previous) => isDeepStrictEqual(previous, entry));
      if (index === -1) return false;
      remaining.splice(index, 1);
      return true;
    });
  if (reordered) {
    return group(label, [
      {
        label: "Item order",
        kind: "reordered",
        before,
        after,
        text: { before: inline(before), after: inline(after) },
      },
    ]);
  }
  const children: DiffDetail[] = [];
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    const mutationLabel = `Mutation at position ${index + 1}`;
    if (index >= before.length)
      children.push(describeAs("added", VALUE, mutationLabel, after[index], view));
    else if (index >= after.length)
      children.push(describeAs("removed", VALUE, mutationLabel, before[index], view));
    else children.push(...compare(VALUE, mutationLabel, before[index], after[index], view));
  }
  return group(label, children);
}

/** Metadata reads by its own keys: the owner, each deadline by its type, then the project's keys */
function changedMetadata(
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (!record(before) || !record(after)) return changedValue(label, before, after, view);
  const children = keysOf(["owner", "deadlines"], before, after).flatMap((key) => {
    const previous = field(before, key);
    const next = field(after, key);
    if (isDeepStrictEqual(previous, next)) return [];
    if (key === "owner") return compare(VALUE, "Owner", previous, next, view);
    if (key === "deadlines" && record(previous) && record(next)) {
      return keysOf([], previous, next).flatMap((type) => {
        const label = `Deadline ${nameOf(type)}`;
        const was = field(previous, type);
        const now = field(next, type);
        if (!record(was) || !record(now)) return compare(DEADLINE, label, was, now, view);
        // a deadline's own fields read as titles, and the project's as written
        return group(
          label,
          keysOf(DEADLINE_FIELDS, was, now).flatMap((name) =>
            compare(
              VALUE,
              DEADLINE_FIELDS.includes(name) ? titleOf(name) : JSON.stringify(name),
              field(was, name),
              field(now, name),
              view,
            ),
          ),
        );
      });
    }
    return compare(
      VALUE,
      key === "deadlines" ? "Deadlines" : JSON.stringify(key),
      previous,
      next,
      view,
    );
  });
  return group(label, children);
}

const DEADLINE: Shape = { kind: "map", order: DEADLINE_FIELDS, fields: () => ({}) };

/** The changes between two values of a shape, under one label */
function compare(
  shape: Shape,
  label: string,
  before: unknown,
  after: unknown,
  view: DiffView,
): DiffDetail[] {
  if (isDeepStrictEqual(before, after)) return [];
  // A value for every environment alike, as in a project without environments, is that value.
  if (shape.kind === "environments" && !record(before) && !record(after)) {
    return compare(shape.value, label, before, after, view);
  }
  // Entries by environment, or entries that name themselves, added or removed together read
  // one by one, as they would among others.
  const oneByOne = (value: unknown) =>
    record(value) &&
    Object.keys(value).length > 0 &&
    (shape.kind === "environments" || (shape.kind === "dict" && shape.noun !== undefined));
  if (before === undefined && oneByOne(after)) return compare(shape, label, {}, after, view);
  if (after === undefined && oneByOne(before)) return compare(shape, label, before, {}, view);
  // A switch that is off unless written, such as archived, reads off → on when it is written.
  if (shape.kind === "value" && shape.absent !== undefined) {
    const [was, now] = [before ?? shape.absent, after ?? shape.absent];
    // writing out what leaving it out means changes nothing, so it reads as written
    if (!isDeepStrictEqual(was, now)) return changedValue(label, was, now, view, shape.format);
  }
  if (before === undefined) return [describeAs("added", shape, label, after, view)];
  if (after === undefined) return [describeAs("removed", shape, label, before, view)];
  switch (shape.kind) {
    case "map":
      if (!record(before) || !record(after)) return changedValue(label, before, after, view);
      return group(label, fields(shape, before, after, view));
    case "dict": {
      if (!record(before) || !record(after)) return changedValue(label, before, after, view);
      const children = keysOf([], before, after).flatMap((key) => {
        const name = shape.noun ? `${shape.noun} ${nameOf(key)}` : nameOf(key);
        const previous = field(before, key);
        const next = field(after, key);
        if (previous === undefined || next === undefined) {
          return isDeepStrictEqual(previous, next)
            ? []
            : [
                describeAs(
                  previous === undefined ? "added" : "removed",
                  shape.value,
                  name,
                  previous ?? next,
                  view,
                  shape.brief,
                ),
              ];
        }
        return item(compare(shape.value, name, previous, next, view));
      });
      // A map whose entries name themselves, such as variables, needs no heading of its own.
      return shape.noun ? children : group(label, children);
    }
    case "list":
      return changedList(shape, label, before, after, view);
    case "environments": {
      const byEnvironment = (value: unknown) => record(value);
      if (byEnvironment(before) && byEnvironment(after)) {
        const previous = before as RecordValue;
        const next = after as RecordValue;
        return keysOf([], previous, next).flatMap((environment) =>
          compare(
            shape.value,
            `${label} in ${nameOf(environment)}`,
            field(previous, environment),
            field(next, environment),
            view,
          ),
        );
      }
      if (byEnvironment(before) !== byEnvironment(after)) {
        return [
          describeAs("removed", shape, label, before, view),
          describeAs("added", shape, label, after, view),
        ];
      }
      return compare(shape.value, label, before, after, view);
    }
    case "names":
      return changedNames(label, before, after, view);
    case "conditions":
      return changedConditions(label, before, after, view);
    case "mutations":
      return changedMutations(label, before, after, view);
    case "metadata":
      return changedMetadata(label, before, after, view);
    default:
      return changedValue(label, before, after, view, shape.format);
  }
}

/** The changes to a map of Featurevisor's own keys, in house order */
function fields(
  shape: Extract<Shape, { kind: "map" }>,
  before: RecordValue,
  after: RecordValue,
  view: DiffView,
): DiffDetail[] {
  const shapes = shape.fields();
  return keysOf(shape.order, before, after).flatMap((key) =>
    compare(shapes[key] ?? VALUE, titleOf(key), field(before, key), field(after, key), view),
  );
}

/** Something added or removed, written in full: on one line, as fields, or as a block */
function describeAs(
  kind: "added" | "removed",
  shape: Shape,
  label: string,
  value: unknown,
  view: DiffView,
  brief?: Brief,
  /** Fields the label already names */
  omit: string[] = [],
): DiffDetail {
  const side = kind === "added" ? "after" : "before";
  return { label, kind, [side]: value, ...describe(kind, shape, label, value, view, brief, omit) };
}

function oneLine(
  kind: "added" | "removed",
  text: string,
  lines: () => string[],
): Pick<DiffDetail, "text" | "lines"> {
  const side = kind === "added" ? "after" : "before";
  if (fitsOnOneLine(text)) return { text: { [side]: text } };
  const marker = kind === "added" ? "+" : "-";
  return { lines: lines().map((line) => ({ kind: marker, text: line })) };
}

function describe(
  kind: "added" | "removed",
  shape: Shape,
  label: string,
  value: unknown,
  view: DiffView,
  brief?: Brief,
  omit: string[] = [],
): Pick<DiffDetail, "text" | "lines" | "children"> {
  const briefing = brief ?? (shape.kind === "map" ? shape.brief : undefined);
  const briefly = briefing && record(value) ? briefing(value, wordsFor(view)) : undefined;
  if (briefly !== undefined && fitsOnOneLine(briefly)) {
    return { text: { [kind === "added" ? "after" : "before"]: briefly } };
  }
  const none = { text: { [kind === "added" ? "after" : "before"]: "none" } };
  switch (shape.kind) {
    case "map":
      if (!record(value)) break;
      return { children: members(kind, shape, value, view, omit) };
    case "dict":
      if (!record(value)) break;
      if (!Object.keys(value).length) return none;
      return {
        children: Object.entries(value).map(([key, child]) =>
          describeAs(
            kind,
            shape.value,
            shape.noun ? `${shape.noun} ${nameOf(key)}` : nameOf(key),
            child,
            view,
            shape.brief,
          ),
        ),
      };
    case "list":
      if (!Array.isArray(value)) break;
      if (!value.length) return none;
      return {
        children: value.map((child, index) => {
          const [name, omit] = itemLabel(shape, child, index);
          return describeAs(kind, shape.item, name, child, view, shape.brief, omit);
        }),
      };
    case "environments":
      if (record(value)) {
        return {
          children: Object.entries(value).map(([environment, child]) =>
            describeAs(kind, shape.value, `${label} in ${nameOf(environment)}`, child, view),
          ),
        };
      }
      return describe(kind, shape.value, label, value, view);
    case "conditions":
      return oneLine(kind, describeConditions(value, view), () => conditionLines(value, view));
    case "mutations":
      if (record(value)) return describe(kind, { kind: "dict", value: VALUE }, label, value, view);
      if (Array.isArray(value)) {
        return describe(
          kind,
          { kind: "list", item: VALUE, noun: "Mutation", identity: "position" },
          label,
          value,
          view,
        );
      }
      break;
    case "metadata":
      if (record(value)) {
        return {
          children: Object.entries(value).flatMap(([key, child]) => {
            if (key === "owner") return [describeAs(kind, VALUE, "Owner", child, view)];
            if (key === "deadlines" && record(child)) {
              return Object.entries(child).map(([type, deadline]) =>
                describeAs(kind, DEADLINE, `Deadline ${nameOf(type)}`, deadline, view),
              );
            }
            return [describeAs(kind, VALUE, JSON.stringify(key), child, view)];
          }),
        };
      }
      break;
    case "names":
    case "value": {
      const format = shape.kind === "names" ? "names" : shape.format;
      return oneLine(kind, inline(value, format), () => blockLines(value, view.stringify));
    }
  }
  return oneLine(kind, inline(value), () => blockLines(value, view.stringify));
}

/** A map's fields in house order, each written in full, those by environment one each */
function members(
  kind: "added" | "removed",
  shape: Extract<Shape, { kind: "map" }>,
  value: RecordValue,
  view: DiffView,
  omit: string[] = [],
): DiffDetail[] {
  const shapes = shape.fields();
  return keysOf(shape.order, {}, value).flatMap((key) => {
    if (omit.includes(key)) return [];
    const child = shapes[key] ?? VALUE;
    const label = titleOf(key);
    // lists by environment read as one line each, Rules in production, never nested
    if (child.kind === "environments" && record(value[key])) {
      return describe(kind, child, label, value[key], view).children ?? [];
    }
    // a map whose entries name themselves needs no heading of its own
    if (child.kind === "dict" && child.noun && record(value[key])) {
      return describe(kind, child, label, value[key], view).children ?? [];
    }
    return [describeAs(kind, child, label, value[key], view)];
  });
}

/** A definition added or removed, field by field, without its description, which heads it */
export function describeDefinition(
  entity: string,
  value: unknown,
  kind: "added" | "removed",
  view: DiffView = TREES,
): DiffDetail[] {
  const shape = ENTITY_SHAPES[entity];
  if (!shape || shape.kind !== "map" || !record(value)) {
    return [describeAs(kind, VALUE, "Definition", value, view)];
  }
  if (entity === "test") return describeTestSpec(kind, shape, value);
  return members(kind, shape, value, view, ["description"]);
}

/** Test specs added at most list this many assertions, by name */
const LISTED_ASSERTIONS = 5;

/** A test spec in brief: how many assertions it has, and the first few by name */
function describeTestSpec(
  kind: "added" | "removed",
  shape: Extract<Shape, { kind: "map" }>,
  value: RecordValue,
): DiffDetail[] {
  const assertions = Array.isArray(value.assertions) ? value.assertions : [];
  const list = shape.fields().assertions as ListShape;
  const listed = assertions.slice(0, LISTED_ASSERTIONS);
  const labels = listed.map((assertion, index) => itemLabel(list, assertion, index)[0]);
  // assertions named alike but for their number say what they test with, when it is short
  const alike = (label: string) => label.replace(/^\S+ \d+/, "");
  const repeated = new Set(
    labels.map(alike).filter((about, index, all) => all.indexOf(about) !== index),
  );
  const named: DiffDetail[] = listed.map((assertion, index) => {
    const context = record(assertion) && record(assertion.context) ? assertion.context : undefined;
    const words = context
      ? Object.entries(context)
          .map(([key, value]) => `${nameOf(key)} ${inline(value)}`)
          .join(", ")
      : "";
    const withContext =
      repeated.has(alike(labels[index])) && words && fitsOnOneLine(`${labels[index]}: ${words}`);
    return { label: withContext ? `${labels[index]}: ${words}` : labels[index], kind };
  });
  if (assertions.length > LISTED_ASSERTIONS) {
    named.push({ label: `and ${assertions.length - LISTED_ASSERTIONS} more`, kind });
  }
  const side = kind === "added" ? "after" : "before";
  return [
    {
      label: `${assertions.length} ${assertions.length === 1 ? "assertion" : "assertions"}`,
      kind,
      [side]: assertions,
      children: named,
    },
  ];
}

/** A change to one environment's list, as it reaches an environment that inherits from it */
export interface InheritanceChange {
  environment: string;
  from: string;
  key: string;
  change: "reaches" | "stops" | "starts";
}

/** What a definition's change means for environments that inherit, which its file cannot say */
export function describeInheritanceChanges(
  entity: string,
  before: unknown,
  after: unknown,
  inheritEnvironments: Record<string, { from: string }> | undefined,
): InheritanceChange[] {
  // A new definition reaches them too. A removed one is gone from every environment alike.
  if (!record(after) || !inheritEnvironments) return [];
  const previous = record(before) ? before : {};
  const keys: readonly string[] = ENVIRONMENT_KEYS[entity as keyof typeof ENVIRONMENT_KEYS] || [];
  return keys.flatMap((key) =>
    Object.entries(inheritEnvironments).flatMap(([environment, { from }]) => {
      const had = writesEnvironment(previous[key], environment);
      const has = writesEnvironment(after[key], environment);
      const change = (kind: InheritanceChange["change"]) => [
        { environment, from, key, change: kind },
      ];
      if (!had && has) return writesEnvironment(previous[key], from) ? change("stops") : [];
      if (had && !has) return writesEnvironment(after[key], from) ? change("starts") : [];
      if (had) return [];
      const list = (value: unknown) =>
        record(value) && own(value, from) ? value[from] : undefined;
      return isDeepStrictEqual(list(previous[key]), list(after[key])) ? [] : change("reaches");
    }),
  );
}

export function formatInheritanceChange({
  environment,
  from,
  key,
  change,
}: InheritanceChange): string {
  if (change === "reaches")
    return `Also reaches ${environment}, which inherits ${key} from ${from}.`;
  return change === "stops"
    ? `${environment} stops inheriting ${key} from ${from}.`
    : `${environment} now inherits ${key} from ${from}.`;
}

const TREES: DiffView = { options: {}, expressions: false };

/** A value with every `conditions` its shape holds as the tree it builds, for comparing meaning */
function withBuiltShape(shape: Shape, value: unknown, view: DiffView): unknown {
  switch (shape.kind) {
    case "conditions":
      return built(value, view);
    case "map": {
      if (!record(value)) return value;
      const shapes = shape.fields();
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          shapes[key] ? withBuiltShape(shapes[key], child, view) : child,
        ]),
      );
    }
    case "dict":
      if (!record(value)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          withBuiltShape(shape.value, child, view),
        ]),
      );
    case "list":
      return Array.isArray(value)
        ? value.map((child) => withBuiltShape(shape.item, child, view))
        : value;
    case "environments":
      if (record(value)) {
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [
            key,
            withBuiltShape(shape.value, child, view),
          ]),
        );
      }
      return withBuiltShape(shape.value, value, view);
    default:
      return value;
  }
}

/** The entity types whose conditions Core finds by location, as the builder reads them */
const LOCATED = ["feature", "segment", "variable", "schema"];

/**
 * A definition with every `conditions` value as the tree it builds, so definitions that only
 * write conditions another way compare equal. Other entity types, such as attributes with
 * schema mutations, are read through their shape.
 */
export function withMeaning(entity: string, value: unknown, view: DiffView): unknown {
  if (LOCATED.includes(entity)) return withBuiltConditions(entity, value, view);
  const shape = ENTITY_SHAPES[entity];
  return shape ? withBuiltShape(shape, value, view) : value;
}

export function describeDefinitionChanges(
  entity: string,
  before: unknown,
  after: unknown,
  view: DiffView = TREES,
): DiffDetail[] {
  if (before === undefined || after === undefined) {
    return describeDefinition(
      entity,
      before ?? after,
      before === undefined ? "added" : "removed",
      view,
    );
  }
  const shape = ENTITY_SHAPES[entity];
  if (!shape || shape.kind !== "map" || !record(before) || !record(after)) {
    return compare(VALUE, "Definition", before, after, view);
  }
  return fields(shape, before, after, view);
}

/** Lines of something added or removed: its label, then its fields or its block, marked alike */
function formatWhole(
  detail: DiffDetail,
  style: DiffStyle,
  prefix: string,
  kind: "added" | "removed",
  nested: boolean,
): string[] {
  const write = kind === "added" ? style.added : style.removed;
  const head = nested ? detail.label : `${detail.label} ${kind}`;
  const position = !nested && detail.position ? ` (position ${detail.position})` : "";
  const text = kind === "added" ? detail.text?.after : detail.text?.before;
  if (text !== undefined) return [write(prefix, `${head}${position}: ${text}`)];
  return [
    write(prefix, `${head}${position}`),
    ...(detail.children ?? []).flatMap((child) =>
      formatWhole(child, style, `${prefix}  `, kind, true),
    ),
    ...(detail.lines ?? []).map((line) => write(`${prefix}  `, line.text)),
  ];
}

/** The details of a definition added or removed: every line marked alike, without the kind */
export function formatDefinition(
  details: DiffDetail[],
  kind: "added" | "removed",
  style: DiffStyle = textStyle(),
): string[] {
  return details.flatMap((detail) => formatWhole(detail, style, "  ", kind, true));
}

export function formatDetails(
  details: DiffDetail[],
  style: DiffStyle = textStyle(),
  indent = 2,
): string[] {
  const lines: string[] = [];
  const prefix = " ".repeat(indent);
  for (const detail of details) {
    if (detail.kind === "added" || detail.kind === "removed") {
      lines.push(...formatWhole(detail, style, prefix, detail.kind, false));
    } else if (detail.children) {
      lines.push(style.group(prefix, detail.label, detail.item ? " updated" : ""));
      lines.push(...formatDetails(detail.children, style, indent + 2));
    } else if (detail.items) {
      lines.push(...style.items(prefix, detail.label, detail.items.added, detail.items.removed));
    } else if (detail.lines) {
      // a block without a label, such as a configuration file, sits at the label's place
      const inner = detail.label ? `${prefix}  ` : prefix;
      if (detail.label) lines.push(style.group(prefix, detail.label, ""));
      for (const line of detail.lines) lines.push(style.line(inner, line.kind, line.text));
    } else {
      lines.push(
        ...style.changed(
          prefix,
          `${detail.label}${detail.kind === "reordered" ? " (reordered)" : ""}`,
          detail.text?.before ?? inline(detail.before),
          detail.text?.after ?? inline(detail.after),
        ),
      );
    }
  }
  return lines;
}
