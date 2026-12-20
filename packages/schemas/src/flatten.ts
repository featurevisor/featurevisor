import { formatPath, hasOwn, setOwn } from "./paths.js";
import type { SchemaIssue } from "./types.js";

/** What placing an issue needs, so one a server sent, with a code of its own, places as a validation's does. */
type Placed = Pick<SchemaIssue, "path">;

export interface FlattenedIssues {
  /** Messages about the value as a whole. */
  formErrors: string[];
  /** Messages by field name with dots, such as `displayName` or `items.0.name`. */
  fieldErrors: Record<string, string[]>;
}

/**
 * Groups issues' messages by field, for showing them next to inputs without a
 * form library. The shape is Zod's `flattenError`'s.
 */
export function flattenIssues(
  issues: ReadonlyArray<Pick<SchemaIssue, "path" | "message">>,
): FlattenedIssues {
  const flattened: FlattenedIssues = { formErrors: [], fieldErrors: {} };
  for (const issue of issues) {
    if (issue.path.length === 0) {
      flattened.formErrors.push(issue.message);
      continue;
    }
    // Own keys, so a field named `constructor` or `__proto__` from a request body gets its own list.
    const field = formatPath(issue.path);
    if (!hasOwn(flattened.fieldErrors, field)) setOwn(flattened.fieldErrors, field, []);
    flattened.fieldErrors[field].push(issue.message);
  }
  return flattened;
}

/** The parts of a handle `orderIssues` reads: its fields in order, and a field by path. */
interface Ordered {
  readonly fields: ReadonlyArray<Ordered & { readonly name: string }>;
  field(path: string): Ordered;
}

/**
 * Issues in the order a person reads the form, for an error summary or for
 * focusing the first field with an issue: issues about the whole value
 * first, then by the handle's fields in their order, depth first, rows by
 * index, with a key the schema does not describe after those it does. Give it
 * the handle `withInput` makes for the value, when mutations or a choice bring
 * some of the fields. Issues at one place keep the order they came in. Validation itself promises no
 * order, since each platform walks a value in its own.
 */
export function orderIssues<T extends Placed>(issues: ReadonlyArray<T>, handle: Ordered): T[] {
  const names = new Map<Ordered, string[]>();
  const namesOf = (at: Ordered) => {
    let list = names.get(at);
    if (!list) names.set(at, (list = at.fields.map((field) => field.name)));
    return list;
  };
  const rankOf = (issue: Placed): number[] => {
    const rank: number[] = [];
    let at: Ordered | undefined = handle;
    for (const step of issue.path) {
      if (typeof step === "number") {
        rank.push(step);
        at = at && at.field(String(step));
        continue;
      }
      const position: number = at ? namesOf(at).indexOf(step) : -1;
      if (position === -1) {
        // Past every field the schema describes, and nothing below it is ordered.
        rank.push(Number.MAX_SAFE_INTEGER);
        at = undefined;
      } else {
        rank.push(position);
        at = at && at.fields[position];
      }
    }
    return rank;
  };
  const ranked = issues.map((issue, index) => ({ issue, index, rank: rankOf(issue) }));
  ranked.sort((first, second) => {
    const length = Math.min(first.rank.length, second.rank.length);
    for (let index = 0; index < length; index++) {
      if (first.rank[index] !== second.rank[index]) return first.rank[index] - second.rank[index];
    }
    // A place before the places inside it, and otherwise the order they came in.
    return first.rank.length - second.rank.length || first.index - second.index;
  });
  return ranked.map(({ issue }) => issue);
}
