import * as React from "react";
import { Link } from "react-router-dom";
import { JsonText } from "./json";
import { ColorSwatch } from "./colorSwatch";

import { getEntityRoute } from "../entityTypes";
import { Badge, EntityKey } from "./ui";
import { Icon } from "./icons";
import { Editable, useEditorial } from "../editable";

export type SchemaLike = Record<string, unknown>;

type FlatSchemaRow = {
  path: string;
  typeLabel: string;
  isRef: boolean;
  required: boolean;
  description?: string;
  constraints: string[];
};

export function slugifyFragment(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isSchemaRef(schema: SchemaLike): schema is SchemaLike & { schema: string } {
  return typeof schema.schema === "string";
}

export function hasSchemaStructure(schema: SchemaLike) {
  const schemaRef = isSchemaRef(schema);
  const type = typeof schema.type === "string" ? schema.type : undefined;

  return (
    !schemaRef &&
    (type === "object" ||
      type === "array" ||
      (Array.isArray(schema.oneOf) && schema.oneOf.length > 0))
  );
}

export function usesSchemaStructureTable(schema: SchemaLike) {
  const type = typeof schema.type === "string" ? schema.type : undefined;

  return type === "object" || type === "array";
}

export function hasSchemaTableRows(schema: SchemaLike) {
  const rows = flattenSchemaRows(schema, "");

  // A lone root row for a primitive only repeats the type and description,
  // so show a table only when it adds structure or constraints.
  if (rows.length === 1 && rows[0].path === "—" && !rows[0].isRef) {
    return rows[0].constraints.length > 0;
  }

  return rows.length > 0;
}

/** A node's annotations, or undefined when it has none. Only schema files carry them. */
export function getSchemaAnnotations(schema: unknown): Record<string, unknown> | undefined {
  const annotations =
    schema && typeof schema === "object" && !Array.isArray(schema)
      ? (schema as SchemaLike).annotations
      : undefined;
  return annotations &&
    typeof annotations === "object" &&
    !Array.isArray(annotations) &&
    Object.keys(annotations).length > 0
    ? (annotations as Record<string, unknown>)
    : undefined;
}

function getSchemaDescription(schema: SchemaLike) {
  const description = schema.description;

  return typeof description === "string" && description.trim().length > 0
    ? description.trim()
    : undefined;
}

function formatConstraintValue(value: unknown) {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value);
}

function getSchemaConstraintLines(schema: SchemaLike) {
  const lines: string[] = [];

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    lines.push(`enum: ${schema.enum.map(formatConstraintValue).join(", ")}`);
  }

  if ("const" in schema && schema.const !== undefined) {
    lines.push(`const: ${formatConstraintValue(schema.const)}`);
  }

  if (typeof schema.minimum === "number") {
    lines.push(`minimum: ${schema.minimum}`);
  }

  if (typeof schema.maximum === "number") {
    lines.push(`maximum: ${schema.maximum}`);
  }

  for (const keyword of ["exclusiveMinimum", "exclusiveMaximum", "multipleOf"]) {
    if (typeof schema[keyword] === "number") lines.push(`${keyword}: ${schema[keyword]}`);
  }

  if (typeof schema.minLength === "number") {
    lines.push(`minLength: ${schema.minLength}`);
  }

  if (typeof schema.maxLength === "number") {
    lines.push(`maxLength: ${schema.maxLength}`);
  }

  if (typeof schema.pattern === "string") {
    lines.push(`pattern: ${schema.pattern}`);
  }

  if (typeof schema.format === "string") {
    lines.push(`format: ${schema.format}`);
  }

  if (typeof schema.minItems === "number") {
    lines.push(`minItems: ${schema.minItems}`);
  }

  if (typeof schema.maxItems === "number") {
    lines.push(`maxItems: ${schema.maxItems}`);
  }

  if (schema.uniqueItems === true) {
    lines.push("uniqueItems: true");
  }

  return lines;
}

function getArrayElementConstraintLines(schema: SchemaLike, items: SchemaLike) {
  return [...getSchemaConstraintLines(schema), ...getSchemaConstraintLines(items)];
}

