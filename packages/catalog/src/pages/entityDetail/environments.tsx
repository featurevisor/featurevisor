import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";

import type { EntityDetail } from "../../types";
import { EmptyState, BUTTON_CLASS } from "../../components/ui";
import { SelectMenu } from "../../components/menu";
import { MutationView } from "../../components/mutations";
import { parseConditions, describeConditions } from "../../components/conditionExpression";
import { compareEnvironments } from "../../environmentOrder";
import { useOptionalCatalog } from "../../context/CatalogContext";
import {
  getInheritedFrom,
  withInherited,
  type InheritEnvironments,
} from "../../environmentInheritance";

export function useInheritEnvironments() {
  return useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
}

export function getEnvironmentItems(
  detail: EntityDetail,
  tab: "rules" | "force" | "overrides",
  inherit?: InheritEnvironments,
) {
  const entity = detail.entity as Record<string, any>;
  const value = withInherited(entity[tab], inherit);

  if (!value || Array.isArray(value)) {
    return [];
  }

  return Object.keys(value).sort(compareEnvironments(detail.environments));
}

/**
 * Says where an environment's list comes from, once and above it. An inherited list is as live as
 * any other, so it looks like any other. Only an environment that inherits has anything to say.
 */
export function InheritanceNotice(props: {
  authored: unknown;
  environment?: string;
  inherit?: InheritEnvironments;
  base: string;
  /** What the list is called, such as "this feature's rules" */
  list: string;
}) {
  const { environment, inherit, authored } = props;
  const from = getInheritedFrom(authored, environment, inherit);
  const parent = environment ? inherit?.[environment]?.from : undefined;
  const entry = environment ? (authored as Record<string, unknown> | undefined)?.[environment] : [];
  const emptied = !from && parent && Array.isArray(entry) && entry.length === 0;
  if (!from && !emptied) return null;

  const link = (
    <Link to={`../${props.base}/${from ?? parent}`} className="text-primary hover:underline">
      {from ?? parent}
    </Link>
  );
  return (
    <p className="text-sm text-muted">
      {from ? (
        <>
          Inherited from {link}. Add <code className="font-mono text-xs">{environment}</code> to{" "}
          {props.list} to give it its own.
        </>
      ) : (
        <>
          An empty list for <code className="font-mono text-xs">{environment}</code>, so nothing is
          inherited from {link}.
        </>
      )}
    </p>
  );
}

const ENVIRONMENT_STORAGE_KEY = "featurevisor-catalog:environment";

