import * as React from "react";
import { Link } from "react-router-dom";
import type { Test } from "@featurevisor/types";
import { getEntityRoute, entityLabels } from "../entityTypes";
import { getTestReferences, type TestEntityReference } from "../testReferences";
import type { EntityDetail } from "../types";
import { Icon, KindIcon } from "./icons";
import { EntityKey } from "./ui";

export function getTestCheckRoute(key: string, permalink: string, setKey?: string) {
  return `${getEntityRoute("test", key, setKey)}?${new URLSearchParams({ assertion: permalink })}`;
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "54 checks across 18 cases" reads better than a bare count that dwarfs the case count. */
export function describeCheckCount(checks: number, cases: number, caseNoun: string) {
  return cases > 1
    ? `${plural(checks, "check")} across ${plural(cases, caseNoun)}`
    : plural(checks, "check");
}

interface ReferencesOf {
  test: Test;
  /** Only those to it, on its own page */
  entity?: { type: string; key: string };
}

/** What a spec refers to besides what it is for, by definition */
function groupReferences({ test, entity }: ReferencesOf) {
  const groups = new Map<string, Map<string, TestEntityReference>>();
  for (const reference of getTestReferences(test)) {
    if (entity && (reference.type !== entity.type || reference.key !== entity.key)) continue;
    const id = JSON.stringify([reference.type, reference.key]);
    const group = groups.get(id) || new Map<string, TestEntityReference>();
    // One check can refer to the same entity through both operands.
    group.set(JSON.stringify([reference.permalink, reference.reason]), reference);
    groups.set(id, group);
  }
  // A spec that simply belongs to its entity needs no explanation: on the entity's page
  // it is obvious, and on the spec's own page the header already names the entity.
  return [...groups.values()].every((group) =>
    [...group.values()].every((reference) => !reference.permalink && /own/i.test(reference.reason)),
  )
    ? undefined
    : groups;
}

export const hasReferences = (of: ReferencesOf) => groupReferences(of) !== undefined;

export function TestReferences(props: ReferencesOf & { setKey?: string }) {
  const groups = groupReferences(props);
  if (!groups) return null;
  return (
    <section className="space-y-3">
      <h3
        className={props.entity ? "caption" : "section-title"}
        data-tip="Declared references, not test results or proof of coverage"
      >
        {props.entity ? "Referenced here through" : "What it checks"}
      </h3>
      <ul className="card @container divide-y divide-border">
        {[...groups.entries()].map(([id, group]) => (
          <ReferenceRow
            key={id}
            references={[...group.values()]}
            test={props.test}
            named={!props.entity}
            setKey={props.setKey}
          />
        ))}
      </ul>
    </section>
  );
}

/** A definition a spec refers to: how, and in how many checks, which open below it */
function ReferenceRow(props: {
  references: TestEntityReference[];
  test: Test;
  /** Whether to say which definition, which its own page need not */
  named: boolean;
  setKey?: string;
}) {
  const { references, test } = props;
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const [first] = references;
  const checks = references.filter((reference) => reference.permalink);
  const isScenario = "scenario" in test;
  const hasCases =
    isScenario || (test.assertions as Array<{ matrix?: unknown }>).some(({ matrix }) => matrix);
  const testKey = test.key || (isScenario ? test.scenario : "");

  return (
    <li className="px-4 py-2.5 text-ui leading-5">
      <div className="grid gap-x-6 gap-y-0.5 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_14rem]">
        {props.named && (
          <Link
            className="group flex min-w-0 items-start gap-2 rounded outline-none focus-visible:ring-2 focus-visible:ring-accent"
            to={getEntityRoute(first.type, first.key, props.setKey)}
          >
            <KindIcon kind={first.type} className="mt-0.5 h-4 w-4 text-faint" />
            <span className="sr-only">{entityLabels[first.type].singular} </span>
            <span className="min-w-0 font-mono text-text group-hover:text-primary group-hover:underline">
              <EntityKey value={first.key} />
            </span>
          </Link>
        )}
        <span className={`text-muted ${props.named ? "@max-3xl:pl-6" : "@3xl:col-span-2"}`}>
          {[...new Set(references.map((reference) => reference.reason))].join(" · ")}
        </span>
        {checks.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className={`flex cursor-pointer items-center gap-1.5 justify-self-start rounded-sm text-left text-xs text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-accent @3xl:justify-self-end ${props.named ? "@max-3xl:ml-6" : ""}`}
          >
            {describeCheckCount(
              new Set(checks.map((reference) => reference.permalink)).size,
              new Set(checks.map((reference) => reference.caseLabel)).size,
              hasCases ? "case" : "assertion",
            )}
            <Icon
              name="chevronDown"
              className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      </div>
      {checks.length > 0 && (
        <ul
          id={listId}
          hidden={!open}
          className={`space-y-1 pb-1 pt-2 ${props.named ? "pl-6" : ""}`}
        >
          {checks.map((reference, index) => (
            <li key={index}>
              <Link
                className="text-xs text-muted hover:text-primary hover:underline"
                to={getTestCheckRoute(testKey, reference.permalink!, props.setKey)}
              >
                {isScenario ? "Case" : "Assertion"} {reference.caseLabel} · {reference.checkLabel}:{" "}
                {reference.reason}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function RelatedScenarios(props: {
  scenarios: NonNullable<EntityDetail["relatedScenarios"]>;
  setKey?: string;
}) {
  if (!props.scenarios.length) return null;
  return (
    <details className="card p-4">
      <summary className="cursor-pointer text-ui font-medium">
        Related tests through dependencies ({props.scenarios.length})
      </summary>
      <p className="mt-3 text-ui text-muted">
        These scenarios test features or variables that use this segment, and these segment specs
        test segments built on it. They contain no explicit check for this segment and do not prove
        it was evaluated.
      </p>
      <ul className="mt-4 space-y-4">
        {props.scenarios.map((scenario) => (
          <li key={scenario.key} className="space-y-1">
            <Link
              className="font-mono text-ui text-primary hover:underline [overflow-wrap:anywhere]"
              to={getEntityRoute("test", scenario.key, props.setKey)}
            >
              {scenario.key}
            </Link>
            <div className="flex flex-wrap gap-2 text-xs text-muted">
              <span>Through:</span>
              {scenario.via.map((entity) => (
                <Link
                  key={JSON.stringify(entity)}
                  className="text-primary hover:underline"
                  to={getEntityRoute(entity.type, entity.key, props.setKey)}
                >
                  {entityLabels[entity.type].singular}: {entity.key}
                </Link>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