function createSchemaRow(
  schema: SchemaLike,
  path: string,
  required: boolean,
  typeLabel?: string,
): FlatSchemaRow {
  const schemaRef = isSchemaRef(schema);

  return {
    path,
    typeLabel: typeLabel ?? (schemaRef ? schema.schema : getLeafTypeLabel(schema)),
    isRef: schemaRef,
    required,
    description: getSchemaDescription(schema),
    constraints: getSchemaConstraintLines(schema),
  };
}

function appendAdditionalPropertyRows(schema: SchemaLike, prefix: string, rows: FlatSchemaRow[]) {
  const additionalProperties = schema.additionalProperties;

  if (additionalProperties === false) {
    rows.push({
      path: prefix ? `${prefix}.*` : "*",
      typeLabel: "—",
      isRef: false,
      required: false,
      description: undefined,
      constraints: ["additionalProperties: false"],
    });
    return rows;
  }

  if (!additionalProperties || typeof additionalProperties !== "object") {
    return rows;
  }

  const propertyPath = prefix ? `${prefix}.*` : "*";
  const propertySchema = additionalProperties as SchemaLike;

  if (
    propertySchema.type === "object" &&
    propertySchema.properties &&
    typeof propertySchema.properties === "object"
  ) {
    rows.push(...flattenSchemaRows(propertySchema, propertyPath, false));
    return rows;
  }

  rows.push(createSchemaRow(propertySchema, propertyPath, false));
  return rows;
}

/** A type reads as in code, after what it types, with no box of its own. */
export function TypeBadge(props: { children: React.ReactNode }) {
  return <code className="font-mono text-xs text-muted">{props.children}</code>;
}

