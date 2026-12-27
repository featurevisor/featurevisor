import * as React from "react";
import { Link } from "react-router-dom";

import type { Rollout } from "../../types";
import {
  describeRollout,
  formatPercentage,
  NoRollout,
  RolloutValue,
  Ticks,
} from "../../components/rollout";
import { useConditionLine } from "../../components/trees";
import { Badge, EntityKey, OverviewSection, SENTENCE_LINK_CLASS } from "../../components/ui";
import { Icon } from "../../components/icons";
import { useCatalog } from "../../context/CatalogContext";
import { Editable } from "../../editable";
import { getInheritedFrom, withInheritedEntries } from "../../environmentInheritance";
import { getAbsence, type Absence } from "../../environmentSets";
import { compareEnvironments } from "../../environmentOrder";
import type { EntityDetail } from "../../types";
import { useInheritEnvironments } from "./environments";
import { getEnvironmentMap, isEveryoneSelector } from "./shared";
import { getForced, isExposedIn, readRules, useShownSummary, type RuleRow } from "./summary";

/** Rules an environment shows before the rest are left to the Rules tab */
const RULE_LIMIT = 6;

/**
 * How far a feature is rolled out in each environment, by the index's own reading, which counts
 * what the features it requires let through, or by its rules alone where that has not arrived.
 */
export function useRollouts(detail: EntityDetail, setKey?: string) {
  const { manifest } = useCatalog();
  const summary = useShownSummary(detail, setKey);
  const environments = manifest.projectConfig.environments;

  return (environment: string | undefined, rules: RuleRow[]): Rollout => {
    const position = environment ? (environments?.indexOf(environment) ?? -1) : 0;
    return (
      summary?.rollouts?.[position] ||
      readRules(rules, (detail.entity as { conditions?: unknown }).conditions !== undefined)
    );
  };
}

/** Why rules do not decide, where something before them does */
function Overruled(props: { className?: string; children: React.ReactNode }) {
  return (
    <p className={`flex items-start gap-2 text-ui leading-5 text-muted ${props.className || ""}`}>
      <Icon name="warning" className="mt-0.5 h-4 w-4 text-warning" />
      <span>{props.children}</span>
    </p>
  );
}

/** That a force entry has switched a feature on or off for everyone, above rules that wait */
export function ForcedNote(props: { forced?: boolean; to: string; className?: string }) {
  if (props.forced === undefined) return null;
  return (
    <Overruled className={props.className}>
      {props.forced ? "On" : "Off"} for everyone by{" "}
      <Link to={props.to} className={SENTENCE_LINK_CLASS}>
        a force entry
      </Link>
      , whatever its rules say.
    </Overruled>
  );
}

/** Says who a rule is for. After other rules, everyone is whoever they left. */
export function useWho() {
  const toLine = useConditionLine();
  return (rule: Pick<RuleRow, "conditions">, index: number) =>
    isEveryoneSelector(rule.conditions)
      ? index === 0
        ? "Everyone"
        : "Everyone else"
      : toLine(rule.conditions);
}

/** Features whose rollout has lit up since the page was opened */
const litFeatures = new Set<string>();

/** Whether a feature is seen for the first time, as coming back to it from another tab is not */
function useFirstSight(key: string) {
  const [first] = React.useState(() => !litFeatures.has(key));
  React.useEffect(() => {
    litFeatures.add(key);
  }, [key]);
  return first;
}

/**
 * Who gets a feature and how many of them, an environment after another as a change travels. The
 * rules' ticks share one column, so the eye follows a rollout down the page.
 */
