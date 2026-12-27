import { fetchIndex } from "../api";
import { changeExpected, type Expected } from "./carry";
import type { Definition } from "./client";
import { drafts, useShown } from "./state";

/** The tests there are of some definitions, which expect of them what they say */
export async function findTests(subjects: Definition[], setKey?: string): Promise<Definition[]> {
  const sets = new Map(subjects.map(({ kind, key, set }) => [`${kind}:${key}`, set]));
  const { entities } = await fetchIndex(setKey);
  return (entities.test || []).flatMap(({ key, testKind, testSubject }): Definition[] => {
    const subject = `${testKind}:${testSubject}`;
    return sets.has(subject) ? [{ kind: "test", key, set: sets.get(subject) }] : [];
  });
}

/** Has the tests of a definition expect what was only just changed in it, in one step with that */
export function useExpecting() {
  const { setKey } = useShown();
  return (definition: Definition, expected: Expected) =>
    void drafts.follow(definition, findTests([definition], setKey), (test) =>
      changeExpected(test, expected),
    );
}
