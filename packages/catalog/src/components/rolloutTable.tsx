import { Link } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import { getAbsence } from "../environmentSets";
import { getRollout, orderEnvironments } from "../rolloutState";
import type { EntitySummary } from "../types";
import { describeFeatureRollout, NoRollout, RolloutValue, Ticks } from "./rollout";
import { EntityKey, getPlainLine } from "./ui";

/** Environments a row has room for: those nearest production, where a rollout ends */
const ENVIRONMENT_LIMIT = 3;

/** Production stays the longest as the table narrows */
const COLUMN_CLASSES = ["", "hidden @xl:table-cell", "hidden @4xl:table-cell"];

/**
 * A few features and how far each is rolled out in every environment, side by side, so a change
 * on its way to production reads from left to right.
 */
export function RolloutTable(props: {
  features: EntitySummary[];
  environments?: string[];
  setKey?: string;
}) {
  // One that none of these features has reached gives its column to one before it, and where they
  // end up always shows
  const shown = orderEnvironments(props.environments)
    .filter(
      (environment, index, all) =>
        index === all.length - 1 ||
        props.features.some(
          (feature) => !getAbsence(feature.versions, props.environments, environment),
        ),
    )
    .slice(-ENVIRONMENT_LIMIT);
  const columns: Array<string | undefined> = shown.length ? shown : [undefined];
  const classOf = (index: number) => COLUMN_CLASSES[columns.length - 1 - index];

  return (
    <div className="card @container overflow-hidden">
      <table className="w-full table-fixed text-left text-[13px] leading-5">
        <thead>
          <tr className="caption border-b border-border">
            <th scope="col" className="py-2 pl-4 pr-4">
              Feature
            </th>
            {columns.map((environment, index) => (
              <th
                key={environment || ""}
                scope="col"
                translate="no"
                className={`w-39 truncate py-2 pr-4 @2xl:w-44 ${classOf(index)}`}
              >
                {environment || "Rollout"}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {props.features.map((feature) => (
            <tr key={feature.key} className="group/row relative transition-colors hover:bg-raised">
              <td className="py-2.5 pl-4 pr-4 align-top">
                {/* The link covers the row, and the cells above it keep their own hover text */}
                <Link
                  to={getEntityRoute("feature", feature.key, props.setKey)}
                  className="block font-mono text-text outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                >
                  <EntityKey value={feature.key} />
                </Link>
                {feature.description && (
                  <span className="block truncate text-xs leading-5 text-muted">
                    {getPlainLine(feature.description)}
                  </span>
                )}
              </td>
              {columns.map((environment, index) => {
                const rollout = getRollout(feature, props.environments, environment);
                const absence = getAbsence(feature.versions, props.environments, environment);
                return (
                  <td
                    key={environment || ""}
                    title={describeFeatureRollout(feature, props.environments, environment)}
                    className={`py-2.5 pr-4 align-top ${classOf(index)}`}
                  >
                    <span className="flex h-5 items-center gap-2.5">
                      {absence ? (
                        <NoRollout absence={absence} />
                      ) : (
                        <>
                          <Ticks
                            everyone={rollout[0]}
                            highest={rollout[1]}
                            className="@2xl:h-3 @2xl:[--tick:3px]"
                          />
                          <RolloutValue rollout={rollout} />
                        </>
                      )}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
