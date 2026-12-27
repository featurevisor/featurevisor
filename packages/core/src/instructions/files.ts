import type { EntityType } from "@featurevisor/types";
import { parsers, type CustomParser } from "@featurevisor/parsers";
import {
  Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  visit,
  type Alias,
  type Node,
  type Pair,
  type YAMLSeq,
} from "yaml";

import type { ProjectConfig } from "../config";
import { getLikeness, pairAlike } from "../diff/likeness";
import { formatDefinition, isIgnoredFile } from "../formatter/formatDefinition";
import { getFormatExpressionOptions } from "../formatter/expressions";
import { load, render } from "../rewrite/documents";
import { lineEndings, yamlOptions } from "../rewrite/lines";
import { isDate, isObject, jsonEqual, own } from "./values";

export interface RenderedFile {
  text: string;
  /** Whether it is as `fmt` writes it */
  formatted: boolean;
  /** False when the change could not be merged into the file's lines, so the file was rewritten */
  merged: boolean;
  /** Whether what shared one value in the file by YAML aliases has one of its own now */
  unshared?: boolean;
}

interface Written {
  anchor?: string;
  /** How a scalar is written, such as in double quotes or as a folded block */
  type?: unknown;
  spaceBefore?: boolean;
  comment?: string | null;
  commentBefore?: string | null;
  flow?: boolean;
}

/**
 * How to space the items that replace these: when each after the first has a blank line above it,
 * as in Featurevisor's lists of rules, so will each of the new ones, whichever comes first now
 */
function spacing(items: Written[]): (items: Written[]) => void {
  const first = items[0]?.spaceBefore;
  if (items.length < 2 || !items.slice(1).every((item) => item?.spaceBefore)) return () => {};
  return (next) => next.forEach((item, i) => (item.spaceBefore = i > 0 || first));
}

/** Spaces the items of a new list as those of the lists beside it are, such as another environment's */
function spaceAlike(node: unknown, siblings: unknown[]) {
  if (!isSeq(node)) return;
  const lists = siblings.filter((other) => isSeq(other) && other.items.length > 1);
  if (lists.length === 0) return;
  const isSpaced = lists.every((list) =>
    ((list as YAMLSeq).items as Written[]).slice(1).every((item) => item?.spaceBefore),
  );
  if (isSpaced) (node.items as Written[]).forEach((item, i) => (item.spaceBefore ||= i > 0));
}

/** A new list as wide as this has its items on lines of their own */
const MAX_FLOW_WIDTH = 80;

/** Writes new lists of a few plain values on one line, where all of those in the file are */
function flowAlike(doc: Document): (node: unknown) => void {
  const isPlainList = (node: unknown): node is YAMLSeq =>
    isSeq(node) && node.items.length > 0 && node.items.every(isScalar);
  let found = 0;
  let onOneLine = 0;
  const known = new Set<unknown>();
  visit(doc, {
    Seq(_, node) {
      known.add(node);
      if (!isPlainList(node)) return;
      found += 1;
      if (node.flow) onOneLine += 1;
    },
  });
  if (found === 0 || onOneLine < found) return () => {};
  return (node) =>
    visit(node as Node, {
      Seq(_, list) {
        if (known.has(list) || !isPlainList(list)) return;
        if (JSON.stringify(list.toJSON()).length <= MAX_FLOW_WIDTH) list.flow = true;
      },
    });
}

/** A value's own key, for matching list items */
const keyOf = (value: unknown) =>
  isObject(value) && typeof value.key === "string" ? value.key : undefined;

/**
 * For each new item of a list, the old one it continues: the one with its key, or equal to it,
 * then the one that differs only in its key, then the one that it has most in common with, and then
 * the one in its place, as it may have been written anew where it is
 */
function matchItems(before: unknown[], after: unknown[]): (number | undefined)[] {
  const matches: (number | undefined)[] = after.map(() => undefined);
  const free = new Set(before.keys());
  const take = (i: number, from: number | undefined) => {
    if (from !== undefined && free.delete(from)) matches[i] = from;
  };
  const matchBy = (identity: (item: unknown) => string) => {
    const waiting = new Map<string, number[]>();
    for (const i of free) {
      const name = identity(before[i]);
      const alike = waiting.get(name);
      if (alike) alike.push(i);
      else waiting.set(name, [i]);
    }
    after.forEach((item, i) => {
      if (matches[i] === undefined) take(i, waiting.get(identity(item))?.shift());
    });
  };
  const contents = (item: unknown) =>
    JSON.stringify(keyOf(item) === undefined ? item : { ...(item as object), key: "" });
  matchBy((item) => (keyOf(item) === undefined ? contents(item) : `@${keyOf(item)}`));
  matchBy(contents);
  const isNew = (i: number) => matches[i] === undefined;
  pairAlike(before, after, [...free], [...after.keys()].filter(isNew)).forEach((to, from) =>
    take(to, from),
  );
  after.forEach((item, i) => {
    const alike = (keyOf(item) === undefined) === (keyOf(before[i]) === undefined);
    if (matches[i] === undefined && alike) take(i, i);
  });
  return matches;
}