function readRememberedEnvironment() {
  try {
    return window.localStorage.getItem(ENVIRONMENT_STORAGE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pick the environment from the URL when present, otherwise the last one the
 * viewer chose, so moving between tabs and entities keeps the same context.
 */
export function useSelectedEnvironment(environments: string[], environmentKey?: string) {
  React.useEffect(() => {
    if (!environmentKey || !environments.includes(environmentKey)) return;

    try {
      window.localStorage.setItem(ENVIRONMENT_STORAGE_KEY, environmentKey);
    } catch {
      // Storage can be unavailable in private windows; selection still works from the URL.
    }
  }, [environmentKey, environments]);

  if (environmentKey) return environmentKey;

  const remembered = readRememberedEnvironment();

  return remembered && environments.includes(remembered) ? remembered : environments[0];
}

export function useComparedEnvironments(environments: string[]) {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get("compare");
  const selected = raw ? raw.split(",").filter((item) => environments.includes(item)) : [];
  const compared = selected.length === 2 ? (selected as [string, string]) : undefined;

  function setCompared(value?: [string, string]) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set("compare", value.join(","));
    else next.delete("compare");
    setSearchParams(next, { replace: true });
  }

  return { compared, setCompared };
}

/** The environments a list is written for, each with what it comes to there */
export function EnvironmentPills(props: {
  base: string;
  environments: string[];
  selectedEnvironment?: string;
  compared?: [string, string];
  onCompare?: (value?: [string, string]) => void;
  /** Beside each name, such as its rollout or how many entries it has */
  detailOf?: (environment: string) => React.ReactNode;
}) {
  if (props.environments.length === 0) {
    return null;
  }

  const canCompare = props.environments.length >= 2 && props.onCompare;

  return (
    <nav aria-label="Environments" className="flex flex-wrap items-center gap-2">
      {!props.compared &&
        props.environments.map((environment) => {
          const selected = environment === props.selectedEnvironment;
          return (
            <Link
              key={environment}
              to={`../${props.base}/${environment}`}
              aria-current={selected ? "true" : undefined}
              className={`inline-flex h-9 items-center gap-3 rounded-md border px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                selected
                  ? "border-edge bg-raised font-medium text-text"
                  : "border-border text-muted hover:border-edge hover:text-text"
              }`}
            >
              {environment}
              {props.detailOf?.(environment)}
            </Link>
          );
        })}
      {props.compared && (
        <div className="flex flex-wrap items-center gap-2">
          {[0, 1].map((position) => (
            <React.Fragment key={position}>
              {position === 1 && <span className="text-xs text-faint">against</span>}
              <SelectMenu
                label={position === 0 ? "First environment" : "Second environment"}
                value={props.compared![position]}
                options={props.environments.map((environment) => ({
                  value: environment,
                  label: environment,
                }))}
                onChange={(environment) => {
                  const next = [...props.compared!] as [string, string];
                  next[position] = environment;
                  props.onCompare?.(next);
                }}
                className="h-9 border border-edge bg-raised px-3 font-medium text-text"
              />
            </React.Fragment>
          ))}
        </div>
      )}
      {canCompare && (
        <button
          type="button"
          onClick={() => {
            if (props.compared) {
              props.onCompare?.(undefined);
              return;
            }
            const first = props.selectedEnvironment || props.environments[0];
            const second = props.environments.find((environment) => environment !== first)!;
            props.onCompare?.([first, second]);
          }}
          className={`${BUTTON_CLASS} ml-auto`}
        >
          {props.compared ? "Done comparing" : "Compare environments"}
        </button>
      )}
    </nav>
  );
}

/** How many entries an environment has, for lists that are not rollouts */
export function EnvironmentCount(props: { rows: unknown }) {
  return (
    <span className="text-xs font-normal tabular-nums text-faint">
      {Array.isArray(props.rows) ? props.rows.length : 0}
    </span>
  );
}

function summarizeCondition(value: unknown) {
  const node = parseConditions(value);
  return node ? describeConditions(node) : "No conditions";
}

function truncate(value: string, length = 90) {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

type SummaryLine = { label: string; text: string; content?: React.ReactNode };

function getDifferentKeys(left: unknown, right: unknown) {
  const a = (left || {}) as Record<string, unknown>;
  const b = (right || {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );
}

/** Labelled lines describing a rule, force entry or override, for side by side comparison. */
function summarizeRow(
  row: Record<string, unknown>,
  kind: "rules" | "force" | "overrides",
  other?: Record<string, unknown>,
): SummaryLine[] {
  const lines: SummaryLine[] = [];
  const push = (label: string, text: string) => lines.push({ label, text });
  if (kind === "rules" && typeof row.percentage === "number")
    push("percentage", `${row.percentage}%`);
  if (row.conditions !== undefined) push("conditions", summarizeCondition(row.conditions));
  if (typeof row.enabled === "boolean") push("enabled", String(row.enabled));
  if (row.variation !== undefined) push("variation", String(row.variation));
  if (row.variationWeights && typeof row.variationWeights === "object")
    push(
      "weights",
      Object.entries(row.variationWeights)
        .map(([variation, weight]) => `${variation} ${weight}%`)
        .join(", "),
    );
  // A rule without its own allocation uses the feature's weights. Saying so keeps rows comparable.
  if (
    kind === "rules" &&
    row.enabled !== false &&
    row.variation === undefined &&
    !row.variationWeights
  )
    push("variation", "from feature weights");
  if (row.variables) {
    const keys = Object.keys(row.variables as object);
    const different = other ? getDifferentKeys(row.variables, other.variables) : [];
    push(
      "variables",
      different.length
        ? `${keys.length} set; different: ${different.join(", ")}`
        : `${keys.length} set`,
    );
  }
  if (row.value !== undefined) push("value", truncate(JSON.stringify(row.value)));
  if (row.mutate !== undefined)
    lines.push({
      label: "mutate",
      text: JSON.stringify(row.mutate),
      content: <MutationView value={row.mutate} />,
    });
  if (row.variableOverrides && typeof row.variableOverrides === "object") {
    for (const [name, overrides] of Object.entries(row.variableOverrides)) {
      if (!Array.isArray(overrides)) continue;
      overrides.forEach((override, index) => {
        if (!override || typeof override !== "object") return;
        lines.push({
          label: `variableOverrides ${name} #${index + 1}`,
          text: JSON.stringify(override),
          content:
            override.mutate !== undefined ? <MutationView value={override.mutate} /> : undefined,
        });
      });
    }
  }
  if (row.continue === true) push("continue", "true");
  if (Array.isArray(row.overrides)) push("nested", `${row.overrides.length} override(s)`);
  return lines;
}

function comparableRow(row: Record<string, unknown>) {
  // Descriptions are documentation, not behaviour, so they never count as a difference.
  return JSON.stringify({ ...row, description: undefined });
}

export function EnvironmentComparison(props: {
  compared: [string, string];
  rowsByEnvironment: Record<string, unknown>;
  kind: "rules" | "force" | "overrides";
  /** The lists as written, to say which of the compared environments inherits */
  authored?: unknown;
  inherit?: InheritEnvironments;
}) {
  const [left, right] = props.compared;
  const inherited = props.compared.flatMap((environment) => {
    const from = getInheritedFrom(props.authored, environment, props.inherit);
    return from ? [`${environment} inherits these from ${from}.`] : [];
  });
  const rowsFor = (environment: string) => {
    const rows = props.rowsByEnvironment?.[environment];
    return (Array.isArray(rows) ? rows : []) as Array<Record<string, unknown>>;
  };
  const keyOf = (row: Record<string, unknown>, index: number) =>
    typeof row.key === "string" ? row.key : `#${index + 1}`;
  const leftRows = new Map(rowsFor(left).map((row, index) => [keyOf(row, index), row]));
  const rightRows = new Map(rowsFor(right).map((row, index) => [keyOf(row, index), row]));
  // Rows are paired by key. Order also matters, since the first match wins, so show it.
  const positionIn = (rows: Map<string, unknown>, key: string) => {
    const position = [...rows.keys()].indexOf(key);
    return position === -1 ? "none" : `#${position + 1}`;
  };
  const keys = [...new Set([...leftRows.keys(), ...rightRows.keys()])];
  const differences = keys.filter((key) => {
    const a = leftRows.get(key);
    const b = rightRows.get(key);
    return !a || !b || comparableRow(a) !== comparableRow(b);
  }).length;

  if (keys.length === 0) {
    return <EmptyState title={`No ${props.kind} in either environment`} />;
  }

  const cell = (
    row: Record<string, unknown> | undefined,
    other: Record<string, unknown> | undefined,
  ) => {
    if (!row) {
      return (
        <td className="px-3 py-2 first:pl-4 last:pr-4 align-top">
          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800">
            Not defined
          </span>
        </td>
      );
    }

    const lines = summarizeRow(row, props.kind, other);
    const otherLines = other ? summarizeRow(other, props.kind, row) : [];
    const plain = (line: SummaryLine) =>
      line.label === "variables" ? line.text.split(";")[0] : line.text;

    return (
      <td className="px-3 py-2 first:pl-4 last:pr-4 align-top">
        <ul className="space-y-0.5 font-mono text-xs text-text">
          {lines.map((line) => {
            const counterpart = otherLines.find((item) => item.label === line.label);
            // Beside "Not defined" everything differs, so marking every line would say nothing more
            const differs =
              Boolean(other) &&
              (!counterpart ||
                plain(counterpart) !== plain(line) ||
                (line.label === "variables" && line.text.includes("different")));
            return (
              <li
                key={line.label}
                className={[
                  "w-fit max-w-full rounded px-1.5 [overflow-wrap:anywhere]",
                  differs ? "bg-amber-100" : "",
                ].join(" ")}
              >
                <span className={differs ? "text-text/80" : "text-faint"}>{line.label}:</span>{" "}
                {line.content ?? line.text}
              </li>
            );
          })}
        </ul>
      </td>
    );
  };

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">
        {differences === 0
          ? "Both environments are identical."
          : `${differences} of ${keys.length} ${props.kind === "overrides" ? "overrides" : props.kind === "force" ? "force entries" : "rules"} differ. Differences are highlighted.`}{" "}
        {props.kind === "force"
          ? "Entries are paired by position."
          : `${props.kind === "overrides" ? "Overrides" : "Rules"} are paired by key.`}
        {inherited.length > 0 && ` ${inherited.join(" ")}`}
      </p>
      <div className="card overflow-x-auto">
        <table className="w-full table-fixed text-[13px]">
          <thead className="caption border-b border-border text-left">
            <tr>
              <th className="w-32 px-3 py-2 first:pl-4 last:pr-4">Key</th>
              <th className="px-3 py-2 first:pl-4 last:pr-4">{left}</th>
              <th className="px-3 py-2 first:pl-4 last:pr-4">{right}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {keys.map((key) => {
              const a = leftRows.get(key);
              const b = rightRows.get(key);
              const differs = !a || !b || comparableRow(a) !== comparableRow(b);
              return (
                <tr key={key}>
                  <td className="px-3 py-2 first:pl-4 last:pr-4 align-top font-mono text-xs font-medium [overflow-wrap:anywhere]">
                    {key}
                    <div
                      className="mt-0.5 font-sans text-[11px] font-normal text-faint"
                      title={`Position in ${left} and ${right}`}
                    >
                      {positionIn(leftRows, key)} · {positionIn(rightRows, key)}
                      {!differs && " · identical"}
                    </div>
                  </td>
                  {cell(a, b)}
                  {cell(b, a)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
