import * as React from "react";
import { Link } from "react-router-dom";

import { Breakable } from "./breaks";
import { isNode, mutateEntries, mutationPath, walkSchemaNodes } from "./schemaNodes";
import {
  Branches,
  branchesOf,
  Choices,
  choicesOf,
  formatValue,
  getSchemaAnnotations,
  isChoiceList,
  nullableOf,
  RuleList,
  rulesOf,
  SchemaRefLink,
  TypeLabel,
  variantsOf,
} from "./schemaRules";
import { OverviewSection } from "./ui";
import { ValueParts } from "./value";
import { Editable, useEditorial } from "../editable";
import { getEntityRoute } from "../entityTypes";
import {
  getEmbeddedByEnvironment,
  groupEmbeddedByKey,
  type InheritEnvironments,
} from "../environmentInheritance";
import type { Node } from "./schemaNodes";
import { getStructure, SchemaTable, slugifyFragment, usesSchemaStructureTable } from "./variables";

function joinPath(first: string, second: string) {
  return first && second ? `${first}.${second}` : first || second;
}

/* ---------------------------------------------------------------------------
 * What changes: mutations that change a field, and issues that report on it,
 * each linking to its card on the Mutations or Issues tab.
 * ------------------------------------------------------------------------- */

/** A mutation or an issue entry, as a link to its card on the Mutations or Issues tab. */
export interface RuleLink {
  key: string;
  kind: "mutation" | "issue";
  to: { pathname: string; hash: string };
  /** The environments whose root lists hold it, for a schema with mutations or issues by environment. */
  environments: string[];
}

export type Changes = Map<string, RuleLink[]>;

export const ChangesContext = React.createContext<Changes>(new Map());

/**
 * Where a card's links to mutations and issues lead: its own schema's tabs, or
 * another schema's, for a schema shown inside the one that embeds it.
 */
const RuleLinkBaseContext = React.createContext<string | undefined>(undefined);

/**
 * The fields a mutation changes, by dot paths relative to its node, `""` for
 * the node itself: `properties.taxId.pattern` changes `taxId`, and
 * `required:appendUnique: taxId` makes `taxId` required.
 */
function changedFields(mutate: unknown): string[] {
  const changed = new Set<string>();
  for (const [notation, value] of mutateEntries(mutate)) {
    const { field, rest } = mutationPath(notation);
    if (rest[0] === "required") {
      for (const name of Array.isArray(value) ? value : [value])
        if (typeof name === "string") changed.add([...field, name].join("."));
    } else if (rest[0] === "messages" && (rest.length > 2 || isNode(value))) {
      // An object's messages are keyed by field, so `messages.email.pattern` words `email`.
      changed.add([...field, rest[1]].filter(Boolean).join("."));
    } else {
      changed.add(field.join("."));
    }
  }
  return [...changed];
}

/** Adds a link to the list at a field path, merging the environments of one already there. */
function addLink(changes: Changes, path: string, link: RuleLink) {
  const list = changes.get(path) || [];
  const existing = list.find((each) => each.kind === link.kind && each.key === link.key);
  if (existing) {
    for (const environment of link.environments)
      if (!existing.environments.includes(environment)) existing.environments.push(environment);
  } else list.push({ ...link, environments: [...link.environments] });
  changes.set(path, list);
}

/** A node's mutations in one environment's list, or in its only list, and those nested under them. */
function walkMutations(
  changes: Changes,
  entries: unknown,
  environment: string | undefined,
  fieldPath: string,
  cardPath: string,
) {
  if (!Array.isArray(entries)) return;
  for (const mutation of entries) {
    if (!isNode(mutation) || typeof mutation.key !== "string") continue;
    const link: RuleLink = {
      key: mutation.key,
      kind: "mutation",
      to: {
        pathname: environment ? `mutations/${environment}` : "mutations",
        hash: `#mutation-${slugifyFragment(`${cardPath} ${mutation.key}`)}`,
      },
      environments: environment ? [environment] : [],
    };
    for (const changed of changedFields(mutation.mutate))
      addLink(changes, joinPath(fieldPath, changed), link);
    walkMutations(changes, mutation.mutations, environment, fieldPath, cardPath);
  }
}