/**
 * Gives the comment above a list's or map's first item to that item, as YAML gives every other
 * item its own, so it goes where the item goes. What a blank line sets apart from the item, and a
 * comment on the line that names the list, stay with the whole.
 */
function ownFirstComment(source: string, doc: Document) {
  visit(doc, {
    Pair(_, { key, value }) {
      if (!(isSeq(value) || isMap(value)) || value.flow || !value.commentBefore) return;
      const first = value.items[0] as Written | Pair | undefined;
      const item = (isPair(first) ? first.key : first) as Written | undefined;
      const [, end = 0] = (isScalar(key) && key.range) || [];
      const lines = value.commentBefore.split("\n");
      const named = source.slice(end, source.indexOf("\n", end)).includes("#") ? 1 : 0;
      const from = Math.max(lines.lastIndexOf("") + 1, named);
      if (!item || typeof item !== "object" || from >= lines.length) return;
      item.commentBefore = lines.slice(from).join("\n");
      value.commentBefore = lines.slice(0, from).join("\n") || undefined;
    },
  });
}

/** Passes the heading above an item that goes, which a blank line sets apart, to the next kept */
function keepHeadings(items: Written[], kept: (index: number) => boolean) {
  let next: Written | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const heading = /^[^]*\n(?=\n|$)/.exec(item?.commentBefore ?? "")?.[0];
    if (kept(i)) {
      next = item;
    } else if (next && heading) {
      next.commentBefore = [heading, next.commentBefore].filter(Boolean).join("\n");
      item.commentBefore = item.commentBefore?.slice(heading.length + 1);
      next.spaceBefore = item.spaceBefore;
    }
  }
}

/** What is said of a name, and how it is written */
const pickWritten = ({ comment, commentBefore, spaceBefore, type }: Written) => ({
  comment,
  commentBefore,
  spaceBefore,
  type,
});

/** What each alias stood for before anything was changed */
const stoodFor = new WeakMap<Alias, unknown>();
/** Files with an alias that was written out though its own value is what it was */
const unshared = new WeakSet<Document>();

/** What an alias stands for, as nodes of its own to change. Comments stay with the anchor. */
function writtenOut(doc: Document, alias: Alias): Node | undefined {
  const target = alias.resolve(doc)?.clone() as Node | undefined;
  if (target) {
    visit(target, {
      Node(_, inside: Written) {
        delete inside.anchor;
        inside.comment = inside.commentBefore = undefined;
      },
    });
  }
  return target;
}

/**
 * A new node where another was. A text stays in the quotes, or with several lines in the kind of
 * block, the last was in, and the comments beside it stay, above a list or map it becomes.
 */
function create(doc: Document, value: unknown, old: unknown): unknown {
  const node = doc.createNode(value) as Written;
  if (!old || typeof old !== "object") return node;
  const { comment, commentBefore, flow, type } = old as Written;
  const kind = String(value).includes("\n") ? /^BLOCK/ : /^QUOTE/;
  if (typeof value === "string" && kind.test(String(type))) node.type = type;
  if ((isScalar(old) || flow) && !isScalar(node)) {
    node.commentBefore = [commentBefore, comment].filter(Boolean).join("\n") || undefined;
  } else {
    Object.assign(node, { comment, commentBefore });
  }
  return node;
}

/**
 * The names that others of a map go by now, each by its new one: what stands after the same one as
 * it did, and holds the same or much of it
 */
function matchNames(before: Array<[string, unknown]>, value: Record<string, unknown>) {
  const names = new Map<string, string>();
  const had = new Set(before.map(([name]) => name));
  let last: string | undefined;
  const gone = new Map<string | undefined, Array<[string, unknown]>>();
  for (const [name, item] of before) {
    if (own(value, name)) last = name;
    else gone.set(last, [...(gone.get(last) ?? []), [name, item]]);
  }
  last = undefined;
  for (const [name, item] of Object.entries(value)) {
    if (had.has(name)) {
      last = name;
      continue;
    }
    const others = gone.get(last) ?? [];
    const at = others.findIndex(([, other]) => getLikeness(other, item) > 0);
    if (at !== -1) names.set(name, others.splice(at, 1)[0][0]);
  }
  return names;
}

/** One with nothing in it, which is written `[]` or `{}` whatever the others are like */
const isEmpty = (node: unknown) => (isSeq(node) || isMap(node)) && node.items.length === 0;

