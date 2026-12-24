import * as fs from "node:fs";

import { parse, parseDocument, stringify, Scalar as ScalarCtor } from "yaml";
import type { Pair, YAMLMap, YAMLSeq } from "yaml";

import { formatYml, listYmlComments, type YmlFormatOptions } from "./ymlFormat";
import { readPlainYml } from "./ymlReader";
import type { CustomParser } from "./index";

function getKeyString(keyNode: unknown): string | undefined {
  if (keyNode == null) return undefined;
  if (typeof (keyNode as { value?: unknown }).value !== "undefined") {
    return String((keyNode as { value: unknown }).value);
  }
  return typeof keyNode === "string" ? keyNode : undefined;
}

function copyComments(source: Pair, target: Pair): void {
  const sourcePair = source as Pair & { comment?: string | null; commentBefore?: string | null };
  const targetPair = target as Pair & { comment?: string | null; commentBefore?: string | null };
  if (sourcePair.comment != null) targetPair.comment = sourcePair.comment;
  if (sourcePair.commentBefore != null) targetPair.commentBefore = sourcePair.commentBefore;
  const srcKey = source.key as
    | { comment?: string | null; commentBefore?: string | null }
    | undefined;
  const tgtKey = target.key;
  if (srcKey && tgtKey && typeof tgtKey === "object") {
    const t = tgtKey as {
      comment?: string | null;
      commentBefore?: string | null;
      spaceBefore?: boolean;
    };
    if (srcKey.comment != null) t.comment = srcKey.comment;
    if (srcKey.commentBefore != null) t.commentBefore = srcKey.commentBefore;
    // A blank line above a map entry is recorded on its key
    if ((srcKey as { spaceBefore?: boolean }).spaceBefore) t.spaceBefore = true;
  }
  const srcVal = source.value as
    | { comment?: string | null; commentBefore?: string | null }
    | undefined;
  const tgtVal = target.value;
  if (srcVal && tgtVal && typeof tgtVal === "object" && tgtVal !== null) {
    const t = tgtVal as { comment?: string | null; commentBefore?: string | null };
    if (srcVal.comment != null) t.comment = srcVal.comment;
    if (srcVal.commentBefore != null) t.commentBefore = srcVal.commentBefore;
  }
}

function isYamlMap(node: unknown): node is YAMLMap {
  return node != null && typeof node === "object" && Array.isArray((node as YAMLMap).items);
}

function isYamlSeq(node: unknown): node is YAMLSeq {
  return node != null && typeof node === "object" && Array.isArray((node as YAMLSeq).items);
}

function seqItemValueKey(item: unknown): string {
  if (item == null) return String(item);
  const n = item as { value?: unknown; toJSON?: () => unknown };
  if (typeof n.value !== "undefined") return JSON.stringify(n.value);
  if (typeof n.toJSON === "function") return JSON.stringify(n.toJSON());
  return JSON.stringify(item);
}

function primitiveValueKey(v: unknown): string {
  return JSON.stringify(v);
}

/** The `key` a list item has, as every rule does, and overrides and assertions may */
function itemKey(item: unknown): string | undefined {
  const key = isYamlMap(item)
    ? (item as YAMLMap).get("key")
    : item !== null && typeof item === "object" && !Array.isArray(item)
      ? (item as { key?: unknown }).key
      : undefined;
  return typeof key === "string" ? key : undefined;
}

interface NodeCreator {
  createNode: (value: unknown) => unknown;
  createPair: (key: unknown, value: unknown) => Pair;
}

