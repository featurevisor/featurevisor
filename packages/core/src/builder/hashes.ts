import * as crypto from "crypto";

import type {
  FeatureKey,
  Feature,
  SegmentKey,
  Segment,
  DatafileContent,
  DatafileVariable,
  VariableKey,
} from "@featurevisor/types";

import { getComparisonReads } from "@featurevisor/expressions";

import { walkConditionLeaves } from "../datasource/conditions";
import type { Conditions } from "@featurevisor/types";

const base62chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A hash that was worked out before for the same content, kept by a `BuildCache` */
export interface KnownHash {
  references?: HashNode[];
  /** The hashes of what it refers to that it was made with */
  dependencies?: string;
  hash?: string;
}

interface HashResult {
  hash: string;
  acyclic: boolean;
}

/** 62 to the power of each index, up to the number of digits a SHA-256 hash can have. */
const powersOf62 = [1n];
for (let digits = 1; digits <= 43; digits++) powersOf62.push(powersOf62[digits - 1] * 62n);

export function generateHashFromString(str: string, length = 10): string {
  const hashBuffer = crypto.createHash("sha256").update(str).digest();

  // Convert buffer to base62 (alphanumeric)
  let num = BigInt("0x" + hashBuffer.toString("hex"));
  // A short hash is the leading digits, so all that follow are divided away at once
  let digits = powersOf62.length - 1;
  while (digits > 0 && num < powersOf62[digits - 1]) digits--;
  if (digits > length) num /= powersOf62[digits - length];
  let base62 = "";
  while (num > 0) {
    // Convert the remainder to a number for indexing
    const remainder = Number(num % 62n);
    base62 = base62chars[remainder] + base62;
    num = num / 62n;
  }

  return base62;
}

type HashNode = ["feature" | "variable" | "segment", string];

function createHashComputer(
  features: Record<FeatureKey, Feature>,
  variables: Record<VariableKey, DatafileVariable>,
  segments: Record<SegmentKey, Segment>,
  segmentHashes: Record<SegmentKey, string> = {},
  knownHashes?: WeakMap<object, KnownHash>,
) {
  // The hash of what is complete and part of no cycle, which every reader of it shares
  const memo = new Map<string, HashResult>();
  const compute = ([kind, key]: HashNode, visiting: Set<string>): HashResult => {
    const id = `${kind}:${key}`;
    const value =
      kind === "feature" ? features[key] : kind === "variable" ? variables[key] : segments[key];
    if (!value) return { hash: kind === "segment" ? segmentHashes[key] || "" : "", acyclic: true };
    const getContent = () => {
      const local: Record<string, unknown> = { ...value };
      delete local.hash;
      return JSON.stringify({ kind, key, value: local });
    };
    if (visiting.has(id)) return { hash: generateHashFromString(getContent()), acyclic: false };
    const cached = memo.get(id);
    if (cached) return cached;
    const known = knownHashes?.get(value);
    const references = known?.references || getReferences(kind, value);
    visiting.add(id);
    const results = references.map((reference) => compute(reference, visiting));
    visiting.delete(id);
    const acyclic = results.every((result) => result.acyclic);
    const dependencies = results.map((result) => result.hash);
    const isKnown = known?.hash !== undefined && known.dependencies === dependencies.join(" ");
    const hash = isKnown
      ? known.hash!
      : generateHashFromString(JSON.stringify({ content: getContent(), dependencies }));
    const result = { hash, acyclic };
    if (acyclic) {
      memo.set(id, result);
      if (known && !isKnown)
        Object.assign(known, { references, dependencies: dependencies.join(" "), hash });
    }
    return result;
  };
  return compute;
}

