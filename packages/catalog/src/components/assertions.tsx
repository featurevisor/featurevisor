import * as React from "react";
import { Link, useLocation } from "react-router-dom";
import type { Test, TestCheck } from "@featurevisor/types";

import { Editable, useEditorial, type Path } from "../editable";
import {
  getTestCheckDisplayLabel,
  getTestCheckPath,
  getTestCheckPermalink,
  getTestValuePresence,
  type TestCheckPathPart,
} from "../testModel";
import { DEFAULTS, EXPECTED, takePart, type PartOf } from "./assertionParts";
import { CheckSentence, getCheckLogic } from "./checkSentence";
import { Icon } from "./icons";
import { NothingYet } from "./issueValues";
import { useRowKeys } from "./rowKeys";
import { LabelValueBadge, MarkdownContent } from "./ui";
import { ValueParts } from "./value";
import { isEntries } from "./valueShape";

type Assertion = Record<string, unknown>;

/** Where the checks of an assertion are, for a link to each */
export interface CheckLinks {
  testKey: string;
  assertionLabel: string;
  selectedPermalink?: string;
  setKey?: string;
  /** What a check is of that names no variable */
  ownerVariable?: string;
  parentLabel?: string;
  parentPath?: TestCheckPathPart[];
}

export const getAssertionElementId = (permalink: string) =>
  `assertion-${encodeURIComponent(permalink)}`;

const isEmpty = (value: unknown) => isEntries(value) && Object.keys(value).length === 0;
/** Narrow enough to stand beside another, as all but a table of several things is */
const isNarrow = (value: unknown): boolean =>
  Array.isArray(value)
    ? !value.some(isEntries)
    : !isEntries(value) || Object.values(value).every(isNarrow);

/**
 * One situation and what is expected of it, whatever the spec is for: what it is evaluated with
 * beside what that comes to, then all else that it says. An instance that goes on from it, as its
 * `child`, says the same things.
 */
export function AssertionContent(props: {
  test: Test;
  assertion: Assertion;
  at: Path;
  links: CheckLinks;
  isChild?: boolean;
}) {
  const { test, assertion, at, links, isChild } = props;
  const isEditorial = useEditorial();
  const isOfSchema = "schema" in test;
  const [given, title] = isOfSchema ? ["value", "Value"] : ["context", "Context"];
  const facts = isChild
    ? []
    : Object.entries({
        environment: "Environment",
        target: "Target",
        at: "feature" in test ? "Bucket" : "Bucket in features",
      }).filter(([name]) => assertion[name] !== undefined);
  const hasGiven = isOfSchema || !isEmpty(assertion[given] ?? {});
  // Who edits it sees where it is said that there is nothing
  const saysNoContext = !isOfSchema && !hasGiven && !isEditorial;
  const { children, ...own } = assertion as { checks?: TestCheck[]; children?: Assertion[] };
  // All that a scenario and those that go on from it are for, so there is always a place for one
  const checks = own.checks ?? (isEditorial && "scenario" in test ? [] : undefined);
  const childKeys = useRowKeys(children || []);
  const part = { assertion, at };

  return (
    <>
      {(facts.length > 0 || saysNoContext) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {facts.map(([name, label]) => (
            <LabelValueBadge
              key={name}
              label={label}
              value={
                <Editable kind="assertion" at={at} of={name} label={label.toLowerCase()} inLine>
                  {`${assertion[name]}${name === "at" ? "%" : ""}`}
                </Editable>
              }
              compact
            />
          ))}
          {saysNoContext && <LabelValueBadge label="Context" value="none" compact />}
        </div>
      )}
      {isOfSchema && !isEmpty(assertion.context ?? {}) && (
        <Part {...part} title="Context" of="context" />
      )}
      {isOfSchema && <Beforehand {...part} />}
      <GivenAndExpected
        given={hasGiven || isEditorial ? <Part {...part} title={title} of={given} /> : null}
        expected={<Part {...part} title="Expected" of={EXPECTED} />}
        isNarrow={isNarrow(assertion[given]) && isNarrow(takePart(assertion, EXPECTED))}
        hasExpected={!isEmpty(takePart(assertion, EXPECTED)) || (isEditorial && !checks)}
      />
      {Array.isArray(checks) && (
        <section className="min-w-0">
          <h4 className="caption mb-1.5">Checks</h4>
          <CheckList {...links} checks={checks} at={[...at, "checks"]} />
        </section>
      )}
      <Part {...part} title="Defaults" of={DEFAULTS} />
      {!isOfSchema && <Beforehand {...part} />}
      {Array.isArray(children) && (children.length > 0 || isEditorial) && (
        <section className="space-y-3 border-t border-border pt-4">
          <h4 className="caption">Child instances</h4>
          <div className="space-y-5">
            {children.map((child, index) => {
              const childAt = [...at, "children", index];
              const { description } = child;
              return (
                <Editable key={childKeys[index]} kind="row" at={childAt} what="child">
                  <div className="space-y-3 border-l border-edge pl-4">
                    <div className="text-xs leading-5 text-muted">
                      <span className="font-medium">Child {index + 1}</span>
                      <Editable
                        kind="text"
                        at={[...childAt, "description"]}
                        label="description"
                        block
                      >
                        {typeof description === "string" && description && (
                          <MarkdownContent value={description} quiet />
                        )}
                      </Editable>
                    </div>
                    <AssertionContent
                      test={test}
                      assertion={child}
                      at={childAt}
                      links={{ ...links, parentPath: [["child", index]] }}
                      isChild
                    />
                  </div>
                </Editable>
              );
            })}
          </div>
          <Editable kind="add" at={[...at, "children"]} what="child" />
        </section>
      )}
    </>
  );
}

