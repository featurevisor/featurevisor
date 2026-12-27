import { isExpression } from "@featurevisor/expressions";

import { toExpression } from "../components/trees";
import { takesNothing } from "./schemas";
import { expandTree, isObject, type ExpressionSettings, type Value } from "./values";

/**
 * Conditions while they are edited. A file writes them in many ways that mean the same: a list, a
 * tree of `and`, `or` and `not`, an expression, or a mix. Here they are one tree of nodes, each of
 * which remembers how it was written, so that whatever stays as it was keeps its author's words.
 */
export type ConditionNode = GroupNode | LeafNode;

export interface GroupNode {
  id: number;
  type: "group";
  operator: GroupOperator;
  children: ConditionNode[];
  /** As its author wrote it, for as long as nothing in it changes */
  source?: unknown;
  form?: Form;
}

export interface LeafNode {
  id: number;
  type: "leaf";
  /** A segment's key, or a comparison */
  value: string | Value;
  source?: unknown;
  form?: Form;
  /** Only just added, so what it is compared with is what is said next */
  isNew?: boolean;
}

export type GroupOperator = "and" | "or" | "not";

/** Whether something was written as an expression, a list or a tree, which it is kept as */
type Form = "expression" | "list" | "tree";

let lastId = 0;
const nextId = () => ++lastId;

export const createLeaf = (value: string | Value): LeafNode => ({
  id: nextId(),
  type: "leaf",
  value,
  isNew: true,
});

export const createGroup = (operator: GroupOperator, children: ConditionNode[]): GroupNode => ({
  id: nextId(),
  type: "group",
  operator,
  children,
});

/** Reads conditions as they are written. Everyone, or nothing, is no node at all. */
export function readConditions(
  authored: unknown,
  settings: ExpressionSettings,
): ConditionNode | undefined {
  if (authored === undefined || authored === null || authored === "*") return undefined;
  return readNode(authored, expandTree(authored, settings), "tree");
}

/** One part, as written beside as it reads, which differ where it has an expression */
function readNode(authored: unknown, tree: unknown, form: Form): ConditionNode {
  const isWrittenOut = typeof authored === "string" && typeof tree !== "string";
  const own: Form = isWrittenOut ? "expression" : form;
  // Within an expression there is nothing to keep but the whole
  const source = form === "expression" ? undefined : authored;
  const authoredIn = (key: string | undefined, index: number) => {
    if (own === "expression") return undefined;
    const list = key === undefined ? authored : (authored as Value)[key];
    return (list as unknown[])[index];
  };
  const read = (list: unknown[], key?: string) =>
    list.map((child, index) =>
      readNode(
        own === "expression" ? child : authoredIn(key, index),
        child,
        own === "expression" ? own : "tree",
      ),
    );

  if (Array.isArray(tree)) {
    return {
      id: nextId(),
      type: "group",
      operator: "and",
      children: read(tree),
      source,
      form: own === "expression" ? own : "list",
    };
  }
  if (isObject(tree)) {
    for (const operator of ["and", "or", "not"] as const) {
      const list = tree[operator];
      if (!Array.isArray(list)) continue;
      return {
        id: nextId(),
        type: "group",
        operator,
        children: read(list, operator),
        source,
        form: own,
      };
    }
  }
  return { id: nextId(), type: "leaf", value: tree as string | Value, source, form: own };
}

/** Whether a comparison has all it needs to mean something */
export function isComplete(leaf: LeafNode): boolean {
  const { value } = leaf;
  if (typeof value === "string") return value !== "";
  if (typeof value.feature === "string" && value.variable === undefined) return true;
  const { operator, valueFrom } = value;
  if (typeof operator !== "string") return false;
  if (takesNothing(operator)) return true;
  if (Array.isArray(value.value)) return value.value.length > 0;
  // Of what it is compared with, only the kind may be known yet
  return (
    value.value !== undefined || (isObject(valueFrom) && !Object.values(valueFrom).includes(""))
  );
}

/** Whether every comparison in it has all it needs */
export const isFinished = (node: ConditionNode | undefined): boolean =>
  !node || (node.type === "leaf" ? isComplete(node) : node.children.every(isFinished));

/**
 * The conditions these nodes mean, as a tree. One that is not whole yet is in it too, as a problem
 * of the file. Left out it would have the rest saved for more users than anybody meant.
 */
export function toTree(node: ConditionNode, isRoot = false): unknown {
  if (node.type === "leaf") return node.value === "" ? undefined : node.value;
  const children = node.children
    .map((child) => toTree(child))
    .filter((child) => child !== undefined);
  if (children.length === 0) return undefined;
  if (node.operator === "and" && (isRoot || node.form === "list")) return children;
  if (node.operator !== "not" && children.length === 1) return children[0];
  return { [node.operator]: children };
}

