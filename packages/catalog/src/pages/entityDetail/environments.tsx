import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";

import type { EntityDetail } from "../../types";
import { BUTTON_CLASS, SENTENCE_LINK_CLASS } from "../../components/ui";
import { SelectMenu } from "../../components/menu";
import { Editable, useEditorial } from "../../editable";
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

/** The environments a list is written for, or all there are where one more can be written */
export function useEnvironmentItems(detail: EntityDetail, tab: "rules" | "force" | "overrides") {
  const inherit = useInheritEnvironments();
  const isEditorial = useEditorial();
  const value = withInherited((detail.entity as Record<string, any>)[tab], inherit);

  if (Array.isArray(value)) return [];
  if (isEditorial && detail.environments?.length) return detail.environments;
  return Object.keys(value || {}).sort(compareEnvironments(detail.environments));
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
  const isEditorial = useEditorial();
  if (!from && !emptied) return null;

  const link = (
    <Link to={`../${props.base}/${from ?? parent}`} className={SENTENCE_LINK_CLASS}>
      {from ?? parent}
    </Link>
  );
  return (
    <p className="text-ui text-muted">
      {from ? (
        <>
          Inherited from {link}.{" "}
          {isEditorial ? (
            <>
              A change here gives <code className="font-mono text-xs">{environment}</code> its own.
            </>
          ) : (
            <>
              Add <code className="font-mono text-xs">{environment}</code> to {props.list} to give
              it its own.
            </>
          )}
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
 * The environment a tab opens with: production, as the header says it, or the nearest one before
 * it with something in its list, so that no tab opens empty while another environment has entries.
 */
export function getDefaultEnvironment(
  environments: string[],
  lists?: Record<string, unknown>,
): string | undefined {
  const latestFirst = [...environments].reverse();
  const hasEntries = (environment: string) => {
    const list = lists?.[environment];
    return Array.isArray(list) && list.length > 0;
  };
  return latestFirst.find(hasEntries) ?? latestFirst[0];
}

/**
 * Pick the environment from the URL when present, otherwise the last one the
 * viewer chose, so moving between tabs and entities keeps the same context.
 */
export function useSelectedEnvironment(
  environments: string[],
  environmentKey?: string,
  lists?: Record<string, unknown>,
) {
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

  return remembered && environments.includes(remembered)
    ? remembered
    : getDefaultEnvironment(environments, lists);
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
  /** After them, about the one that is selected */
  children?: React.ReactNode;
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
              className={`relative inline-flex h-9 items-center gap-3 rounded-md border px-3 text-ui outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                selected
                  ? "border-edge bg-raised font-medium text-text"
                  : "border-border text-muted hover:border-edge hover:text-text"
              }`}
            >
              {environment}
              {props.detailOf?.(environment)}
              <Editable kind="unsavedIn" at={[props.base, environment]} />
            </Link>
          );
        })}
      {!props.compared && props.children}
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
            // In the order a change travels, so what is on the right came after what is on the left
            const [before, last] = props.environments.slice(-2);
            const selected = props.selectedEnvironment;
            props.onCompare?.(
              !selected || selected === before || selected === last
                ? [before, last]
                : [selected, last],
            );
          }}
          className={`${BUTTON_CLASS} sm:ml-auto`}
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
    <span className="beside-ui text-xs font-normal tabular-nums text-faint">
      {Array.isArray(props.rows) ? props.rows.length : 0}
    </span>
  );
}
