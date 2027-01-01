import type { FeaturevisorChildInstance } from "./child.js";
import type { FeaturevisorDiagnosticHandler } from "./diagnostics.js";

/**
 * What `getExtension` finds, by name. The SDK names none: each extension adds
 * its own through declaration merging, as it adds its evaluations:
 *
 * ```ts
 * declare module "@featurevisor/sdk" {
 *   interface FeaturevisorExtensions {
 *     schemas: Schemas;
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface FeaturevisorExtensions {}

export interface RegisterExtensionOptions {
  /** The child it was made on, which alone finds it then. */
  child?: FeaturevisorChildInstance;
  /** Takes the name from whichever has it, and keeps it when others are made. */
  replace?: boolean;
  /**
   * Makes the one a child gets when it is asked and has none of its own. The
   * child keeps it, and closes it with itself.
   */
  forChild?: (child: FeaturevisorChildInstance) => { close?: () => void };
}

/** An extension under its name, on the instance or the child it was made on. */
export interface HeldExtension {
  instance: unknown;
  forChild?: RegisterExtensionOptions["forChild"];
  /** Whether another was made since, which did not get the name. */
  contested?: boolean;
  /** Whether this one was chosen, or somebody was told that several were made. */
  settled?: boolean;
}

export type HeldExtensions = Record<string, HeldExtension | undefined>;

/** An instance or a child, which keeps its extensions privately, from the first one on. */
interface Holder {
  extensions?: HeldExtensions;
}

/** Gives an extension its name while it is free, or whoever has it with `replace`. */
export function holdExtension(
  holder: object,
  name: string,
  instance: unknown,
  { replace, forChild }: RegisterExtensionOptions,
): () => void {
  const owner = holder as Holder;
  const extensions = owner.extensions || (owner.extensions = Object.create(null) as HeldExtensions);
  const before = extensions[name];
  if (before && !replace) {
    before.contested = true;
    return () => {};
  }
  const held: HeldExtension = { instance, forChild, settled: replace };
  extensions[name] = held;
  return () => {
    if (extensions[name] === held) delete extensions[name];
  };
}

/** The extension that has a name now. */
export function heldExtension(holder: object, name: string): HeldExtension | undefined {
  const { extensions } = holder as Holder;
  return extensions && extensions[name];
}

/** Finds an extension by its name, and says once when several wanted it and nobody chose. */
export function findExtension(
  holder: object,
  name: string,
  report: FeaturevisorDiagnosticHandler,
): HeldExtension | undefined {
  const held = heldExtension(holder, name);
  if (!held || !held.contested || held.settled) return held;
  held.settled = true;
  report({
    level: "warn",
    code: "duplicate_extension",
    message: `Several "${name}" extensions were made, and the first is shared. Give the one to share \`register: true\`, or the others \`register: false\`.`,
    details: { extensionName: name },
  });
  // Whoever was told can have closed it, or chosen another.
  return heldExtension(holder, name);
}
