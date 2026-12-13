import type { Cell, Why } from "./engine";
import type { Result, ResultValue } from "./run";
import { headingsOf } from "./summary";

/** A cell of `query --json`: what it shows, its value, and for a read, what decided it */
export interface QueryJsonValue {
  text: string;
  value: unknown;
  type?: string;
  /** A read's answer, as the page shows it */
  tone?: Cell["tone"];
  variation?: string;
  why?: Why;
  /** A rule, reason, override or share beside an answer */
  detail?: string;
}

export interface QueryJsonColumn {
  heading: string;
  /** In a matrix, a value for each of what goes across the top */
  spread: boolean;
  /** Added by the report, so every row says what it is about */
  automatic?: boolean;
  /** The feature or variable a read's heading names */
  entity?: { type: "feature" | "variable"; key: string };
  detail?: string;
}

export interface QueryJsonRow {
  title: string;
  entity?: { type: string; key: string };
  /** The values this row's context varies, by attribute */
  context?: Record<string, unknown>;
  environment?: string | null;
  values: Array<QueryJsonValue | QueryJsonValue[]>;
}

/** The result `query --json` prints, in a shape that leaves out the page's own bookkeeping */
export interface QueryJson {
  columns: QueryJsonColumn[];
  /** Each column's heading, with a matrix's spread columns split as tables split them */
  headings: string[];
  rows: QueryJsonRow[];
  matrix: boolean;
  /** What goes across a matrix's top: environments, or each context's name */
  across: Array<string | null>;
  acrossKind?: "environment" | "context";
  /** Rows before LIMIT */
  total: number;
  evaluations: number;
  /** The environments the report evaluated in, null in a project without environments */
  environments: Array<string | null>;
  lenses: string[];
  missing: string[];
}

function jsonValue(value: ResultValue): QueryJsonValue {
  const item: QueryJsonValue = { text: value.text, value: value.raw };
  if (value.type) item.type = value.type;
  if (value.detail) item.detail = value.detail;
  const tone = value.cell?.tone ?? value.tone;
  if (tone) item.tone = tone;
  if (value.cell?.variation !== undefined) item.variation = value.cell.variation;
  if (value.cell) item.why = value.cell.why;
  return item;
}

/** A result as plain data, for scripts and agents */
export function toJson(result: Result, environments: Array<string | null>): QueryJson {
  return {
    columns: result.columns.map((column) => {
      const item: QueryJsonColumn = { heading: column.heading.text, spread: column.spread };
      if (column.automatic) item.automatic = true;
      if (column.heading.entity) item.entity = column.heading.entity;
      if (column.heading.detail) item.detail = column.heading.detail;
      return item;
    }),
    headings: headingsOf(result),
    rows: result.rows.map((row) => {
      const item: QueryJsonRow = {
        title: row.title,
        values: row.values.map((value) =>
          Array.isArray(value) ? value.map(jsonValue) : jsonValue(value),
        ),
      };
      if (row.entity) item.entity = { type: row.entity.subject, key: row.entity.summary.key };
      if (row.person && !row.person.base) item.context = row.person.values;
      if (row.environment !== undefined) item.environment = row.environment;
      return item;
    }),
    matrix: result.matrix,
    across: result.across,
    ...(result.acrossKind ? { acrossKind: result.acrossKind } : {}),
    total: result.total,
    evaluations: result.evaluations,
    environments,
    lenses: [...result.lenses].sort(),
    missing: result.missing,
  };
}
