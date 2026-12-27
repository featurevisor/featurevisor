import * as React from "react";

import { formatDateTime } from "../dates";
import { createViewChoice } from "../viewChoice";
import { Breakable } from "./breaks";
import { ColorSwatch } from "./colorSwatch";
import { CopyButton } from "./copyButton";
import { Icon } from "./icons";
import { JsonText } from "./json";
import { getPlace } from "./mutationPath";
import { cut, tell } from "./valuePieces";
import {
  getIdentity,
  getShape,
  isEntries,
  isPlain,
  isSame,
  needsQuotes,
  readJson,
  type Entries,
  type Shape,
} from "./valueShape";

/*
 * Every value of the Catalog is drawn here, and where it can be changed, by `editorial/valueInputs`
 * on the same lines: what is pressed is changed where it stands. What both go by is exported.
 */

/** As a reader chose to see values with parts: laid out, or as the JSON an application gets */
type ValueLook = "parts" | "json";

export const useValueLook = createViewChoice<ValueLook>(["parts", "json"], () => ({
  storageKey: "featurevisor-catalog:values",
  first: "parts",
}));

/**
 * Names on the left, as wide as the widest needs, and every value on one line beside them, with
 * room at its end for the two things that can be done with one: putting it back, and leaving it out
 */
export const ROWS_CLASS =
  "grid min-w-0 grid-cols-[fit-content(40%)_minmax(0,1fr)] @max-md:grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-6 pr-13 text-xs leading-6 @max-md:gap-x-4 @max-2xs:pr-7 @max-3xs:pr-0";
/** On the last two columns of a grid, whatever it has before them */
export const ROW_CLASS =
  "relative col-span-2 -col-end-1 grid min-w-0 grid-cols-subgrid items-baseline";
export const NAME_CLASS = "min-w-0 font-mono text-muted [overflow-wrap:anywhere]";
/** Beside its name, or below it for as long as what has many parts would have little room there */
export const WIDE_CLASS = "min-w-0 @max-xl:[grid-column:-3/-1] @max-xl:pl-3";
/**
 * With room for hardly one of the two, such as in half of a comparison on a phone, a value is below
 * its name whatever it is
 */
const TIGHT_NAME_CLASS = "@max-3xs:[grid-column:-3/-1]";
const TIGHT_CLASS = "min-w-0 @max-3xs:[grid-column:-3/-1] @max-3xs:pl-3";
export const ITEMS_CLASS =
  "grid min-w-0 grid-cols-[auto_fit-content(40%)_minmax(0,1fr)] @max-md:grid-cols-[auto_fit-content(50%)_minmax(0,1fr)] pr-20 text-xs leading-6";
export const ITEM_CLASS =
  "relative col-span-full grid min-w-0 grid-cols-subgrid items-baseline border-t border-border py-2 first:border-t-0 first:pt-0 last:pb-0";
/** Where a change goes, which is often longer than what it puts there, its sign, and what that is */
export const CHANGES_CLASS =
  "grid min-w-0 grid-cols-[fit-content(60%)_auto_minmax(0,1fr)] pr-7 text-xs leading-6 @max-3xs:grid-cols-[fit-content(calc(100%-2.5rem))_auto_minmax(0,1fr)] @max-3xs:pr-0";
export const NUMBERED_CHANGES_CLASS =
  "grid min-w-0 grid-cols-[auto_fit-content(60%)_auto_minmax(0,1fr)] pr-7 text-xs leading-6 @max-3xs:grid-cols-[auto_fit-content(calc(100%-2.5rem))_auto_minmax(0,1fr)] @max-3xs:pr-0";
