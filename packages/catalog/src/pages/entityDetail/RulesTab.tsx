import * as React from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";

import {
  Badge,
  EmptyState,
  EntityKey,
  OverviewChip,
  MarkdownContent,
  Notice,
} from "../../components/ui";
import { ConditionTree, RootConditionsBox, SharedConditionView } from "../../components/trees";
import { useRowKeys } from "../../components/rowKeys";
import { ValueParts } from "../../components/value";
import { ForceOutcome, RuleValues, RuleVariation } from "../../components/variations";
import { parseEntityConditions, type ConditionNode } from "../../components/conditionExpression";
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
import { withInheritedEntries } from "../../environmentInheritance";
import { Editable } from "../../editable";
import { getDefinitionIn } from "../../environmentSets";
import { Icon } from "../../components/icons";
import { describeRollout, formatPercentage, RolloutValue, Ticks } from "../../components/rollout";
import { useScrollToHash } from "../../components/scrollToHash";
import { ForcedNote, useRollouts } from "./rollout";
import { getForced } from "./summary";

export function FeatureRulesTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const entity = detail.entity as Record<string, any>;
  const inherit = useInheritEnvironments();
  const environments = useEnvironmentItems(detail, "rules");
  const resolved = withInheritedEntries(entity, inherit);
  const selectedEnvironment = useSelectedEnvironment(environments, environmentKey, resolved.rules);
  // What the rules of an environment read besides, as that environment has it
  const definition = (getDefinitionIn(detail, selectedEnvironment) || entity) as typeof entity;
  const rules = environments.length > 0 ? resolved.rules?.[selectedEnvironment] : entity.rules;
  const rolloutOf = useRollouts(detail, setKey);
  const expose = environments.length > 0 ? resolved.expose?.[selectedEnvironment] : entity.expose;

  const { hash } = useLocation();
  // Schemas once had a Rules tab, so its links open Mutations, or Issues for an issue's anchor.
  if (detail.type === "schema") {
    const tab = hash.startsWith("#issue-") ? "issues" : "mutations";
    const environment = tab === "mutations" && environmentKey ? `/${environmentKey}` : "";
    return <Navigate to={{ pathname: `../${tab}${environment}`, hash }} replace />;
  }
  if (detail.type !== "feature") return <Navigate to=".." replace />;

  return (
    <FeatureRows
      title="Rules"
      base="rules"
      environments={environments}
      selectedEnvironment={selectedEnvironment}
      rows={rules || []}
      rowsByEnvironment={environments.length > 0 ? resolved.rules : undefined}
      authored={entity.rules}
      list="this feature’s rules"
      expose={expose}
      environmentDetail={(environment) => {
        const rollout = rolloutOf(environment, resolved.rules?.[environment] || []);
        return (
          <span
            data-tip={describeRollout(rollout, environment)}
            className="flex items-center gap-2 text-xs font-normal"
          >
            <Ticks everyone={rollout[0]} highest={rollout[1]} />
            <RolloutValue rollout={rollout} />
          </span>
        );
      }}
      requirement={parseEntityConditions(definition)}
      featureVariations={Array.isArray(definition.variations) ? definition.variations : undefined}
      showFallthrough
      forceDecides={hasDecidingForce(
        environments.length > 0 ? resolved.force?.[selectedEnvironment] : entity.force,
      )}
      forced={getForced(resolved, selectedEnvironment)}
      observedRuleKeys={
        detail.observedRules
          ? new Set(
              detail.observedRules
                .filter(
                  (item) =>
                    (environments.length === 0 && item.environment === null) ||
                    item.environment === selectedEnvironment,
                )
                .map((item) => item.ruleKey),
            )
          : undefined
      }
      setKey={setKey}
    />
  );
}

