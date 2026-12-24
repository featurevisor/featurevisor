import * as React from "react";
import { Link } from "react-router-dom";

import { getBasePath, getEntityRoute } from "../entityTypes";
import {
  ROLLOUT_STATES,
  getRollout,
  getRolloutState,
  orderEnvironments,
  rolloutToken,
  type RolloutState,
} from "../rolloutState";
import type { EntitySummary, Rollout } from "../types";
import { MARK_CLASS, MarkField } from "./marks";
import { SelectMenu } from "./menu";
import { describeFeatureRollout } from "./rollout";
import { Segments } from "./ui";

/** How a state looks in the map, for its legend */
const SAMPLES: Record<RolloutState, Rollout> = {
  everyone: [100, 100],
  partial: [50, 50],
  some: [0, 100],
  off: [0, 0],
};

const FILL_CLASS = "absolute inset-0";
const MOVE_CLASS = "transition-[clip-path] duration-300 ease-in-out";
/** Past this many features the fills would drop frames, and a cell is too small to watch anyway */
const MOVING_LIMIT = 240;

/**
 * Everyone's share fills a cell from below, and what narrower rules reach shows fainter above it.
 * Both are always there and only uncovered, so that a cell fills and drains between environments.
 */
function RolloutFill(props: { rollout: Rollout; moves?: boolean }) {
  const [everyone, highest] = props.rollout;
  // A sliver at least, so that a rollout of 1% is not an empty cell
  const uncover = (share: number) => ({
    clipPath: `inset(${share > 0 ? 100 - Math.max(12, share) : 100}% 0 0 0)`,
  });
  const fill = props.moves ? `${FILL_CLASS} ${MOVE_CLASS}` : FILL_CLASS;
  return (
    <span
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden rounded-[2px] bg-slate-200"
    >
      <span className={`${fill} bg-accent/40`} style={uncover(highest)} />
      <span className={`${fill} bg-accent`} style={uncover(everyone)} />
    </span>
  );
}

/** How a state looks in the map, wherever else it is counted */
export function RolloutSample(props: { state: RolloutState }) {
  return <RolloutFill rollout={SAMPLES[props.state]} />;
}

interface Group {
  label?: string;
  features: EntitySummary[];
}

type Grouping = "namespace" | "owner" | "none";

const GROUPING_LABELS: Record<Grouping, string> = {
  namespace: "By namespace",
  owner: "By owner",
  none: "Ungrouped",
};

/** Groups with names of their own, largest first, then the features outside them all */
function groupFeatures(
  features: EntitySummary[],
  grouping: Grouping,
  namespaceCharacter?: string,
): Group[] {
  if (grouping === "none") return [{ features }];
  const groups = new Map<string, EntitySummary[]>();
  const outside: EntitySummary[] = [];
  for (const feature of features) {
    const end = namespaceCharacter ? feature.key.indexOf(namespaceCharacter) : -1;
    const name =
      grouping === "owner" ? feature.owners?.[0] : feature.key.slice(0, Math.max(0, end));
    if (!name) outside.push(feature);
    else if (groups.has(name)) groups.get(name)!.push(feature);
    else groups.set(name, [feature]);
  }
  return [
    ...[...groups]
      .map(([label, grouped]) => ({ label, features: grouped }))
      .sort((a, b) => b.features.length - a.features.length || a.label.localeCompare(b.label)),
    ...(outside.length ? [{ label: "others", features: outside }] : []),
  ];
}

/** Which ways of grouping say something: more than one group, and most features in one */
function getGroupings(features: EntitySummary[], namespaceCharacter?: string): Grouping[] {
  const useful = (grouping: Grouping) => {
    const groups = groupFeatures(features, grouping, namespaceCharacter);
    const outside = groups.find((group) => group.label === "others")?.features.length || 0;
    return groups.length > 2 && outside < features.length / 2;
  };
  return [...(["namespace", "owner"] as const).filter(useful), "none"];
}

function cellSize(count: number) {
  return count > MOVING_LIMIT ? "h-3 w-3" : count > 80 ? "h-4 w-4" : "h-5.5 w-5.5";
}

/**
 * Every feature of the project as a cell filled by how far it is rolled out, in one environment
 * at a time. The whole project fits in one picture, and each cell leads to its feature.
 */
