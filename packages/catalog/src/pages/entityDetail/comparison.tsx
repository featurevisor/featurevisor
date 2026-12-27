import * as React from "react";

import { EmptyState, EntityKey } from "../../components/ui";
import { CompactValue } from "../../components/compactValue";
import { fitsCell } from "../../components/valuePieces";
import { getSettings, type Setting } from "../../components/changes";
import { MutationView, useDefinition } from "../../components/mutations";
import { ValueView } from "../../components/value";
import { useConditionLine } from "../../components/trees";
import { formatPercentage, Ticks } from "../../components/rollout";
import { getInheritedFrom, type InheritEnvironments } from "../../environmentInheritance";

type Row = Record<string, unknown>;
type Kind = "rules" | "force" | "overrides";

/** One thing an entry says, compared with what its counterpart says about the same */
interface Property {
  id: string;
  label: React.ReactNode;
  value: unknown;
  content: React.ReactNode;
}

const NOUNS: Record<Kind, string> = {
  rules: "rules",
  force: "force entries",
  overrides: "overrides",
};

const isSame = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const asRecord = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};

/** The entries of a list, or none where there is none */
const listRows = (value: unknown) => (Array.isArray(value) ? value : []) as Row[];

/** Descriptions are documentation, not behaviour, so they never count as a difference */
const getBehaviour = (row: Row): Row => ({
  ...row,
  description: undefined,
  overrides: row.overrides && listRows(row.overrides).map(getBehaviour),
});

/** Breaks between words, and within a key only where the key does not fit a line of its own */
function Conditions(props: { value: unknown }) {
  const words = (useConditionLine()(props.value) ?? "No conditions").split(" ");
  return (
    <>
      {words.map((word, index) => (
        <React.Fragment key={index}>
          {index > 0 && " "}
          <span className="inline-block max-w-full">
            <EntityKey value={word} />
          </span>
        </React.Fragment>
      ))}
    </>
  );
}

function Value(props: { value: unknown }) {
  return fitsCell(props.value) ? (
    <CompactValue value={props.value} />
  ) : (
    <ValueView value={props.value} />
  );
}

const Name = (props: { children: React.ReactNode }) => (
  <code className="font-mono text-xs [overflow-wrap:anywhere]">{props.children}</code>
);

/** What a variable is set to: all of it, parts of it, or both */
function Entries(props: { of: string; entries: Setting["entries"] }) {
  const whole = props.entries.find(({ path }) => path === "");
  const changes = props.entries.filter(({ path }) => path !== "");
  return (
    <>
      {whole && <Value value={whole.value} />}
      {changes.length > 0 && (
        <MutationView
          value={Object.fromEntries(changes.map(({ path, value }) => [path, value]))}
          variable={props.of}
        />
      )}
    </>
  );
}

/** What decides the variation: one, weights of its own, or neither, which leaves it to the feature */
function Allocation(props: { row: Row }) {
  const { variation, variationWeights } = props.row;
  if (variation !== undefined) return <Name>{String(variation)}</Name>;
  if (!variationWeights) return <>From the feature’s weights</>;
  return (
    <>
      {Object.entries(asRecord(variationWeights))
        .map(([name, weight]) => `${name} ${weight}%`)
        .join(", ")}
    </>
  );
}

// Said by the entry's own row, or below by name
const DESCRIBED = new Set([
  "key",
  "description",
  "percentage",
  "conditions",
  "enabled",
  "variation",
  "variationWeights",
  "variables",
  "value",
  "mutate",
  "variableOverrides",
  "continue",
  "overrides",
]);