export function FeatureForceTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const entity = detail.entity as Record<string, any>;
  const inherit = useInheritEnvironments();
  const environments = useEnvironmentItems(detail, "force");
  const resolved = withInheritedEntries(entity, inherit);
  const selectedEnvironment = useSelectedEnvironment(environments, environmentKey, resolved.force);
  const rows = environments.length > 0 ? resolved.force?.[selectedEnvironment] : entity.force;

  if (detail.type !== "feature") return <Navigate to=".." replace />;

  return (
    <FeatureRows
      title="Force"
      emptyTitle="No force entries"
      emptyDescription="A force entry gives some users what they should have whatever the rules say, such as those who test the feature."
      base="force"
      environments={environments}
      selectedEnvironment={selectedEnvironment}
      rows={rows || []}
      rowsByEnvironment={environments.length > 0 ? resolved.force : undefined}
      authored={entity.force}
      list="this feature’s force entries"
      environmentDetail={(environment) => <EnvironmentCount rows={resolved.force?.[environment]} />}
      setKey={setKey}
    />
  );
}

function FeatureRows(props: {
  title: string;
  emptyTitle?: string;
  emptyDescription?: string;
  base: string;
  environments: string[];
  selectedEnvironment?: string;
  rows: any[];
  rowsByEnvironment?: Record<string, unknown>;
  /** The lists as written, which say where the selected environment's list comes from */
  authored?: unknown;
  list: string;
  expose?: unknown;
  /** Rules only: requirements are checked before rules, while forced values bypass them. */
  requirement?: ConditionNode;
  /** Rules only: show what happens to users who match no rule. */
  showFallthrough?: boolean;
  /** Rules only: a force entry sets enabled, so it can decide before requirements and rules. */
  forceDecides?: boolean;
  /** Rules only: what a force entry sets for everyone, which leaves nothing for rules to decide */
  forced?: boolean;
  /** Rules only: the feature's variations, which rules without their own allocation use. */
  featureVariations?: Array<{ value?: unknown; weight?: unknown }>;
  observedRuleKeys?: Set<string>;
  /** What each environment's name in the picker is followed by */
  environmentDetail?: (environment: string) => React.ReactNode;
  setKey?: string;
}) {
  useScrollToHash([props.base, props.selectedEnvironment, props.rows.length]);
  const { compared, setCompared } = useComparedEnvironments(props.environments);
  const inherit = useInheritEnvironments();

  if (props.environments.length > 0 && props.selectedEnvironment) {
    const isKnown = props.environments.includes(props.selectedEnvironment);
    if (!isKnown) {
      return <Navigate to={`../${props.base}`} replace />;
    }
  }
  const at = [props.base, ...(props.selectedEnvironment ? [props.selectedEnvironment] : [])];
  const add = (first?: boolean) => (
    <Editable kind="add" at={at} what={props.base === "force" ? "force" : "rule"} first={first} />
  );

  return (
    <div className="space-y-4">
      <EnvironmentPills
        base={props.base}
        environments={props.environments}
        selectedEnvironment={props.selectedEnvironment}
        compared={compared}
        onCompare={setCompared}
        detailOf={props.environmentDetail}
      >
        <Editable kind="environment" at={at} />
      </EnvironmentPills>

      {compared && props.rowsByEnvironment ? (
        <EnvironmentComparison
          compared={compared}
          rowsByEnvironment={props.rowsByEnvironment}
          kind={props.base === "force" ? "force" : "rules"}
          authored={props.authored}
          inherit={inherit}
        />
      ) : (
        <>
          <InheritanceNotice
            authored={props.authored}
            environment={props.selectedEnvironment}
            inherit={inherit}
            base={props.base}
            list={props.list}
          />

          {typeof props.expose !== "undefined" && (
            <ExposeNotice
              expose={props.expose}
              environment={props.environments.length > 0 ? props.selectedEnvironment : undefined}
            />
          )}

          <ForcedNote forced={props.forced} to={`../force/${props.selectedEnvironment || ""}`} />

          {props.requirement && (
            <RootConditionsBox node={props.requirement} setKey={props.setKey}>
              Checked before these rules. When they are not met, the feature is disabled.
              {props.forceDecides &&
                " Force entries are checked first and apply even when these conditions are not met."}
            </RootConditionsBox>
          )}

          {props.rows.length === 0 && (
            <EmptyState
              title={props.emptyTitle || `No ${props.title.toLowerCase()}`}
              description={
                props.showFallthrough
                  ? props.forceDecides
                    ? "Only force entries can enable it here. Everyone they do not match gets the feature disabled."
                    : props.environments.length > 0
                      ? `The feature is disabled for everyone in ${props.selectedEnvironment}.`
                      : "The feature is disabled for everyone."
                  : props.emptyDescription
              }
              action={add(true)}
            />
          )}
          {props.rows.length > 1 && (
            <p className="text-ui leading-5 text-muted">
              {props.base === "rules" ? "Rules" : "Force entries"} are checked in order and the
              first match decides.
            </p>
          )}
          {props.rows.length > 0 && (
            <RuleList
              rows={props.rows}
              idPrefix={[props.base, props.selectedEnvironment]}
              isRules={props.base === "rules"}
              featureVariations={props.featureVariations}
              observedRuleKeys={props.observedRuleKeys}
              setKey={props.setKey}
            />
          )}
          {props.rows.length > 0 && add()}
          {/* A rule for everyone catches every user, so nobody falls through it. */}
          {props.showFallthrough &&
            props.rows.length > 0 &&
            !props.rows.some((row) => isEveryoneSelector(row.conditions)) && (
              <p className="text-ui leading-5 text-muted">
                {props.forceDecides
                  ? "Users matched by no force entry and no rule above get the feature disabled."
                  : "Users who match no rule above get the feature disabled."}
              </p>
            )}
        </>
      )}
    </div>
  );
}