/**
 * The node for a value, reusing `node` wherever the value is unchanged, so a scalar keeps how it
 * is written, such as `4.0` or its quotes, a comment stays with what it describes, and an alias
 * stays one while it stands for the same.
 */
function assign(doc: Document, current: unknown, value: unknown): unknown {
  if (isAlias(current)) {
    if (jsonEqual(current.toJS(doc), value)) return current;
    if (jsonEqual(stoodFor.get(current), value)) unshared.add(doc);
  }
  const node = isAlias(current) ? writtenOut(doc, current) : current;

  if (value === null || typeof value !== "object" || isDate(value)) {
    return isScalar(node) && jsonEqual(node.value, value) ? node : create(doc, value, node);
  }
  if (isEmpty(node) && Object.keys(value).length > 0) return create(doc, value, node);

  if (Array.isArray(value)) {
    if (!isSeq(node)) return create(doc, value, node);
    const items = node.items as Written[];
    const respace = spacing(items);
    const taken = matchItems(
      node.items.map((item) => (item as Node).toJS(doc)),
      value,
    );
    const kept = new Set(taken);
    keepHeadings(items, (i) => kept.has(i));
    node.items = value.map((item, i) => {
      const from = taken[i];
      return assign(doc, from === undefined ? undefined : items[from], item);
    }) as never[];
    respace(node.items as Written[]);
    return node;
  }

  if (!isMap(node)) return create(doc, value, node);
  const pairs = node.items as Pair[];
  const keyName = (pair: Pair) => (isScalar(pair.key) ? String(pair.key.value) : String(pair.key));
  const keys = pairs.map((pair) => pair.key as Written);
  const respace = spacing(keys);
  const byKey = new Map(pairs.map((pair) => [keyName(pair), pair]));
  if (pairs.some((pair) => !own(value, keyName(pair)))) {
    const held = pairs.map((pair): [string, unknown] => [
      keyName(pair),
      (pair.value as Node | null)?.toJS(doc),
    ]);
    // One that has another name now keeps what is said of it, which is written at its name
    matchNames(held, value as Record<string, unknown>).forEach((was, name) => {
      const pair = byKey.get(was)!;
      pair.key = Object.assign(doc.createNode(name) as Written, pickWritten(pair.key as Written));
      byKey.set(name, pair);
    });
  }
  keepHeadings(
    pairs.map((pair) => pair.key as Written),
    (i) => own(value, keyName(pairs[i])),
  );
  node.items = Object.entries(value).map(([key, item]) => {
    const pair = byKey.get(key) ?? doc.createPair(key, item);
    // One item says nothing of what goes between two of them
    const isNew = !byKey.has(key) || (isSeq(pair.value) && pair.value.items.length < 2);
    if (byKey.has(key)) {
      const next = assign(doc, pair.value, item) as Node & Written;
      // the comment between a key and its list goes beside a text that takes the list's place
      if (isScalar(next) && !isScalar(pair.value) && !next.comment) {
        next.comment = next.commentBefore;
        next.commentBefore = undefined;
      }
      pair.value = next;
    }
    if (isNew) {
      spaceAlike(
        pair.value,
        pairs.filter((other) => other !== pair).map((other) => other.value),
      );
    }
    return pair;
  });
  respace(node.items.map((pair) => pair.key as Written));
  return node;
}

/** The same lines again, without the comments, which are about those that are there */
function copyOf(node: Node | undefined): Node | undefined {
  const copy = node?.clone() as Node | undefined;
  if (copy) {
    visit(copy, {
      Node: (_, each: Written) =>
        void Object.assign(each, {
          comment: undefined,
          commentBefore: undefined,
          anchor: undefined,
        }),
    });
  }
  return copy;
}

/**
 * Lets an item that goes from one list to another take its comments along, and how it is written,
 * as moving its lines would. One that left a list is the one that is new in another when they
 * hold the same, or are of one name and share more than that. One that is like another that stays
 * is written as that one is, without what was said of it.
 */
