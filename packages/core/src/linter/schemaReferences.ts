import type { Schema } from "@featurevisor/types";

type Path = (string | number)[];

export interface ReferenceLoop {
  /** Where the schema's first reference on the way back to itself sits. */
  path: Path;
  /** The schemas the loop passes through before it returns, in order. */
  through: string[];
}

function isNode(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A way back from a schema to itself at the same value, through references
 * and `oneOf` branches, without `properties`, `items` or `additionalProperties`
 * in between. `@featurevisor/schemas` follows such a loop until it fails the
 * value closed, so no value can pass through it. A loop the schema only leads
 * into is reported on a schema inside it.
 */
export function findReferenceLoop(
  key: string,
  schemasByKey: Record<string, Schema>,
): ReferenceLoop | undefined {
  const visit = (node: unknown, path: Path, chain: string[]): ReferenceLoop | undefined => {
    if (!isNode(node)) return undefined;
    if (typeof node.schema === "string") {
      const target = node.schema;
      const at = chain.length === 0 ? [...path, "schema"] : path;
      if (target === key) return { path: at, through: chain };
      if (chain.indexOf(target) !== -1) return undefined;
      return visit(schemasByKey[target], at, [...chain, target]);
    }
    if (Array.isArray(node.oneOf)) {
      for (let index = 0; index < node.oneOf.length; index++) {
        const found = visit(
          node.oneOf[index],
          chain.length === 0 ? [...path, "oneOf", index] : path,
          chain,
        );
        if (found) return found;
      }
    }
    return undefined;
  };
  return visit(schemasByKey[key], [], []);
}

export function describeReferenceLoop(key: string, loop: ReferenceLoop): string {
  const through =
    loop.through.length > 0
      ? ` through ${loop.through.map((other) => `"${other}"`).join(" and ")}`
      : "";
  return `Schema "${key}" references itself${through} without reading deeper into the value, so validating it can only fail. Reach the reference through \`properties\`, \`items\` or \`additionalProperties\`.`;
}