/**
 * Rules or force entries in the order they are checked, the first match winning. Where there is
 * room they share columns, so who, how many and what they get compare down the page. Narrower,
 * each part comes under its own label.
 */
function RuleList(props: {
  rows: any[];
  idPrefix: Array<string | undefined>;
  isRules: boolean;
  featureVariations?: Array<{ value?: unknown; weight?: unknown }>;
  observedRuleKeys?: Set<string>;
  setKey?: string;
}) {
  const what = props.isRules ? "rule" : "force";
  const variations = props.featureVariations || [];
  const rowKeys = useRowKeys(props.rows, props.idPrefix.join("-"));
  // Without any, a rule says who gets the feature and how many of them, and that is all
  const hasVariations =
    props.isRules &&
    (variations.length > 0 || props.rows.some((row) => row.variation || row.variationWeights));
  const columns = !props.isRules
    ? "@2xl:grid-cols-[minmax(7.5rem,1fr)_minmax(0,2fr)_minmax(0,1.8fr)]"
    : hasVariations
      ? "@2xl:grid-cols-[minmax(7.5rem,1.1fr)_minmax(0,2fr)_minmax(9.5rem,0.9fr)_minmax(0,1.9fr)]"
      : "@2xl:grid-cols-[minmax(7.5rem,1.1fr)_minmax(0,3.2fr)_minmax(12.5rem,1.3fr)]";

  return (
    <SharedConditionView.Provider value>
      <div className="card @container overflow-hidden">
        <RuleColumns
          className={columns}
          labels={[
            props.isRules ? "Rule" : "Entry",
            "Conditions",
            ...(props.isRules ? ["Rollout"] : ["Outcome"]),
            ...(hasVariations ? ["Variation"] : []),
          ]}
        />
        <div className="divide-y divide-border">
          {props.rows.map((row, index) => {
            const ruleKey = String(row.key || `#${index + 1}`);
            const at = [...props.idPrefix.filter((part) => part !== undefined), index];
            const ruleId = slugifyFragment([...props.idPrefix, ruleKey].filter(Boolean).join("-"));

            return (
              <Editable key={rowKeys[index]} kind="row" at={at} what={what}>
                <section
                  className={`grid gap-x-4 @4xl:gap-x-6 gap-y-4 p-4 @2xl:items-start ${columns}`}
                >
                  <div className="min-w-0">
                    <div className="group flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <h2
                        id={ruleId}
                        className="font-mono text-ui font-medium leading-6 text-text [overflow-wrap:anywhere]"
                      >
                        <Editable kind="name" at={at} what={what}>
                          <EntityKey value={ruleKey} />
                        </Editable>
                      </h2>
                      {row.promotable === false && <Badge>not promotable</Badge>}
                      <RulePermalink targetId={ruleId} />
                    </div>
                    {props.observedRuleKeys?.has(ruleKey) && (
                      <p className="flex items-center gap-1.5 text-xs leading-5 text-success">
                        <Icon name="check" className="h-3 w-3" />
                        observed in tests
                      </p>
                    )}
                    {row.summary && (
                      <p className="mt-0.5 text-ui leading-5 text-muted">
                        <Editable kind="text" at={[...at, "summary"]} label="summary">
                          {row.summary}
                        </Editable>
                      </p>
                    )}
                    <Editable kind="text" at={[...at, "description"]} label="description" block>
                      {row.description && (
                        <div className="mt-0.5">
                          <MarkdownContent value={row.description} quiet />
                        </div>
                      )}
                    </Editable>
                  </div>

                  <div className="min-w-0 space-y-1.5">
                    <h3 className="caption @2xl:sr-only">Conditions</h3>
                    <Editable kind="conditions" at={[...at, "conditions"]} everyone>
                      <ConditionTree conditions={row.conditions} setKey={props.setKey} />
                    </Editable>
                  </div>

                  {props.isRules ? (
                    <div className="min-w-0 max-w-sm space-y-1.5">
                      <h3 className="caption @2xl:sr-only">Rollout</h3>
                      {typeof row.percentage === "number" && (
                        <Editable kind="percentage" at={[...at, "percentage"]} name={ruleKey}>
                          <Rollout value={row.percentage} />
                        </Editable>
                      )}
                    </div>
                  ) : (
                    <ForceOutcome row={row} at={at} className="min-w-0" />
                  )}

                  {hasVariations && (
                    <RuleVariation
                      row={row}
                      at={at}
                      variations={variations}
                      // Its bar ends before what a row offers in its corner while editing
                      className="min-w-0 @2xl:pr-[var(--room,2.75rem)]"
                    />
                  )}

                  {/* Values can run long, so they take the width beside the rule's name */}
                  <RuleValues
                    row={row}
                    at={at}
                    idPrefix={ruleId}
                    setKey={props.setKey}
                    className="min-w-0 @2xl:col-start-2 @2xl:-col-end-1"
                  />
                </section>
              </Editable>
            );
          })}
        </div>
      </div>
    </SharedConditionView.Provider>
  );
}

