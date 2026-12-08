import type { ComparisonRead, ReadKind } from "@featurevisor/types";

type Record_ = Record<string, unknown>;

const isRecord = (value: unknown): value is Record_ =>
  !!value && typeof value === "object" && !Array.isArray(value);

const withPath = (record: Record_): Pick<ComparisonRead, "path"> =>
  typeof record.path === "string" || Array.isArray(record.path)
    ? { path: record.path as ComparisonRead["path"] }
    : {};

/**
 * How each kind of read is recognised, on a comparison's left side or in its `valueFrom`.
 * Typed over every `ReadKind`, so a new kind fails to compile here until it is handled.
 */
const READS: Record<
  ReadKind,
  (record: Record_, side: ComparisonRead["side"]) => ComparisonRead | undefined
> = {
  attribute: (record, side) =>
    typeof record.attribute === "string"
      ? { kind: "attribute", side, key: record.attribute }
      : undefined,
  // A feature's flag and variation, and its variables, are all reads of the feature.
  feature: (record, side) =>
    typeof record.feature === "string"
      ? {
          kind: "feature",
          side,
          key: record.feature,
          ...(typeof record.variable === "string" ? { variable: record.variable } : {}),
          ...withPath(record),
        }
      : undefined,
  variable: (record, side) =>
    typeof record.variable === "string"
      ? { kind: "variable", side, key: record.variable, ...withPath(record) }
      : undefined,
  input: (record, side) =>
    typeof record.input === "string" ? { kind: "input", side, key: record.input } : undefined,
};

/** The order kinds are tried in, which decides a leaf such as `{ feature, variable }`. */
export const READ_KIND_ORDER: readonly ReadKind[] = ["attribute", "feature", "variable", "input"];

function readOf(record: Record_, side: ComparisonRead["side"]): ComparisonRead | undefined {
  for (const kind of READ_KIND_ORDER) {
    const read = READS[kind](record, side);
    if (read) return read;
  }
  return undefined;
}

/**
 * Every read a comparison makes: what it reads on the left, then what its `valueFrom` reads.
 * Segment keys and groups read nothing here, so callers walk leaves first. Every tool that
 * looks inside comparisons goes through this, so a new kind of read reaches all of them.
 */
export function getComparisonReads(leaf: unknown): ComparisonRead[] {
  if (!isRecord(leaf)) return [];
  const reads: ComparisonRead[] = [];
  const left = readOf(leaf, "left");
  if (left) reads.push(left);
  if (isRecord(leaf.valueFrom)) {
    const other = readOf(leaf.valueFrom, "other");
    if (other) reads.push(other);
  }
  return reads;
}
