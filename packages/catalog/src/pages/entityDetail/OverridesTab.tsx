import * as React from "react";
import { Link, Navigate, useParams } from "react-router-dom";

import type { EntityDetail } from "../../types";
import {
  Badge,
  EmptyState,
  EntityKey,
  MarkdownContent,
  SENTENCE_LINK_CLASS,
} from "../../components/ui";
import { ConditionTree, RootConditionsBox, SharedConditionView } from "../../components/trees";
import { parseEntityConditions, type ConditionNode } from "../../components/conditionExpression";
import { Given } from "../../components/given";
import { ValueView, type Base } from "../../components/value";
import { getOverridden } from "../../components/changes";
import { useRowKeys } from "../../components/rowKeys";
import {
  RulePermalink,
  isEveryoneSelector,
  slugifyFragment,
  useEntityDetail,
  RuleColumns,
} from "./shared";
import {
  EnvironmentCount,
  EnvironmentPills,
  InheritanceNotice,
  useComparedEnvironments,
  useEnvironmentItems,
  useInheritEnvironments,
  useSelectedEnvironment,
} from "./environments";
import { EnvironmentComparison } from "./comparison";
import { getInheritedFrom, withInherited } from "../../environmentInheritance";
import { getDefinitionIn } from "../../environmentSets";
import { Icon } from "../../components/icons";
import { useScrollToHash } from "../../components/scrollToHash";
import { Editable, type Path } from "../../editable";

export function VariableOverridesTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const entity = detail.entity as Record<string, any>;
  const inherit = useInheritEnvironments();
  const environments = useEnvironmentItems(detail, "overrides");
  const resolved = withInherited(entity.overrides, inherit);
  const selectedEnvironment = useSelectedEnvironment(environments, environmentKey, resolved);
  const rows = environments.length > 0 ? resolved?.[selectedEnvironment] : entity.overrides;
  // A preview is worked out where the list is written
  const previewEnvironment =
    getInheritedFrom(entity.overrides, selectedEnvironment, inherit) ?? selectedEnvironment;

  if (detail.type !== "variable") return <Navigate to=".." replace />;

  return (
    <VariableOverrideRows
      environments={environments}
      selectedEnvironment={selectedEnvironment}
      rows={Array.isArray(rows) ? rows : []}
      rowsByEnvironment={environments.length > 0 ? resolved : undefined}
      authored={entity.overrides}
      preview={detail.accumulationPreview?.[environments.length > 0 ? previewEnvironment : ""]}
      defaultValue={
        ((getDefinitionIn(detail, selectedEnvironment) || entity) as typeof entity).defaultValue
      }
      composed={entity.compose !== undefined}
      alias={typeof entity.compose === "string"}
      gate={parseEntityConditions(entity)}
      observedPaths={
        detail.observedOverrides
          ? new Set(
              detail.observedOverrides
                .filter(
                  (item) =>
                    (environments.length === 0 && item.environment === null) ||
                    item.environment === selectedEnvironment,
                )
                .map((item) => JSON.stringify(item.path)),
            )
          : undefined
      }
      setKey={setKey}
    />
  );
}

interface VariableOverrideView {
  continue?: boolean;
  key?: string;
  description?: string;
  promotable?: boolean;
  conditions?: unknown;
  value?: unknown;
  mutate?: unknown;
  overrides?: VariableOverrideView[];
}