/** What goes in, and what comes out of it beside that where both are narrow */
function GivenAndExpected(props: {
  given: React.ReactNode;
  expected: React.ReactNode;
  isNarrow: boolean;
  hasExpected: boolean;
}) {
  const { given, expected, hasExpected } = props;
  const ref = React.useRef<HTMLDivElement | null>(null);
  // Nothing goes elsewhere while it is being changed, whatever it comes to have in it
  const kept = React.useRef(props.isNarrow);
  if (!ref.current?.querySelector("[data-open]")) kept.current = props.isNarrow;
  if (!given && !hasExpected) return null;
  const isBeside = kept.current && Boolean(given) && hasExpected;
  return (
    <div ref={ref} className={`grid gap-x-8 gap-y-4 ${isBeside ? "@3xl:grid-cols-2" : ""}`}>
      {given}
      {hasExpected && expected}
    </div>
  );
}

/** What is set before any rule is looked at */
function Beforehand(props: { assertion: Assertion; at: Path }) {
  return (
    <>
      <Part {...props} title="Sticky features" of="stickyFeatures" />
      <Part {...props} title="Sticky variables" of="stickyVariables" />
    </>
  );
}

/** A part under its title, which is only there where it says anything */
function Part(props: { assertion: Assertion; at: Path; title: string; of: PartOf }) {
  const { assertion, at, title, of } = props;
  const value = takePart(assertion, of);
  const isAlwaysThere = of === "context" || of === "value" || of === EXPECTED;
  if (!isAlwaysThere && (value === undefined || (typeof of !== "string" && isEmpty(value)))) {
    return null;
  }
  return (
    <section className="min-w-0">
      <div className="part-title mb-1.5 flex items-center gap-1">
        <h4 className="caption">{title}</h4>
        {/* A value that is one thing says no more than that */}
        {(of !== "value" || isEntries(value)) && <Editable kind="more" at={at} of={of} />}
      </div>
      <Editable kind="assertion" at={at} of={of} label={title.toLowerCase()}>
        {of === "context" && isEmpty(value ?? {}) ? (
          <span className="block text-xs leading-6 text-faint">none</span>
        ) : of === EXPECTED && isEmpty(value) ? (
          <span className="block text-xs leading-6">
            <NothingYet />
          </span>
        ) : getTestValuePresence(value) === "missing" ? (
          <span className="block text-xs leading-6 text-faint">not set</span>
        ) : (
          <div className="text-xs leading-6">
            <ValueParts value={value} />
          </div>
        )}
      </Editable>
    </section>
  );
}

