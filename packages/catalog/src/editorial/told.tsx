import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { Link } from "react-router-dom";

import { DifferenceLines } from "../components/compactValue";
import { Icon, KindIcon } from "../components/icons";
import { BUTTON_CLASS, Message } from "../components/ui";
import { getDifferences, readJson } from "../components/valueShape";
import { useCatalog } from "../context/CatalogContext";
import { definitionOf, idOf, type Definition } from "./client";
import { tellPath } from "./diff";
import { fromPointer } from "./patch";
import { getTabOf, toPlace } from "./problems";
import { getRoute } from "./routes";
import { drafts, openAt, useEntry } from "./state";
import { changeAt, equal, getAt, type Value } from "./values";

/** To somewhere that is named in the bar */
export const WAY_CLASS =
  "min-w-0 rounded-sm font-mono text-muted underline decoration-line underline-offset-2 outline-none [overflow-wrap:anywhere] hover:text-text hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent";

/** The way to a definition, and to a place in it: its tab, or in a test the assertion itself */
export function Way(props: { to: Definition; path?: string; children?: React.ReactNode }) {
  const { to, path } = props;
  const { manifest } = useCatalog();
  const { kind, key, set } = to;
  const [, assertion] = /^\/assertions\/(@?[^/]+)/.exec(path || "") || [];
  const isTest = kind === "test" || kind === "scenario";
  return (
    <Link
      to={getRoute(kind, key, manifest.sets ? set : undefined) + getTabOf(kind, path)}
      onClick={(event) => {
        if (!isTest || assertion === undefined || event.metaKey || event.ctrlKey) return;
        const place = toPlace(drafts.get(to)?.file?.value, `/assertions/${assertion}`);
        openAt(kind === "scenario" ? [] : (place ?? ["assertions", Number(assertion) || 0]));
      }}
      className="group/way inline-flex min-w-0 items-baseline gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <KindIcon kind={isTest ? "test" : kind} className="h-3.5 w-3.5 self-center text-faint" />
      <span className={`${WAY_CLASS} group-hover/way:text-text`}>{props.children ?? key}</span>
    </Link>
  );
}

/** How many definitions are named for one thing that is wrong with them */
export const MOST_USERS = 12;

/** The definitions that problems are about, each once */
export function getUsers(issues: InstructionIssue[]): Definition[] {
  const users = issues.flatMap((issue) => definitionOf(issue) || []);
  return [...new Map(users.map((user) => [idOf(user), user])).values()];
}

/** What would be wrong with other definitions, said once for all that it is said of */
export function Elsewhere(props: { issues: InstructionIssue[]; set?: string }) {
  const messages = [...new Set(props.issues.map(({ message }) => message))];
  return messages.map((message) => {
    const issues = props.issues.filter((issue) => issue.message === message);
    const users = getUsers(issues);
    return (
      <Told key={message} tone="text-danger">
        <Message>{message}</Message>
        <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs leading-5">
          {users.slice(0, MOST_USERS).map((user) => (
            <Way
              key={idOf(user)}
              to={{ ...user, set: props.set }}
              path={issues.find((issue) => idOf(definitionOf(issue)!) === idOf(user))?.path}
            />
          ))}
          {users.length > MOST_USERS && (
            <span className="text-faint">and {users.length - MOST_USERS} more</span>
          )}
        </span>
      </Told>
    );
  });
}

/** What a test expects of an object is told as text, where its file has the object itself */
const asIn = (value: unknown, said: unknown) =>
  typeof value === "string" ? said : (readJson(said) ?? said);

/** How many of the ways in which a value is not what a test expects are told */
const MOST_DIFFERENCES = 3;

/**
 * A test that would fail: which one, and what it expects beside what it would get. What was meant
 * to change is what it expects from now on with a press.
 */
export function Failing(props: { of: Definition; issue: InstructionIssue }) {
  const { of: definition, issue } = props;
  const { path = "", message, details = {} } = issue;
  const test = { ...definitionOf(issue)!, set: definition.set };
  const entry = useEntry(test);
  const file = entry?.draft?.value ?? entry?.file?.value;
  const place = toPlace(file, path);
  const now = place && getAt(file, place);
  const [expected, actual] = [asIn(now, details.expected), asIn(now, details.actual)];
  const canCompare = "expected" in details && actual !== undefined;
  const lines = (value: unknown, other: unknown) => (
    <DifferenceLines differences={getDifferences(value, other)} most={MOST_DIFFERENCES} />
  );
  // One that a matrix fills in expects several things at once, and has to be looked at
  const canExpect = canCompare && now !== undefined && equal(now, expected);

  // It was checked without its file being here
  React.useEffect(() => drafts.watch(test), [idOf(test)]);

  return (
    <Told tone="text-warning" as="div">
      <p>
        <Message>{message}</Message>
      </p>
      {canCompare && (
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-xs leading-5">
          <dt className="text-faint">expects</dt>
          <dd className="min-w-0">{lines(expected, actual)}</dd>
          <dt className="text-faint">would get</dt>
          <dd className="min-w-0">{lines(actual, expected)}</dd>
        </dl>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5">
        <Way to={test} path={path}>
          {[test.key, tellPath(fromPointer(path).slice(2))].filter(Boolean).join(" › ")}
        </Way>
        {canExpect && (
          <button
            type="button"
            data-tip="It is saved along with what you changed"
            onClick={() =>
              drafts.change(test, (value) => changeAt(value, place!, () => actual) as Value)
            }
            className={`${BUTTON_CLASS} ml-auto`}
          >
            Expect that instead
          </button>
        )}
      </div>
    </Told>
  );
}

export function Told(props: {
  tone: string;
  path?: string;
  as?: "p" | "div";
  children: React.ReactNode;
}) {
  const { as: Box = "p" } = props;
  const Inner = Box === "p" ? "span" : "div";
  return (
    <Box className="flex gap-2.5 px-4 pb-2.5 text-ui leading-5">
      <Icon name="warning" className={`mt-0.5 h-4 w-4 ${props.tone}`} />
      <Inner className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {props.children}
        {props.path && (
          <span className="block font-mono text-xs text-faint">
            {props.path.startsWith("/") ? tellPath(fromPointer(props.path)) : props.path}
          </span>
        )}
      </Inner>
    </Box>
  );
}
