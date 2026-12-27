import * as React from "react";
import { useSearchParams } from "react-router-dom";

import { CompactValue } from "../../components/compactValue";
import { Icon } from "../../components/icons";
import { SelectMenu } from "../../components/menu";
import {
  ConditionTree,
  ConditionViewToggle,
  SharedConditionView,
  useConditionViews,
} from "../../components/trees";
import { OverviewSection } from "../../components/ui";
import { getDifferences } from "../../definitionDiff";
import {
  ENVIRONMENT_FIELDS,
  getDefinitionIn,
  getDetailIn,
  getEnvironmentChoices,
} from "../../environmentSets";
import type { EntityDetail, EntityPromotion } from "../../types";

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

const toId = (path: string[]) => path.join("\u0000");

/** Differences shown before the rest wait behind a button */
const DIFFERENCE_LIMIT = 8;

/** A section's button for the rows past its limit, when it has more */
function ShowAll(props: { count: number; all: boolean; onChange: (all: boolean) => void }) {
  if (props.count <= DIFFERENCE_LIMIT) return null;
  return (
    <button
      type="button"
      aria-expanded={props.all}
      onClick={() => props.onChange(!props.all)}
      className="shrink-0 cursor-pointer rounded text-ui text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
    >
      {props.all ? "Show fewer" : `All ${props.count}`}
    </button>
  );
}

/**
 * What an environment changed for itself, which the next promotion to it would undo: each place
 * with what is there and what it would become, and how to keep it.
 */
export function UndoneSection(props: { detail: EntityDetail; setKey?: string }) {
  return (
    <>
      {(props.detail.perEnvironment?.undone || []).map((promotion) => (
        <UndonePromotion
          key={`${promotion.from}\u0000${promotion.to}`}
          promotion={promotion}
          type={props.detail.type}
          setKey={props.setKey}
        />
      ))}
    </>
  );
}

function UndonePromotion(props: {
  promotion: EntityPromotion;
  type: EntityDetail["type"];
  setKey?: string;
}) {
  const { from, to, changes } = props.promotion;
  const [all, setAll] = React.useState(false);
  const isRemoved = changes.some(({ path }) => path.length === 0);
  const name = (environment: string) => (
    <span translate="no" className="font-mono text-text">
      {environment}
    </span>
  );

  return (
    <OverviewSection
      title={`Promoting ${from} to ${to} would undo`}
      action={<ShowAll count={changes.length} all={all} onChange={setAll} />}
    >
      <div className="card @container divide-y divide-border">
        {/* What to do about it comes first, as the rows only say what it is about */}
        <p className="flex gap-3 px-4 py-3 text-ui leading-5 text-muted">
          <Icon name="warning" className="mt-0.5 h-4 w-4 text-warning" />
          {isRemoved ? (
            <span>
              This {props.type} was removed from {name(to)}, and a promotion would bring it back.
              Remove it from {name(from)} too, unless {name(to)} is to have it again.
            </span>
          ) : (
            <span>
              Only {name(to)} has {changes.length === 1 ? "this change" : "these changes"}. Make{" "}
              {changes.length === 1 ? "it" : "them"} in {name(from)} too, or keep{" "}
              {changes.length === 1 ? "it" : "them"} in {name(to)} with{" "}
              <code className="whitespace-nowrap font-mono text-text">promotable: false</code>.
            </span>
          )}
        </p>
        {!isRemoved &&
          (all ? changes : changes.slice(0, DIFFERENCE_LIMIT)).map((change) => (
            <DifferenceRow
              key={`${toId(change.path)}${change.order ? " order" : ""}`}
              path={change.order ? [...change.path, "order"] : change.path}
              values={[
                { label: `In ${to}`, value: change.current },
                { label: "After promoting", value: change.next },
              ]}
              setKey={props.setKey}
            />
          ))}
      </div>
    </OverviewSection>
  );
}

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
    // What a promotion would undo is listed above with both of its values
    const listed = new Set(
      detail.perEnvironment.undone?.flatMap(({ changes }) => changes.map(({ path }) => toId(path))),
    );
    return getDifferences(
      getEnvironmentChoices(detail).map((environment) => [
        environment,
        Object.fromEntries(
          Object.entries(getDefinitionIn(detail, environment) || {}).filter(
            ([key]) => !fields.includes(key) && key !== "key",
          ),
        ),
      ]),
    ).filter(({ path, values }) => values.length > 2 || !listed.has(toId(path)));
  }, [detail]);
  if (differences.length === 0) return null;
  const shown = all ? differences : differences.slice(0, DIFFERENCE_LIMIT);

  return (
    <OverviewSection
      title="Differs between environments"
      action={<ShowAll count={differences.length} all={all} onChange={setAll} />}
    >
      <div className="card @container divide-y divide-border">
        {shown.map(({ path, values }) => (
          <DifferenceRow
            key={toId(path)}
            path={path}
            values={values.map(({ environments, value }) => ({
              label: environments.join(", "),
              value,
            }))}
            setKey={props.setKey}
          />
        ))}
      </div>
    </OverviewSection>
  );
}

/** One place in a definition, with each of the values it has */
function DifferenceRow(props: {
  path: string[];
  values: Array<{ label: string; value: unknown }>;
  setKey?: string;
}) {
  const { path, values } = props;
  const isConditions = path[path.length - 1] === "conditions";
  const views = useConditionViews();

  return (
    <section
      aria-label={path.join(", ")}
      className="grid gap-x-8 gap-y-2 px-4 py-3 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h3 translate="no" className="min-w-0 font-mono text-ui leading-6 text-text">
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
        {values.map(({ label, value }) => (
          <div
            key={label}
            className="grid gap-x-4 text-ui leading-6 @md:grid-cols-[minmax(6rem,1fr)_minmax(0,2.4fr)]"
          >
            <dt translate="no" className="min-w-0 text-muted">
              {label}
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
