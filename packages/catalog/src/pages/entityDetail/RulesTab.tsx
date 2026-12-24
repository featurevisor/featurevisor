import * as React from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";

import { Badge, EmptyState, EntityKey, OverviewChip, MarkdownContent } from "../../components/ui";
import { ConditionTree, RootConditionsBox } from "../../components/trees";
import { RuleOutcome } from "../../components/variations";
import { parseEntityConditions, type ConditionNode } from "../../components/conditionExpression";
import {
  FormattedValue,
  RulePermalink,
  isEveryoneSelector,
  slugifyFragment,
  useEntityDetail,
  useScrollToHash,
} from "./shared";
import {
  EnvironmentComparison,
  EnvironmentPills,
  InheritanceNotice,
  getEnvironmentItems,
  useComparedEnvironments,
  useInheritEnvironments,
  useSelectedEnvironment,
} from "./environments";
import { withInheritedEntries } from "../../environmentInheritance";

export function FeatureRulesTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const entity = detail.entity as Record<string, any>;
  const inherit = useInheritEnvironments();
  const environments = getEnvironmentItems(detail, "rules", inherit);
  const selectedEnvironment = useSelectedEnvironment(environments, environmentKey);
  const resolved = withInheritedEntries(entity, inherit);
  const rules = environments.length > 0 ? resolved.rules?.[selectedEnvironment] : entity.rules;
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
      list="this feature's rules"
      expose={expose}
      requirement={parseEntityConditions(entity)}
      featureVariations={Array.isArray(entity.variations) ? entity.variations : undefined}
      showFallthrough
      forceDecides={hasDecidingForce(
        environments.length > 0 ? resolved.force?.[selectedEnvironment] : entity.force,
      )}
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
  const environments = getEnvironmentItems(detail, "force", inherit);
  const selectedEnvironment = useSelectedEnvironment(environments, environmentKey);
  const resolved = withInheritedEntries(entity, inherit);
  const rows = environments.length > 0 ? resolved.force?.[selectedEnvironment] : entity.force;

  if (detail.type !== "feature") return <Navigate to=".." replace />;

  return (
    <FeatureRows
      title="Force"
      emptyTitle="No forced rules found"
      base="force"
      environments={environments}
      selectedEnvironment={selectedEnvironment}
      rows={rows || []}
      rowsByEnvironment={environments.length > 0 ? resolved.force : undefined}
      authored={entity.force}
      list="this feature's force entries"
      setKey={setKey}
    />
  );
}

