import { createViewChoice } from "./viewChoice";

/**
 * How a reader chose to see conditions, in a project that writes them as expressions: as the
 * visual outline, or as expressions. Every condition on every page shares the choice, and this
 * browser remembers it. The outline shows until the reader chooses.
 */
export type ConditionView = "tree" | "expression";

let settings = {
  storageKey: "featurevisor-catalog:conditions",
  first: "tree" as ConditionView,
  /** Whether both are there whatever the project writes */
  always: false,
};

/**
 * Where conditions are changed, they are expressions until someone chooses otherwise, as those are
 * quick to type. A project that writes trees still does, so its files say nothing against it.
 */
export function preferExpressions() {
  settings = {
    storageKey: "featurevisor-catalog:editorial:conditions",
    first: "expression",
    always: true,
  };
}

/** Whether a project's conditions can show as either */
export const hasConditionViews = (writesExpressions: boolean | undefined) =>
  settings.always || writesExpressions === true;

/** Whether everyone is called that in either, rather than by the `*` that expressions have for it */
export const namesEveryone = () => settings.always;

export const useConditionView = createViewChoice<ConditionView>(
  ["tree", "expression"],
  () => settings,
);
