import { Link } from "react-router-dom";

import { Editable } from "../../editable";
import { CompactValue, fitsCell } from "../../components/compactValue";
import { EntityKey, OverviewSection } from "../../components/ui";
import { VariableValueView } from "../../components/variables";
import { rootVariableKey } from "../../components/variations";
import {
  getInheritedFrom,
  type InheritEnvironments,
  withInherited,
} from "../../environmentInheritance";
import { compareEnvironments } from "../../environmentOrder";
import { getDefinitionIn } from "../../environmentSets";
import type { EntityDetail } from "../../types";
import { useInheritEnvironments } from "./environments";
import { useWho } from "./rollout";
import { getEnvironmentMap, isEveryoneSelector } from "./shared";

interface OverrideRow {
  key?: string;
  conditions?: unknown;
  value?: unknown;
  mutate?: unknown;
  overrides?: unknown[];
}

/** Overrides an environment shows before the rest are left to the Overrides tab */
const OVERRIDE_LIMIT = 6;

/** A variable's overrides for each environment as a change travels, or one list for all users */
function getValueLists(detail: EntityDetail, inherit?: InheritEnvironments) {
  const entity = detail.entity as Record<string, unknown>;
  const compare = compareEnvironments(detail.environments);
  const written = getEnvironmentMap(
    Array.isArray(entity.overrides)
      ? entity.overrides
      : withInherited(entity.overrides as Record<string, unknown> | undefined, inherit),
  );
  const isByEnvironment =
    entity.compose === undefined && written.some(([environment]) => environment);
  // An environment without overrides has an answer too: everyone gets the default
  const others = (isByEnvironment ? detail.environments || [] : []).filter(
    (environment) =>
      !written.some(([key]) => key === environment) && getDefinitionIn(detail, environment),
  );
  const lists = [...written, ...others.map((environment) => [environment, []] as const)]
    .map(([environment, value]) => ({
      environment,
      rows: (Array.isArray(value) ? value : []) as OverrideRow[],
      isWritten: !others.includes(environment),
    }))
    .sort((left, right) => compare(left.environment, right.environment));

  return lists.some(({ rows }) => rows.length > 0) ? lists : [];
}

/** An override for everyone leaves nobody for the default */
const reachesDefault = (rows: OverrideRow[]) =>
  !rows.some((row) => isEveryoneSelector(row.conditions));

/**
 * Who gets which value of a variable, an environment after another as a change travels: each
 * override in the order it is checked, and at last the default, for whoever none of them matches.
 */