export const CHANGE_CLASS = "col-span-full grid min-w-0 grid-cols-subgrid items-baseline";
/** What it puts there is below the two others where there is no room beside them, as with a value */
export const WIDE_CHANGE_CLASS = "min-w-0 @max-2xl:[grid-column:-4/-1] @max-2xl:pl-3";
export const TIGHT_CHANGE_CLASS = "min-w-0 @max-3xs:[grid-column:-4/-1] @max-3xs:pl-3";
export const NUMBER_CLASS = "w-7 text-faint tabular-nums";
const TABLE_CLASS = "grid max-w-none text-xs leading-6";
/** Its lines go from edge to edge where the table is all there is in a box */
const OUTER_ROW_CLASS = "[[data-outer]_&]:px-4 [.card_&]:!px-0";
export const TABLE_ROW_CLASS = `relative col-span-full grid grid-cols-subgrid items-baseline border-t border-border py-1.5 ${OUTER_ROW_CLASS}`;
export const TABLE_HEAD_CLASS = `col-span-full grid grid-cols-subgrid items-baseline pb-1.5 font-mono text-muted [[data-outer]_&]:pt-2 [.card_&]:!pt-0 ${OUTER_ROW_CLASS}`;
export const WORD_CLASS =
  "relative my-0.5 inline-flex max-w-full rounded bg-raised px-1.5 font-mono text-xs leading-5 text-text";

/** How far a name stands in, for being a part of a part */
export const getStep = (depth: number) => ({ paddingLeft: `${depth * 0.875}rem` });

/** What each column of a table may take: no more than it needs, and text of any length some of it */
export function getColumnWidths(columns: string[], rows: Entries[], first?: string): string {
  const widths = columns.map((column) => {
    const longest = Math.max(
      column.length,
      ...rows.map((row) => {
        const value = row[column];
        return typeof value === "string" ? value.length : JSON.stringify(value)?.length || 0;
      }),
    );
    return longest > 28 ? "minmax(12rem, max-content)" : "max-content";
  });
  // What is left goes to none of them, so that a line is read without a gap in it. Some of it is
  // there always, for what can be done with a line where it can be changed.
  const rest = "minmax(max(4.5rem, var(--ends, 0rem)), 1fr)";
  return [...(first ? [first] : []), ...widths, rest].join(" ");
}

export const isNumeric = (rows: Entries[], column: string) =>
  rows.some((row) => typeof row[column] === "number") &&
  rows.every((row) => row[column] === undefined || typeof row[column] === "number");

/**
 * What a value is read against, which is what is there without it. What it says that is the same
 * steps back, so that what it changes is what stands out.
 */
export interface Base {
  value: unknown;
  /** When that is so */
  when: "by default" | "otherwise";
}

/** What a property of a value is read against */
export const partOf = (base: Base | undefined, key: string): Base | undefined =>
  base && { ...base, value: isEntries(base.value) ? base.value[key] : undefined };

/** What a change puts another in the place of. One that adds or removes has nothing to be read against. */
export const partAt = (base: Base | undefined, path: string): Base | undefined =>
  base && !/:[a-zA-Z]+$/.test(path) ? { ...base, value: getPlace(base.value, path) } : undefined;

/** What an item is read against: the one of the same name, or in the same place where they have none */
export function itemOf(base: Base | undefined, items: unknown[], index: number): Base | undefined {
  if (!base) return undefined;
  const others = Array.isArray(base.value) ? base.value : [];
  const identity = getIdentity(items);
  const value =
    identity && getIdentity(others) === identity
      ? others.find((other) => (other as Entries)[identity] === (items[index] as Entries)[identity])
      : others.length === items.length
        ? others[index]
        : undefined;
  return { ...base, value };
}

/** Whether a value says no more than there is without it */
export const isBase = (base: Base | undefined, value: unknown) =>
  base !== undefined && isSame(base.value, value);

/** What there is without a value, in as many words as a tooltip needs */
function tellBase(base: Base | undefined, value: unknown): string | undefined {
  if (!base || base.value === undefined) return undefined;
  if (isBase(base, value)) return `The same ${base.when}`;
  const [first, ...rest] = base.when;
  return `${first.toUpperCase()}${rest.join("")}: ${tellBrief(base.value)}`;
}