/** A node's issue entries in one environment's list, or in its only list, and those nested under them. */
function walkIssues(
  changes: Changes,
  entries: unknown,
  environment: string | undefined,
  fieldPath: string,
  cardPath: string,
) {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!isNode(entry) || typeof entry.key !== "string") continue;
    // An entry that only groups others reports nothing itself.
    if (typeof entry.message === "string") {
      addLink(
        changes,
        typeof entry.path === "string" ? joinPath(fieldPath, entry.path) : fieldPath,
        {
          key: entry.key,
          kind: "issue",
          to: {
            pathname: environment ? `issues/${environment}` : "issues",
            hash: `#issue-${slugifyFragment(`${cardPath} ${entry.key}`)}`,
          },
          environments: environment ? [environment] : [],
        },
      );
    }
    walkIssues(changes, entry.issues, environment, fieldPath, cardPath);
  }
}

/** Every mutation and issue entry in a schema, by the field paths they change or report on. */
export function collectChanges(schema: Node): Changes {
  const changes: Changes = new Map();
  // A list, or at the root a list per environment.
  const lists = (entries: unknown): [string | undefined, unknown][] =>
    Array.isArray(entries)
      ? [[undefined, entries]]
      : isNode(entries)
        ? Object.entries(entries)
        : [];
  walkSchemaNodes(schema, (node, fieldPath, cardPath) => {
    for (const [environment, list] of lists(node.mutations))
      walkMutations(changes, list, environment, fieldPath, cardPath);
    for (const [environment, list] of lists(node.issues))
      walkIssues(changes, list, environment, fieldPath, cardPath);
  });
  return changes;
}

function RuleLinkChip(props: { link: RuleLink }) {
  const { link } = props;
  const base = React.useContext(RuleLinkBaseContext);
  const where = link.environments.length > 0 ? ` in ${link.environments.join(", ")}` : "";
  return (
    <Link
      to={base ? { ...link.to, pathname: `${base}/${link.to.pathname}` } : link.to}
      data-tip={
        link.kind === "mutation"
          ? `Mutation ${link.key}${where}, on the Mutations tab`
          : `Issue ${link.key}${where}, on the Issues tab`
      }
      className="rounded-sm font-mono text-xs leading-5 text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
    >
      {link.key}
    </Link>
  );
}

