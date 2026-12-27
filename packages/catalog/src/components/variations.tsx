import * as React from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { CompactValue } from "./compactValue";
import { fitsCell } from "./valuePieces";
import { Badge, EntityKey, TypeLabel } from "./ui";
import { ConditionTree } from "./trees";
import { isBrief, ValueView } from "./value";
import { slugifyFragment, VariablePermalink } from "./variables";
import { Missing, MutationView, useMissingKey } from "./mutations";
import { Icon } from "./icons";
import { Editable, useEditorial, type Path } from "../editable";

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
        <span className="text-ui font-medium text-text">{props.title}</span>
        <span className="text-ui tabular-nums text-faint">{props.count}</span>
      </button>
      {props.expanded ? <div className="mt-2 pl-[1.375rem]">{props.children}</div> : null}
    </div>
  );
}

function VariationValue(props: { value: unknown }) {
  if (typeof props.value === "string") {
    return (
      <span className="font-mono text-ui font-medium text-text [overflow-wrap:anywhere]">
        {props.value}
      </span>
    );
  }

  return <ValueView value={props.value} />;
}

export function VariableAssignment(props: {
  id: string;
  name: string;
  value: unknown;
  /** Where the variables are that it is one of */
  at: Path;
}) {
  const missing = useMissingKey()(props.name);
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
        <div className="min-w-0 text-xs leading-5">
          <Editable kind="value" at={[...props.at, props.name]} label={props.name}>
            <ValueView value={props.value} />
          </Editable>
          {missing && <Missing>{missing}</Missing>}
        </div>
      </div>
    </div>
  );
}

function VariableOverrideEntry(props: {
  override: VariableOverrideRecord;
  at: Path;
  setKey?: string;
}) {
  const hasConditions = props.override.conditions !== undefined;
  const usesMutation = props.override.mutate !== undefined;

  return (
    <Editable kind="row" at={props.at} what="variableOverride">
      <div className="space-y-2 border-l border-edge pl-4">
        {props.override.key && (
          <div className="leading-5">
            <div className="flex min-w-0 items-baseline gap-2">
              <TypeLabel>override</TypeLabel>
              <span className="font-mono text-ui font-medium text-text [overflow-wrap:anywhere]">
                <Editable kind="name" at={props.at} what="variableOverride">
                  <EntityKey value={props.override.key} />
                </Editable>
              </span>
            </div>
            {props.override.description && (
              <p className="text-ui text-muted">
                <Editable kind="text" at={[...props.at, "description"]} label="description">
                  {props.override.description}
                </Editable>
              </p>
            )}
          </div>
        )}
        <div className="space-y-3">
          {hasConditions && (
            <div>
              <div className="caption mb-1">Conditions</div>
              <Editable kind="conditions" at={[...props.at, "conditions"]} everyone>
                <ConditionTree
                  conditions={props.override.conditions as any}
                  setKey={props.setKey}
                />
              </Editable>
            </div>
          )}
          <div>
            <div className="caption mb-1">{usesMutation ? "Mutation" : "Value"}</div>
            {usesMutation ? (
              <Editable kind="mutation" at={[...props.at, "mutate"]}>
                <MutationView
                  value={props.override.mutate}
                  variable={String(props.at[props.at.length - 2])}
                />
              </Editable>
            ) : (
              <Editable kind="value" at={[...props.at, "value"]} label="value">
                <ValueView value={props.override.value} />
              </Editable>
            )}
          </div>
        </div>
      </div>
    </Editable>
  );
}