/** Any value in as many words as a tooltip needs */
export const tellBrief = (value: unknown) =>
  isPlain(value) ? cut(String(value) || "empty", 200) : tell(value);

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

/** Text, a number and the like, as an application gets it */
function PlainValue(props: { value: unknown; isQuiet?: boolean; base?: Base }) {
  const { value, isQuiet, base } = props;
  const isBare = typeof value === "string" && !needsQuotes(value);
  const isTime = isBare && TIME.test(value);
  // Among many of them, what is on stands out from what is not
  const isFaint = value === null || value === "" || (isQuiet && value === false);
  return (
    <span
      data-tip={isTime ? `${formatDateTime(value)}, where you are` : tellBase(base, value)}
      className={`font-mono whitespace-pre-wrap [overflow-wrap:anywhere] ${isFaint ? "text-faint" : isBase(base, value) ? "text-muted" : "text-text"}`}
    >
      <ColorSwatch value={value} />
      {isBare ? value : JSON.stringify(value)}
    </span>
  );
}

function Nothing(props: { value: unknown }) {
  return (
    <span className="text-faint" data-tip={JSON.stringify(props.value)}>
      empty
    </span>
  );
}

/** Whether the values of a list are read one below another, being sentences rather than words */
const areLines = (items: unknown[]) =>
  items.some((item) => typeof item === "string" && (item.length > 40 || item.includes("\n")));

export const getWordsClass = (items: unknown[]) =>
  `flex min-w-0 max-w-full gap-x-1 ${areLines(items) ? "flex-col items-start" : "flex-wrap items-center"}`;

function Words(props: { items: unknown[]; base?: Base }) {
  const { base } = props;
  const [shown, more] = useMost(props.items, 100);
  const others = Array.isArray(base?.value) ? base.value : [];
  return (
    <ul className={getWordsClass(shown)}>
      {shown.map((item, index) => (
        <li key={index} className={WORD_CLASS}>
          <PlainValue
            value={item}
            base={base && { ...base, value: others.includes(item) ? item : undefined }}
          />
        </li>
      ))}
      {more && <li>{more}</li>}
    </ul>
  );
}

/** The first of very many, as a page of thousands would take long to draw and longer to read */
export function useMost<Item>(items: Item[], most: number): [Item[], React.ReactNode, () => void] {
  const [isWhole, setWhole] = React.useState(false);
  const showAll = () => setWhole(true);
  if (isWhole || items.length <= most * 1.5) return [items, undefined, showAll];
  return [
    items.slice(0, most),
    <button
      type="button"
      onClick={showAll}
      className="cursor-pointer rounded font-sans text-ui leading-6 text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
    >
      All {items.length.toLocaleString()}
    </button>,
    showAll,
  ];
}

/** A value with everything in it, with no box of its own */
export function ValueParts(props: {
  value: unknown;
  /** All there is in its box */
  isOuter?: boolean;
  /** Among many of its kind */
  isQuiet?: boolean;
  base?: Base;
}) {
  const { value, base } = props;
  const shape = getShape(value);
  switch (shape.kind) {
    case "plain":
      return <PlainValue value={value} isQuiet={props.isQuiet} base={base} />;
    case "empty":
      return <Nothing value={value} />;
    case "words":
      return <Words items={value as unknown[]} base={base} />;
    case "rows":
      return (
        <div className={ROWS_CLASS}>
          <Rows value={value as Entries} depth={0} base={base} />
        </div>
      );
    case "table":
      return <Table value={value} shape={shape} isOuter={props.isOuter} base={base} />;
    case "items":
      return <Items items={value as unknown[]} base={base} />;
  }
}

