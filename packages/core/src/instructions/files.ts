import { createHash } from "node:crypto";

import type { EntityType } from "@featurevisor/types";
import { parsers, type CustomParser } from "@featurevisor/parsers";
import { Document, isMap, isScalar, isSeq, type Node, type Pair } from "yaml";

import type { ProjectConfig } from "../config";
import { formatDefinition, isIgnoredFile } from "../formatter/formatDefinition";
import { getFormatExpressionOptions } from "../formatter/expressions";
import { load, render } from "../rewrite/documents";
import { yamlOptions } from "../rewrite/lines";
import { jsonEqual } from "./patch";
import { isObject } from "./pointer";

/** The version of a file's bytes: the first 16 hexadecimal characters of their SHA-256 */
export function hashText(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export interface RenderedFile {
  text: string;
  /** False when the change could not be merged into the file's lines, so the file was rewritten */
  merged: boolean;
}

type Spaced = { spaceBefore?: boolean; comment?: string | null; commentBefore?: string | null };

/** Whether every item after the first has a blank line above it, as Featurevisor's lists do */
function spacedThroughout(items: unknown[], spaceOf: (item: unknown) => boolean | undefined) {
  return items.length > 1 && items.slice(1).every((item) => spaceOf(item));
}

/** A node's value as JSON, or a value's own key, for matching list items */
const valueOf = (node: unknown) =>
  (node as { toJSON?: () => unknown })?.toJSON?.() ?? (node as { value?: unknown })?.value;
const keyOf = (value: unknown) =>
  isObject(value) && typeof value.key === "string" ? value.key : undefined;

/**
 * The node for a value, reusing `node` wherever the value is unchanged, so a scalar keeps how it
 * is written, such as `4.0` or its quotes, and a comment stays with what it describes.
 */
function assign(doc: Document, node: unknown, value: unknown): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    Object.prototype.toString.call(value) === "[object Date]"
  ) {
    if (isScalar(node) && jsonEqual(node.value, value)) return node;
    const scalar = doc.createNode(value) as Spaced;
    const old = node as Spaced | undefined;
    if (old && typeof old === "object") {
      if (old.comment != null) scalar.comment = old.comment;
      if (old.commentBefore != null) scalar.commentBefore = old.commentBefore;
    }
    return scalar;
  }

  if (Array.isArray(value)) {
    if (!isSeq(node)) return doc.createNode(value);
    const spaced = spacedThroughout(node.items, (item) => (item as Spaced)?.spaceBefore);
    const old = node.items.map((item) => {
      const json = valueOf(item);
      return { item, json, key: keyOf(json) };
    });
    const used = new Set<number>();
    // an item keeps the node with its key, else an equal one, else an unkeyed one in its place
    const take = (item: unknown, index: number) => {
      const key = keyOf(item);
      const free = (i: number) => !used.has(i);
      let at = key === undefined ? -1 : old.findIndex((o, i) => free(i) && o.key === key);
      if (at < 0) at = old.findIndex((o, i) => free(i) && jsonEqual(o.json, item));
      if (
        at < 0 &&
        key === undefined &&
        index < old.length &&
        free(index) &&
        old[index].key === undefined
      ) {
        at = index;
      }
      if (at < 0) return undefined;
      used.add(at);
      return old[at].item;
    };
    node.items = value.map((item, index) => {
      const match = take(item, index);
      const next = assign(doc, match, item) as Spaced;
      if (!match && index > 0 && spaced && next && typeof next === "object")
        next.spaceBefore = true;
      return next;
    }) as never[];
    return node;
  }

  if (!isMap(node)) return doc.createNode(value);
  const pairs = node.items as Pair[];
  const keyName = (pair: Pair) => (isScalar(pair.key) ? String(pair.key.value) : String(pair.key));
  const spaced = spacedThroughout(
    pairs,
    (pair) => ((pair as Pair).key as Spaced | null)?.spaceBefore,
  );
  const byKey = new Map(pairs.map((pair) => [keyName(pair), pair]));
  node.items = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item], index) => {
      const pair = byKey.get(key);
      if (pair) {
        pair.value = assign(doc, pair.value, item) as Node;
        return pair;
      }
      const created = doc.createPair(key, item);
      if (index > 0 && spaced) (created.key as Spaced).spaceBefore = true;
      return created;
    });
  return node;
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
  original: string | undefined,
  config: ProjectConfig,
): RenderedFile {
  const parser = config.parser as CustomParser;
  // formatDefinition leaves alone what it cannot format, and fails only on what it cannot read
  const format = (text: string) => {
    try {
      return formatDefinition(type, text, parser, filePath, {
        expressions: getFormatExpressionOptions(config),
        simplify: config.simplifyConditions === true,
      });
    } catch {
      return undefined;
    }
  };
  const formatted = (text: string) => format(text)?.output ?? text;

  if (original !== undefined) {
    let rendered: RenderedFile | undefined;
    try {
      const { doc } = load(original, parser);
      doc.contents = assign(doc, doc.contents, value) as Document["contents"];
      rendered = render(original, doc, parser);
    } catch {
      rendered = undefined; // the file it replaces does not parse, so it is written anew
    }
    if (rendered) {
      const keep = !isIgnoredFile(original) && format(original)?.changed === false;
      return { text: keep ? formatted(rendered.text) : rendered.text, merged: rendered.merged };
    }
  }

  // yml would fold a block with a long line, where expressions and queries read as written
  const written =
    parser === parsers.yml
      ? new Document(value).toString(yamlOptions(""))
      : parser.stringify(structuredClone(value));
  return {
    text: formatted(written.endsWith("\n") ? written : `${written}\n`),
    merged: original === undefined,
  };
}