/** A rule's share of the users it matches */
function Rollout(props: { value: number }) {
  return (
    <div className="flex h-6 items-center gap-2.5">
      <Ticks everyone={props.value} size="md" />
      <span
        className={`text-ui font-medium tabular-nums ${props.value ? "text-text" : "text-faint"}`}
      >
        {formatPercentage(props.value)}
      </span>
    </div>
  );
}

/** Force entries are evaluated before requirements and rules, and decide the flag when they set enabled. */
function hasDecidingForce(force: unknown) {
  return (
    Array.isArray(force) &&
    force.some(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof (entry as { enabled?: unknown }).enabled === "boolean",
    )
  );
}

/** Plain language for `expose`, which decides whether datafiles include the feature at all. */
function ExposeNotice(props: { expose: unknown; environment?: string }) {
  const scope = props.environment ? `Datafiles for ${props.environment}` : "Datafiles";
  let title: string;
  let body: React.ReactNode;

  if (props.expose === false) {
    title = "Not exposed";
    body = `${scope} leave this feature out, so applications cannot evaluate it there. The rules below stay in the definition.`;
  } else if (props.expose === true) {
    title = "Exposed";
    body = `${scope} include this feature.`;
  } else if (Array.isArray(props.expose)) {
    title = "Exposed to selected tags only";
    body = (
      <>
        <span>
          {scope} built by targets that select these tags include this feature. Targets without tag
          selectors still include it.
        </span>
        <span className="mt-2 flex">
          <Editable
            kind="value"
            at={props.environment ? ["expose", props.environment] : ["expose"]}
            label="tags it is exposed to"
          >
            <span className="flex flex-wrap gap-1.5">
              {props.expose.map((tag) => (
                <OverviewChip key={String(tag)}>#{String(tag)}</OverviewChip>
              ))}
            </span>
          </Editable>
        </span>
      </>
    );
  } else {
    title = "Exposure";
    body = <ValueParts value={props.expose} />;
  }

  return (
    <Notice title={title}>
      <div className="flex flex-col">{body}</div>
    </Notice>
  );
}