/** Everything an entry says that its own row does not, in the order its tab says it */
function getProperties(row: Row, kind: Kind, other: Row | undefined, feature: unknown): Property[] {
  const properties: Property[] = [];
  const add = (id: string, label: React.ReactNode, value: unknown, content: React.ReactNode) =>
    properties.push({ id, label, value, content });

  if (kind === "rules" && row.conditions !== undefined)
    add("conditions", "Conditions", row.conditions, <Conditions value={row.conditions} />);
  if (typeof row.enabled === "boolean")
    add("enabled", "Enabled", row.enabled, <CompactValue value={row.enabled} />);
  if ([row, other].some((one) => one?.variation !== undefined || one?.variationWeights))
    add(
      "variation",
      "Variation",
      [row.variation, row.variationWeights],
      row.enabled === false ? null : <Allocation row={row} />,
    );

  // Variables that both sides say the same of need no more than their names
  const others = new Map(getSettings(feature, other).map((setting) => [setting.name, setting]));
  const same: string[] = [];
  for (const setting of getSettings(feature, row)) {
    const { name, entries, overrides } = setting;
    if (isSame(setting, others.get(name))) {
      same.push(name);
      continue;
    }
    if (entries.length > 0) {
      add(
        `variable ${name}`,
        <Name>{name}</Name>,
        entries,
        <Entries of={name} entries={entries} />,
      );
    }
    overrides.forEach((override, index) =>
      add(
        `override ${name} ${index}`,
        <>
          <Name>{name}</Name> override {index + 1}
        </>,
        override,
        <div className="space-y-1">
          <div>
            <Conditions value={override.conditions ?? asRecord(override).segments} />
          </div>
          {override.mutate !== undefined ? (
            <MutationView value={override.mutate} variable={name} />
          ) : (
            <Value value={override.value} />
          )}
        </div>,
      ),
    );
  }
  if (same.length > 0) add("variables", "Same variables", same, <Name>{same.join(", ")}</Name>);

  if (row.value !== undefined) add("value", "Value", row.value, <Value value={row.value} />);
  if (row.mutate !== undefined)
    add("value", "Value", { mutate: row.mutate }, <MutationView value={row.mutate} />);
  if (row.continue === true) add("continue", "Continue", true, <CompactValue value={true} />);
  for (const key of Object.keys(row))
    if (!DESCRIBED.has(key) && row[key] !== undefined)
      add(key, <Name>{key}</Name>, row[key], <Value value={row[key]} />);
  return properties;
}

/** The entries of both sides once each, those only the right one has where it has them */
export function pairKeys(left: string[], right: string[]) {
  const keys = [...left];
  let waiting: string[] = [];
  for (const key of right) {
    if (!left.includes(key)) {
      waiting.push(key);
      continue;
    }
    keys.splice(keys.indexOf(key), 0, ...waiting);
    waiting = [];
  }
  return [...keys, ...waiting];
}

/** An entry of either side with its counterpart, and those within them alike */
interface Pair {
  key: string;
  sides: [Row | undefined, Row | undefined];
  /** Where it is in the list of each side, where that is not the same among those both have */
  places?: [string, string];
  isDifferent: boolean;
  within: Pair[];
}

function pairRows(lists: [unknown, unknown]): Pair[] {
  const [left, right] = lists.map(
    (list) =>
      new Map(
        listRows(list).map((row, index) => [
          typeof row.key === "string" ? row.key : `#${index + 1}`,
          row,
        ]),
      ),
  );
  // The first match wins, so entries both sides have can differ by nothing but their order
  const shared = [left, right].map((rows) =>
    [...rows.keys()].filter((key) => left.has(key) && right.has(key)),
  );
  return pairKeys([...left.keys()], [...right.keys()]).map((key) => {
    const [a, b] = [left.get(key), right.get(key)];
    const isMoved = shared[0].indexOf(key) !== shared[1].indexOf(key);
    const place = (rows: Map<string, Row>) =>
      `${[...rows.keys()].indexOf(key) + 1} of ${rows.size}`;
    return {
      key,
      sides: [a, b],
      places: isMoved ? [place(left), place(right)] : undefined,
      isDifferent: !a || !b || isMoved || !isSame(getBehaviour(a), getBehaviour(b)),
      within: pairRows([a?.overrides, b?.overrides]),
    };
  });
}

