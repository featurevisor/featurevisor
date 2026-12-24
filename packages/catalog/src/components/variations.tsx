import * as React from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { EntityKey, TypeLabel, Meter } from "./ui";
import { ConditionTree } from "./trees";
import { slugifyFragment, VariablePermalink, VariableValueView } from "./variables";
import { MutationView } from "./mutations";
import { Icon } from "./icons";

type VariationRecord = Record<string, unknown>;
type VariableOverrideRecord = {
  key?: string;
  description?: string;
  value?: unknown;
  mutate?: unknown;
  conditions?: unknown;
};

const VARIABLES_PARAM = "variables";
const OVERRIDES_PARAM = "overrides";
/** Short sections start open. These list the ones a reader closed. */
const CLOSED_PARAMS = {
  [VARIABLES_PARAM]: "variables-closed",
  [OVERRIDES_PARAM]: "overrides-closed",
} as const;
const OPEN_BY_DEFAULT_LIMIT = 5;

function setSearchParam(searchParams: URLSearchParams, key: string, value?: string) {
  const next = new URLSearchParams(searchParams);

  if (!value) {
    next.delete(key);
  } else {
    next.set(key, value);
  }

  return next;
}

function parseListParam(value: string | null) {
  if (!value) {
    return new Set<string>();
  }

  return new Set(
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

function formatListParam(values: Set<string>) {
  if (values.size === 0) {
    return undefined;
  }

  return Array.from(values).sort().join(",");
}

export function getVariationSlug(variation: VariationRecord) {
  return slugifyFragment(String(variation.value ?? "variation"));
}

export function getVariationVariableId(variationSlug: string, variableName: string) {
  return `${variationSlug}-variables-${slugifyFragment(variableName)}`;
}

export function getVariationOverrideId(variationSlug: string, variableName: string) {
  return `${variationSlug}-overrides-${slugifyFragment(variableName)}`;
}

function parseVariationHash(hash: string) {
  const variablesMatch = hash.match(/^(.+)-variables-(.+)$/);

  if (variablesMatch) {
    return {
      variationSlug: variablesMatch[1],
      section: VARIABLES_PARAM as typeof VARIABLES_PARAM,
    };
  }

  const overridesMatch = hash.match(/^(.+)-overrides-(.+)$/);

  if (overridesMatch) {
    return {
      variationSlug: overridesMatch[1],
      section: OVERRIDES_PARAM as typeof OVERRIDES_PARAM,
    };
  }

  return null;
}

function useScrollToHash(dependencies: React.DependencyList) {
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return;
    }

    const targetId = decodeURIComponent(window.location.hash.slice(1));

    if (!targetId) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const targetElement = document.getElementById(targetId);

      if (!targetElement) {
        return;
      }

      targetElement.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, dependencies);
}

function useExpandSectionsFromHash(props: {
  variations: VariationRecord[];
  searchParams: URLSearchParams;
}) {
  const location = useLocation();
  const navigate = useNavigate();

  React.useEffect(() => {
    const hash = decodeURIComponent(location.hash.slice(1));
    const parsed = parseVariationHash(hash);

    if (!parsed) {
      return;
    }

    const variationExists = props.variations.some(
      (variation) => getVariationSlug(variation) === parsed.variationSlug,
    );

    if (!variationExists) {
      return;
    }

    const expanded = parseListParam(props.searchParams.get(parsed.section));
    const closedParam = CLOSED_PARAMS[parsed.section];
    const closed = parseListParam(props.searchParams.get(closedParam));

    if (expanded.has(parsed.variationSlug) && !closed.has(parsed.variationSlug)) {
      return;
    }

    const next = new Set(expanded);
    next.add(parsed.variationSlug);
    closed.delete(parsed.variationSlug);
    const search = setSearchParam(
      setSearchParam(props.searchParams, parsed.section, formatListParam(next)),
      closedParam,
      formatListParam(closed),
    );

    // Keep the anchor while expanding, so the scroll to it still happens afterwards.
    navigate(
      { pathname: location.pathname, search: `?${search.toString()}`, hash: location.hash },
      { replace: true },
    );
  }, [location.hash, location.pathname, navigate, props.searchParams, props.variations]);
}

