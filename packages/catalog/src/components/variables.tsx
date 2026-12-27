import * as React from "react";
import { Link } from "react-router-dom";

import { Breakable } from "./breaks";
import { Badge, EntityKey } from "./ui";
import { Icon } from "./icons";
import { Editable, useEditorial } from "../editable";
import { isNode, type Node } from "./schemaNodes";
import {
  getCellClass,
  getStep,
  TABLE_HEAD_CLASS,
  TABLE_ROW_CLASS,
  TableFrame,
  ValueView,
} from "./value";
import {
  AllowedValues,
  isChoiceList,
  nullableOf,
  readNode,
  RuleList,
  TypeLabel,
} from "./schemaRules";

export type SchemaLike = Record<string, unknown>;

export function slugifyFragment(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function usesSchemaStructureTable(schema: SchemaLike) {
  const type = typeof schema.type === "string" ? schema.type : undefined;

  return type === "object" || type === "array";
}

/** One line of a structure: a property, or one of the forms a value can take */
interface SchemaRow {
  /** What a definition calls it, or in words what it is where that has no name */
  name: string;
  isNamed: boolean;
  /** How many others it is a part of */
  depth: number;
  node: Node;
  required: boolean;
}

/** Everything inside a value: its properties, any others it takes, its forms, and its items' own */
function listParts(node: Node, depth = 0): SchemaRow[] {
  const details = nullableOf(node) || node;
  if (typeof details.schema === "string" || isChoiceList(details)) return [];
  const list = (part: unknown, name: string, isNamed = false, required = false): SchemaRow[] =>
    isNode(part)
      ? [{ name, isNamed, depth, node: part, required }, ...listParts(part, depth + 1)]
      : [];
  if (Array.isArray(details.oneOf)) {
    // Forms that are one value each are told in words, as the choices of a value are
    if (!details.oneOf.some((form) => isNode(form) && listParts(form).length > 0)) return [];
    return details.oneOf.flatMap((form, index) => list(form, `form ${index + 1}`));
  }
  if (isNode(details.items)) {
    // A list's own line has the type of its items, so only one without a line needs another
    const parts = listParts(details.items, depth);
    return depth === 0 && parts.length > 0 ? list(details.items, "each item") : parts;
  }
  const required = Array.isArray(details.required) ? details.required : [];
  const properties = Object.entries(isNode(details.properties) ? details.properties : {});
  return [
    ...properties.flatMap(([key, property]) => list(property, key, true, required.includes(key))),
    ...list(details.additionalProperties, properties.length > 0 ? "any other name" : "any name"),
  ];
}

/**
 * How what values look like is best told beyond their type: as a table of parts, as a few words
 * where it is one value, or not at all where the type says everything.
 */
export function getStructure(schema: SchemaLike): "parts" | "words" | undefined {
  if (typeof schema.schema === "string") return undefined;
  if (listParts(schema).length > 0) return "parts";
  // An object that names no properties says no more than that it is one
  if (schema.type === "object") return undefined;
  const { rules, choices, forms } = readNode(schema);
  return rules.length > 0 || choices || forms ? "words" : undefined;
}

export function VariablePermalink(props: { targetId: string; label?: string }) {
  return (
    <a
      href={`#${props.targetId}`}
      aria-label={props.label || "Link to this variable"}
      className="inline-flex rounded p-1 text-faint opacity-0 transition-[opacity,color] hover:text-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100"
    >
      <Icon name="link" className="h-3.5 w-3.5" />
    </a>
  );
}

/**
 * What its columns take: no more than they need, and the last one all that is left. The editor has
 * the same ones, so that whatever is pressed is changed where it stands.
 */
const getStructureTemplate = (hasRequired: boolean, hasDescriptions: boolean) =>
  [
    "fit-content(55%)",
    "fit-content(14rem)",
    ...(hasRequired ? ["max-content"] : []),
    ...(hasDescriptions ? ["fit-content(45%)"] : []),
    "minmax(0, 1fr)",
  ].join(" ");

/** The frame that a structure is read and changed in, with a name for every column it has */
export function StructureFrame(props: {
  hasRequired: boolean;
  hasRules: boolean;
  hasDescriptions: boolean;
  children: React.ReactNode;
}) {
  const { hasRequired, hasRules, hasDescriptions } = props;
  const cell = getCellClass(false);
  return (
    <TableFrame
      isOuter
      label="Structure"
      template={getStructureTemplate(hasRequired, hasDescriptions)}
      // Where that is more than there is room for, it scrolls rather than break words in two
      className={`w-full ${hasDescriptions ? "min-w-[42rem]" : hasRules ? "min-w-[var(--structure,30rem)]" : ""}`}
    >
      <div role="row" className={`${TABLE_HEAD_CLASS} caption !font-sans !leading-6`}>
        <span role="columnheader" className={cell}>
          Name
        </span>
        <span role="columnheader" className={cell}>
          Type
        </span>
        {hasRequired && (
          <span role="columnheader" className={cell}>
            <span className="sr-only">Required</span>
          </span>
        )}
        {/* With nothing in it, it only takes the room that is left */}
        <span
          role={hasRules ? "columnheader" : undefined}
          className={`${cell} ${hasRules && hasDescriptions ? "min-w-28" : ""}`}
        >
          {hasRules && "Allowed"}
        </span>
        {hasDescriptions && (
          <span role="columnheader" className="min-w-0">
            Description
          </span>
        )}
      </div>
      {props.children}
    </TableFrame>
  );
}

const readParts = (schema: SchemaLike) =>
  listParts(schema).map((row) => ({ ...row, ...readNode(row.node) }));

/** Which columns have something in them. One without leaves its width to the others. */
const getColumns = (rows: ReturnType<typeof readParts>) => ({
  hasRequired: rows.some((row) => row.required),
  hasRules: rows.some((row) => row.rules.length > 0 || row.choices || row.forms),
  hasDescriptions: rows.some((row) => row.description),
});

export const getStructureColumns = (schema: SchemaLike) => getColumns(readParts(schema));

/** The parts of a value, one line each, in the words a schema's own page has for them */
export function SchemaTable(props: { schema: SchemaLike; setKey?: string }) {
  const rows = readParts(props.schema);
  if (rows.length === 0) return null;

  const { rules } = readNode(props.schema);
  const { hasRequired, hasRules, hasDescriptions } = getColumns(rows);
  const cell = getCellClass(false);

  return (
    <div className={STRUCTURE_CLASS}>
      {rules.length > 0 && (
        <div className="pb-2.5">
          <RuleList rules={rules} />
        </div>
      )}
      <StructureFrame
        hasRequired={hasRequired}
        hasRules={hasRules}
        hasDescriptions={hasDescriptions}
      >
        {rows.map((row, index) => (
          <div key={index} role="row" className={STRUCTURE_ROW_CLASS}>
            <span role="cell" className={cell} style={getStep(row.depth)}>
              <PartLabel name={row.name} isNamed={row.isNamed} />
            </span>
            <span role="cell" className={cell}>
              <TypeLabel node={row.node} setKey={props.setKey} />
            </span>
            {hasRequired && (
              <span role="cell" className={`${cell} text-faint`}>
                {row.required && "required"}
              </span>
            )}
            <span role="cell" className={cell}>
              <AllowedValues node={row.node} setKey={props.setKey} />
            </span>
            {hasDescriptions && (
              <span
                role="cell"
                className="min-w-0 pr-7 text-ui text-muted [overflow-wrap:anywhere]"
              >
                {row.description}
              </span>
            )}
          </div>
        ))}
      </StructureFrame>
    </div>
  );
}

/**
 * One part of it. Among other things that are said of a variable it has their lines, as close
 * together as those of the value that it is of, and by itself those of a table.
 */
export const STRUCTURE_ROW_CLASS = `${TABLE_ROW_CLASS} [.card_&]:border-t-0 [.card_&]:py-0`;

/** The box that a structure is in */
export const STRUCTURE_CLASS = "well min-w-0 px-4 py-3";

/** What a part is called, in the letters of a definition only where it has the name from there */
export const PartLabel = (props: { name: string; isNamed: boolean }) => (
  <span
    className={
      props.isNamed
        ? "font-mono text-text [overflow-wrap:anywhere]"
        : "font-sans text-ui text-muted"
    }
  >
    <Breakable name={props.name} />
  </span>
);

/** One thing about a variable: what it is on the left, and beside it what it says */
function VariableFact(props: { label: string; title?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-baseline">
      <dt className="caption w-20 shrink-0 leading-6" data-tip={props.title}>
        {props.label}
      </dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-1 [&>div]:w-full [&>pre]:w-full">
        {props.children}
      </dd>
    </div>
  );
}

/** A place in the feature that sets a variable, linked to that place. */
export interface VariableSetter {
  /** What sets it, such as "variation", and which one */
  kind: string;
  name: string;
  /** Where or how, such as "in production" */
  detail?: string;
  to: string;
}

function VariableDefinition(props: {
  name: string;
  schema: SchemaLike;
  setKey?: string;
  setBy?: VariableSetter[];
  /** Entities whose conditions or compositions read this variable. */
  readBy?: React.ReactNode;
}) {
  const schema = props.schema;
  const at = ["variablesSchema", props.name];
  const isEditorial = useEditorial();
  const variableId = slugifyFragment(props.name);
  const structure = getStructure(schema);
  const description = typeof schema.description === "string" ? schema.description.trim() : "";
  const defaultValue = "defaultValue" in schema ? schema.defaultValue : undefined;

  return (
    <Editable kind="row" at={at} what="variable">
      <section
        id={variableId}
        className="grid scroll-mt-6 items-baseline gap-x-8 gap-y-3 px-4 py-3.5 @3xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]"
      >
        <div className="min-w-0">
          <header className="group flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="min-w-0 font-mono text-ui font-medium leading-6 text-text">
              <Editable kind="name" at={at} what="variable">
                <a
                  href={`#${variableId}`}
                  className="text-text no-underline transition-colors hover:text-primary [overflow-wrap:anywhere]"
                >
                  <EntityKey value={props.name} />
                </a>
              </Editable>
            </h2>
            <Editable kind="type" at={at}>
              <TypeLabel node={schema} setKey={props.setKey} />
            </Editable>
            {schema.deprecated === true && <Badge tone="warning">deprecated</Badge>}
            <VariablePermalink targetId={variableId} />
          </header>

          {(description || isEditorial) && (
            <p className="mt-0.5 text-ui leading-5 text-muted">
              <Editable kind="text" at={[...at, "description"]} label="description">
                {description}
              </Editable>
            </p>
          )}
        </div>

        <dl className="min-w-0 space-y-2 empty:hidden">
          {("defaultValue" in schema || isEditorial) && (
            <VariableFact label="Default">
              <Editable
                kind="value"
                at={[...at, "defaultValue"]}
                label={`default of ${props.name}`}
              >
                <ValueView value={defaultValue} />
              </Editable>
            </VariableFact>
          )}

          {(schema.disabledValue !== undefined || schema.useDefaultWhenDisabled === true) && (
            <VariableFact label="Disabled" title="What it is while the feature is disabled">
              {schema.disabledValue === undefined ? (
                <span className="text-ui leading-6 text-muted">its default</span>
              ) : (
                <Editable
                  kind="value"
                  at={[...at, "disabledValue"]}
                  label={`disabled value of ${props.name}`}
                >
                  <ValueView value={schema.disabledValue} />
                </Editable>
              )}
            </VariableFact>
          )}

          {props.setBy && (
            <VariableFact label="Set by">
              {props.setBy.length ? (
                props.setBy.map((setter) => (
                  <Link
                    key={`${setter.kind}:${setter.to}`}
                    to={setter.to}
                    className="rounded bg-raised px-1.5 py-0.5 text-xs leading-5 text-muted outline-none transition-colors hover:bg-accent-surface hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {setter.kind} <span className="font-mono text-text">{setter.name}</span>
                    {setter.detail && ` ${setter.detail}`}
                  </Link>
                ))
              ) : (
                <span className="text-ui leading-6 text-muted">
                  nothing, so it is always the default
                </span>
              )}
            </VariableFact>
          )}

          {props.readBy && (
            <VariableFact
              label="Read by"
              title="Their conditions or compositions read this variable, so changing its type or values changes them."
            >
              {props.readBy}
            </VariableFact>
          )}

          <Editable kind="structure" at={at}>
            {structure && (
              <VariableFact label={structure === "words" ? "Allowed" : "Structure"}>
                {structure === "words" ? (
                  <AllowedValues node={schema} setKey={props.setKey} />
                ) : (
                  <SchemaTable schema={schema} setKey={props.setKey} />
                )}
              </VariableFact>
            )}
          </Editable>
        </dl>
      </section>
    </Editable>
  );
}

function useScrollToHash(dependencies: React.DependencyList) {
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return;
    }

    const targetId = decodeURIComponent(window.location.hash.slice(1));

    if (!targetId) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const targetElement = document.getElementById(targetId);

      if (!targetElement) {
        return;
      }

      targetElement.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, dependencies);
}

export function FeatureVariablesList(props: {
  variablesSchema: Record<string, unknown>;
  setKey?: string;
  /** Where each variable is set, by variable name. */
  setBy?: Record<string, VariableSetter[]>;
  /** Who reads each variable, by variable name. */
  readBy?: Map<string, React.ReactNode>;
}) {
  const entries = Object.entries(props.variablesSchema).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  useScrollToHash([entries.length]);

  if (entries.length === 0) {
    return null;
  }

  return (
    <div className="card @container divide-y divide-border">
      {entries.map(([name, schema]) => (
        <VariableDefinition
          key={name}
          name={name}
          schema={(schema || {}) as SchemaLike}
          setKey={props.setKey}
          setBy={props.setBy ? props.setBy[name] || [] : undefined}
          readBy={props.readBy?.get(name)}
        />
      ))}
    </div>
  );
}