/** One side of a property: in full ink on a wash where the other side says something else */
function Side(props: { differs: boolean; children: React.ReactNode }) {
  return (
    <div
      // As wide as what it says, except for a box, which takes the width it is given
      className={`-mx-1.5 -my-0.5 w-fit max-w-[calc(100%+0.75rem)] rounded px-1.5 py-0.5 text-ui leading-5 [overflow-wrap:anywhere] has-[.well,ol]:w-auto has-[.well,ol]:@container ${
        props.differs ? "bg-accent/10 text-text" : "text-muted"
      }`}
    >
      {props.children}
    </div>
  );
}

const CELL_CLASS = "px-3 py-1.5 align-baseline first:pl-4 last:pr-4";

/**
 * On a phone what a line is about stands above its two sides, which then have all of its width, or
 * where the first of them would be if only the second one has the entry
 */
const ROW_CLASS = "max-sm:relative max-sm:grid max-sm:grid-cols-2 max-sm:items-baseline";
const SIDE_CLASSES = [
  "max-sm:col-start-1 max-sm:min-w-0 max-sm:pl-[calc(1rem+var(--depth,0)*var(--step,0rem))]",
  "max-sm:col-start-2 max-sm:min-w-0",
];

/**
 * Two environments side by side, an entry at a time and each thing it says on a line of its own,
 * so that both sides of a difference are next to each other. An entry that both have the same
 * takes one line.
 */