function CollapsibleSection(props: {
  title: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="px-4 py-3">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md py-0.5 text-left hover:text-text"
        onClick={props.onToggle}
        aria-expanded={props.expanded}
      >
        <Icon
          name="chevronRight"
          className={`h-3.5 w-3.5 text-faint transition-transform ${props.expanded ? "rotate-90" : ""}`}
        />
        <span className="text-[13px] font-medium text-text">{props.title}</span>
        <span className="text-[13px] tabular-nums text-faint">{props.count}</span>
      </button>
      {props.expanded ? <div className="mt-2 pl-[1.375rem]">{props.children}</div> : null}
    </div>
  );
}

function VariationRollout(props: { value: number; colorClass: string }) {
  const value = Math.max(0, Math.min(100, props.value));

  return (
    <div className="flex w-2/5 min-w-0 max-w-64 shrink-0 items-center gap-2.5">
      <span className="w-10 shrink-0 text-right text-[13px] font-medium tabular-nums text-text">
        {value}%
      </span>
      <Meter value={value} colorClass={props.colorClass} className="min-w-0 flex-1" />
    </div>
  );
}

function VariationValue(props: { value: unknown }) {
  if (typeof props.value === "string") {
    return (
      <span className="font-mono text-[13px] font-medium text-text [overflow-wrap:anywhere]">
        {props.value}
      </span>
    );
  }

  return <VariableValueView value={props.value} />;
}

export function VariableAssignment(props: { id: string; name: string; value: unknown }) {
  return (
    <div id={props.id} className="group @container scroll-mt-6 py-0.5">
      <div className="grid gap-x-4 @lg:grid-cols-[minmax(7rem,14rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 items-start gap-1 self-start">
          <a
            href={`#${props.id}`}
            className="min-w-0 font-mono text-xs leading-5 text-muted no-underline hover:text-primary [overflow-wrap:anywhere]"
          >
            <EntityKey value={props.name} />
          </a>
          <VariablePermalink targetId={props.id} />
        </div>
        <div className="min-w-0">
          <VariableValueView value={props.value} />
        </div>
      </div>
    </div>
  );
}

function VariableOverrideEntry(props: { override: VariableOverrideRecord; setKey?: string }) {
  const hasConditions = props.override.conditions !== undefined;
  const usesMutation = props.override.mutate !== undefined;

  return (
    <div className="space-y-2 border-l border-edge pl-4">
      {props.override.key && (
        <div className="leading-5">
          <div className="flex min-w-0 items-baseline gap-2">
            <TypeLabel>override</TypeLabel>
            <span className="font-mono text-[13px] font-medium text-text [overflow-wrap:anywhere]">
              <EntityKey value={props.override.key} />
            </span>
          </div>
          {props.override.description && (
            <p className="text-[13px] text-muted">{props.override.description}</p>
          )}
        </div>
      )}
      <div className="space-y-3">
        {hasConditions && (
          <div>
            <div className="caption mb-1">Conditions</div>
            <ConditionTree conditions={props.override.conditions as any} setKey={props.setKey} />
          </div>
        )}
        <div>
          <div className="caption mb-1">{usesMutation ? "Mutation" : "Value"}</div>
          {usesMutation ? (
            <MutationView value={props.override.mutate} />
          ) : (
            <VariableValueView value={props.override.value} />
          )}
        </div>
      </div>
    </div>
  );
}

export function VariableOverrideGroup(props: {
  id: string;
  name: string;
  overrides: VariableOverrideRecord[];
  setKey?: string;
}) {
  return (
    <div id={props.id} className="group scroll-mt-6">
      <div className="mb-1.5 flex min-w-0 items-center gap-1">
        <div className="min-w-0 font-mono text-xs leading-6 text-muted">
          <a
            href={`#${props.id}`}
            className="no-underline hover:text-primary [overflow-wrap:anywhere]"
          >
            <EntityKey value={props.name} />
          </a>
        </div>
        <VariablePermalink targetId={props.id} label="Link to this override" />
      </div>
      <div className="space-y-4">
        {props.overrides.map((override, index) => (
          <VariableOverrideEntry
            key={override.key || index}
            override={override}
            setKey={props.setKey}
          />
        ))}
      </div>
    </div>
  );
}