/** Show how the value builds up when every override matches, step by step. */
function AccumulationPreview(props: {
  steps: NonNullable<EntityDetail["accumulationPreview"]>[string];
  defaultValue: unknown;
}) {
  const lastApplied = props.steps.reduce((last, step, index) => (step.skipped ? last : index), -1);

  return (
    <details className="card p-4" open>
      <summary className="cursor-pointer text-ui font-medium text-text">
        Accumulation when every override matches
      </summary>
      <p className="mt-2 text-xs text-muted">
        Each step applies to the value before it. An override without{" "}
        <code className="font-mono">continue: true</code> stops its sibling group, so later siblings
        are skipped on this path. Real contexts may match only some overrides.
      </p>
      <ol className="mt-3 space-y-3 border-l border-edge pl-4">
        <li>
          <div className="caption">Default value</div>
          <details className="mt-1">
            <summary className="cursor-pointer text-xs text-primary">Show value</summary>
            <div className="mt-2">
              <ValueView value={props.defaultValue} />
            </div>
          </details>
        </li>
        {props.steps.map((step, index) => (
          <li key={`${step.path.join("/")}-${index}`} className={step.skipped ? "opacity-60" : ""}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-ui font-medium text-text">
                {step.path.join(" › ")}
              </span>
              {step.skipped ? (
                <Badge>skipped on this path</Badge>
              ) : step.continues ? (
                <Badge tone="info">continues</Badge>
              ) : (
                <Badge>stops sibling group</Badge>
              )}
              {step.error && <Badge tone="danger">{step.error}</Badge>}
            </div>
            {!step.skipped && (
              <details className="mt-1" open={index === lastApplied}>
                <summary className="cursor-pointer text-xs text-primary">
                  {index === lastApplied ? "Resulting value" : "Value after this step"}
                </summary>
                <div className="mt-2">
                  <ValueView value={step.value} />
                </div>
              </details>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

function hasContinue(rows: VariableOverrideView[]): boolean {
  return rows.some(
    (row) => row.continue === true || (Array.isArray(row.overrides) && hasContinue(row.overrides)),
  );
}

/** A wildcard condition matches every user. */
function isCatchAllOverride(row: VariableOverrideView) {
  return isEveryoneSelector(row.conditions);
}

function isScalar(value: unknown) {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function VariableOverrideRows(props: {
  environments: string[];
  selectedEnvironment?: string;
  rows: VariableOverrideView[];
  rowsByEnvironment?: Record<string, unknown>;
  preview?: NonNullable<EntityDetail["accumulationPreview"]>[string];
  defaultValue?: unknown;
  composed?: boolean;
  alias?: boolean;
  /** The lists as written, which say where the selected environment's list comes from */
  authored?: unknown;
  /** Root conditions, checked before composition sources and overrides. */
  gate?: ConditionNode;
  observedPaths?: Set<string>;
  setKey?: string;
}) {
  const base = "overrides";
  const gated = props.gate !== undefined;
  useScrollToHash([base, props.selectedEnvironment, props.rows.length]);
  const { compared, setCompared } = useComparedEnvironments(props.environments);
  const rowKeys = useRowKeys(props.rows, props.selectedEnvironment);
  const inherit = useInheritEnvironments();

  if (props.environments.length > 0 && props.selectedEnvironment) {
    const isKnown = props.environments.includes(props.selectedEnvironment);
    if (!isKnown) {
      return <Navigate to={`../${base}`} replace />;
    }
  }
  const at = [base, ...(props.selectedEnvironment ? [props.selectedEnvironment] : [])];

  return (
    <div className="space-y-4">
      <EnvironmentPills
        base={base}
        environments={props.environments}
        selectedEnvironment={props.selectedEnvironment}
        compared={compared}
        onCompare={setCompared}
        detailOf={(environment) => (
          <EnvironmentCount rows={props.rowsByEnvironment?.[environment]} />
        )}
      >
        <Editable kind="environment" at={at} />
      </EnvironmentPills>

      {compared && props.rowsByEnvironment ? (
        <EnvironmentComparison
          compared={compared}
          rowsByEnvironment={props.rowsByEnvironment}
          kind="overrides"
          authored={props.authored}
          inherit={inherit}
        />
      ) : (
        <>
          <InheritanceNotice
            authored={props.authored}
            environment={props.selectedEnvironment}
            inherit={inherit}
            base={base}
            list="this variable’s overrides"
          />
          {props.gate && (
            <RootConditionsBox node={props.gate} setKey={props.setKey}>
              {props.composed
                ? "Checked before composition sources and overrides. The values below apply only when these conditions are met."
                : "Checked before overrides. The values below apply only when these conditions are met."}
            </RootConditionsBox>
          )}
          {!props.composed && props.preview && (
            <AccumulationPreview steps={props.preview} defaultValue={props.defaultValue} />
          )}
          {props.rows.length === 0 && (
            <EmptyState
              title="No overrides"
              description={
                props.alias
                  ? gated
                    ? "Users who pass the root gate get the source variable value, including null."
                    : "Everyone gets the source variable value, including null."
                  : props.composed
                    ? gated
                      ? "Users who pass the root gate get the object assembled from the composition sources."
                      : "Everyone gets the object assembled from the composition sources."
                    : gated
                      ? "Users who pass the root gate get the default value."
                      : "Everyone gets the default value."
              }
              action={<Editable kind="add" at={at} what="override" first />}
            />
          )}
          {props.rows.length > 0 && (
            <p className="text-ui leading-5 text-muted">
              {props.alias
                ? "The source variable is evaluated first. Overrides then run at runtime in order, replacing or mutating its value."
                : props.composed
                  ? "All composition sources are evaluated first. Overrides then run at runtime in order, replacing or mutating the assembled object."
                  : "Overrides are checked in order and the first match supplies the value."}
              {props.rows.some((row) => row.overrides?.length) &&
                " One within another changes that value for some of those it matched."}
              {hasContinue(props.rows) &&
                " An override with continue lets later matches keep changing it."}
            </p>
          )}
          {props.rows.length > 0 && (
            <SharedConditionView.Provider value>
              <div className="card @container overflow-hidden">
                <RuleColumns className={COLUMNS} labels={["Override", "Conditions", "Value"]} />
                <div className="divide-y divide-border">
                  {props.rows.map((row, index) => (
                    <VariableOverrideSection
                      key={rowKeys[index]}
                      override={row}
                      index={index}
                      at={[...at, index]}
                      idPrefix={[base, props.selectedEnvironment].filter(Boolean).join("-")}
                      // What a composed one comes to is only known as it is evaluated
                      base={
                        props.composed
                          ? undefined
                          : { value: props.defaultValue, when: "by default" }
                      }
                      observedPaths={props.observedPaths}
                      setKey={props.setKey}
                    />
                  ))}
                </div>
              </div>
            </SharedConditionView.Provider>
          )}
          {props.rows.length > 0 && <Editable kind="add" at={at} what="override" />}
          {/* An override for everyone catches every user, so nobody falls through it. */}
          {props.rows.length > 0 && !props.rows.some(isCatchAllOverride) && props.composed && (
            <p className="text-ui leading-5 text-muted">
              {props.alias
                ? "Users matched by no override keep the source variable value, including null."
                : "Users matched by no override keep the object assembled from the composition sources."}
            </p>
          )}
          {props.rows.length > 0 && !props.rows.some(isCatchAllOverride) && !props.composed && (
            <p className="text-ui leading-5 text-muted">
              Users matched by no override get the default value{" "}
              {isScalar(props.defaultValue) ? (
                <code className="font-mono text-xs text-text">
                  {JSON.stringify(props.defaultValue)}
                </code>
              ) : (
                <>
                  shown on{" "}
                  <Link to=".." className={SENTENCE_LINK_CLASS}>
                    Overview
                  </Link>
                </>
              )}
              .
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** What it gives has the most room, as it may be a table, and conditions are mostly a few words */
const COLUMNS = "@2xl:grid-cols-[minmax(7.5rem,1fr)_minmax(0,2fr)_minmax(0,3fr)]";

/** One override's name, whom it is for and what they get, each in its column where there is room */
function VariableOverrideSection(props: {
  override: VariableOverrideView;
  index: number;
  at: Path;
  depth?: number;
  idPrefix: string;
  /** What the value is where it does not match */
  base?: Base;
  ancestorKeys?: string[];
  observedPaths?: Set<string>;
  setKey?: string;
}) {
  const { override, index, at, depth = 0, base, setKey } = props;
  const ancestorKeys = props.ancestorKeys || [];
  const overrideKey = String(override.key || `#${index + 1}`);
  const keyPath = [...ancestorKeys, overrideKey];
  const overrideId = slugifyFragment([props.idPrefix, ...keyPath].join("-"));
  const hasConditions = override.conditions !== undefined;
  const childKeys = useRowKeys(override.overrides || []);

  return (
    <Editable kind="row" at={at} what="override">
      <section className="@container">
        <div className={`grid gap-x-4 @4xl:gap-x-6 gap-y-4 ${COLUMNS} ${depth > 0 ? "" : "p-4"}`}>
          <header className="min-w-0 pl-[var(--step,0rem)]">
            <div className="group flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h2
                id={overrideId}
                className="font-mono text-ui font-medium leading-6 text-text [overflow-wrap:anywhere]"
              >
                <Editable kind="name" at={at} what="override">
                  <EntityKey value={overrideKey} />
                </Editable>
              </h2>
              {override.continue === true && <Badge tone="info">continues to next sibling</Badge>}
              {override.promotable === false && <Badge>not promotable</Badge>}
              <RulePermalink targetId={overrideId} label="Link to this override" />
            </div>
            {props.observedPaths?.has(JSON.stringify(keyPath)) && (
              <p className="flex items-center gap-1.5 text-xs leading-5 text-success">
                <Icon name="check" className="h-3 w-3" />
                observed in tests
              </p>
            )}
            <Editable kind="text" at={[...at, "description"]} label="description" block>
              {override.description && (
                <div className="mt-0.5">
                  <MarkdownContent value={override.description} quiet />
                </div>
              )}
            </Editable>
          </header>

          {hasConditions && (
            <OverrideBlock title="Conditions">
              <Editable kind="conditions" at={[...at, "conditions"]} everyone>
                <ConditionTree conditions={override.conditions as any} setKey={setKey} />
              </Editable>
            </OverrideBlock>
          )}

          {/* Its lines end before what a row offers in its corner while editing */}
          <OverrideBlock title="Value" className="@2xl:pr-[var(--room,0rem)]">
            <Given
              at={at}
              label="value"
              value={override.mutate === undefined ? override.value : undefined}
              mutate={override.mutate}
              base={base}
            />
          </OverrideBlock>

          {override.overrides?.length ? (
            // Further in by its name alone, so that a column is one at any depth
            <div
              className="relative min-w-0 space-y-4 before:absolute before:inset-y-0 before:left-[calc(var(--step,1rem)-1rem)] before:w-px before:bg-edge @max-2xl:pl-4 @2xl:col-span-full @2xl:[--step:var(--next)]"
              style={{ "--next": `${depth + 1}rem` } as React.CSSProperties}
            >
              <h3 className="sr-only">Nested overrides</h3>
              {override.overrides.map((child, childIndex) => (
                <VariableOverrideSection
                  key={childKeys[childIndex]}
                  override={child}
                  index={childIndex}
                  at={[...at, "overrides", childIndex]}
                  depth={depth + 1}
                  idPrefix={props.idPrefix}
                  base={base && { value: getOverridden(override, base.value), when: "otherwise" }}
                  ancestorKeys={keyPath}
                  observedPaths={props.observedPaths}
                  setKey={setKey}
                />
              ))}
            </div>
          ) : null}
        </div>
      </section>
    </Editable>
  );
}

/** The list's own heading names it where there is room for columns */
function OverrideBlock(props: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`min-w-0 space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption leading-5 @2xl:sr-only">{props.title}</h3>
      {props.children}
    </div>
  );
}
