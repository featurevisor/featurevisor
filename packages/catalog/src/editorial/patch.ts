import type { PatchOperation } from "@featurevisor/types";

import { equal, identityOf, isObject, isOrdered, withoutName, type Value } from "./values";

/**
 * What it takes to get from one value to another, as the JSON Patch that instructions take. Items
 * of a list are named by what identifies them, so a patch says "the percentage of the rule
 * everyone", and still says it when someone else has put a rule before it.
 */
export function createPatch(before: unknown, after: unknown): PatchOperation[] {
  const operations: PatchOperation[] = [];

  /** `property` holds the value, or the list the value is in, as variations are named by value */
  function visit(from: unknown, to: unknown, tokens: string[], property?: string) {
    if (equal(from, to, property)) return;
    if (isObject(from) && isObject(to)) {
      // A patch says nothing of the order of keys, so where it matters they are written anew
      if (isOrdered(property) && !keepsOrder(from, to)) replace(tokens, to);
      else visitObject(from, to, tokens);
    } else if (Array.isArray(from) && Array.isArray(to)) visitList(from, to, tokens, property);
    else replace(tokens, to);
  }

  function replace(tokens: string[], value: unknown) {
    operations.push({ op: "replace", path: toPointer(tokens), value });
  }

  /** `name` is the property that names the item it is, which goes last as the others need it */
  function visitObject(from: Value, to: Value, tokens: string[], name?: string) {
    const keys = Object.keys(to);
    const moved = new Set<string>();
    for (const [index, key] of Object.keys(from).entries()) {
      if (key in to) continue;
      const isNew = (each: string) => !(each in from) && !moved.has(each);
      // The same under another name was renamed, such as a variable or its value in a rule. Two
      // switches have the same value for no such reason, unless they are places in a value.
      const same =
        typeof from[key] === "boolean" && !/[.[]/.test(key)
          ? undefined
          : keys.find((each) => isNew(each) && equal(to[each], from[key]));
      const inPlace = keys[index];
      const next =
        same ??
        (inPlace !== undefined && isNew(inPlace) && isAlike(from[key], to[inPlace])
          ? inPlace
          : undefined);
      if (next === undefined) {
        operations.push({ op: "remove", path: toPointer([...tokens, key]) });
        continue;
      }
      moved.add(next);
      const at = [...tokens, next];
      operations.push({ op: "move", from: toPointer([...tokens, key]), path: toPointer(at) });
      visit(from[key], to[next], at, next);
    }
    for (const key of name ? [...keys.filter((each) => each !== name), name] : keys) {
      if (moved.has(key)) continue;
      if (key in from) visit(from[key], to[key], [...tokens, key], key);
      else operations.push({ op: "add", path: toPointer([...tokens, key]), value: to[key] });
    }
  }

  function visitList(from: unknown[], to: unknown[], tokens: string[], property?: string) {
    const fromNames = getNames(from, property);
    const toNames = getNames(to, property);
    if (fromNames && toNames) {
      visitNamed(from, fromNames, to, toNames, tokens);
    } else if (from.every(isObject) && to.every(isObject) && isStepAway(from, to, tokens)) {
      return;
    } else if (from.length === to.length && from.every(isObject) && to.every(isObject)) {
      from.forEach((item, index) => visit(item, to[index], [...tokens, String(index)]));
    } else {
      replace(tokens, to);
    }
  }

  /** Items without names, where some were only added, taken out or moved, as others stay as they are */
  function isStepAway(from: unknown[], to: unknown[], tokens: string[]) {
    const shorter = Math.min(from.length, to.length);
    let start = 0;
    while (start < shorter && equal(from[start], to[start])) start++;
    let end = 0;
    while (end < shorter - start && equal(from[from.length - 1 - end], to[to.length - 1 - end]))
      end++;
    const before = from.slice(start, from.length - end);
    const after = to.slice(start, to.length - end);
    const at = (index: number) => toPointer([...tokens, String(index)]);

    if (before.length === 0 && start + end > 0) {
      after.forEach((value, index) =>
        operations.push({ op: "add", path: at(start + index), value }),
      );
      return true;
    }
    if (after.length === 0 && start + end > 0) {
      before.forEach(() => operations.push({ op: "remove", path: at(start) }));
      return true;
    }
    if (before.length !== after.length) return false;
    const last = before.length - 1;
    const isDown = equal(before[0], after[last]) && equal(before.slice(1), after.slice(0, last));
    const isUp = equal(before[last], after[0]) && equal(before.slice(0, last), after.slice(1));
    if (!isDown && !isUp) return false;
    const [first, second] = [at(start), at(start + last)];
    operations.push({ op: "move", from: isDown ? first : second, path: isDown ? second : first });
    return true;
  }

  function visitNamed(
    from: unknown[],
    fromNames: string[],
    to: unknown[],
    toNames: string[],
    tokens: string[],
  ) {
    const renamed = findRenamed(from, fromNames, to, toNames);
    // What the list has so far, by the names the items end up with
    const current: string[] = [];

    from.forEach((item, index) => {
      const at = [...tokens, `@${fromNames[index]}`];
      const name = renamed.get(fromNames[index]) ?? fromNames[index];
      const next = to[toNames.indexOf(name)];
      if (next === undefined) {
        operations.push({ op: "remove", path: toPointer(at) });
        return;
      }
      if (isObject(item) && isObject(next) && name !== fromNames[index]) {
        visitObject(item, next, at, typeof next.key === "string" ? "key" : "value");
      } else {
        visit(item, next, at);
      }
      current.push(name);
    });

    toNames.forEach((name, index) => {
      if (current[index] === name) return;
      if (!current.includes(name)) {
        const position = index === current.length ? "-" : String(index);
        operations.push({ op: "add", path: toPointer([...tokens, position]), value: to[index] });
        current.splice(index, 0, name);
        return;
      }
      // When the next one is right, the one here moved down, which is one move rather than many
      const down = current[index + 1] === name;
      const moved = down ? current[index] : name;
      const target = down ? Math.min(toNames.indexOf(moved), current.length - 1) : index;
      operations.push({
        op: "move",
        from: toPointer([...tokens, `@${moved}`]),
        path: toPointer([...tokens, String(target)]),
      });
      current.splice(current.indexOf(moved), 1);
      current.splice(target, 0, moved);
    });
  }

  visit(before, after, []);
  return operations;
}

/** Whether two objects say something of the same, as one that was renamed and then changed does */
const isAlike = (from: unknown, to: unknown) =>
  isObject(from) && isObject(to) && Object.keys(from).some((key) => key in to);

/** Whether the keys that stay are in the order they were, with those that are new after them */
function keepsOrder(from: Value, to: Value) {
  const kept = Object.keys(from).filter((key) => key in to);
  const keys = Object.keys(to);
  return kept.every((key, index) => keys[index] === key);
}

/** The name of each item, when every one has a name of its own and none reads as a sentence */
function getNames(items: unknown[], property?: string): string[] | undefined {
  const names = items.map((item) => identityOf(item, property));
  return names.every((name) => name !== undefined && !/\s/.test(name)) &&
    new Set(names).size === names.length
    ? (names as string[])
    : undefined;
}

/** Items under a new name: the one that says the same as before, or took the same place */
function findRenamed(from: unknown[], fromNames: string[], to: unknown[], toNames: string[]) {
  const renamed = new Map<string, string>();
  const isNew = (index: number, item: unknown) =>
    isObject(to[index]) === isObject(item) &&
    !fromNames.includes(toNames[index]) &&
    ![...renamed.values()].includes(toNames[index]);

  from.forEach((item, index) => {
    if (toNames.includes(fromNames[index])) return;
    // A plain one, such as a segment, says nothing but its name
    const same = isObject(item)
      ? to.findIndex(
          (candidate, position) =>
            isNew(position, item) && equal(withoutName(candidate), withoutName(item)),
        )
      : -1;
    const position = same === -1 && from.length === to.length ? index : same;
    if (position !== -1 && isNew(position, item)) renamed.set(fromNames[index], toNames[position]);
  });
  return renamed;
}

export function toPointer(tokens: readonly string[]) {
  return tokens.map((token) => `/${token.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

/** The parts of a pointer, such as one a problem comes with */
export function fromPointer(pointer: string): string[] {
  return pointer
    .split("/")
    .slice(1)
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}