function sortedRecordEntries(value: Record<string, unknown> | undefined) {
  if (!value || typeof value !== "object") {
    return [];
  }

  return Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
}

function VariationCard(props: {
  variation: VariationRecord;
  index: number;
  variationSlug: string;
  variablesExpanded: boolean;
  overridesExpanded: boolean;
  onToggleVariables: () => void;
  onToggleOverrides: () => void;
  /** Whether the feature declares variables, so a variation without values uses defaults. */
  featureHasVariables?: boolean;
  /** Entities whose conditions check for this variation. */
  checkedBy?: React.ReactNode;
  setKey?: string;
}) {
  const variation = props.variation;
  const colorClass = WEIGHT_COLORS[props.index % WEIGHT_COLORS.length];
  const variables = sortedRecordEntries(variation.variables as Record<string, unknown> | undefined);
  const variableOverrides = sortedRecordEntries(
    variation.variableOverrides as Record<string, unknown> | undefined,
  );
  const description =
    typeof variation.description === "string" && variation.description.trim().length > 0
      ? variation.description.trim()
      : undefined;

  return (
    <section className="card overflow-hidden">
      <header className="flex min-w-0 items-center justify-between gap-6 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-sm ${colorClass}`} />
          <VariationValue value={variation.value} />
        </div>
        {typeof variation.weight === "number" && (
          <VariationRollout value={variation.weight} colorClass={colorClass} />
        )}
      </header>

      <div className="divide-y divide-border border-t border-border empty:hidden">
        {description && <p className="px-4 py-3 text-[13px] leading-5 text-muted">{description}</p>}

        {variables.length === 0 && variableOverrides.length === 0 && props.featureHasVariables && (
          <p className="px-4 py-3 text-[13px] leading-5 text-faint">
            Uses every variable's default value.
          </p>
        )}

        {variables.length > 0 && (
          <CollapsibleSection
            title="Variables"
            count={variables.length}
            expanded={props.variablesExpanded}
            onToggle={props.onToggleVariables}
          >
            <div className="space-y-1">
              {variables.map(([name, value]) => (
                <VariableAssignment
                  key={name}
                  id={getVariationVariableId(props.variationSlug, name)}
                  name={name}
                  value={value}
                />
              ))}
            </div>
          </CollapsibleSection>
        )}

        {variableOverrides.length > 0 && (
          <CollapsibleSection
            title="Variable overrides"
            count={variableOverrides.length}
            expanded={props.overridesExpanded}
            onToggle={props.onToggleOverrides}
          >
            <div className="space-y-4">
              {variableOverrides.map(([name, overrides]) => (
                <VariableOverrideGroup
                  key={name}
                  id={getVariationOverrideId(props.variationSlug, name)}
                  name={name}
                  overrides={
                    Array.isArray(overrides) ? (overrides as VariableOverrideRecord[]) : []
                  }
                  setKey={props.setKey}
                />
              ))}
            </div>
          </CollapsibleSection>
        )}

        {props.checkedBy && (
          <div className="flex flex-wrap items-center gap-1 px-4 py-3">
            <span
              className="caption mr-1.5"
              title="Their conditions check for this variation, so renaming or removing it changes them."
            >
              Checked by
            </span>
            {props.checkedBy}
          </div>
        )}
      </div>
    </section>
  );
}