function createValueWithComments(
  creator: NodeCreator,
  oldNode: unknown,
  newValue: unknown,
): unknown {
  if (newValue === null || typeof newValue !== "object") {
    const node = new ScalarCtor(newValue);
    const old = oldNode as { comment?: string | null; commentBefore?: string | null } | undefined;
    if (old) {
      if (old.comment != null) node.comment = old.comment;
      if (old.commentBefore != null) node.commentBefore = old.commentBefore;
    }
    return node;
  }
  if (Array.isArray(newValue)) {
    const oldSeq = isYamlSeq(oldNode) ? (oldNode as YAMLSeq) : null;
    const oldItemsByValue = new Map<string, unknown>();
    const oldItemsByKey = new Map<string, unknown>();
    if (oldSeq && oldSeq.items) {
      for (const item of oldSeq.items) {
        oldItemsByValue.set(seqItemValueKey(item), item);
        const key = itemKey(item);
        if (key !== undefined) oldItemsByKey.set(key, item);
      }
    }
    const newSeq = creator.createNode([]) as YAMLSeq;
    newValue.forEach((el, index) => {
      // an item that changed keeps the comments of the item with its key
      const key = itemKey(el);
      const oldItem =
        oldItemsByValue.get(primitiveValueKey(el)) ??
        (key === undefined ? undefined : oldItemsByKey.get(key));
      const itemNode = createValueWithComments(creator, oldItem, el);
      // Blank lines between items follow their position, so an updated item
      // keeps the layout of the one it replaces
      const atPosition = oldSeq?.items[index] as { spaceBefore?: boolean } | undefined;
      if (index > 0 && atPosition?.spaceBefore && itemNode && typeof itemNode === "object") {
        (itemNode as { spaceBefore?: boolean }).spaceBefore = true;
      }
      newSeq.add(itemNode);
    });
    return newSeq;
  }
  // newValue is a plain object; preserve comments from old map if present
  const oldMap = isYamlMap(oldNode) ? (oldNode as YAMLMap) : null;
  const oldPairsByKey = new Map<string, Pair>();
  if (oldMap) {
    for (const pair of (oldMap.items || []) as Pair[]) {
      const keyStr = getKeyString(pair.key);
      if (keyStr !== undefined) oldPairsByKey.set(keyStr, pair);
    }
  }
  const newMap = creator.createNode({}) as YAMLMap;
  const obj = newValue as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    // An undefined property is absent, as in a plain YAML or JSON write
    if (typeof obj[k] === "undefined") continue;
    const oldPair = oldPairsByKey.get(k);
    const childOldNode = oldPair ? oldPair.value : undefined;
    const childNewValue = createValueWithComments(creator, childOldNode, obj[k]);
    const newPair = creator.createPair(k, childNewValue);
    if (oldPair) copyComments(oldPair, newPair);
    newMap.add(newPair);
  }
  applyEntrySpacing(oldMap, newMap);
  const result = newMap as { comment?: string | null; commentBefore?: string | null };
  const oldVal = oldNode as { comment?: string | null; commentBefore?: string | null } | undefined;
  if (oldVal && result) {
    if (oldVal.comment != null) result.comment = oldVal.comment;
    if (oldVal.commentBefore != null) result.commentBefore = oldVal.commentBefore;
  }
  return result;
}

function keySpaceBefore(pair: Pair): boolean {
  return Boolean((pair.key as { spaceBefore?: boolean } | null)?.spaceBefore);
}

/**
 * Keys copied from the old map keep their own blank lines. When the old map
 * put a blank line above every entry after the first, as Featurevisor's
 * definitions do, new entries get one too. The first entry never does.
 */
function applyEntrySpacing(oldMap: YAMLMap | null, newMap: YAMLMap): void {
  const oldPairs = (oldMap?.items || []) as Pair[];
  const spacedThroughout = oldPairs.length > 1 && oldPairs.slice(1).every(keySpaceBefore);
  const oldKeys = new Set(oldPairs.map((pair) => getKeyString(pair.key)));
  (newMap.items as Pair[]).forEach((pair, index) => {
    const key = pair.key as { spaceBefore?: boolean } | null;
    if (!key || typeof key !== "object") return;
    if (index === 0) {
      delete key.spaceBefore;
    } else if (spacedThroughout && !oldKeys.has(getKeyString(pair.key))) {
      key.spaceBefore = true;
    }
  });
}

function replaceContentsPreservingComments(
  doc: {
    contents: unknown;
  } & NodeCreator,
  newContent: Record<string, unknown>,
): void {
  const oldRoot = doc.contents as YAMLMap | null | undefined;
  if (!oldRoot || !Array.isArray((oldRoot as YAMLMap).items)) {
    doc.contents = doc.createNode(newContent) as typeof doc.contents;
    return;
  }

  const oldPairsByKey = new Map<string, Pair>();
  for (const pair of (oldRoot as YAMLMap).items as Pair[]) {
    const keyStr = getKeyString(pair.key);
    if (keyStr !== undefined) oldPairsByKey.set(keyStr, pair);
  }

  const newMap = doc.createNode({}) as YAMLMap;
  for (const key of Object.keys(newContent)) {
    if (typeof newContent[key] === "undefined") continue;
    const oldPair = oldPairsByKey.get(key);
    const valueNode = createValueWithComments(doc, oldPair?.value, newContent[key]);
    const newPair = doc.createPair(key, valueNode);
    if (oldPair) copyComments(oldPair, newPair);
    newMap.add(newPair);
  }
  applyEntrySpacing(oldRoot as YAMLMap, newMap);

  (doc as { contents: unknown }).contents = newMap;
}

export const ymlParser: CustomParser = {
  extension: "yml",
  parse: function <T>(content: string): T {
    const plain = readPlainYml(content);
    return (plain ? plain.value : parse(content)) as T;
  },
  stringify: function (content: any, filePath?: string) {
    if (!filePath || !fs.existsSync(filePath)) {
      return stringify(content);
    }

    const fileContent = fs.readFileSync(filePath, "utf8");
    if (!fileContent.trim()) {
      return stringify(content);
    }

    // newObject is the final saved object; existing file is only for ordering/comments
    if (content === null || typeof content !== "object" || Array.isArray(content)) {
      throw new Error("Cannot set root document to a primitive value");
    }

    const doc = parseDocument(fileContent) as unknown as { contents: unknown } & NodeCreator;
    replaceContentsPreservingComments(doc, content);
    return doc.toString();
  },
  // YAML applies the whole layout: key order, blank lines, block style, quotes and comments
  format: function (source, layout) {
    return formatYml(source, { ...layout, options: layout.options as YmlFormatOptions });
  },
  listComments: listYmlComments,
};
