import * as React from "react";
import { useSearchParams } from "react-router-dom";

import { CompactValue } from "../../components/compactValue";
import { SelectMenu } from "../../components/menu";
import {
  ConditionTree,
  ConditionViewToggle,
  SharedConditionView,
  useConditionViews,
} from "../../components/trees";
import { OverviewSection } from "../../components/ui";
import { getDifferences, type Difference } from "../../definitionDiff";
import {
  ENVIRONMENT_FIELDS,
  getDefinitionIn,
  getDetailIn,
  getEnvironmentChoices,
} from "../../environmentSets";
import type { EntityDetail } from "../../types";

/** The environment a definition is shown as in, kept in the address so a link opens the same */
export const ENVIRONMENT_PARAM = "in";

/** The detail as the environment in the address has it, or as the last one that has it does */
export function useDetailIn(detail: EntityDetail | null) {
  const [searchParams] = useSearchParams();
  const asked = searchParams.get(ENVIRONMENT_PARAM) || undefined;
  return React.useMemo(
    () =>
      detail && asked && getEnvironmentChoices(detail).includes(asked)
        ? getDetailIn(detail, asked)
        : detail,
    [detail, asked],
  );
}

/** Which environment's definition the page shows, where they are not all the same */
export function EnvironmentSwitch(props: { detail: EntityDetail }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const choices = getEnvironmentChoices(props.detail);
  const shown = props.detail.perEnvironment?.shown;
  if (choices.length < 2 || !shown) return null;

  return (
    <SelectMenu
      label="Show the definition in"
      align="right"
      value={shown}
      options={choices.map((environment) => ({ value: environment, label: environment }))}
      onChange={(environment) => {
        const next = new URLSearchParams(searchParams);
        if (environment === choices[choices.length - 1]) next.delete(ENVIRONMENT_PARAM);
        else next.set(ENVIRONMENT_PARAM, environment);
        setSearchParams(next, { replace: true, preventScrollReset: true });
      }}
      className="border border-border bg-elevated px-3 text-text hover:border-edge hover:bg-raised aria-expanded:border-edge"
    >
      <span className="text-faint">As in</span>
      <span className="font-medium">{shown}</span>
    </SelectMenu>
  );
}

/** Differences shown before the rest wait behind a button */
const DIFFERENCE_LIMIT = 8;

/**
 * What a definition says differently from one environment to the next, line by line: what a
 * promotion would change. Rules and overrides are left out, as the page lists every environment's.
 */
export function DifferencesSection(props: { detail: EntityDetail; setKey?: string }) {
  const { detail } = props;
  const [all, setAll] = React.useState(false);
  const differences = React.useMemo(() => {
    if (!detail.perEnvironment) return [];
    const fields = ENVIRONMENT_FIELDS[detail.type] || [];
    return getDifferences(
      getEnvironmentChoices(detail).map((environment) => [
        environment,
        Object.fromEntries(
          Object.entries(getDefinitionIn(detail, environment) || {}).filter(
            ([key]) => !fields.includes(key) && key !== "key",
          ),
        ),
      ]),
    );
  }, [detail]);
  if (differences.length === 0) return null;
  const shown = all ? differences : differences.slice(0, DIFFERENCE_LIMIT);

  return (
    <OverviewSection
      title="Differs between environments"
      action={
        differences.length > DIFFERENCE_LIMIT && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="cursor-pointer rounded text-[13px] text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
          >
            {all ? "Show fewer" : `All ${differences.length}`}
          </button>
        )
      }
    >
      <div className="card @container divide-y divide-border">
        {shown.map((difference) => (
          <DifferenceRow
            key={difference.path.join("\u0000")}
            difference={difference}
            setKey={props.setKey}
          />
        ))}
      </div>
    </OverviewSection>
  );
}

function DifferenceRow(props: { difference: Difference; setKey?: string }) {
  const { path, values } = props.difference;
  const isConditions = path[path.length - 1] === "conditions";
  const views = useConditionViews();

  return (
    <section
      aria-label={path.join(", ")}
      className="grid gap-x-8 gap-y-2 px-4 py-3 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h3 translate="no" className="min-w-0 font-mono text-[13px] leading-6 text-text">
          {path.map((part, index) => (
            <React.Fragment key={index}>
              {index > 0 && <span className="text-faint"> › </span>}
              <span className={index < path.length - 1 ? "text-muted" : "font-medium"}>{part}</span>
            </React.Fragment>
          ))}
        </h3>
        {/* One switch for both sides, which only compare when they read the same way */}
        {isConditions && views && <ConditionViewToggle />}
      </div>
      <dl className="min-w-0 space-y-1.5">
        {values.map(({ environments, value }) => (
          <div
            key={environments[0]}
            className="grid gap-x-4 text-[13px] leading-6 @md:grid-cols-[minmax(6rem,1fr)_minmax(0,2.4fr)]"
          >
            <dt translate="no" className="min-w-0 text-muted">
              {environments.join(", ")}
            </dt>
            <dd className="min-w-0 text-text [overflow-wrap:anywhere]">
              {value === undefined ? (
                <span className="text-faint">Nothing</span>
              ) : isConditions ? (
                <SharedConditionView.Provider value={true}>
                  <ConditionTree conditions={value as any} setKey={props.setKey} />
                </SharedConditionView.Provider>
              ) : (
                <CompactValue value={value} />
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