export function ValuesOverview(props: { detail: EntityDetail }) {
  const entity = props.detail.entity as Record<string, unknown>;
  const inherit = useInheritEnvironments();
  const lists = getValueLists(props.detail, inherit);
  const who = useWho();

  if (lists.length === 0) return null;

  return (
    <OverviewSection
      title="Who gets what"
      action={
        <Link to="overrides" className="text-ui text-primary hover:underline">
          All overrides
        </Link>
      }
    >
      <div className="card @container">
        {/* One grid for every environment, so a column is as wide as its longest entry in any */}
        <div className="divide-y divide-border @2xl:grid @2xl:grid-cols-[6rem_minmax(6rem,max-content)_minmax(0,max-content)_minmax(40%,1fr)] @2xl:gap-x-6">
          {lists.map(({ environment, rows, isWritten }) => {
            const path = environment ? `overrides/${environment}` : "overrides";
            const inheritedFrom = getInheritedFrom(entity.overrides, environment, inherit);
            const definition = (getDefinitionIn(props.detail, environment) || entity) as {
              defaultValue?: unknown;
            };

            return (
              <section
                key={environment || "all"}
                aria-label={environment}
                className="grid gap-y-2 p-4 @2xl:col-span-full @2xl:grid-cols-subgrid"
              >
                {environment ? (
                  <div className="min-w-0 leading-6">
                    {isWritten ? (
                      <Link
                        to={path}
                        translate="no"
                        className="block truncate rounded font-mono text-ui font-medium text-text outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {environment}
                      </Link>
                    ) : (
                      <span
                        translate="no"
                        className="block truncate font-mono text-ui font-medium text-text"
                      >
                        {environment}
                      </span>
                    )}
                    {inheritedFrom && (
                      <span className="block text-xs leading-5 text-muted">
                        From {inheritedFrom}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-ui leading-6 text-muted">All users</span>
                )}
                <ol className="grid min-w-0 gap-y-3 @md:gap-y-1.5 @2xl:col-span-3 @2xl:grid-cols-subgrid">
                  {rows.slice(0, OVERRIDE_LIMIT).map((row, index) => (
                    <Row
                      key={row.key || index}
                      name={<EntityKey value={String(row.key || `#${index + 1}`)} />}
                      who={who(row, index)}
                    >
                      <OverrideValue row={row} />
                    </Row>
                  ))}
                  {rows.length > OVERRIDE_LIMIT && (
                    <li className="@2xl:col-span-full">
                      <Link to={path} className="text-ui leading-6 text-primary hover:underline">
                        {rows.length - OVERRIDE_LIMIT} more{" "}
                        {rows.length - OVERRIDE_LIMIT === 1 ? "override" : "overrides"}
                      </Link>
                    </li>
                  )}
                  {reachesDefault(rows) && entity.compose === undefined && (
                    <Row
                      name={<span className="font-sans text-faint">Default</span>}
                      who={rows.length === 0 ? "Everyone" : "Everyone else"}
                    >
                      <Editable kind="value" at={["defaultValue"]} label="default value" cell>
                        <CompactValue value={definition.defaultValue} />
                      </Editable>
                    </Row>
                  )}
                </ol>
              </section>
            );
          })}
        </div>
      </div>
    </OverviewSection>
  );
}

/** A variable's default in full, unless "Who gets what" above it has it whole already */
export function DefaultValue(props: { detail: EntityDetail }) {
  const inherit = useInheritEnvironments();
  const { defaultValue } = props.detail.entity as { defaultValue?: unknown };
  const isShown =
    defaultValue !== undefined &&
    fitsCell(defaultValue) &&
    getValueLists(props.detail, inherit).some(({ rows }) => reachesDefault(rows));

  return isShown ? null : (
    <OverviewSection title="Default value">
      <Editable kind="value" at={["defaultValue"]} label="default value">
        <VariableValueView value={defaultValue} />
      </Editable>
    </OverviewSection>
  );
}

/** The value is the answer, so it has the most room and wraps rather than being cut short */
function Row(props: { name: React.ReactNode; who?: string; children: React.ReactNode }) {
  return (
    <li className="grid items-baseline gap-x-4 text-ui leading-6 @md:grid-cols-[minmax(6rem,1fr)_minmax(0,1.15fr)_minmax(0,2.6fr)] @2xl:col-span-3 @2xl:grid-cols-subgrid @2xl:gap-x-6">
      <span className="min-w-0 font-mono text-text [overflow-wrap:anywhere]">{props.name}</span>
      <span data-tip={props.who} data-tip-cut="" className="min-w-0 truncate text-muted">
        {props.who}
      </span>
      <span className="min-w-0 text-text [overflow-wrap:anywhere]">{props.children}</span>
    </li>
  );
}

function OverrideValue(props: { row: OverrideRow }) {
  const { row } = props;
  const nested = row.overrides?.length || 0;
  const changed =
    row.mutate && typeof row.mutate === "object"
      ? [...new Set(Object.keys(row.mutate).map(rootVariableKey))]
      : [];

  return (
    <>
      {row.value !== undefined ? (
        <CompactValue value={row.value} />
      ) : row.mutate !== undefined ? (
        <>
          <span className="text-muted">changes</span>{" "}
          <span className="font-mono text-xs">{changed.join(", ") || "it"}</span>
        </>
      ) : null}
      {nested > 0 && (
        <span className="text-muted">
          {row.value !== undefined || row.mutate !== undefined ? ", then " : ""}
          {nested} nested {nested === 1 ? "override" : "overrides"}
        </span>
      )}
    </>
  );
}