export function FeatureVariationsList(props: {
  variations: VariationRecord[];
  featureHasVariables?: boolean;
  /** Who checks each variation, by its value. */
  checkedBy?: Map<string, React.ReactNode>;
  setKey?: string;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const listParam = (name: string) => parseListParam(searchParams.get(name));

  useExpandSectionsFromHash({
    variations: props.variations,
    searchParams,
  });
  useScrollToHash([props.variations.length, searchParams.toString(), location.hash]);

  if (props.variations.length === 0) {
    return null;
  }

  // Open when the URL asks for it, or when the list is short and the reader has not closed it.
  function isOpen(
    param: typeof VARIABLES_PARAM | typeof OVERRIDES_PARAM,
    slug: string,
    count: number,
  ) {
    return (
      listParam(param).has(slug) ||
      (count <= OPEN_BY_DEFAULT_LIMIT && !listParam(CLOSED_PARAMS[param]).has(slug))
    );
  }

  function toggleSection(
    param: typeof VARIABLES_PARAM | typeof OVERRIDES_PARAM,
    slug: string,
    count: number,
  ) {
    const open = listParam(param);
    const closed = listParam(CLOSED_PARAMS[param]);
    if (isOpen(param, slug, count)) {
      open.delete(slug);
      if (count <= OPEN_BY_DEFAULT_LIMIT) closed.add(slug);
    } else {
      open.add(slug);
      closed.delete(slug);
    }
    setSearchParams(
      setSearchParam(
        setSearchParam(searchParams, param, formatListParam(open)),
        CLOSED_PARAMS[param],
        formatListParam(closed),
      ),
    );
  }

  return (
    <div className="space-y-4">
      {props.variations.map((variation, index) => {
        const variationSlug = getVariationSlug(variation);
        const variableCount = Object.keys((variation.variables as object) || {}).length;
        const overrideCount = Object.keys((variation.variableOverrides as object) || {}).length;

        return (
          <VariationCard
            key={String(variation.value ?? index)}
            variation={variation}
            index={index}
            variationSlug={variationSlug}
            variablesExpanded={isOpen(VARIABLES_PARAM, variationSlug, variableCount)}
            overridesExpanded={isOpen(OVERRIDES_PARAM, variationSlug, overrideCount)}
            onToggleVariables={() => toggleSection(VARIABLES_PARAM, variationSlug, variableCount)}
            onToggleOverrides={() => toggleSection(OVERRIDES_PARAM, variationSlug, overrideCount)}
            featureHasVariables={props.featureHasVariables}
            checkedBy={props.checkedBy?.get(String(variation.value))}
            setKey={props.setKey}
          />
        );
      })}
    </div>
  );
}

/** The variable a key sets. Mutation keys such as "methods:appendUnique" belong to their root. */
export function rootVariableKey(key: string) {
  return key.split(/[.:[]/)[0];
}

function hasOwn(value: unknown, key: string) {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

// Text that would read as a number, a boolean or nothing at all without its quotes
const AMBIGUOUS_TEXT = /^(|true|false|null|-?\d+(\.\d+)?)$/;

/**
 * A value short enough for a table cell. Text is bare, as in the variation below, unless it
 * would read as another type. The full value is in the title.
 */
function CompactValue(props: { value: unknown }) {
  const value = props.value;
  const text = Array.isArray(value)
    ? `[${value.length} item${value.length === 1 ? "" : "s"}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value).length} key${Object.keys(value).length === 1 ? "" : "s"}}`
      : typeof value === "string" && !AMBIGUOUS_TEXT.test(value)
        ? value
        : JSON.stringify(value);
  const shortened = text.length > 32 ? `${text.slice(0, 31)}…` : text;
  return (
    <code className="font-mono text-xs [overflow-wrap:anywhere]" title={JSON.stringify(value)}>
      {shortened}
    </code>
  );
}

/**
 * Every variable against every variation, so "what does treatment get?" is one glance. A value
 * links to its place in the variation below, and defaults are muted.
 */
export function VariableValuesTable(props: {
  variations: VariationRecord[];
  variablesSchema: Record<string, unknown>;
}) {
  const location = useLocation();
  const names = Object.keys(props.variablesSchema).sort((left, right) => left.localeCompare(right));
  if (names.length === 0 || props.variations.length === 0) return null;
  const anchor = (id: string) => ({
    pathname: location.pathname,
    search: location.search,
    hash: id,
  });

  return (
    <section className="space-y-2">
      <h2 className="section-title">Variable values by variation</h2>
      <div className="card overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="caption border-b border-border text-left">
            <tr>
              <th className="px-3 py-2 first:pl-4 last:pr-4">Variable</th>
              <th className="px-3 py-2 first:pl-4 last:pr-4">Default</th>
              {props.variations.map((variation, index) => (
                <th key={index} className="px-3 py-2 font-mono text-text last:pr-4">
                  {String(variation.value)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {names.map((name) => {
              const schema = props.variablesSchema[name] as Record<string, unknown> | undefined;
              return (
                <tr key={name}>
                  <td className="px-3 py-2 first:pl-4 last:pr-4 align-top font-mono text-xs leading-5 text-text">
                    {name}
                  </td>
                  <td className="px-3 py-2 first:pl-4 last:pr-4 align-top text-muted">
                    {schema && hasOwn(schema, "defaultValue") ? (
                      <CompactValue value={schema.defaultValue} />
                    ) : (
                      <span className="text-faint">none</span>
                    )}
                  </td>
                  {props.variations.map((variation, index) => {
                    const slug = getVariationSlug(variation);
                    const own = variation.variables as Record<string, unknown> | undefined;
                    const mutation = Object.keys(own || {}).find(
                      (key) => key !== name && rootVariableKey(key) === name,
                    );
                    const overrides = (variation.variableOverrides as Record<string, unknown[]>)?.[
                      name
                    ];
                    return (
                      <td key={index} className="px-3 py-2 first:pl-4 last:pr-4 align-top">
                        {hasOwn(own, name) ? (
                          <Link
                            to={anchor(getVariationVariableId(slug, name))}
                            className="text-text underline-offset-2 hover:text-primary hover:underline"
                          >
                            <CompactValue value={own![name]} />
                          </Link>
                        ) : mutation ? (
                          <Link
                            to={anchor(getVariationVariableId(slug, mutation))}
                            className="text-xs text-text underline-offset-2 hover:text-primary hover:underline"
                          >
                            mutated
                          </Link>
                        ) : (
                          <span className="text-xs text-faint">default</span>
                        )}
                        {Array.isArray(overrides) && overrides.length > 0 && (
                          <Link
                            to={anchor(getVariationOverrideId(slug, name))}
                            className="mt-0.5 block text-xs text-muted hover:text-text hover:underline"
                          >
                            +{overrides.length} override{overrides.length === 1 ? "" : "s"}
                          </Link>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// The hues of the logo and the website, clear of the green, amber and red that mean status
const WEIGHT_COLORS = [
  "bg-sky-500",
  "bg-violet-400",
  "bg-teal-400",
  "bg-pink-400",
  "bg-indigo-400",
  "bg-slate-400",
];

/** A variation's colour, from its place among the variations shown together */
export function variationColor(index: number) {
  return WEIGHT_COLORS[Math.max(0, index) % WEIGHT_COLORS.length];
}

/** Stacked allocation bar for variation weights. */
export function AllocationBar(props: {
  items: Array<{ label: React.ReactNode; weight: number; muted?: boolean }>;
}) {
  const total = props.items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);

  return (
    <div className="space-y-2">
      <div aria-hidden="true" className="flex h-2 w-full gap-0.5 overflow-hidden rounded-sm">
        {props.items.map((item, index) =>
          item.weight > 0 ? (
            <div
              key={index}
              className={item.muted ? "bg-slate-300" : variationColor(index)}
              style={{ width: `${total > 0 ? (item.weight / total) * 100 : 0}%` }}
            />
          ) : null,
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {props.items.map((item, index) => (
          <li key={index} className="inline-flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-sm ${
                item.muted ? "bg-slate-300" : variationColor(index)
              }`}
            />
            <span className="text-text">{item.label}</span>
            <span className="tabular-nums text-muted">{item.weight}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function OutcomeLabel(props: { children: React.ReactNode }) {
  return <div className="caption mb-1">{props.children}</div>;
}

/** What a matching rule or force entry does: enabled state, variation and variation weights */
export function RuleOutcome(props: {
  row: Record<string, unknown>;
  className?: string;
  /**
   * Rules only. A matching rule enables the feature unless it says otherwise, and takes its
   * variation from the rule, then the rule's weights, then these feature variations.
   */
  ruleDefaults?: { variations?: Array<{ value?: unknown; weight?: unknown }> };
}) {
  const { row } = props;
  const weights = sortedRecordEntries(row.variationWeights as Record<string, unknown> | undefined);
  const hasVariation = row.variation !== undefined;
  const hasEnabled = typeof row.enabled === "boolean";
  const isRule = Boolean(props.ruleDefaults);
  const disabled = row.enabled === false;
  // A rule that names no variation falls back to the feature's own weights.
  const featureWeights =
    isRule && !disabled && !hasVariation && !weights.length
      ? (props.ruleDefaults?.variations || []).map(
          (variation) => [String(variation.value), variation.weight] as [string, unknown],
        )
      : [];

  if (!isRule && !hasEnabled && !hasVariation && !weights.length) {
    return null;
  }

  return (
    <div className={`space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption @2xl:sr-only">Outcome</h3>
      <div className="space-y-4">
        {(hasEnabled || hasVariation || isRule) && (
          <dl className="grid grid-cols-[3.75rem_minmax(0,1fr)] gap-x-3 text-[13px] leading-6">
            {(hasEnabled || isRule) && (
              <>
                <dt className="text-faint">Enabled</dt>
                <dd className="font-mono text-text">
                  <span className={disabled ? "text-muted" : "text-success"}>
                    {disabled ? "false" : "true"}
                  </span>
                  {!hasEnabled && (
                    <span className="ml-2 whitespace-nowrap font-sans text-xs text-faint">
                      by default
                    </span>
                  )}
                </dd>
              </>
            )}
            {hasVariation && (
              <>
                <dt className="text-faint">Variation</dt>
                <dd className="font-mono text-text [overflow-wrap:anywhere]">
                  {String(row.variation)}
                </dd>
              </>
            )}
          </dl>
        )}
        {featureWeights.length > 0 && (
          <div>
            <OutcomeLabel>Variation weights, from the feature</OutcomeLabel>
            <AllocationBar
              items={featureWeights.map(([variation, weight]) => ({
                label: <span className="font-mono text-xs">{variation}</span>,
                weight: Number(weight) || 0,
              }))}
            />
          </div>
        )}
        {weights.length > 0 && (
          <div>
            <OutcomeLabel>Variation weights</OutcomeLabel>
            <AllocationBar
              items={weights.map(([variation, weight]) => ({
                label: <span className="font-mono text-xs">{variation}</span>,
                weight: Number(weight) || 0,
              }))}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** The variables a matching rule or force entry sets, and those it overrides under conditions */
export function RuleValues(props: {
  row: Record<string, unknown>;
  idPrefix: string;
  setKey?: string;
  className?: string;
}) {
  const { row } = props;
  const variables = sortedRecordEntries(row.variables as Record<string, unknown> | undefined);
  const variableOverrides = sortedRecordEntries(
    row.variableOverrides as Record<string, unknown> | undefined,
  );

  if (!variables.length && !variableOverrides.length) return null;

  return (
    <div className={`space-y-4 ${props.className || ""}`}>
      {variables.length > 0 && (
        <div>
          <OutcomeLabel>Variables</OutcomeLabel>
          <div className="space-y-1">
            {variables.map(([name, value]) => (
              <VariableAssignment
                key={name}
                id={`${props.idPrefix}-variables-${slugifyFragment(name)}`}
                name={name}
                value={value}
              />
            ))}
          </div>
        </div>
      )}
      {variableOverrides.length > 0 && (
        <div>
          <OutcomeLabel>Variable overrides</OutcomeLabel>
          <div className="space-y-4">
            {variableOverrides.map(([name, overrides]) => (
              <VariableOverrideGroup
                key={name}
                id={`${props.idPrefix}-overrides-${slugifyFragment(name)}`}
                name={name}
                overrides={Array.isArray(overrides) ? (overrides as VariableOverrideRecord[]) : []}
                setKey={props.setKey}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