/** Checks as an indented outline. Each line reads as a sentence and groups indent their children. */
function CheckList(props: CheckLinks & { checks: TestCheck[]; at: Path }) {
  const { checks, at, ...links } = props;
  const rowKeys = useRowKeys(checks);
  return (
    <>
      <div role="list" className="-mx-2.5 space-y-0.5">
        {checks.map((check, index) => {
          const label = getTestCheckDisplayLabel(check, index, links.parentLabel);
          const checkPath = getTestCheckPath(check, index, links.parentPath);
          const permalink = getTestCheckPermalink(links.testKey, links.assertionLabel, checkPath);
          const selected = links.selectedPermalink === permalink;
          const logic = getCheckLogic(check);
          const checkAt = [...at, index];

          return (
            <Editable key={rowKeys[index]} kind="row" at={checkAt} what="check">
              <div
                role="listitem"
                id={getAssertionElementId(permalink)}
                aria-current={selected ? "true" : undefined}
                className="scroll-mt-6"
              >
                <div
                  className={[
                    "group flex min-w-0 items-start justify-between gap-3 rounded-md px-2.5 py-0.5 pr-[calc(0.625rem+var(--menu,0rem))]",
                    selected ? "bg-accent-surface ring-1 ring-accent" : "hover:bg-raised/60",
                  ].join(" ")}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-ui leading-6">
                      {check.key && (
                        <span className="font-mono text-xs text-faint [overflow-wrap:anywhere]">
                          <Editable kind="name" at={checkAt} what="check">
                            {check.key}
                          </Editable>
                        </span>
                      )}
                      <Editable kind="check" at={checkAt} ownerVariable={links.ownerVariable}>
                        <CheckSentence
                          check={check}
                          ownerVariable={links.ownerVariable}
                          setKey={links.setKey}
                        />
                      </Editable>
                    </div>
                    <Editable
                      kind="text"
                      at={[...checkAt, "description"]}
                      label="description"
                      block
                    >
                      {check.description && <MarkdownContent value={check.description} quiet />}
                    </Editable>
                  </div>
                  <TestPermalink permalink={permalink} label={label} kind="check" />
                </div>
                {logic && (
                  <div className="ml-4 border-l border-border pl-4.5">
                    <CheckList
                      {...links}
                      checks={logic.checks}
                      at={[...checkAt, logic.operator]}
                      parentLabel={label}
                      parentPath={checkPath}
                    />
                  </div>
                )}
              </div>
            </Editable>
          );
        })}
      </div>
      {/* What is one more of a group is offered by that, unless it has none yet */}
      {(!links.parentLabel || checks.length === 0) && <Editable kind="add" at={at} what="check" />}
    </>
  );
}

export function TestPermalink(props: {
  permalink: string;
  label: string;
  kind: "assertion" | "case" | "check";
}) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  search.set("assertion", props.permalink);

  return (
    <Link
      to={{ pathname: location.pathname, search: `?${search.toString()}` }}
      aria-label={`Link to ${props.kind} ${props.label}`}
      data-tip={`Link to this ${props.kind}`}
      className="inline-flex rounded p-1 text-faint opacity-100 transition-[opacity,color] hover:text-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:opacity-0 md:group-hover:opacity-100"
    >
      <Icon name="link" className="h-3.5 w-3.5" />
    </Link>
  );
}