/** The properties of an object, with those of the objects in it below them and further in */
function Rows(props: { value: Entries; depth: number; base?: Base }) {
  const { value, depth, base } = props;
  const [keys, more] = useMost(Object.keys(value), 200);
  return (
    <>
      {keys.map((key) => {
        const { kind } = getShape(value[key]);
        const isWide = kind === "table" || kind === "items";
        return (
          <React.Fragment key={key}>
            <div className={ROW_CLASS}>
              <span className={`${NAME_CLASS} ${TIGHT_NAME_CLASS}`} style={getStep(depth)}>
                <Breakable name={key} />
              </span>
              {kind !== "rows" && (
                <div className={isWide ? `py-1 ${WIDE_CLASS}` : TIGHT_CLASS}>
                  <ValueParts value={value[key]} base={partOf(base, key)} />
                </div>
              )}
            </div>
            {kind === "rows" && (
              <Rows value={value[key] as Entries} depth={depth + 1} base={partOf(base, key)} />
            )}
          </React.Fragment>
        );
      })}
      {more && <div className={ROW_CLASS}>{more}</div>}
    </>
  );
}

function Items(props: { items: unknown[]; base?: Base }) {
  const [items, more] = useMost(props.items, 50);
  const baseOf = (index: number) => itemOf(props.base, props.items, index);
  return (
    <ol className={ITEMS_CLASS}>
      {items.map((item, index) => (
        <li key={index} className={ITEM_CLASS}>
          <span className={NUMBER_CLASS}>{index + 1}</span>
          {getShape(item).kind === "rows" ? (
            <ItemRows>
              <Rows value={item as Entries} depth={0} base={baseOf(index)} />
            </ItemRows>
          ) : (
            <div className="col-span-2 min-w-0">
              <ValueParts value={item} base={baseOf(index)} />
            </div>
          )}
        </li>
      ))}
      {more && <li className="col-span-full pt-1">{more}</li>}
    </ol>
  );
}

/** Rows beside the number of the item they are in, with their values on the same line in each */
export const ItemRows = (props: { children: React.ReactNode }) => (
  <div className="col-span-2 grid min-w-0 grid-cols-subgrid gap-x-6">{props.children}</div>
);

type TableShape = Extract<Shape, { kind: "table" }>;

/** Everything a table of a tree has, however deep, for the widths of its columns */
export function listNested(items: Entries[], nest: string | undefined): Entries[] {
  return items.flatMap((item) => {
    const inner = nest === undefined ? undefined : item[nest];
    return Array.isArray(inner) ? [item, ...listNested(inner.filter(isEntries), nest)] : [item];
  });
}

/** Scrolls by itself where it is wider than there is room, with some around it for what stands out */
export function TableFrame(props: {
  template: string;
  /** Has the first column stay where it is as the others go by: see `isBrief` */
  isPinned?: boolean;
  /** All there is in its box, rather than a part of what is */
  isOuter?: boolean;
  label?: string;
  /** How wide it is, where that is not what its lines need */
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-outer={props.isOuter || undefined}
      data-pinned={props.isPinned || undefined}
      className={`-mx-4 scrolls-aside scroll-pl-36 [overflow-y:clip] ${
        // All the way across, as only its first line has something at its end: see `getColumnWidths`
        props.isOuter
          ? "-my-3 mr-[calc(-1*max(1rem,calc(0.5rem+var(--ends,0rem))))] [.card_&]:my-0 [.card_&]:px-4 [.card_&]:mr-[calc(-1rem-var(--ends,0rem))]"
          : "px-4 [--ends:0rem]"
      }`}
    >
      <div
        role="table"
        aria-label={props.label}
        className={`${TABLE_CLASS} ${props.className ?? "w-max min-w-full"}`}
        style={{ gridTemplateColumns: props.template }}
      >
        {props.children}
      </div>
    </div>
  );
}

const CELL = "min-w-0 pr-8";

export const getCellClass = (isNumber: boolean, isFirst = false) =>
  `${CELL} ${isNumber ? "text-right" : ""} ${isFirst ? "first-column" : ""}`;