export function VariableOverrideGroup(props: {
  id: string;
  name: string;
  overrides: VariableOverrideRecord[];
  /** Where its list of overrides is */
  at: Path;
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
            at={[...props.at, index]}
            setKey={props.setKey}
          />
        ))}
        <Editable kind="add" at={props.at} what="variableOverride" />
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
  setKey?: string;
}) {
  const variation = props.variation;
  const at = ["variations", props.index];
  const colorClass = WEIGHT_COLORS[props.index % WEIGHT_COLORS.length];
  const variables = sortedRecordEntries(variation.variables as Record<string, unknown> | undefined);
  const variableOverrides = sortedRecordEntries(
    variation.variableOverrides as Record<string, unknown> | undefined,
  );
  return (
    <section className="card overflow-hidden">
      <header className="flex min-w-0 items-center gap-2.5 px-4 py-3">
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-sm ${colorClass}`} />
        <VariationValue value={variation.value} />
      </header>

      <div className="divide-y divide-border border-t border-border empty:hidden">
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
                  at={[...at, "variables"]}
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
                  at={[...at, "variableOverrides", name]}
                  setKey={props.setKey}
                />
              ))}
            </div>
          </CollapsibleSection>
        )}
      </div>
    </section>
  );
}

/**
 * Whether a variation sets something its column of the table cannot say: a value too large for a
 * cell, a change to a value or overrides.
 */
function saysMoreThanTable(variation: VariationRecord) {
  return (
    Object.keys((variation.variableOverrides as object) || {}).length > 0 ||
    Object.entries((variation.variables as object) || {}).some(
      ([key, value]) => rootVariableKey(key) !== key || !fitsCell(value),
    )
  );
}

export function FeatureVariationsList(props: { variations: VariationRecord[]; setKey?: string }) {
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

  const detailed = props.variations.filter(saysMoreThanTable);
  if (detailed.length === 0) return null;

  return (
    <section className="space-y-3">
      <h2 className="section-title">In full</h2>
      {props.variations.map((variation, index) => {
        if (!detailed.includes(variation)) return null;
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
            setKey={props.setKey}
          />
        );
      })}
    </section>
  );
}

/** The variable a key sets. Mutation keys such as "methods:appendUnique" belong to their root. */
export function rootVariableKey(key: string) {
  return key.split(/[.:[]/)[0];
}

function hasOwn(value: unknown, key: string) {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

function getDescription(variation: VariationRecord) {
  return typeof variation.description === "string" ? variation.description.trim() : "";
}

/**
 * A feature's variations, a line for each below how they split people: what it is called, its share
 * and what it is. What they set is compared in a table of its own.
 */
export function VariationRows(props: {
  variations: VariationRecord[];
  /** The variation it still has while the feature is disabled */
  whenDisabled?: unknown;
}) {
  const weights = props.variations.map(({ weight }) => Number(weight) || 0);
  return (
    <div className="card @container">
      <div className="p-4">
        <Editable kind="weights" at={["variations"]} bare>
          <ShareBar items={weights.map((weight) => ({ weight }))} />
        </Editable>
      </div>
      <div className="divide-y divide-border border-t border-border">
        {props.variations.map((variation, index) => {
          const at = ["variations", index];
          return (
            <Editable key={index} kind="row" at={at} what="variation">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-2.5 text-ui leading-5 @xl:grid-cols-[14rem_3.5rem_minmax(0,1fr)]">
                <div className="flex min-w-0 gap-2.5">
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-sm ${variationColor(index)}`}
                  />
                  <span className="min-w-0 font-mono text-text [overflow-wrap:anywhere]">
                    <Editable kind="name" at={at} what="variation">
                      {String(variation.value)}
                    </Editable>
                  </span>
                </div>
                <div className="text-right tabular-nums text-text">
                  <Editable kind="weight" at={at}>
                    {weights[index]}%
                  </Editable>
                </div>
                <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 pl-4.5 text-muted @xl:col-span-1 @xl:pl-0">
                  {props.whenDisabled !== undefined && props.whenDisabled === variation.value && (
                    <span data-tip="Given while the feature is disabled">
                      <Badge>when disabled</Badge>
                    </span>
                  )}
                  <Editable
                    kind="text"
                    at={[...at, "description"]}
                    label="description"
                    offer="with-row"
                  >
                    {getDescription(variation)}
                  </Editable>
                </div>
              </div>
            </Editable>
          );
        })}
      </div>
    </div>
  );
}

/** In view as the variations scroll by, over the marks that their changes have */
const NAME_COLUMN = "first-column !z-[3]";

/**
 * Every variable against every variation, so "what does treatment get?" is one glance. A value
 * links to its place in the variation below, and defaults are muted.
 */
