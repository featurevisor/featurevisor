/** One place where definitions differ, with each value there and the environments that have it */
export interface Difference {
  path: string[];
  values: Array<{ environments: string[]; value: unknown }>;
}

type Node = Record<string, unknown>;

const isObject = (value: unknown): value is Node =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** What names an entry of a list, such as a variation by its value and an override by its key */
function getEntryName(item: unknown) {
  if (!isObject(item)) return undefined;
  const name = item.key ?? item.value;
  return typeof name === "string" || typeof name === "number" ? String(name) : undefined;
}

/** A list whose entries all have a name of their own, by those names */
function byName(value: unknown): Node | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const names = value.map(getEntryName);
  if (names.includes(undefined) || new Set(names).size !== names.length) return undefined;
  return Object.fromEntries(value.map((item, index) => [names[index] as string, item]));
}

/** Read as one statement, so a change in them shows the whole of them */
const WHOLE = new Set(["conditions", "description", "bucketBy", "mutate"]);

/**
 * Where definitions differ, as deep as they can be compared part by part, so a changed weight is
 * one short line and not the whole list of variations.
 */
export function getDifferences(definitions: Array<[environment: string, value: unknown]>) {
  const differences: Difference[] = [];

  const visit = (values: Array<[string, unknown]>, path: string[]) => {
    const groups = new Map<string, Difference["values"][number]>();
    for (const [environment, value] of values) {
      const id = toText(value);
      const group = groups.get(id);
      if (group) group.environments.push(environment);
      else groups.set(id, { environments: [environment], value });
    }
    if (groups.size < 2) return;

    const parts = values.map(([environment, value]) => {
      const part = isObject(value) ? value : byName(value);
      return [environment, part] as const;
    });
    const isWhole = WHOLE.has(path[path.length - 1]) || parts.some(([, part]) => !part);
    if (isWhole) {
      differences.push({ path, values: [...groups.values()] });
      return;
    }
    const keys = new Set(parts.flatMap(([, part]) => Object.keys(part!)));
    const before = differences.length;
    for (const key of keys) {
      visit(
        parts.map(([environment, part]) => [environment, part![key]]),
        [...path, key],
      );
    }
    // The same entries in another order, which decides who gets which variation
    if (differences.length === before) differences.push({ path, values: [...groups.values()] });
  };

  visit(definitions, []);
  return differences;
}

/** The same text for the same value, in whatever order its properties are written */
function toText(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item) =>
      isObject(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([left], [right]) => (left < right ? -1 : 1)),
          )
        : item,
    ) ?? ""
  );
}
