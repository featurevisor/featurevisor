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

/** The names of the extensions an application has installed. */
export type FeaturevisorExtensionName = keyof FeaturevisorExtensions & string;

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

/** An extension under its name, on an instance or a child. */
interface HeldExtension {
  instance: unknown;
  forChild?: RegisterExtensionOptions["forChild"];
  /** True once another wants the name, and false once somebody was told, or chose this one. */
  contested?: boolean;
  /** For one a child was given, the parent's it was made from. */
  source?: HeldExtension;
}

export type HeldExtensions = Record<string, HeldExtension | undefined>;

/** An instance or a child, which keeps its extensions privately, from the first one on. */
interface Holder {
  extensions?: HeldExtensions;
}

/** The extensions of an instance or a child, to add one to. */
export function extensionsOf(holder: object): HeldExtensions {
  return (
    (holder as Holder).extensions || ((holder as Holder).extensions = Object.create(null) as never)
  );
}

/** Gives an extension its name while it is free, or whoever has it with `replace`. */
export function holdExtension(
  holder: object,
  name: string,
  instance: unknown,
  { replace, forChild }: RegisterExtensionOptions,
): () => void {
  const extensions = extensionsOf(holder);
  const before = extensions[name];
  if (before && !before.source && !replace) {
    if (before.contested === undefined) before.contested = true;
    return () => {};
  }
  const held: HeldExtension = { instance, forChild, contested: replace ? false : undefined };
  extensions[name] = held;
  return () => {
    if (extensions[name] === held) delete extensions[name];
  };
}

/** Finds an extension by its name, and says once when several wanted it and nobody chose. */
export function findExtension(
  holder: object,
  name: string,
  report: FeaturevisorDiagnosticHandler,
): HeldExtension | undefined {
  const { extensions } = holder as Holder;
  const held = extensions && extensions[name];
  if (held && held.contested) {
    held.contested = false;
    report({
      level: "warn",
      code: "duplicate_extension",
      message: `Several "${name}" extensions were made, and the first is shared. Give the one to share \`register: true\`, or the others \`register: false\`.`,
      details: { extensionName: name },
    });
  }
  return held;
}