export interface WriteSettings extends ExpressionSettings {
  /** The project writes conditions as expressions */
  conditionExpressions?: boolean;
}

/**
 * Conditions as the file has them from here on. An expression stays one and a tree stays a tree.
 * What is new is an expression where the project has them, unless its neighbours are not.
 */
export function writeConditions(
  node: ConditionNode | undefined,
  authored: unknown,
  settings: WriteSettings,
): unknown {
  if (!node) return undefined;
  const { namespaceCharacter, input } = settings;
  const isWrittenOut =
    typeof authored === "string" &&
    authored !== "*" &&
    isExpression(authored, { namespaceCharacter, input });
  const isFresh = authored === undefined || typeof authored === "string";
  const inWords = Boolean(settings.conditionExpressions) && !hasComparison(authored);
  const express = (tree: unknown) => toExpression(tree, namespaceCharacter);

  if (isWrittenOut || (isFresh && inWords)) {
    if ("source" in node && node.source !== undefined) return node.source;
    const tree = toTree(node, true);
    return tree === undefined ? undefined : (express(tree) ?? tree);
  }

  function write(each: ConditionNode, isRoot: boolean): unknown {
    if (each.source !== undefined) return each.source;
    const tree = toTree(each, isRoot);
    if (tree === undefined || typeof tree === "string") return tree;
    const isInWords = each.form ? each.form === "expression" : inWords;
    if (each.type === "leaf") return isInWords ? (express(tree) ?? tree) : tree;
    if (isInWords && !isRoot) return express(tree) ?? tree;
    const children = each.children
      .map((child) => write(child, false))
      .filter((child) => child !== undefined);
    if (each.operator === "and" && (each.form === "list" || (isRoot && each.form !== "tree"))) {
      return children;
    }
    return { [each.operator]: children };
  }
  return write(node, true);
}

/** Whether anything in it is a comparison written as an object, rather than in words */
function hasComparison(authored: unknown): boolean {
  if (Array.isArray(authored)) return authored.some(hasComparison);
  if (!isObject(authored)) return false;
  const list = authored.and ?? authored.or ?? authored.not;
  return Array.isArray(list) ? list.some(hasComparison) : true;
}

/** The same tree with one node made into another, or taken out along with a group it empties */
export function replaceNode(
  root: ConditionNode,
  id: number,
  change: (node: ConditionNode) => ConditionNode | undefined,
): ConditionNode | undefined {
  if (root.id === id) return change(root);
  if (root.type === "leaf") return root;
  let isChanged = false;
  const children = root.children.flatMap((child) => {
    const next = replaceNode(child, id, change);
    if (next !== child) isChanged = true;
    return next ? [next] : [];
  });
  if (!isChanged) return root;
  if (children.length === 0) return undefined;
  return { ...root, children, source: undefined };
}

/** The same node with something else in it, which its author did not write */
export function changeNode<Node extends ConditionNode>(node: Node, change: Partial<Node>): Node {
  return { ...node, ...change, source: undefined };
}

/** The tree with one more condition that has to hold too, or in a group, one more of its kind */
export function addTo(root: ConditionNode | undefined, group: number | undefined, leaf: LeafNode) {
  if (!root) return leaf;
  if (group === undefined || group === root.id) {
    return root.type === "group" && root.operator !== "not"
      ? changeNode(root, { children: [...root.children, leaf] })
      : createGroup("and", [root, leaf]);
  }
  return replaceNode(root, group, (node) =>
    node.type === "group"
      ? changeNode(node, { children: [...node.children, leaf] })
      : createGroup("and", [node, leaf]),
  )!;
}

/** The tree with a node beside the group it was in, rather than in it */
export function moveOut(root: ConditionNode, id: number): ConditionNode {
  if (root.type === "leaf") return root;
  const own = root.operator === "not" && root.children.find((child) => child.id === id);
  if (own) return createGroup("and", [replaceNode(root, id, () => undefined)!, own]);
  const children = root.children.flatMap((child) => {
    const node = child.type === "group" && child.children.find((each) => each.id === id);
    if (!node) return [moveOut(child, id)];
    const rest = replaceNode(child, id, () => undefined);
    return rest ? [rest, node] : [node];
  });
  return children.every((child, index) => child === root.children[index])
    ? root
    : changeNode(root, { children });
}

/** What `not` says turned around: added around it, or taken off */
export function negate(node: ConditionNode): ConditionNode {
  if (node.type === "group" && node.operator === "not") {
    return node.children.length === 1 ? node.children[0] : createGroup("and", node.children);
  }
  return createGroup("not", [node]);
}