function carryMoved(doc: Document): (node: unknown) => void {
  const known = new Set<unknown>();
  const findItems = (root: unknown) => {
    const found = new Set<Node>();
    visit(root as Node, {
      Seq: (_, { items }) => items.forEach((item) => isMap(item) && found.add(item)),
    });
    return found;
  };
  findItems(doc).forEach((item) => known.add(item));

  return (root) => {
    const now = findItems(root);
    if ([...now].every((item) => known.has(item))) return;
    const left = new Map<unknown, Record<string, unknown>>();
    const stayed = new Map<unknown, Record<string, unknown>>();
    for (const item of known) {
      (now.has(item as Node) ? stayed : left).set(item, (item as Node).toJS(doc));
    }
    const nameless = (value: Record<string, unknown>) => ({ ...value, key: undefined });
    const isAlike = (one: Record<string, unknown>, other: Record<string, unknown>) =>
      keyOf(one) !== undefined &&
      keyOf(one) === keyOf(other) &&
      Object.keys(one).some((name) => name !== "key" && jsonEqual(one[name], other[name]));
    const findLike = (value: Record<string, unknown>, items: typeof left) => {
      const all = [...items];
      const [like] =
        all.find(([, other]) => jsonEqual(other, value)) ??
        all.find(([, other]) => jsonEqual(nameless(other), nameless(value))) ??
        all.find(([, other]) => isAlike(value, other)) ??
        [];
      return like as Node | undefined;
    };

    visit(root as Node, {
      Seq(_, { items }) {
        items.forEach((item, i) => {
          if (!isMap(item) || known.has(item)) return;
          const value = item.toJS(doc) as Record<string, unknown>;
          const from = findLike(value, left);
          const like = from ?? copyOf(findLike(value, stayed));
          if (!like) return;
          const written = assign(doc, like, value) as Written;
          // It stands among the others there as a new one does
          written.spaceBefore = (item as Written).spaceBefore;
          items[i] = written as never;
          if (!from) return;
          left.delete(from);
          // and has what is in it with it
          findItems(from).forEach((inside) => left.delete(inside));
        });
      },
    });
  };
}

/**
 * A file with its value changed, or undefined when it does not parse or the change cannot be
 * written as an edit of it. YAML aliases stay where the edited file then reads as the value, and
 * are otherwise all written out in full first.
 */
function edit(original: string, value: unknown, parser: CustomParser) {
  for (const aliases of [true, false]) {
    try {
      const { doc } = load(original, parser, { aliases: true });
      if (parser === parsers.yml) ownFirstComment(lineEndings(original).text, doc);
      visit(doc, { Alias: (_, alias) => void stoodFor.set(alias, alias.toJS(doc)) });
      if (!aliases) {
        visit(doc, {
          Alias(_, alias) {
            unshared.add(doc);
            return writtenOut(doc, alias) ?? visit.REMOVE;
          },
        });
        visit(doc, { Node: (_, node: Written) => void delete node.anchor });
      }
      const flow = parser === parsers.yml ? flowAlike(doc) : undefined;
      const carry = carryMoved(doc);
      doc.contents = assign(doc, doc.contents, value) as Document["contents"];
      carry(doc.contents);
      flow?.(doc.contents);
      if (!jsonEqual(doc.toJS(), value)) continue;
      return { ...render(original, doc, parser), unshared: unshared.has(doc) };
    } catch {
      // an alias left without its anchor, or a file that does not parse
    }
  }
  return undefined;
}

/** The text as `fmt` writes it, or undefined for a file `fmt` cannot read */
function format(type: EntityType, text: string, filePath: string, config: ProjectConfig) {
  try {
    return formatDefinition(type, text, config.parser as CustomParser, filePath, {
      expressions: getFormatExpressionOptions(config),
      simplify: config.simplifyConditions === true,
    });
  } catch {
    return undefined;
  }
}

/** Whether a file is as `fmt` writes it, so a change to it should be too */
export function isFormatted(
  type: EntityType,
  text: string,
  filePath: string,
  config: ProjectConfig,
): boolean {
  return !isIgnoredFile(text) && format(type, text, filePath, config)?.changed === false;
}

/**
 * A definition's file, as an instruction writes it. The value is applied to the file as a
 * document, and only the lines it changes are merged into the file's own, as convert merges
 * them, so comments, blank lines, quoting and line endings stay wherever the change leaves them.
 * A file formatted as `fmt` writes it stays formatted, and a new file is written in the house
 * style. `original` is the file it replaces, or the one a renamed or copied definition came from.
 */
export function renderFile(
  type: EntityType,
  value: unknown,
  filePath: string,
  config: ProjectConfig,
  original?: { text: string; formatted: boolean },
): RenderedFile {
  const parser = config.parser as CustomParser;
  const formatted = (text: string) => format(type, text, filePath, config)?.output ?? text;

  if (original) {
    const edited = edit(original.text, value, parser);
    if (edited) {
      return {
        ...edited,
        text: original.formatted ? formatted(edited.text) : edited.text,
        formatted: original.formatted,
      };
    }
  }

  // yml would fold a block with a long line, where expressions and queries read as written
  const written =
    parser === parsers.yml
      ? new Document(value).toString(yamlOptions(""))
      : parser.stringify(value);
  // an edit is known to read as the value, but a format may have no way to write it, as TOML has
  // none for null
  if (!jsonEqual(parser.parse(written, filePath), value)) {
    throw new Error(`written as ${parser.extension}, it reads back as another value.`);
  }
  return {
    text: formatted(written.endsWith("\n") ? written : `${written}\n`),
    formatted: true,
    merged: original === undefined,
  };
}