export function RolloutMap(props: {
  features: EntitySummary[];
  environments?: string[];
  namespaceCharacter?: string;
  setKey?: string;
}) {
  const { features, namespaceCharacter } = props;
  const environments = React.useMemo(
    () => orderEnvironments(props.environments),
    [props.environments],
  );
  const [environment, setEnvironment] = React.useState(environments[environments.length - 1]);
  const groupings = React.useMemo(
    () => getGroupings(features, namespaceCharacter),
    [features, namespaceCharacter],
  );
  const [grouping, setGrouping] = React.useState<Grouping>(groupings[0]);
  const [state, setState] = React.useState<RolloutState>();

  const rolloutOf = React.useCallback(
    (feature: EntitySummary) => getRollout(feature, props.environments, environment),
    [props.environments, environment],
  );
  // In the order of where rollouts end, whichever environment is shown. A feature keeps its place,
  // so going from one environment to another shows what differs rather than another picture.
  const groups = React.useMemo(() => {
    const last = environments[environments.length - 1];
    const reach = (feature: EntitySummary) => {
      const [everyone, highest] = getRollout(feature, props.environments, last);
      return everyone * 1000 + highest;
    };
    return groupFeatures(features, grouping, namespaceCharacter).map((group) => ({
      ...group,
      features: [...group.features].sort(
        (a, b) => reach(b) - reach(a) || a.key.localeCompare(b.key),
      ),
    }));
  }, [features, grouping, namespaceCharacter, environments, props.environments]);
  const counts = new Map<RolloutState, number>();
  for (const feature of features) {
    const current = getRolloutState(rolloutOf(feature));
    counts.set(current, (counts.get(current) || 0) + 1);
  }
  const size = cellSize(features.length);
  const named = groups.some((group) => group.label);

  return (
    <div className="card p-4 sm:p-5">
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
        {/* The legend counts each state, and picks one out of the picture on hover or focus */}
        <ul
          className="flex flex-1 flex-wrap gap-x-5 gap-y-1.5 py-1.5"
          onMouseLeave={() => setState(undefined)}
        >
          {ROLLOUT_STATES.filter((item) => counts.get(item.state)).map((item) => (
            <li key={item.state} onMouseEnter={() => setState(item.state)}>
              <Link
                to={`${getBasePath(props.setKey)}/features?q=${encodeURIComponent(rolloutToken(item.state, environment))}`}
                onFocus={() => setState(item.state)}
                onBlur={() => setState(undefined)}
                className="flex items-center gap-2 rounded text-ui leading-5 text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="relative h-3 w-3">
                  <RolloutSample state={item.state} />
                </span>
                <span>
                  <span className="font-medium tabular-nums text-text">
                    {counts.get(item.state)}
                  </span>{" "}
                  {item.label.charAt(0).toLowerCase() + item.label.slice(1)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <div className="flex min-h-8 items-center gap-2">
          {groupings.length > 1 && (
            <SelectMenu
              label="Group features"
              containerClassName="-ml-2"
              value={grouping}
              options={groupings.map((value) => ({ value, label: GROUPING_LABELS[value] }))}
              onChange={(value) => setGrouping(value)}
            />
          )}
          {environments.length > 3 ? (
            <SelectMenu
              label="Environment"
              align="right"
              value={environment}
              options={environments.map((value) => ({ value, label: value }))}
              onChange={setEnvironment}
              className="border border-border px-2.5 text-text hover:border-edge"
            />
          ) : (
            environments.length > 1 && (
              <Segments
                label="Environment"
                value={environment}
                options={environments.map((value) => ({ value, label: value }))}
                onChange={setEnvironment}
              />
            )
          )}
        </div>
      </div>

      <MarkField
        label={`Features by rollout${environment ? ` in ${environment}` : ""}`}
        className={
          named
            ? "mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,14.5rem),1fr))] gap-x-8 gap-y-6"
            : "mt-6"
        }
      >
        {groups.map((group) => (
          <div key={group.label || ""} className="min-w-0">
            {group.label && (
              <div className="mb-2 flex min-w-0 items-baseline gap-2 text-xs leading-4 text-muted">
                <span
                  translate="no"
                  className="min-w-0 truncate"
                  data-tip={group.label}
                  data-tip-cut=""
                >
                  {group.label}
                </span>
                <span className="tabular-nums text-faint">{group.features.length}</span>
              </div>
            )}
            <div className="flex flex-wrap content-start gap-[3px]">
              {group.features.map((feature) => {
                const rollout = rolloutOf(feature);
                const reads = lowerFirst(
                  describeFeatureRollout(feature, props.environments, environment),
                );
                return (
                  <Link
                    key={feature.key}
                    data-mark=""
                    data-tip={`${feature.key}: ${reads}`}
                    aria-label={`${feature.key}, ${reads}`}
                    tabIndex={-1}
                    to={getEntityRoute("feature", feature.key, props.setKey)}
                    className={`${MARK_CLASS} ${size} rounded-[2px] ${state && state !== getRolloutState(rollout) ? "opacity-20" : ""}`}
                  >
                    <RolloutFill rollout={rollout} moves={features.length <= MOVING_LIMIT} />
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </MarkField>
    </div>
  );
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