/** Whether what a line goes by leaves room beside it on a phone, for the rest to go by there */
export const isBrief = (names: unknown[]) =>
  names.every((name) => name === undefined || String(name).length <= 18);

/** What each column of a table is of, after the names that its lines go by where they have any */
export function TableHead(props: {
  columns: string[];
  names?: string[];
  numeric: boolean[];
  tip?: (column: string) => string | undefined;
  children?: React.ReactNode;
}) {
  const { columns, names, numeric } = props;
  return (
    <div role="row" className={TABLE_HEAD_CLASS}>
      {names && (
        <span role="columnheader" aria-label="Name" className={getCellClass(false, true)} />
      )}
      {columns.map((column, position) => (
        <span
          key={column}
          role="columnheader"
          data-tip={props.tip?.(column)}
          className={getCellClass(numeric[position], !names && position === 0)}
        >
          {column}
        </span>
      ))}
      {props.children}
    </div>
  );
}

function Table(props: { value: unknown; shape: TableShape; isOuter?: boolean; base?: Base }) {
  const { shape } = props;
  const { columns, names, nest } = shape;
  const all = (names ? Object.values(props.value as Entries) : props.value) as Entries[];
  const [rows, more] = useMost(all, 50);
  const everything = listNested(all, nest);
  const numeric = columns.map((column) => isNumeric(everything, column));

  const draw = (items: Entries[], depth: number, base?: Base): React.ReactNode =>
    items.map((row, index) => {
      const own = names ? partOf(base, names[index]) : itemOf(base, items, index);
      return (
        <React.Fragment key={index}>
          <div role="row" className={TABLE_ROW_CLASS}>
            {names && (
              <span
                role="rowheader"
                className={`${getCellClass(false, true)} font-mono text-muted`}
              >
                {names[index]}
              </span>
            )}
            {columns.map((column, position) => (
              <span
                key={column}
                role="cell"
                className={getCellClass(numeric[position], !names && position === 0)}
                style={position === 0 && depth > 0 ? getStep(depth) : undefined}
              >
                {column in row && (
                  <ValueParts value={row[column]} isQuiet base={partOf(own, column)} />
                )}
              </span>
            ))}
          </div>
          {nest !== undefined &&
            Array.isArray(row[nest]) &&
            draw(row[nest] as Entries[], depth + 1, partOf(own, nest))}
        </React.Fragment>
      );
    });

  return (
    <TableFrame
      template={getColumnWidths(columns, everything, names && "max-content")}
      isPinned={isBrief(names ?? everything.map((row) => row[columns[0]]))}
      isOuter={props.isOuter}
    >
      <TableHead {...{ columns, names, numeric }} />
      {draw(rows, 0, props.base)}
      {more && <div className="col-span-full border-t border-border pt-1">{more}</div>}
    </TableFrame>
  );
}

/** What stands in the corner of a value once it is pointed at, and at its end on a touch screen */
export const CORNER_CLASS =
  "z-10 flex gap-px rounded bg-elevated transition-opacity focus-within:opacity-100 pointer-coarse:mt-2 [.card_&]:pointer-coarse:-mr-[var(--ends,0rem)] pointer-fine:opacity-0 pointer-fine:group-hover/value:opacity-100 pointer-coarse:justify-end pointer-fine:absolute pointer-fine:right-[calc(0.5rem+var(--corner,0rem))] pointer-fine:top-2 [.card_&]:pointer-fine:right-[calc(var(--menu,0rem)+var(--corner,0rem))] [.card_&]:pointer-fine:top-0";
export const CORNER_BUTTON_CLASS =
  "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-9 pointer-coarse:w-9";

