import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { Link } from "react-router-dom";

import { DifferenceLines } from "../components/compactValue";
import { Icon, KindIcon } from "../components/icons";
import { BUTTON_CLASS, Message } from "../components/ui";
import { getDifferences, readJson } from "../components/valueShape";
import { useCatalog } from "../context/CatalogContext";
import { joinWords } from "../environmentSets";
import { useCatalogIndex } from "../useCatalogIndex";
import { definitionOf, idOf, type Definition } from "./client";
import { readDiff, tellPath } from "./diff";
import { listIssues, tellFailure, toExpected, toTold } from "./failures";
import { ICON_BUTTON_CLASS } from "./parts";
import { fromPointer } from "./patch";
import { getTabOf, toPlace } from "./problems";
import { getRoute } from "./routes";
import { drafts, openAt, useEntries } from "./state";
import { changeAt, equal, getAt, plural, type Value } from "./values";

/** To somewhere that is named in the bar */
export const WAY_CLASS =
  "min-w-0 rounded-sm font-mono text-muted underline decoration-line underline-offset-2 outline-none [overflow-wrap:anywhere] hover:text-text hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent";

/** The way to a definition, and to a place in it: its tab, or in a test the assertion itself */
export function Way(props: {
  to: Definition;
  path?: string;
  /** As the words around it, rather than by a name */
  isPlain?: boolean;
  children?: React.ReactNode;
}) {
  const { to, path, isPlain } = props;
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
      {!isPlain && (
        <KindIcon kind={isTest ? "test" : kind} className="h-3.5 w-3.5 self-center text-faint" />
      )}
      <span
        className={`${WAY_CLASS} group-hover/way:text-text ${isPlain ? "!font-sans !text-text" : ""}`}
      >
        {props.children ?? key}
      </span>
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

/** What a test expects, and what it would get, as far as its file has been read */
function readFailure({ set }: Definition, issue: InstructionIssue) {
  const { path = "", details = {} } = issue;
  const test = { ...definitionOf(issue)!, set };
  const entry = drafts.get(test);
  const file = entry?.draft?.value ?? entry?.file?.value;
  const place = toPlace(file, path);
  const now = place && getAt(file, place);
  const [expected, actual] = [asIn(now, details.expected), asIn(now, details.actual)];
  const told = tellFailure(issue);
  const canCompare = "expected" in details && actual !== undefined;
  const wanted = canCompare ? toExpected(told.field, expected, actual) : undefined;
  return {
    ...told,
    test,
    path,
    canCompare,
    expects: toTold(told.field, expected),
    gets: toTold(told.field, wanted ?? actual),
    issues: listIssues(issue),
    // One that a matrix fills in expects several things at once, and has to be looked at
    canExpect: wanted !== undefined && now !== undefined && equal(now, expected),
    expect: (value: Value) => changeAt(value, place!, () => wanted) as Value,
  };
}

type Failure = ReturnType<typeof readFailure>;

/** Has some of what tests would get be what they expect, all in one step */
function expectInstead(failures: Failure[]) {
  const tests = new Map(failures.map(({ test }) => [idOf(test), test]));
  drafts.changeAll(
    [...tests].map(([id, test]) => [
      test,
      (value) =>
        failures
          .filter((each) => idOf(each.test) === id)
          .reduce((rest, { expect }) => expect(rest), value),
    ]),
  );
}

/** The next one to look at has the keyboard, and after all of them what saves it */
function goOnFrom(button: HTMLElement) {
  const bar = button.closest(".save-bar");
  const all = [...(bar?.querySelectorAll<HTMLElement>("[data-expects=one]") ?? [])];
  const at = all.indexOf(button);
  const next = at === -1 ? undefined : (all[at + 1] ?? all[at - 1]);
  (next ?? bar?.querySelector<HTMLElement>("[data-saves]"))?.focus({ preventScroll: true });
}

/** How many of the ways in which a value is not what a test expects are told */
const MOST_DIFFERENCES = 3;

/**
 * The tests that would fail, each once with all that it expects and would get instead. What was
 * meant to change is what they expect from now on with a press: one of it, or all there is.
 */
export function Failures(props: { of: Definition; issues: InstructionIssue[] }) {
  const { of, issues } = props;
  const tests = [
    ...new Map(
      issues.map((issue) => readFailure(of, issue).test).map((each) => [idOf(each), each]),
    ).values(),
  ];
  useEntries(tests);
  // They were checked without their files being here
  React.useEffect(() => {
    const leave = tests.map((test) => drafts.watch(test));
    return () => leave.forEach((each) => each());
  }, [tests.map(idOf).join("\n")]);
  if (issues.length === 0) return null;

  const all = issues.map((issue) => readFailure(of, issue));
  const able = all.filter(({ canExpect }) => canExpect);
  const cases = new Map<string, Failure[]>();
  for (const each of all) {
    const id = `${idOf(each.test)} ${each.title}`;
    cases.set(id, [...(cases.get(id) ?? []), each]);
  }
  const lines = (value: unknown, other: unknown) => (
    <DifferenceLines differences={getDifferences(value, other)} most={MOST_DIFFERENCES} />
  );

  return (
    <div className="px-4 pb-3 text-ui leading-5">
      <div className="grid grid-cols-[1rem_fit-content(9rem)_fit-content(45%)_minmax(0,1fr)_1.5rem] gap-x-3">
        {[...cases].map(([id, failures], index) => (
          <React.Fragment key={id}>
            <Icon
              name="warning"
              className={`mt-0.5 h-4 w-4 text-warning ${index > 0 ? "mt-3.5" : ""}`}
            />
            <h3 className={`col-span-4 min-w-0 pb-0.5 ${index > 0 ? "pt-3" : ""}`}>
              <Way to={failures[0].test} path={failures[0].path} isPlain>
                {failures[0].title}
              </Way>
            </h3>
            {failures.map((failure, position) => (
              <div
                key={position}
                className="group/failure col-span-4 col-start-2 grid grid-cols-subgrid rounded text-xs leading-5"
              >
                <span className="py-0.5 font-mono text-muted [overflow-wrap:anywhere]">
                  {failure.name}
                </span>
                {failure.canCompare ? (
                  <>
                    <span className="min-w-0 py-0.5">
                      <span className="sr-only">expects </span>
                      {lines(failure.expects, failure.gets)}
                    </span>
                    <span className="relative min-w-0 py-0.5 pl-6">
                      <span aria-hidden="true" className="absolute left-0 text-faint">
                        →
                      </span>
                      <span className="sr-only">, would get </span>
                      {lines(failure.gets, failure.expects)}
                      {failure.issues.map((each) => (
                        <span key={each} className="block text-muted [overflow-wrap:anywhere]">
                          {each}
                        </span>
                      ))}
                    </span>
                  </>
                ) : (
                  <span className="col-span-2 min-w-0 whitespace-pre-line py-0.5 text-text [overflow-wrap:anywhere]">
                    <Message>{failure.message}</Message>
                  </span>
                )}
                {failure.canExpect && able.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Expect that of ${failure.name} instead`}
                    data-tip="Expect that instead"
                    data-expects="one"
                    onClick={(event) => {
                      goOnFrom(event.currentTarget);
                      expectInstead([failure]);
                    }}
                    className={ICON_BUTTON_CLASS}
                  >
                    <Icon name="check" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>
      {able.length > 0 && (
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            data-tip={`${able.length > 1 ? "They are" : "It is"} saved along with what you changed`}
            onClick={(event) => {
              goOnFrom(event.currentTarget);
              expectInstead(able);
            }}
            className={BUTTON_CLASS}
          >
            Expect {able.length > 2 ? `all ${able.length}` : able.length > 1 ? "both" : "that"}{" "}
            instead
          </button>
        </div>
      )}
    </div>
  );
}

/** What of a definition says nothing of who gets what: its description, its tags and its notes */
const IS_ASIDE = /^[-+]\s*(#.*|(description|deprecated|promotable):.*)?$/;

/** How far a change goes, of what others go by, and the way to who they are */
export function Reach(props: { of: Definition; diff?: string; onLeave?: () => void }) {
  const { of, diff = "" } = props;
  const { manifest } = useCatalog();
  const setKey = manifest.sets ? of.set : undefined;
  const isShared = of.kind === "segment" || of.kind === "schema";
  const { index } = useCatalogIndex(setKey, isShared);
  const lines = isShared ? readDiff(diff).flatMap((hunk) => hunk.lines) : [];
  if (!lines.some((line) => line[0] !== " " && !IS_ASIDE.test(line))) return null;
  const users = index?.entities[of.kind as "segment"].find(({ key }) => key === of.key);
  const [features, variables] = [users?.usedInFeatureCount, users?.usedInVariableCount];
  const reached = [
    features && plural(features, "feature"),
    variables && plural(variables, "variable"),
  ].filter(Boolean) as string[];
  if (reached.length === 0) return null;
  return (
    <p className="flex gap-3 px-4 pb-2.5 text-ui leading-5">
      <KindIcon kind={of.kind as "segment"} className="mt-0.5 h-4 w-4 shrink-0 text-faint" />
      <span className="min-w-0 flex-1 text-text">
        Goes for{" "}
        <Link
          to={`${getRoute(of.kind, of.key, setKey)}/usage`}
          onClick={props.onLeave}
          className={`${WAY_CLASS} !font-sans !text-text`}
        >
          {joinWords(reached)}
        </Link>
        , directly or through others
      </span>
    </p>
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
    <Box className="flex gap-3 px-4 pb-2.5 text-ui leading-5">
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