export function RolloutOverview(props: { detail: EntityDetail; setKey?: string }) {
  const { detail, setKey } = props;
  const authored = detail.entity as Record<string, unknown>;
  const inherit = useInheritEnvironments();
  const rolloutOf = useRollouts(detail, setKey);
  const isFirstSight = useFirstSight(`${setKey || ""}/${detail.key}`);
  const entity = withInheritedEntries(authored, inherit);
  const compare = compareEnvironments(detail.environments);
  const absenceIn = (environment?: string) =>
    getAbsence(detail.perEnvironment?.versions, detail.environments, environment);
  const rulesByEnvironment = [
    ...getEnvironmentMap(entity.rules),
    ...(detail.environments || [])
      .filter((environment) => absenceIn(environment))
      .map((environment): [string, unknown] => [environment, undefined]),
  ].sort(([left], [right]) => compare(left, right));
  const forceByEnvironment = new Map(getEnvironmentMap(entity.force));

  if (rulesByEnvironment.length === 0) return null;

  return (
    <OverviewSection title="Rollout">
      <div className="card @container divide-y divide-border">
        {rulesByEnvironment.map(([environment, value]) => {
          const absence = absenceIn(environment);
          if (absence) {
            return (
              <AbsentEnvironment key={environment} environment={environment!} absence={absence} />
            );
          }
          const rules = (Array.isArray(value) ? value : []) as RuleRow[];
          const rollout = rolloutOf(environment, rules);
          const force = forceByEnvironment.get(environment);
          const forced = Array.isArray(force) ? force.length : 0;
          const inheritedFrom = getInheritedFrom(authored.rules, environment, inherit);
          const exposed = isExposedIn(entity, environment);
          const isOut = !exposed || Boolean(entity.archived);
          const forcedTo = isOut ? undefined : getForced(entity, environment);
          // Its own rules would let users in, so what it requires is what keeps them out
          const heldBack =
            !isOut && forcedTo === undefined && rollout[1] === 0 && readRules(rules)[1] > 0;
          const rulesPath = environment ? `rules/${environment}` : "rules";
          const shown = rules.slice(0, RULE_LIMIT);

          return (
            <section
              key={environment || "all"}
              aria-label={environment}
              className="group/row grid items-baseline gap-x-8 gap-y-4 p-4 @2xl:grid-cols-[9.8125rem_minmax(0,1fr)]"
            >
              <div data-tip={describeRollout(rollout, environment)}>
                <div className="relative flex w-[157px] items-baseline justify-between gap-3 leading-6">
                  {environment ? (
                    <Link
                      to={rulesPath}
                      translate="no"
                      className="min-w-0 truncate rounded font-mono text-ui font-medium text-text outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      {environment}
                    </Link>
                  ) : (
                    <span className="text-ui text-muted">All users</span>
                  )}
                  <RolloutValue rollout={rollout} className="text-ui font-medium" />
                  {/* Between the two columns, as a name may take all of its own */}
                  <span className="absolute left-full top-0 ml-1 flex pointer-coarse:ml-0">
                    <Editable
                      kind="environment"
                      at={environment ? ["rules", environment] : ["rules"]}
                      inRow
                    />
                  </span>
                </div>
                <Ticks
                  everyone={rollout[0]}
                  highest={rollout[1]}
                  size="lg"
                  animate={isFirstSight}
                  className="mt-1"
                />
                {(inheritedFrom || !exposed || forced > 0) && (
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted">
                    {!exposed && <Badge tone="warning">not exposed</Badge>}
                    {inheritedFrom && <span>Rules from {inheritedFrom}</span>}
                    {forced > 0 && (
                      <Link
                        to={environment ? `force/${environment}` : "force"}
                        className="rounded outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {forced} force {forced === 1 ? "entry" : "entries"}
                      </Link>
                    )}
                  </div>
                )}
              </div>

              <div className="min-w-0">
                <ForcedNote
                  forced={forcedTo}
                  to={environment ? `force/${environment}` : "force"}
                  className="mb-2"
                />
                {heldBack && (
                  <Overruled className="mb-2">
                    Off whatever its rules say, as something it requires is never met here.
                  </Overruled>
                )}
                {rules.length === 0 ? (
                  <p className="text-ui leading-6 text-faint">
                    {forcedTo ? "No rules." : "No rules, so nobody gets it."}
                  </p>
                ) : (
                  <ol className="space-y-1.5">
                    {shown.map((rule, index) => (
                      <li
                        key={rule.key || index}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 @md:grid-cols-[minmax(6rem,1fr)_minmax(0,1.6fr)_auto]"
                      >
                        <span className="min-w-0 font-mono text-ui leading-6 text-text [overflow-wrap:anywhere]">
                          <EntityKey value={String(rule.key || `#${index + 1}`)} />
                        </span>
                        <RuleWho rule={rule} index={index} />
                        <span className="col-start-2 row-start-1 flex h-6 items-center gap-2 @md:col-start-3">
                          <Editable
                            kind="percentage"
                            at={[
                              ...(environment ? ["rules", environment] : ["rules"]),
                              index,
                              "percentage",
                            ]}
                            size="sm"
                          >
                            <Ticks everyone={rule.percentage || 0} />
                            <span
                              className={`relative top-px w-9 text-xs tabular-nums ${rule.percentage ? "text-text" : "text-faint"}`}
                            >
                              {formatPercentage(rule.percentage || 0)}
                            </span>
                          </Editable>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                {rules.length > RULE_LIMIT && (
                  <Link
                    to={rulesPath}
                    className="mt-2 inline-block text-ui leading-5 text-primary hover:underline"
                  >
                    {rules.length - RULE_LIMIT} more{" "}
                    {rules.length - RULE_LIMIT === 1 ? "rule" : "rules"}
                  </Link>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </OverviewSection>
  );
}

/** An environment that does not have the feature, in the place its rollout takes once it does */
const ABSENCE_SENTENCES: Record<Absence, (environment: string) => string> = {
  yet: (environment) => `Not promoted to ${environment} yet.`,
  gone: (environment) => `Not defined in ${environment}.`,
  removed: (environment) => `Taken out of ${environment}.`,
};

function AbsentEnvironment(props: { environment: string; absence: Absence }) {
  return (
    <section
      aria-label={props.environment}
      className="grid gap-x-8 gap-y-1 p-4 text-ui leading-6 @2xl:grid-cols-[9.8125rem_minmax(0,1fr)]"
    >
      <div className="flex w-[157px] items-baseline justify-between gap-3">
        <span translate="no" className="min-w-0 truncate font-mono text-muted">
          {props.environment}
        </span>
        <NoRollout absence={props.absence} />
      </div>
      <p className="text-faint">{ABSENCE_SENTENCES[props.absence](props.environment)}</p>
    </section>
  );
}

function RuleWho(props: { rule: RuleRow; index: number }) {
  const who = useWho()(props.rule, props.index);
  const variation = props.rule.variation;
  const text = [who, variation !== undefined && `gets ${String(variation)}`]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      data-tip={text}
      data-tip-cut=""
      className="col-span-2 row-start-2 line-clamp-3 min-w-0 text-ui leading-5 text-muted [overflow-wrap:anywhere] @md:col-span-1 @md:col-start-2 @md:row-start-1 @md:line-clamp-2 @md:pt-0.5"
    >
      {text}
    </span>
  );
}