/** Shows every value as JSON or laid out, and copies this one */
export function ValueCorner(props: {
  value: unknown;
  isKept?: boolean;
  children?: React.ReactNode;
}) {
  const { value } = props;
  const [look, choose] = useValueLook();
  const isJson = look === "json";
  const kept = isJson || props.isKept ? "!opacity-100" : "";
  return (
    <div className={CORNER_CLASS}>
      <CopyButton
        what="as JSON"
        getText={() => (typeof value === "string" ? value : JSON.stringify(value, null, 2))}
        className={CORNER_BUTTON_CLASS}
      />
      <button
        type="button"
        aria-pressed={isJson}
        aria-label="Show values as JSON"
        data-tip={isJson ? "Show it laid out" : "Show as JSON"}
        onClick={(event) => choose(isJson ? "parts" : "json", event.currentTarget)}
        className={`${CORNER_BUTTON_CLASS} ${kept} ${isJson ? "bg-raised !text-text" : ""}`}
      >
        <Icon name="code" className="h-3.5 w-3.5" />
      </button>
      {props.children}
    </div>
  );
}

/**
 * Leaves the end of its lines to what stands in the corner, and to what its row has beside that,
 * which are only there once it is pointed at. No text runs under them, nor moves for them. With
 * nothing to point with, the corner is below.
 */
export const ENDS_CLASS =
  "[--ends:calc(var(--icons,0rem)+var(--menu,0rem)+var(--corner,0rem))] pointer-coarse:[--ends:var(--menu,0rem)] [.card_&]:pr-[var(--ends)]";
/** How wide the corner is, by how many icons it has */
export const getIcons = (count: number) =>
  ({ "--icons": `${count * 1.5625}rem` }) as React.CSSProperties;

/** Around a value with parts, whether it is read or changed */
export const VALUE_FRAME_CLASS = `group/value well @container relative w-full min-w-0 px-4 py-3 pr-[max(1rem,calc(0.5rem+var(--ends)))] ${ENDS_CLASS}`;

const WRITTEN_CLASS =
  "whitespace-pre-wrap font-mono text-xs leading-5 text-text [overflow-wrap:anywhere]";

/** Text that is read at a glance, and needs no box to tell where it ends */
const isShort = (text: string) => text.length <= 120 && !text.includes("\n");

/** A value in full: long text and what has parts in a box of its own, and anything else as it is */
export function ValueView(props: {
  value: unknown;
  base?: Base;
  /** What else stands in its corner */
  corner?: React.ReactNode;
}) {
  const [look] = useValueLook();
  const { value: text, base } = props;
  const value = readJson(text) ?? text;

  if (value === undefined || value === null) return <span className="text-muted">none</span>;
  if (value === "") {
    return (
      <span className="inline-flex items-center gap-2">
        <code className="font-mono text-xs text-text">""</code>
        <span className="text-xs text-muted">empty string</span>
      </span>
    );
  }
  if (typeof value === "string" && !isShort(value)) {
    return (
      <pre className={`well w-full px-4 py-3 ${WRITTEN_CLASS}`}>
        <code>
          <ColorSwatch value={value} />
          {value}
        </code>
      </pre>
    );
  }
  const { kind } = getShape(value);
  if (kind === "plain") {
    return (
      <code className="block text-xs leading-6">
        <PlainValue value={value} base={base} />
      </code>
    );
  }
  if (kind === "empty") {
    return (
      <span className="text-xs leading-6">
        <Nothing value={value} />
      </span>
    );
  }
  const hasLooks = kind !== "words" || typeof text === "string";
  return (
    <div
      className={VALUE_FRAME_CLASS}
      style={getIcons((hasLooks ? 2 : 0) + (props.corner ? 1 : 0))}
    >
      {hasLooks && look === "json" ? (
        <pre className={WRITTEN_CLASS}>
          <code>{typeof text === "string" ? text : <JsonText value={value} />}</code>
        </pre>
      ) : (
        <ValueParts value={value} isOuter base={base} />
      )}
      {hasLooks ? (
        <ValueCorner value={text}>{props.corner}</ValueCorner>
      ) : (
        props.corner && <div className={CORNER_CLASS}>{props.corner}</div>
      )}
    </div>
  );
}