function FeatureRows(props: {
  title: string;
  emptyTitle?: string;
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
  /** Rules only: the feature's variations, which rules without their own allocation use. */
  featureVariations?: Array<{ value?: unknown; weight?: unknown }>;
  observedRuleKeys?: Set<string>;
  setKey?: string;
}) {
  useScrollToHash([props.base, props.selectedEnvironment, props.rows.length]);
  const { compared, setCompared } = useComparedEnvironments(props.environments);
  const inherit = useInheritEnvironments();

  if (props.environments.length > 0 && props.selectedEnvironment) {
    const isKnown = props.environments.includes(props.selectedEnvironment);
    if (!isKnown) {
      return <Navigate to={`../${props.base}/${props.environments[0]}`} replace />;
    }
  }

  return (
    <div className="space-y-4">
      <EnvironmentPills
        base={props.base}
        environments={props.environments}
        selectedEnvironment={props.selectedEnvironment}
        compared={compared}
        onCompare={setCompared}
      />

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

          {props.requirement && (
            <RootConditionsBox node={props.requirement} setKey={props.setKey}>
              Checked before these rules. When they are not met, the feature is disabled.
              {props.forceDecides &&
                " Force entries are checked first and apply even when these conditions are not met."}
            </RootConditionsBox>
          )}

          {props.rows.length === 0 && (
            <EmptyState
              title={props.emptyTitle || `No ${props.title.toLowerCase()} found`}
              description={
                props.showFallthrough
                  ? props.forceDecides
                    ? "Only force entries can enable it here. Everyone they do not match gets the feature disabled."
                    : props.environments.length > 0
                      ? `The feature is disabled for everyone in ${props.selectedEnvironment}.`
                      : "The feature is disabled for everyone."
                  : undefined
              }
            />
          )}
          <div className="space-y-4">
            {props.rows.map((row, index) => {
              const ruleKey = String(row.key || `#${index + 1}`);
              const ruleId = slugifyFragment(
                [props.base, props.selectedEnvironment, ruleKey].filter(Boolean).join("-"),
              );

              return (
                <section key={row.key || index} className="card @container overflow-hidden">
                  <header className="flex min-w-0 items-center justify-between gap-6 px-5 py-4">
                    <div className="group flex min-w-0 flex-wrap items-center gap-2">
                      <h2
                        id={ruleId}
                        className="font-mono text-[15px] font-semibold [overflow-wrap:anywhere]"
                      >
                        <EntityKey value={ruleKey} className="font-semibold" />
                      </h2>
                      {props.observedRuleKeys?.has(ruleKey) && (
                        <Badge tone="success">observed in tests</Badge>
                      )}
                      {row.promotable === false && <Badge>not promotable</Badge>}
                      <RulePermalink targetId={ruleId} />
                    </div>
                    {typeof row.percentage === "number" && <RuleProgress value={row.percentage} />}
                  </header>

                  {(row.summary || row.description) && (
                    <div className="-mt-2 space-y-1 px-5 pb-4">
                      {row.summary && <p className="text-sm text-muted">{row.summary}</p>}
                      {row.description && <MarkdownContent value={row.description} />}
                    </div>
                  )}

                  {/* Who it is for beside what they get, one over the other where it is narrow */}
                  <div className="flex flex-col border-t border-border @4xl:flex-row">
                    <div className="min-w-0 flex-[1.6] space-y-2.5 px-5 py-4">
                      <h3 className="caption">Conditions</h3>
                      <ConditionTree conditions={row.conditions} setKey={props.setKey} />
                    </div>

                    <RuleOutcome
                      row={row}
                      idPrefix={ruleId}
                      setKey={props.setKey}
                      className="min-w-0 flex-1 border-t border-border px-5 py-4 @4xl:border-l @4xl:border-t-0"
                      ruleDefaults={
                        props.base === "rules" ? { variations: props.featureVariations } : undefined
                      }
                    />
                  </div>
                </section>
              );
            })}
            {/* A rule for everyone catches every user, so nobody falls through it. */}
            {props.showFallthrough &&
              props.rows.length > 0 &&
              !props.rows.some((row) => isEveryoneSelector(row.conditions)) && (
                <p className="rounded-2xl border border-dashed border-border px-5 py-4 text-sm text-muted">
                  {props.forceDecides
                    ? "Users matched by no force entry and no rule above get the feature disabled."
                    : "Users who match no rule above get the feature disabled."}
                </p>
              )}
          </div>
        </>
      )}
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
        <span className="mt-2 flex flex-wrap gap-1.5">
          {props.expose.map((tag) => (
            <OverviewChip key={String(tag)}>#{String(tag)}</OverviewChip>
          ))}
        </span>
      </>
    );
  } else {
    title = "Exposure";
    body = <FormattedValue value={props.expose} />;
  }

  return (
    <div className="rounded-2xl bg-amber-50 px-5 py-4 text-sm text-amber-900">
      <p className="font-semibold">{title}</p>
      <div className="mt-1 flex flex-col text-amber-900/90">{body}</div>
    </div>
  );
}

function RuleProgress(props: { value: number }) {
  const value = Math.max(0, Math.min(100, props.value));

  return (
    <div className="flex w-2/5 min-w-0 max-w-xs shrink-0 items-center gap-3">
      <span className="w-12 shrink-0 text-right text-[15px] font-semibold tabular-nums text-text">
        {value}%
      </span>
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-200">
        <div className="h-full rounded-full bg-emerald-500" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}