export function SchemaRefLink(props: { name: string; setKey?: string }) {
  return (
    <Link
      to={getEntityRoute("schema", props.name, props.setKey)}
      data-tip={`Schema ${props.name}`}
      className="font-mono text-xs text-primary underline-offset-2 hover:underline"
    >
      {props.name}
    </Link>
  );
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

function getLeafTypeLabel(schema: SchemaLike) {
  if (isSchemaRef(schema)) {
    return schema.schema;
  }

  return typeof schema.type === "string" ? schema.type : "unknown";
}

function flattenSchemaRows(schema: SchemaLike, prefix: string, required = false): FlatSchemaRow[] {
  if (isSchemaRef(schema)) {
    return [createSchemaRow(schema, prefix || "—", required)];
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return (schema.oneOf as SchemaLike[]).flatMap((option, index) => {
      const optionPrefix = prefix ? `${prefix} (${index + 1})` : `${index + 1}`;

      return flattenSchemaRows(option, optionPrefix, required);
    });
  }

  const type = typeof schema.type === "string" ? schema.type : undefined;

  if (type === "object") {
    const requiredKeys = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
    const properties =
      schema.properties && typeof schema.properties === "object"
        ? (schema.properties as Record<string, SchemaLike>)
        : {};
    const rows = Object.entries(properties).flatMap(([key, propertySchema]) =>
      flattenSchemaRows(propertySchema, prefix ? `${prefix}.${key}` : key, requiredKeys.has(key)),
    );

    return appendAdditionalPropertyRows(schema, prefix, rows);
  }

  if (type === "array") {
    if (schema.items && typeof schema.items === "object") {
      const items = schema.items as SchemaLike;
      const itemType = getLeafTypeLabel(items);
      const arrayPath = prefix ? `${prefix}[]` : "[]";

      if (isSchemaRef(items) || (items.type && items.type !== "object")) {
        const row = createSchemaRow(
          schema,
          arrayPath,
          required,
          isSchemaRef(items) ? itemType : `${itemType}[]`,
        );
        row.isRef = isSchemaRef(items);
        row.description = getSchemaDescription(schema) || getSchemaDescription(items);
        row.constraints = getArrayElementConstraintLines(schema, items);

        return [row];
      }

      if (items.type === "object" && items.properties && typeof items.properties === "object") {
        const requiredKeys = new Set(
          Array.isArray(items.required) ? items.required.map(String) : [],
        );
        const properties = items.properties as Record<string, SchemaLike>;
        const rows = Object.entries(properties).flatMap(([key, propertySchema]) =>
          flattenSchemaRows(
            propertySchema,
            prefix ? `${prefix}[].${key}` : `[].${key}`,
            requiredKeys.has(key),
          ),
        );

        if (getSchemaConstraintLines(schema).length > 0) {
          rows.unshift({
            path: arrayPath,
            typeLabel: "object[]",
            isRef: false,
            required,
            description: getSchemaDescription(schema),
            constraints: getSchemaConstraintLines(schema),
          });
        }

        return appendAdditionalPropertyRows(items, prefix ? `${prefix}[]` : "[]", rows);
      }
    }

    return [createSchemaRow(schema, prefix || "—", required)];
  }

  if (type) {
    return [createSchemaRow(schema, prefix || "—", required)];
  }

  return [];
}

export function SchemaTable(props: { schema: SchemaLike; setKey?: string }) {
  const rows = flattenSchemaRows(props.schema, "");

  if (rows.length === 0) {
    return null;
  }

  // A column that would be empty in every row leaves its width to the others
  const hasConstraints = rows.some((row) => row.constraints.length > 0);
  const hasDescription = rows.some((row) => row.description);

  return (
    <div className="well overflow-x-auto">
      <table className="variable-schema-table w-full table-fixed text-ui leading-5">
        <colgroup>
          <col className="variable-schema-col-path" />
          <col className="variable-schema-col-type" />
          {hasConstraints && <col className="variable-schema-col-constraints" />}
          {hasDescription && <col className="variable-schema-col-description" />}
        </colgroup>
        <thead>
          <tr className="caption border-b border-border text-left">
            <th className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0">
              Path
            </th>
            <th className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0">
              Type
            </th>
            {hasConstraints && (
              <th className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0">
                Constraints
              </th>
            )}
            {hasDescription && (
              <th className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0">
                Description
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={`${row.path}-${index}`}
              className="border-b border-border align-top last:border-b-0"
            >
              <td className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0 [overflow-wrap:anywhere]">
                <span className="font-mono text-xs text-text">{row.path}</span>
                {row.required && <span className="ml-2 text-xs text-faint">required</span>}
              </td>
              <td className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0">
                {row.isRef ? (
                  <span className="inline-flex items-center gap-1">
                    <SchemaRefLink name={row.typeLabel} setKey={props.setKey} />
                    {row.path.endsWith("[]") && <TypeBadge>[]</TypeBadge>}
                  </span>
                ) : (
                  <TypeBadge>{row.typeLabel}</TypeBadge>
                )}
              </td>
              {hasConstraints && (
                <td className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0 font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]">
                  <ul className="space-y-0.5 empty:hidden">
                    {row.constraints.map((constraint) => (
                      <li key={constraint}>{constraint}</li>
                    ))}
                  </ul>
                </td>
              )}
              {hasDescription && (
                <td className="px-3 py-2 first:pl-4 last:pr-4 [.card_&]:first:pl-0 [.card_&]:last:pr-0 text-muted [overflow-wrap:anywhere]">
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
  const schemaRef = isSchemaRef(schema);
  const type = typeof schema.type === "string" ? schema.type : undefined;
  const rows = flattenSchemaRows(schema, "");
  // A list of plain values says all it has in its type, such as "string[]"
  const plainList =
    rows.length === 1 && rows[0].path === "[]" && !rows[0].isRef && !rows[0].constraints.length
      ? rows[0].typeLabel
      : undefined;
  // The name's own line already links to the schema it refers to
  const showStructure = !schemaRef && !plainList && hasSchemaTableRows(schema);
  const description = getSchemaDescription(schema);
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
              {schemaRef ? (
                <SchemaRefLink name={String(schema.schema)} setKey={props.setKey} />
              ) : type ? (
                <TypeBadge>{plainList || type}</TypeBadge>
              ) : null}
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
            {showStructure && (
              <VariableFact label="Structure">
                <SchemaTable schema={schema} setKey={props.setKey} />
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
