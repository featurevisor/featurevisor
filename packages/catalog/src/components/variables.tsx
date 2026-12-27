import * as React from "react";
import { Link } from "react-router-dom";
import { JsonText } from "./json";
import { ColorSwatch } from "./colorSwatch";

import { Badge, EntityKey } from "./ui";
import { Icon } from "./icons";
import { Editable, useEditorial } from "../editable";
import { isNode, type Node } from "./schemaNodes";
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

/** One line of a structure: a property, or one of the forms a value can take, by its path */
interface SchemaRow {
  path: string;
  node: Node;
  required: boolean;
}

/** Everything inside a value: its properties, any others it takes, its forms, and its items' own */
function listParts(node: Node, path = ""): SchemaRow[] {
  const details = nullableOf(node) || node;
  if (typeof details.schema === "string" || isChoiceList(details)) return [];
  const list = (part: unknown, at: string, required = false): SchemaRow[] =>
    isNode(part) ? [{ path: at, node: part, required }, ...listParts(part, at)] : [];
  if (Array.isArray(details.oneOf)) {
    // Forms that are one value each are told in words, as the choices of a value are
    if (!details.oneOf.some((form) => isNode(form) && listParts(form).length > 0)) return [];
    return details.oneOf.flatMap((form, index) =>
      list(form, path ? `${path} (${index + 1})` : `form ${index + 1}`),
    );
  }
  if (isNode(details.items)) return listParts(details.items, `${path}[]`);
  const at = (key: string) => (path ? `${path}.${key}` : key);
  const required = Array.isArray(details.required) ? details.required : [];
  return [
    ...Object.entries(isNode(details.properties) ? details.properties : {}).flatMap(
      ([key, property]) => list(property, at(key), required.includes(key)),
    ),
    ...list(details.additionalProperties, at("*")),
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

const CELL_CLASS = "px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0";

/** The parts of a value, one line each, in the words a schema's own page has for them */
export function SchemaTable(props: { schema: SchemaLike; setKey?: string }) {
  const rows = listParts(props.schema).map((row) => ({ ...row, ...readNode(row.node) }));
  if (rows.length === 0) return null;

  const { rules } = readNode(props.schema);
  // A column that would be empty in every row leaves its width to the others
  const hasRules = rows.some((row) => row.rules.length > 0 || row.choices || row.forms);
  const hasDescription = rows.some((row) => row.description);

  return (
    <div className="well overflow-x-auto">
      {rules.length > 0 && (
        <div className="border-b border-border px-4 py-2.5 [.card_&]:px-0">
          <RuleList rules={rules} />
        </div>
      )}
      <table className="w-full table-fixed text-ui leading-5">
        <colgroup>
          <col className="w-[28%]" />
          <col className="w-[14%]" />
          {hasRules && <col className="w-[30%]" />}
          {hasDescription && <col className="w-[28%]" />}
        </colgroup>
        <thead className="align-baseline">
          <tr className="caption border-b border-border text-left [.card_&]:[&>th]:pt-1">
            <th className={CELL_CLASS}>Path</th>
            <th className={CELL_CLASS}>Type</th>
            {hasRules && <th className={CELL_CLASS}>Allowed</th>}
            {hasDescription && <th className={CELL_CLASS}>Description</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border align-baseline">
          {rows.map((row, index) => (
            <tr key={`${row.path}-${index}`}>
              <td className={`${CELL_CLASS} [overflow-wrap:anywhere]`}>
                <span className="font-mono text-xs text-text">{row.path}</span>
                {row.required && <span className="ml-2 text-xs text-faint">required</span>}
              </td>
              <td className={`${CELL_CLASS} [overflow-wrap:anywhere]`}>
                <TypeLabel node={row.node} setKey={props.setKey} />
              </td>
              {hasRules && (
                <td className={CELL_CLASS}>
                  <AllowedValues node={row.node} setKey={props.setKey} />
                </td>
              )}
              {hasDescription && (
                <td className={`${CELL_CLASS} text-muted [overflow-wrap:anywhere]`}>
                  {row.description}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DefaultValueCodeBlock(props: { children: React.ReactNode }) {
  return (
    <pre className="well px-4 py-3 overflow-x-auto font-mono text-xs leading-5 text-text [overflow-wrap:anywhere] whitespace-pre-wrap">
      <code>{props.children}</code>
    </pre>
  );
}

export function VariableValueView(props: { value: unknown }) {
  const value = props.value;

  if (value === undefined || value === null) {
    return <span className="text-muted">none</span>;
  }

  if (value === "") {
    return (
      <span className="inline-flex items-center gap-2">
        <code className="font-mono text-xs text-text">""</code>
        <span className="text-xs text-muted">empty string</span>
      </span>
    );
  }

  if (typeof value === "string") {
    return (
      <DefaultValueCodeBlock>
        <ColorSwatch value={value} />
        {value}
      </DefaultValueCodeBlock>
    );
  }

  if (typeof value === "object") {
    return (
      <DefaultValueCodeBlock>
        <JsonText value={value} />
      </DefaultValueCodeBlock>
    );
  }

  return <code className="font-mono text-xs leading-5 text-text">{String(value)}</code>;
}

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
        className="grid scroll-mt-6 gap-x-8 gap-y-3 px-4 py-3.5 @3xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]"
      >
        <div className="min-w-0">
          <header className="group flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="min-w-0 font-mono text-ui font-medium leading-6 text-text">
              <Editable kind="name" at={at} what="variable">
                <a
                  href={`#${variableId}`}
                  className="text-text no-underline hover:text-primary [overflow-wrap:anywhere]"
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
                <VariableValueView value={defaultValue} />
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
                  <VariableValueView value={schema.disabledValue} />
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