export function EnvironmentComparison(props: {
  compared: [string, string];
  rowsByEnvironment: Record<string, unknown>;
  kind: Kind;
  /** The lists as written, to say which of the compared environments inherits */
  authored?: unknown;
  inherit?: InheritEnvironments;
}) {
  const { compared, kind } = props;
  const definition = useDefinition();
  const inherited = compared.flatMap((environment) => {
    const from = getInheritedFrom(props.authored, environment, props.inherit);
    return from ? [`${environment} inherits these from ${from}.`] : [];
  });
  const pairs = pairRows([
    props.rowsByEnvironment?.[compared[0]],
    props.rowsByEnvironment?.[compared[1]],
  ]);
  if (pairs.length === 0) return <EmptyState title={`No ${kind} in either environment`} />;
  const differences = pairs.filter(({ isDifferent }) => isDifferent).length;

  const headOf = (row: Row) =>
    kind !== "rules" ? (
      <Conditions value={row.conditions} />
    ) : (
      typeof row.percentage === "number" && (
        <span className="flex h-5 items-center gap-2.5 tabular-nums">
          <Ticks everyone={row.percentage} />
          {formatPercentage(row.percentage)}
        </span>
      )
    );
  const headValue = (row: Row) => (kind === "rules" ? row.percentage : row.conditions);

  /** The lines of an entry: what it says first, all else it says, and those within it */
  const listLines = (pair: Pair, depth: number, isTold: boolean[]): React.ReactElement[] => {
    const { sides, places } = pair;
    const [a, b] = sides;
    const both = Boolean(a && b);
    const properties = sides.map((row, side) =>
      row && pair.isDifferent ? getProperties(row, kind, sides[1 - side], definition) : [],
    );
    if (places)
      properties.forEach((list, side) =>
        list.unshift({ id: "order", label: "Order", value: side, content: places[side] }),
      );
    const ids = pairKeys(
      properties[0].map(({ id }) => id),
      properties[1].map(({ id }) => id),
    );
    const isToldNow = sides.map((row, side) => isTold[side] || !row);
    const within = pair.isDifferent
      ? pair.within.flatMap((each) => listLines(each, depth + 1, isToldNow))
      : [];
    const cells = (contents: React.ReactNode[], differs: boolean, isFirst?: boolean) =>
      contents.map((content, side) =>
        sides[side] ? (
          <td key={side} role="cell" className={`${CELL_CLASS} ${SIDE_CLASSES[side]}`}>
            <Side differs={differs}>{content ?? <span className="text-muted">Not set</span>}</Side>
          </td>
        ) : isFirst && !isTold[side] ? (
          // One gap beside all the other side says
          <td
            key={side}
            role="cell"
            rowSpan={1 + ids.length + within.length}
            className={`${CELL_CLASS} ${SIDE_CLASSES[side]} text-faint`}
          >
            Not in {compared[side]}
          </td>
        ) : null,
      );
    const head = {
      role: "rowheader",
      className: `${CELL_CLASS} [overflow-wrap:anywhere] max-sm:col-span-2 max-sm:pb-0 sm:relative`,
      style: depth > 0 ? { paddingLeft: `calc(1rem + ${depth} * var(--step))` } : undefined,
    };
    const row = { role: "row", style: { "--depth": depth } as React.CSSProperties };
    // A line beside all that is within another, as it is where they are listed
    const lines = Array.from({ length: depth }, (_, level) => (
      <span
        key={level}
        aria-hidden="true"
        className="absolute inset-y-0 w-px bg-edge"
        style={{ left: `calc(1rem + ${level} * var(--step))` }}
      />
    ));

    return [
      <tr
        key="head"
        {...row}
        className={`${ROW_CLASS} ${depth > 0 ? "sm:[&>*]:pt-3 max-sm:pt-1.5" : ""}`}
      >
        <th
          scope={depth > 0 ? "row" : "rowgroup"}
          {...head}
          className={`${head.className} font-mono text-ui font-medium leading-5 text-text`}
        >
          {lines}
          {pair.key}
          {!pair.isDifferent && <span className="sr-only"> is the same in both</span>}
        </th>
        {cells(
          sides.map((row) => row && headOf(row)),
          both && !isSame(headValue(a!), headValue(b!)),
          true,
        )}
      </tr>,
      ...ids.map((id) => {
        const [one, two] = properties.map((list) => list.find((item) => item.id === id));
        const differs = both && !(one && two && isSame(one.value, two.value));
        return (
          <tr key={id} {...row} className={ROW_CLASS}>
            <th
              scope="row"
              {...head}
              className={`${head.className} text-xs font-normal leading-5 text-faint ${
                a ? "" : "max-sm:!col-span-1 max-sm:!pb-1.5"
              }`}
            >
              {lines}
              {(one || two)!.label}
              {differs && <span className="sr-only">, which differs</span>}
            </th>
            {cells([one?.content, two?.content], differs)}
          </tr>
        );
      }),
      ...within.map((line, index) => React.cloneElement(line, { key: `within ${index}` })),
    ];
  };

  return (
    <div className="space-y-3">
      <p className="text-ui text-muted">
        {differences === 0
          ? "Both environments are identical."
          : `${differences} of ${pairs.length} ${NOUNS[kind]} differ.`}
        {kind === "force" && differences > 0 && " Entries have no keys, so they pair by position."}
        {inherited.length > 0 && ` ${inherited.join(" ")}`}
      </p>
      <div className="card overflow-hidden">
        <table role="table" className="w-full table-fixed text-left text-ui max-sm:block">
          <thead role="rowgroup" className="caption max-sm:block">
            <tr role="row" className={ROW_CLASS}>
              <th role="columnheader" className={`${CELL_CLASS} w-48 max-sm:hidden lg:w-64`}>
                {kind === "force" ? "Entry" : kind === "overrides" ? "Override" : "Rule"}
              </th>
              {compared.map((environment, side) => (
                <th
                  key={environment}
                  role="columnheader"
                  className={`${CELL_CLASS} ${SIDE_CLASSES[side]}`}
                >
                  {environment}
                </th>
              ))}
            </tr>
          </thead>
          {pairs.map((pair) => (
            <tbody
              key={pair.key}
              role="rowgroup"
              className="border-t border-border [--step:0.5rem] max-sm:block max-sm:py-1.5 sm:[--step:1rem] sm:[&>tr:first-child>*]:pt-2.5 sm:[&>tr:last-child>*]:pb-2.5"
            >
              {listLines(pair, 0, [false, false])}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}