/** What a feature, global variable or segment reads, each once and in the order it is written */
function getReferences(kind: HashNode[0], value: Feature | DatafileVariable | Segment): HashNode[] {
  const references = new Map<string, HashNode>();
  const add = (reference: HashNode) => references.set(`${reference[0]}:${reference[1]}`, reference);
  const conditions = (expression: Conditions | undefined) =>
    walkConditionLeaves(expression, (leaf) => {
      if (typeof leaf === "string") add(["segment", leaf]);
      // Both sides, so a variable read through `valueFrom` changes the hash when it changes.
      else
        for (const read of getComparisonReads(leaf)) {
          if (read.kind === "variable") add(["variable", read.key]);
          else if (read.kind === "feature") add(["feature", read.key]);
        }
    });
  conditions(value.conditions);
  if (kind === "feature") {
    const feature = value as Feature;
    for (const entry of feature.force || []) conditions(entry.conditions);
    const overrides = (
      entries: Record<string, import("@featurevisor/types").VariableOverride[]> | undefined,
    ) => {
      for (const group of Object.values(entries || {}))
        for (const override of group) conditions(override.conditions);
    };
    for (const entry of feature.traffic || []) {
      conditions(entry.conditions);
      overrides(entry.variableOverrides);
    }
    for (const variation of feature.variations || []) overrides(variation.variableOverrides);
  } else if (kind === "variable") {
    const variable = value as DatafileVariable;
    for (const override of variable.overrideProgram || variable.overrides || [])
      conditions(override.conditions);
    if (typeof variable.compose === "string") add(["variable", variable.compose]);
    else
      for (const entry of variable.compose || [])
        add(
          entry.feature === undefined ? ["variable", entry.variable!] : ["feature", entry.feature],
        );
  }
  return [...references.values()];
}

export function getSegmentHashes(
  segments: Record<SegmentKey, Segment>,
  features: Record<FeatureKey, Feature> = {},
  variables: Record<VariableKey, DatafileVariable> = {},
): Record<SegmentKey, string> {
  const compute = createHashComputer(features, variables, segments);
  return Object.fromEntries(
    Object.keys(segments).map((key) => [key, compute(["segment", key], new Set()).hash]),
  );
}

export function generateHashForFeature(
  featureKey: FeatureKey,
  features: Record<FeatureKey, Feature>,
  segmentHashes: Record<SegmentKey, string>,
  visiting: Set<string> = new Set(),
  variables: Record<VariableKey, DatafileVariable> = {},
): string {
  return createHashComputer(
    features,
    variables,
    {},
    segmentHashes,
  )(["feature", featureKey], visiting).hash;
}

export function generateHashForVariable(
  variableKey: VariableKey,
  variables: Record<VariableKey, DatafileVariable>,
  features: Record<FeatureKey, Feature>,
  segmentHashes: Record<SegmentKey, string>,
  visiting: Set<string> = new Set(),
): string {
  return createHashComputer(
    features,
    variables,
    {},
    segmentHashes,
  )(["variable", variableKey], visiting).hash;
}

export function generateHashForDatafile(datafileContent: DatafileContent): string {
  const featureHashes = Object.fromEntries(
    Object.entries(datafileContent.features).map(([key, feature]) => [key, feature.hash || ""]),
  );
  const schemaHashes = datafileContent.schemas
    ? Object.fromEntries(
        Object.entries(datafileContent.schemas).map(([key, schema]) => [key, schema.hash || ""]),
      )
    : undefined;
  return generateHashFromString(
    JSON.stringify({
      schemaVersion: datafileContent.schemaVersion,
      featureHashes,
      variables: datafileContent.variables,
      // Only datafiles with schemas hash them, so every other revision stays as it was.
      ...(schemaHashes ? { schemaHashes } : {}),
    }),
  );
}

/**
 * The hash of a feature, global variable or segment in a complete datafile, as
 * `refreshDatafileHashes` computes it, covering what it reads at any depth,
 * such as a segment that reads another segment. One memo serves every call.
 */
export function createDatafileHasher(
  datafileContent: DatafileContent,
): (kind: HashNode[0], key: string) => string {
  const compute = createHashComputer(
    datafileContent.features,
    datafileContent.variables || {},
    datafileContent.segments,
  );
  return (kind, key) => compute([kind, key], new Set()).hash;
}

/** Refresh against the completed mixed graph with one memo per synchronous pass. */
export function refreshDatafileHashes(
  datafileContent: DatafileContent,
  /** Hashes of the same features in other datafiles, by the feature */
  knownHashes?: WeakMap<object, KnownHash>,
): DatafileContent {
  const compute = createHashComputer(
    datafileContent.features,
    datafileContent.variables || {},
    datafileContent.segments,
    {},
    knownHashes,
  );
  for (const [key, feature] of Object.entries(datafileContent.features))
    feature.hash = compute(["feature", key], new Set()).hash;
  for (const [key, variable] of Object.entries(datafileContent.variables || {}))
    variable.hash = compute(["variable", key], new Set()).hash;
  return datafileContent;
}