export function VariableValuesTable(props: {
  variations: VariationRecord[];
  variablesSchema: Record<string, unknown>;
  /** Who checks each variation, by its value. */
  checkedBy?: Map<string, React.ReactNode>;
}) {
  const location = useLocation();
  const isEditorial = useEditorial();
  const names = Object.keys(props.variablesSchema).sort((left, right) => left.localeCompare(right));
  // A variable no variation touches has nothing to compare, so it is a name below the table
  const isSet = (name: string) =>
    props.variations.some((variation) =>
      [variation.variables, variation.variableOverrides].some((values) =>
        Object.keys((values as object) || {}).some((key) => rootVariableKey(key) === name),
      ),
    );
  const compared = names.filter((name) => isEditorial || isSet(name));
  const untouched = names.filter((name) => !compared.includes(name));
  const checked = props.variations.some((variation) =>
    props.checkedBy?.has(String(variation.value)),
  );
  const hasTable = compared.length > 0 || checked;
  if (!hasTable && untouched.length === 0) return null;
  const anchor = (id: string) => ({
    pathname: location.pathname,
    search: location.search,
    hash: id,
  });

  return (
    <section>
      <h2 className="section-title mb-3">{names.length > 0 ? "What each sets" : "About each"}</h2>
      {hasTable && (
        <div data-pinned={isBrief(compared) || undefined} className="card overflow-x-auto">
          <table className="w-full text-ui">
            <thead className="caption border-b border-border text-left">
              <tr>
                <th className={`px-3 py-2 font-normal first:pl-4 ${NAME_COLUMN}`}>
                  {compared.length > 0 ? "Variable" : <span className="sr-only">About</span>}
                </th>
                {/* Wide enough for a colour or a word, past which the table scrolls */}
                {compared.length > 0 && <th className="min-w-32 px-3 py-2 font-normal">Default</th>}
                {props.variations.map((variation, index) => (
                  <th key={index} className="min-w-32 px-3 py-2 font-normal text-text last:pr-4">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-sm ${variationColor(index)}`}
                      />
                      <span className="font-mono">
                        <Editable kind="name" at={["variations", index]} what="variation" again>
                          {String(variation.value)}
                        </Editable>
                      </span>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {compared.map((name) => {
                const schema = props.variablesSchema[name] as Record<string, unknown> | undefined;
                return (
                  <tr key={name}>
                    <td
                      className={`px-3 py-2 first:pl-4 last:pr-4 align-top font-mono text-xs leading-5 text-text ${NAME_COLUMN}`}
                    >
                      {name}
                    </td>
                    <td className="px-3 py-2 first:pl-4 last:pr-4 align-top text-muted">
                      <Editable
                        kind="value"
                        at={["variablesSchema", name, "defaultValue"]}
                        label={`default of ${name}`}
                        cell
                      >
                        {schema && hasOwn(schema, "defaultValue") ? (
                          <CompactValue value={schema.defaultValue} />
                        ) : (
                          <span className="text-faint">none</span>
                        )}
                      </Editable>
                    </td>
                    {props.variations.map((variation, index) => {
                      const slug = getVariationSlug(variation);
                      // With no card below, a link to this value lands on its cell
                      const inCard = saysMoreThanTable(variation);
                      const own = variation.variables as Record<string, unknown> | undefined;
                      const mutation = Object.keys(own || {}).find(
                        (key) => key !== name && rootVariableKey(key) === name,
                      );
                      const overrides = (
                        variation.variableOverrides as Record<string, unknown[]>
                      )?.[name];
                      return (
                        <td
                          key={index}
                          id={inCard ? undefined : getVariationVariableId(slug, name)}
                          className="scroll-mt-20 px-3 py-2 align-top last:pr-4 target:bg-accent-surface"
                        >
                          <Editable
                            kind="value"
                            at={["variations", index, "variables", mutation ?? name]}
                            label={`${name} of ${String(variation.value)}`}
                            cell
                          >
                            {hasOwn(own, name) && !inCard ? (
                              <CompactValue value={own![name]} />
                            ) : hasOwn(own, name) ? (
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
                              <span className="text-xs leading-5 text-faint">default</span>
                            )}
                          </Editable>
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
              {checked && (
                <tr>
                  <td
                    className={`py-2.5 pl-4 pr-3 align-top leading-6 text-muted ${NAME_COLUMN}`}
                    data-tip="Their conditions check for this variation, so renaming or removing it changes them."
                  >
                    Checked by
                  </td>
                  {compared.length > 0 && <td />}
                  {props.variations.map((variation, index) => (
                    <td key={index} className="px-3 py-2.5 align-top last:pr-4">
                      <div className="flex flex-wrap gap-1">
                        {props.checkedBy?.get(String(variation.value))}
                      </div>
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {untouched.length > 0 && (
        <p className={`text-ui leading-6 text-muted ${hasTable ? "mt-3" : ""}`}>
          {compared.length > 0
            ? "Every variation leaves these at their default:"
            : "No variation sets a variable, so these keep their default unless a rule says otherwise:"}{" "}
          {untouched.map((name, index) => (
            <React.Fragment key={name}>
              {index > 0 && ", "}
              <Link
                to={{ pathname: "../variables", hash: slugifyFragment(name) }}
                className="font-mono text-xs text-text hover:text-primary hover:underline"
              >
                {name}
              </Link>
            </React.Fragment>
          ))}
        </p>
      )}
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

/** The shares alone. They are people, so in ticks as every rollout is, though of any number. */
export function ShareBar(props: {
  items: Array<{ weight: number; muted?: boolean }>;
  /** On top of the bar */
  children?: React.ReactNode;
}) {
  const total = props.items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  return (
    <div className="relative">
      <div aria-hidden="true" className="ticks !w-full flex h-3 [--tick-gap:2px] [--tick:3px]">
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
      {props.children}
    </div>
  );
}

/** The shares with what each is on a line below them */
export function AllocationBar(props: {
  items: Array<{
    label: React.ReactNode;
    weight: number;
    /** The weight in words, unless as a percentage */
    shown?: React.ReactNode;
    muted?: boolean;
  }>;
  /** On top of the bar */
  children?: React.ReactNode;
  /** What holds an item below the bar, where there is more to one than reading it */
  Item?: React.ComponentType<{ index: number; className: string; children: React.ReactNode }>;
}) {
  const { Item } = props;

  return (
    <div className="space-y-2.5">
      <ShareBar items={props.items}>{props.children}</ShareBar>
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-ui">
        {props.items.map((item, index) => {
          const className = "inline-flex items-center gap-2";
          const content = (
            <>
              <span
                className={`h-2 w-2 shrink-0 rounded-sm ${
                  item.muted ? "bg-slate-300" : variationColor(index)
                }`}
              />
              <span className="text-text">{item.label}</span>
              <span className="tabular-nums text-muted">{item.shown ?? `${item.weight}%`}</span>
            </>
          );
          return Item ? (
            <Item key={index} index={index} className={className}>
              {content}
            </Item>
          ) : (
            <li key={index} className={className}>
              {content}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function OutcomeLabel(props: { children: React.ReactNode }) {
  return <div className="caption mb-1">{props.children}</div>;
}

/** What a force entry gives those it matches, besides variables */
export function ForceOutcome(props: {
  row: Record<string, unknown>;
  at: Path;
  className?: string;
}) {
  const { row } = props;
  const hasEnabled = typeof row.enabled === "boolean";
  const hasVariation = row.variation !== undefined;
  if (!hasEnabled && !hasVariation) return null;

  return (
    <div className={`space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption @2xl:sr-only">Outcome</h3>
      <dl className="grid grid-cols-[3.75rem_minmax(0,1fr)] gap-x-3 text-ui leading-6">
        {hasEnabled && (
          <>
            <dt className="text-faint">Enabled</dt>
            <dd className="font-mono">
              <Editable kind="enabled" at={props.at}>
                <span className={row.enabled ? "text-success" : "text-muted"}>
                  {String(row.enabled)}
                </span>
              </Editable>
            </dd>
          </>
        )}
        {hasVariation && (
          <>
            <dt className="text-faint">Variation</dt>
            <dd className="font-mono text-text [overflow-wrap:anywhere]">
              <Editable kind="variation" at={props.at}>
                {String(row.variation)}
              </Editable>
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

/**
 * Which variation those get that a rule gives the feature to: one for all of them, a split of its
 * own, or else the feature's. How many get it at all is up to its rollout, and nothing else.
 */
export function RuleVariation(props: {
  row: Record<string, unknown>;
  at: Path;
  /** Those of the feature */
  variations: Array<{ value?: unknown; weight?: unknown }>;
  className?: string;
}) {
  const { row, at } = props;
  const names = props.variations.map(({ value }) => String(value));
  const own = row.variationWeights as Record<string, unknown> | undefined;
  const place = names.indexOf(String(row.variation));
  const toItem = (name: string, weight: unknown) => ({
    label: <span className="font-mono text-xs">{name}</span>,
    weight: Number(weight) || 0,
  });

  return (
    <div className={`space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption @2xl:sr-only">Variation</h3>
      {row.variation !== undefined ? (
        <div className="flex text-ui leading-6">
          <Editable kind="variation" at={at}>
            <span className="flex min-w-0 gap-2">
              {place !== -1 && (
                <span
                  aria-hidden="true"
                  className={`mt-2 h-2 w-2 shrink-0 rounded-sm ${variationColor(place)}`}
                />
              )}
              <span className="min-w-0 text-left font-mono text-text [overflow-wrap:anywhere]">
                {String(row.variation)}
              </span>
            </span>
          </Editable>
        </div>
      ) : (
        // The bar is on one line with the rollout beside it
        <div className="space-y-1.5 @2xl:pt-1.5">
          {own ? (
            <Editable kind="weights" at={[...at, "variationWeights"]}>
              <AllocationBar
                items={orderVariations(Object.keys(own), names).map((name) =>
                  toItem(name, own[name]),
                )}
              />
            </Editable>
          ) : (
            <AllocationBar
              items={props.variations.map(({ weight }, index) => toItem(names[index], weight))}
            />
          )}
          <p className="text-xs text-faint">
            {own ? "Weights of its own" : "From the feature’s weights"}
          </p>
        </div>
      )}
    </div>
  );
}

/** Names in the order the feature has its variations, as their place is what gives them a colour */
export function orderVariations(names: string[], variations: string[]) {
  const placeOf = (name: string) =>
    variations.includes(name) ? variations.indexOf(name) : variations.length;
  return [...names].sort(
    (left, right) => placeOf(left) - placeOf(right) || left.localeCompare(right),
  );
}

/** The variables a matching rule or force entry sets, and those it overrides under conditions */
export function RuleValues(props: {
  row: Record<string, unknown>;
  at: Path;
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
                at={[...props.at, "variables"]}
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
                at={[...props.at, "variableOverrides", name]}
                setKey={props.setKey}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