/** What changes a field under conditions, and what checks it against other fields, as links. */
export function FieldChanges(props: { links: RuleLink[] }) {
  const mutations = props.links.filter((link) => link.kind === "mutation");
  const issues = props.links.filter((link) => link.kind === "issue");
  if (mutations.length === 0 && issues.length === 0) return null;
  const line = (label: string, links: RuleLink[]) =>
    links.length > 0 && (
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs text-faint">{label}</span>
        {links.map((link) => (
          <RuleLinkChip key={`${link.kind}:${link.key}`} link={link} />
        ))}
      </div>
    );
  return (
    <div className="space-y-1.5">
      {line("Changes under", mutations)}
      {line("Checked by", issues)}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * Pieces of a row
 * ------------------------------------------------------------------------- */

/** Annotations, or messages by issue code, laid out as any other value is */
function Said(props: { value: Node; label?: string }) {
  if (Object.keys(props.value).length === 0) return null;
  return (
    <SaidFrame label={props.label}>
      <ValueParts value={props.value} />
    </SaidFrame>
  );
}

/** What is said of a field in names and values, with a word for what they are where they need one */
export const SaidFrame = (props: { label?: string; children: React.ReactNode }) => (
  <div className="@container min-w-0">
    {props.label && <p className="caption leading-5">{props.label}</p>}
    {props.children}
  </div>
);

/* ---------------------------------------------------------------------------
 * Fields
 * ------------------------------------------------------------------------- */

/** Fields shown together: an object's, each item's, or those of one variant. */
interface FieldGroup {
  label?: string;
  /** A variant's rules that no one field's row holds. */
  rules?: React.ReactNode[];
  fields: Field[];
}

/** A field of an object, with what it shows and the fields inside it. */
interface Field {
  name: string;
  /** Its dot path from the schema's root, with list items adding nothing, as mutations name fields. */
  path: string;
  node: Node;
  required: boolean;
  /** Fields of the same object it is required with, which it otherwise is not */
  requiredWith: string[];
  /** The node its details come from: a nullable field's other branch. */
  details: Node;
  /** Annotations it shows: its own, and for a list its items' too. */
  annotations: Node;
  /** Its messages by issue code, as validation chooses them: the outermost wording wins. */
  messages: [string, string][];
  /** The items of a list, when it is one. */
  items?: Node;
  children?: FieldGroup[];
}

/** A node's own messages by issue code, leaving out those keyed by field. */
function codeMessages(messages: unknown): [string, string][] {
  return isNode(messages)
    ? Object.entries(messages).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      )
    : [];
}

/** The message maps that word a key's field, from the scopes around it. */
function scopesFor(scopes: Node[], key: string): Node[] {
  return scopes.map((scope) => scope[key]).filter(isNode);
}

/** A node's own messages as a scope list, empty when it has none. */
function messagesOf(node: Node): Node[] {
  return isNode(node.messages) ? [node.messages] : [];
}

function toField(name: string, path: string, node: Node, required: boolean, scopes: Node[]): Field {
  const details = nullableOf(node) || node;
  const items = details.type === "array" && isNode(details.items) ? details.items : undefined;
  const annotations = { ...(items && getSchemaAnnotations(items)), ...getSchemaAnnotations(node) };
  // Inner wording first, so the outermost scope's wording overwrites it, as validation chooses.
  const messages = new Map<string, string>(codeMessages(node.messages));
  for (const scope of [...scopes].reverse())
    for (const [code, text] of codeMessages(scope)) messages.set(code, text);
  const inner = [...scopes, ...messagesOf(details)];
  const own = isNode(details.properties) || variantsOf(details);
  const itemScopes = inner.flatMap((scope) => (isNode(scope["[]"]) ? [scope["[]"] as Node] : []));
  const each = items && (isNode(items.properties) || variantsOf(items));
  return {
    name,
    path,
    node,
    required,
    requiredWith: [],
    details,
    annotations,
    messages: [...messages],
    items,
    children: own
      ? groupsOf(details, path, inner)
      : each
        ? groupsOf(items, path, [...itemScopes, ...messagesOf(items)], "Each item")
        : undefined,
  };
}

/**
 * An object's fields, those its `order` annotation lists first, then the rest
 * as written. `scopes` are the message maps around the object that reach into
 * it, its own included, outermost first.
 */
function fieldsOf(node: Node, prefix = "", scopes?: Node[]): Field[] {
  const around = scopes ?? messagesOf(node);
  const properties = isNode(node.properties) ? node.properties : {};
  const required = new Set(Array.isArray(node.required) ? node.required.map(String) : []);
  const order = getSchemaAnnotations(node)?.order;
  const listed = Array.isArray(order)
    ? order.filter((key): key is string => typeof key === "string")
    : [];
  const keys = [
    ...listed.filter(
      (key, index) =>
        Object.prototype.hasOwnProperty.call(properties, key) && listed.indexOf(key) === index,
    ),
    ...Object.keys(properties).filter((key) => !listed.includes(key)),
  ];
  const together = isNode(node.dependentRequired) ? Object.entries(node.dependentRequired) : [];
  const fields = keys
    .filter((key) => isNode(properties[key]))
    .map((key) => ({
      ...toField(
        key,
        joinPath(prefix, key),
        properties[key] as Node,
        required.has(key),
        scopesFor(around, key),
      ),
      requiredWith: together
        .filter(([, brings]) => Array.isArray(brings) && brings.includes(key))
        .map(([other]) => other),
    }));
  if (isNode(node.additionalProperties)) {
    fields.push(
      toField("*", joinPath(prefix, "*"), node.additionalProperties, false, scopesFor(around, "*")),
    );
  }
  return fields;
}

/** One of the forms an object takes, with its fields in the order that the object asks for */
function inOrderOf(node: Node, branch: Node): Node {
  const order = getSchemaAnnotations(node)?.order;
  const own = getSchemaAnnotations(branch);
  return order === undefined || own?.order !== undefined
    ? branch
    : { ...branch, annotations: { ...own, order } };
}

/**
 * An object's fields, and for one with variants, its shared fields with the
 * choice of variant, then each variant's own.
 */
function groupsOf(node: Node, prefix = "", scopes?: Node[], label?: string): FieldGroup[] {
  const variants = variantsOf(node);
  if (!variants) return [{ label, fields: fieldsOf(node, prefix, scopes) }];
  const { key, branches } = variants;
  const shared = isNode(node.properties) ? node.properties : {};
  const options = Object.fromEntries(
    branches.map(([value, branch]) => {
      const said = { ...getSchemaAnnotations(branch) };
      delete said.order;
      return [String(value), said];
    }),
  );
  const own = isNode(shared[key]) ? shared[key] : {};
  const choice = {
    enum: branches.map(([value]) => value),
    ...own,
    annotations: { options, ...getSchemaAnnotations(own) },
  };
  const common = {
    ...node,
    properties: { [key]: choice, ...shared, ...(isNode(shared[key]) ? { [key]: choice } : {}) },
    required: [key, ...(Array.isArray(node.required) ? node.required : [])],
  };
  return [
    { label, fields: fieldsOf(common, prefix, scopes) },
    ...branches.map(([value, branch]) => {
      const properties = Object.fromEntries(
        Object.entries(branch.properties as Node).filter(([name]) => name !== key),
      );
      return {
        label: `When ${key} is ${formatValue(value)}`,
        rules: rulesOf({ dependentRequired: branch.dependentRequired, properties }),
        // Which order the fields of all of them come in, one of them may say for itself
        fields: fieldsOf(inOrderOf(node, { ...branch, properties }), prefix, [
          ...(scopes ?? messagesOf(node)),
          ...messagesOf(branch),
        ]),
      };
    }),
  ].filter((group: FieldGroup) => group.fields.length > 0 || Boolean(group.rules?.length));
}

/** Annotations shown in the grid: not the title, which leads, `options`, which the choices show, or `order`, which the fields follow. */
const gridAnnotations = (annotations: Node): Node =>
  Object.fromEntries(Object.entries(annotations).filter(([name]) => !SAID_APART.includes(name)));

export const SAID_APART = ["title", "options", "order"];

/**
 * What changes a field, or a field inside the schema it references, whose own
 * fields have no rows here to say so.
 */
export function linksOf(at: string, isReference: boolean, changes: Changes): RuleLink[] {
  const own = changes.get(at) || [];
  if (!isReference) return own;
  const inside = [...changes]
    .filter(([path]) => path.startsWith(`${at}.`))
    .flatMap(([, links]) => links)
    .filter(
      (link, index, all) =>
        all.findIndex((other) => other.key === link.key && other.kind === link.kind) === index,
    );
  return [...own, ...inside.filter((link) => !own.some((other) => other.key === link.key))];
}

/** A field takes a line of its card: what it is on the left, and beside it all that is said of it */
export const getFieldClass = (isNested = false) =>
  `relative grid gap-x-6 gap-y-1.5 ${
    isNested
      ? "py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]"
      : "px-4 py-3.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]"
  }`;
export const FIELD_SIDE_CLASS = "min-w-0 leading-5";
export const FIELD_NAME_CLASS =
  "block font-mono text-ui font-medium text-text [overflow-wrap:anywhere]";
export const FIELD_TYPE_CLASS = "flex flex-wrap items-baseline gap-x-2";
export const FIELD_TITLE_CLASS = "text-ui font-medium leading-5 text-text";
/** The fields within a field */
export const NESTED_CLASS = "divide-y divide-border border-l border-edge pl-4";
/** Fields of a form that an object takes, or of all there are, under what they are */
export const GROUP_LABEL_CLASS = "caption border-y border-border px-4 py-2";

/** `street or city`, where a long one goes on beneath */
export const AnyOf = ({ names }: { names: string[] }) => (
  <span className="[overflow-wrap:anywhere]">
    {names.map((name, index) => (
      <React.Fragment key={name}>
        {index > 0 && " or "}
        <Breakable name={name} />
      </React.Fragment>
    ))}
  </span>
);

function FieldRow(props: {
  field: Field;
  setKey?: string;
  nested?: boolean;
  /** Whether choices can say more than what they are called: see `areRows` */
  hasVocabulary?: boolean;
}) {
  const { field } = props;
  const changes = React.useContext(ChangesContext);
  const title = typeof field.annotations.title === "string" ? field.annotations.title : undefined;
  const branches = branchesOf(field.details);
  const rules = branches ? [] : rulesOf(field.details);
  const { items } = field;
  const isReference = [field.details, items].some((node) => typeof node?.schema === "string");
  const choices = choicesOf(field.details) || (items && choicesOf(items));
  const itemRules = items && !field.children ? rulesOf(items) : [];
  // The vocabulary beside its choices: its own, a nullable list's enum branch's, or its items'.
  const vocabulary = choices
    ? [field.node, field.details, items].map((node) => node?.optionSchema).find(isNode)
    : undefined;
  const description =
    typeof field.node.description === "string" ? field.node.description.trim() : undefined;
  return (
    <li className={getFieldClass(props.nested)}>
      <div className={FIELD_SIDE_CLASS}>
        <code className={FIELD_NAME_CLASS}>
          {field.name === "*" ? "any other key" : <Breakable name={field.name} />}
        </code>
        <div className={FIELD_TYPE_CLASS}>
          <TypeLabel node={field.node} setKey={props.setKey} />
          {field.required ? (
            <span className="text-xs text-faint">required</span>
          ) : (
            field.requiredWith.length > 0 && (
              <span className="min-w-0 text-xs text-faint">
                required with{" "}
                <code className="font-mono text-muted">
                  <AnyOf names={field.requiredWith} />
                </code>
              </span>
            )
          )}
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        {title && <p className={FIELD_TITLE_CLASS}>{title}</p>}
        {branches && <Branches branches={branches} setKey={props.setKey} />}
        <RuleList rules={[...rules, ...itemRules]} />
        {choices && (
          <Choices choices={choices} hasVocabulary={Boolean(vocabulary ?? props.hasVocabulary)} />
        )}
        <Vocabulary label="Choices follow" schema={vocabulary} setKey={props.setKey} />
        <Said value={gridAnnotations(field.annotations)} />
        <Said value={Object.fromEntries(field.messages)} label="When it fails" />
        <FieldChanges links={linksOf(field.path, isReference, changes)} />
        {description && <p className="text-ui text-muted">{description}</p>}
        {field.children?.map(({ label, rules, fields }, index) => (
          <div key={index}>
            {label && <p className="caption mb-1.5">{label}</p>}
            {rules && rules.length > 0 && (
              <div className="mb-1.5">
                <RuleList rules={rules} />
              </div>
            )}
            <ul className={NESTED_CLASS}>
              {fields.map((child) => (
                <FieldRow key={child.name} {...props} field={child} nested />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </li>
  );
}

/** A vocabulary a schema's annotations or choices follow: a referenced schema, or one written inline. */
export function Vocabulary(props: { label: string; schema: unknown; setKey?: string }) {
  if (!isNode(props.schema)) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="text-xs text-faint">{props.label}</span>
      {typeof props.schema.schema === "string" ? (
        <SchemaRefLink name={props.schema.schema} setKey={props.setKey} />
      ) : (
        <span className="text-xs text-muted">an inline vocabulary</span>
      )}
    </div>
  );
}

/** What mutations add, or name where the schema lists nothing, which has no line of its own */
export const listAdded = (changes: Changes, paths: string[]) =>
  [...changes.entries()].filter(
    ([path, links]) =>
      path !== "" &&
      !paths.includes(path) &&
      !paths.some((field) => path.startsWith(`${field}.`)) &&
      links.some((link) => link.kind === "mutation"),
  );

export const AddedFields = ({ added }: { added: ReturnType<typeof listAdded> }) => (
  <>
    {added.map(([path, links]) => (
      <div key={path} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs text-faint">Adds</span>
        <code className="font-mono text-xs text-text">{path}</code>
        <span className="text-xs text-faint">under</span>
        {links
          .filter((link) => link.kind === "mutation")
          .map((link) => (
            <RuleLinkChip key={link.key} link={link} />
          ))}
      </div>
    ))}
  </>
);

/**
 * The top of the card, for the schema as a whole: its title as a heading, its
 * other annotations, the vocabularies they follow, its own messages, and what
 * changes or checks it beyond one field, such as a field a mutation adds.
 */
function RootHeader(props: {
  node: Node;
  fieldPaths?: string[];
  alone?: boolean;
  setKey?: string;
}) {
  const changes = React.useContext(ChangesContext);
  const annotations = getSchemaAnnotations(props.node) || {};
  const title = typeof annotations.title === "string" ? annotations.title : undefined;
  const ordered = Array.isArray(annotations.order);
  const messages = codeMessages(props.node.messages);
  const own = changes.get("") || [];
  const added = props.fieldPaths ? listAdded(changes, props.fieldPaths) : [];
  const shown =
    title ||
    Object.keys(gridAnnotations(annotations)).length > 0 ||
    ordered ||
    isNode(props.node.annotationsSchema) ||
    isNode(props.node.optionSchema) ||
    messages.length > 0 ||
    own.length > 0 ||
    added.length > 0;
  if (!shown) return null;
  return (
    <div
      className={["space-y-2 px-4 py-3.5", props.alone ? "" : "border-b border-border"].join(" ")}
    >
      {title && <p className="section-title">{title}</p>}
      <Said value={gridAnnotations(annotations)} />
      {ordered && (
        <p className="text-xs text-faint">
          Fields in the order its <code className="font-mono">order</code> annotation lists.
        </p>
      )}
      <Vocabulary
        label="Annotations follow"
        schema={props.node.annotationsSchema}
        setKey={props.setKey}
      />
      <Vocabulary label="Choices follow" schema={props.node.optionSchema} setKey={props.setKey} />
      <Said value={Object.fromEntries(messages)} label="When it fails" />
      <FieldChanges links={own} />
      <AddedFields added={added} />
    </div>
  );
}

/** The path of a list's item row, which no mutation names, since the root's changes show in the header. */
const NO_PATH = "\u0000item";

/** Every field path a list of fields shows, nested ones included. */
function pathsOf(fields: Field[]): string[] {
  return fields.flatMap((field) => [
    field.path,
    ...(field.children || []).flatMap((group) => pathsOf(group.fields)),
  ]);
}

/** The card every schema view sits in: its header, with what changes or checks the fields in `changes`. */
function SchemaCard(props: {
  schema: Node;
  setKey?: string;
  fieldPaths?: string[];
  children: React.ReactNode;
}) {
  const changes = React.useMemo(() => collectChanges(props.schema), [props.schema]);
  return (
    <ChangesContext.Provider value={changes}>
      <div className="card overflow-hidden">
        <RootHeader node={props.schema} fieldPaths={props.fieldPaths} setKey={props.setKey} />
        {props.children}
      </div>
    </ChangesContext.Provider>
  );
}

/** The fields of a form, or of what a list has */
function listGroups(schema: Node): FieldGroup[] {
  const items = schema.type === "array" && isNode(schema.items) ? schema.items : undefined;
  if (!items) return groupsOf(schema);
  return isNode(items.properties) || variantsOf(items)
    ? groupsOf(items)
    : [{ fields: [toField("each item", NO_PATH, items, false, [])] }];
}

export const listFieldPaths = (schema: Node): string[] =>
  pathsOf(listGroups(schema).flatMap((group) => group.fields));

/**
 * A schema's structure on its Overview, as a list of fields: each with its
 * name, type and whether it is required, then its title, its rules in words,
 * its choices, its other annotations, its messages, what changes or checks it
 * on the Mutations and Issues tabs, and any notes for maintainers. Nested objects and the
 * items of a list of objects show their fields inside.
 */
export function SchemaFields(props: { schema: Node; setKey?: string }) {
  const { schema } = props;
  const rootRules = rulesOf(schema);
  const groups = listGroups(schema);

  return (
    <SchemaCard schema={schema} setKey={props.setKey} fieldPaths={listFieldPaths(schema)}>
      {rootRules.length > 0 && (
        <div className="border-b border-border px-4 py-3">
          <RuleList rules={rootRules} />
        </div>
      )}
      {groups.map(({ label, rules, fields }, index) => (
        <React.Fragment key={index}>
          {label && <p className={GROUP_LABEL_CLASS}>{label}</p>}
          {rules && rules.length > 0 && (
            <div className="border-b border-border px-4 py-3">
              <RuleList rules={rules} />
            </div>
          )}
          {fields.length > 0 && (
            <ul className="divide-y divide-border">
              {fields.map((field) => (
                <FieldRow
                  key={field.path || field.name}
                  field={field}
                  setKey={props.setKey}
                  hasVocabulary={isNode(schema.optionSchema)}
                />
              ))}
            </ul>
          )}
        </React.Fragment>
      ))}
    </SchemaCard>
  );
}

/** A schema that is a list of choices, one row each: its value, then its title and what it carries. */
export function SchemaChoices(props: { schema: Node; setKey?: string }) {
  return (
    <SchemaCard schema={props.schema} setKey={props.setKey}>
      <div className="px-4 py-3.5">
        <Choices choices={choicesOf(props.schema) || []} hasVocabulary />
      </div>
    </SchemaCard>
  );
}

/**
 * A schema that is one value rather than fields, such as a string with a
 * pattern or a nullable name: its type on the left and its rules in words,
 * or each branch of a `oneOf` with its own.
 */
export function SchemaValue(props: { schema: Node; setKey?: string }) {
  const { schema } = props;
  const details = nullableOf(schema) || schema;
  const branches = branchesOf(schema);
  const choices = choicesOf(details);
  return (
    <SchemaCard schema={schema} setKey={props.setKey}>
      <div className="grid gap-x-6 gap-y-1.5 px-4 py-3.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          <TypeLabel node={schema} setKey={props.setKey} />
        </div>
        <div className="min-w-0 space-y-2">
          {branches ? (
            <Branches branches={branches} setKey={props.setKey} />
          ) : (
            <>
              <RuleList rules={rulesOf(details)} />
              {choices && <Choices choices={choices} hasVocabulary={isNode(schema.optionSchema)} />}
            </>
          )}
        </div>
      </div>
    </SchemaCard>
  );
}

/** What a form or its checks go by, which has no column in a table */
const OF_FORMS = [
  "annotations",
  "messages",
  "mutations",
  "issues",
  "annotationsSchema",
  "optionSchema",
  "dependentRequired",
];

/** Whether anything in a schema says more of its values than what they look like */
function saysMore(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(saysMore);
  if (!isNode(value)) return false;
  return Object.entries(value).some(([key, part]) => {
    if (key === "properties") return isNode(part) && Object.values(part).some(saysMore);
    return OF_FORMS.includes(key) || saysMore(part);
  });
}

/** Whether a schema is read as a card of fields rather than as a table, and so changed as one */
export function readsAsFields(schema: Node) {
  const structure = getStructure(schema);
  if (structure === "parts" || (!structure && usesSchemaStructureTable(schema))) {
    return saysMore(schema);
  }
  return true;
}

/**
 * A schema on its Overview: as choices, as one value, as a table where it has parts, or as fields
 * where forms go by it. Whichever reads it best.
 */
export function SchemaOverview(props: { schema: Node; setKey?: string; title?: string }) {
  const { schema, setKey } = props;
  if (isChoiceList(schema))
    return (
      <OverviewSection title={props.title ?? "Choices"}>
        <SchemaChoices schema={schema} setKey={setKey} />
      </OverviewSection>
    );
  return (
    <OverviewSection title={props.title ?? "Structure"}>
      {getStructure(schema) === "parts" && !readsAsFields(schema) ? (
        <SchemaTable schema={schema} setKey={setKey} />
      ) : usesSchemaStructureTable(schema) ? (
        <SchemaFields schema={schema} setKey={setKey} />
      ) : (
        <SchemaValue schema={schema} setKey={setKey} />
      )}
    </OverviewSection>
  );
}

/** Names as a sentence lists them: "dev", "dev and staging", "dev, staging and production". */
function listed(names: string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * A schema that embeds another in each environment: each schema it embeds,
 * once, under the environments that embed it, with that schema's card, whose
 * links lead to that schema's own tabs.
 */
export function SchemaEmbedOverview(props: {
  schema: Node;
  embedded: Record<string, Node>;
  environments: string[];
  inherit?: InheritEnvironments;
  setKey?: string;
}) {
  const { schema, embedded, environments, inherit, setKey } = props;
  const isEditorial = useEditorial();
  const entries = getEmbeddedByEnvironment(schema.embed, environments, inherit);
  const groups = groupEmbeddedByKey(entries);
  const inherited = entries.filter((entry) => entry.inheritedFrom && entry.key);
  return (
    <>
      <OverviewSection title="Embeds">
        <Editable kind="embed">
          <p className="text-ui text-muted">
            The schema each environment embeds is copied into this one when its datafiles are built,
            so applications validate against this key in every environment.
            {inherited.length > 0 &&
              ` ${listed(inherited.map((entry) => `${entry.environment} inherits its entry from ${entry.inheritedFrom}`))}.`}
          </p>
        </Editable>
      </OverviewSection>
      {groups.map(({ key, environments: where }) => {
        const route = getEntityRoute("schema", key, setKey);
        return (
          <section key={key} className="space-y-2">
            <p className="text-ui text-text">
              <span className="font-medium">{listed(where)}</span>
              <span className="text-muted"> embed{where.length === 1 ? "s" : ""} </span>
              <Link to={route} className="font-mono text-primary hover:underline">
                {key}
              </Link>
            </p>
            {embedded[key] ? (
              <RuleLinkBaseContext.Provider value={route}>
                <SchemaOverview schema={embedded[key]} setKey={setKey} />
              </RuleLinkBaseContext.Provider>
            ) : (
              <p className="text-ui text-muted">
                {isEditorial
                  ? "Its rules show here once this is saved."
                  : "This schema could not be read."}
              </p>
            )}
          </section>
        );
      })}
    </>
  );
}
