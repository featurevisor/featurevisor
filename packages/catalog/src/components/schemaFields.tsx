import * as React from "react";
import { Link } from "react-router-dom";

import {
  describeRead,
  isNode,
  mutateEntries,
  mutationPath,
  READ_KEYWORDS,
  readParts,
  walkSchemaNodes,
} from "./schemaNodes";
import { OverviewSection } from "./ui";
import { Editable, useEditorial } from "../editable";
import { getEntityRoute } from "../entityTypes";
import {
  getEmbeddedByEnvironment,
  groupEmbeddedByKey,
  type InheritEnvironments,
} from "../environmentInheritance";
import type { Node } from "./schemaNodes";
import {
  SchemaRefLink,
  TypeBadge,
  getSchemaAnnotations,
  slugifyFragment,
  usesSchemaStructureTable,
} from "./variables";
import type { SchemaLike } from "./variables";

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function joinPath(first: string, second: string) {
  return first && second ? `${first}.${second}` : first || second;
}

/** A range as a person says it: "2 to 40 characters", "at least 1 item", "at most 5". */
function range(min: unknown, max: unknown, unit?: string): string | undefined {
  const low = typeof min === "number" ? min : undefined;
  const high = typeof max === "number" ? max : undefined;
  const counted = (count: number) => (unit ? plural(count, unit) : String(count));
  if (low !== undefined && high !== undefined) {
    if (low === high) return `exactly ${counted(low)}`;
    return unit ? `${low} to ${high} ${unit}s` : `${low} to ${high}`;
  }
  if (low !== undefined) return `at least ${counted(low)}`;
  if (high !== undefined) return unit ? `up to ${counted(high)}` : `at most ${high}`;
  return undefined;
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (value === null || typeof value !== "object") return String(value);
  return JSON.stringify(value);
}

/** The branch of a nullable `oneOf` that is not `null`, or undefined for any other node. */
function nullableOf(node: Node): Node | undefined {
  const branches = Array.isArray(node.oneOf) ? node.oneOf.filter(isNode) : [];
  if (branches.length !== 2) return undefined;
  const nulls = branches.filter((branch) => "const" in branch && branch.const === null);
  return nulls.length === 1 ? branches.find((branch) => !nulls.includes(branch)) : undefined;
}

function isChoiceList(node: Node): boolean {
  return (
    Array.isArray(node.oneOf) &&
    node.oneOf.length > 0 &&
    node.oneOf.every((branch) => isNode(branch) && "const" in branch)
  );
}

/** A node's variants: branches that are objects, each giving one field a constant of its own. */
function variantsOf(node: Node): { key: string; branches: [unknown, Node][] } | undefined {
  const branches = Array.isArray(node.oneOf) ? node.oneOf.filter(isNode) : [];
  if (branches.length < 2 || !branches.every((branch) => isNode(branch.properties)))
    return undefined;
  const constantAt = (branch: Node, key: string) => {
    const field = (branch.properties as Node)[key];
    return isNode(field) ? field.const : undefined;
  };
  const key = Object.keys(branches[0].properties as Node).find((each) => {
    const values = branches.map((branch) => constantAt(branch, each));
    return !values.includes(undefined) && new Set(values).size === values.length;
  });
  return key === undefined
    ? undefined
    : { key, branches: branches.map((branch) => [constantAt(branch, key), branch]) };
}

/** The branches of a `oneOf` that is neither a list of choices, nor a nullable value, nor variants. */
function branchesOf(node: Node): Node[] | undefined {
  if (!Array.isArray(node.oneOf) || isChoiceList(node) || nullableOf(node) || variantsOf(node))
    return undefined;
  return node.oneOf.filter(isNode);
}

/** One choice: its value, the title it shows and what else its vocabulary gives it. */
interface Choice {
  value: unknown;
  title?: string;
  fields: [string, unknown][];
}

function toChoice(value: unknown, entry: unknown): Choice {
  const { title, ...fields } = isNode(entry) ? entry : {};
  return {
    value,
    title: typeof title === "string" ? title : undefined,
    fields: Object.entries(fields),
  };
}

/** A node's choices, from an `enum` and its `options` annotation, or from a `oneOf` of consts. */
function choicesOf(node: Node): Choice[] | undefined {
  if (Array.isArray(node.enum)) {
    const options = getSchemaAnnotations(node)?.options;
    return node.enum.map((value) => {
      const key = typeof value === "string" ? value : JSON.stringify(value);
      return toChoice(value, isNode(options) ? options[key] : undefined);
    });
  }
  if (isChoiceList(node)) {
    return (node.oneOf as Node[]).map((branch) =>
      toChoice(branch.const, getSchemaAnnotations(branch)),
    );
  }
  return undefined;
}

/* ---------------------------------------------------------------------------
 * What changes: mutations that change a field, and issues that report on it,
 * each linking to its card on the Mutations or Issues tab.
 * ------------------------------------------------------------------------- */

/** A mutation or an issue entry, as a link to its card on the Mutations or Issues tab. */
interface RuleLink {
  key: string;
  kind: "mutation" | "issue";
  to: { pathname: string; hash: string };
  /** The environments whose root lists hold it, for a schema with mutations or issues by environment. */
  environments: string[];
}

type Changes = Map<string, RuleLink[]>;

const ChangesContext = React.createContext<Changes>(new Map());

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
function collectChanges(schema: Node): Changes {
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
function FieldChanges(props: { links: RuleLink[] }) {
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

/** What a node's type reads as, with a link for a referenced schema. */
function TypeLabel(props: { node: Node; setKey?: string }) {
  const { node } = props;
  const nullable = nullableOf(node);
  if (nullable) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <TypeLabel node={nullable} setKey={props.setKey} />
        <span className="text-xs text-faint">or null</span>
      </span>
    );
  }
  if (typeof node.schema === "string")
    return <SchemaRefLink name={node.schema} setKey={props.setKey} />;
  if (node.type === "array" && isNode(node.items)) {
    const items = node.items;
    if (typeof items.schema === "string") {
      return (
        <span className="inline-flex items-center gap-1">
          <SchemaRefLink name={items.schema} setKey={props.setKey} />
          <TypeBadge>[]</TypeBadge>
        </span>
      );
    }
    return <TypeBadge>{`${typeof items.type === "string" ? items.type : "any"}[]`}</TypeBadge>;
  }
  if (typeof node.type === "string") return <TypeBadge>{node.type}</TypeBadge>;
  if (isChoiceList(node)) return <TypeBadge>choice</TypeBadge>;
  if (Array.isArray(node.oneOf)) return <TypeBadge>one of</TypeBadge>;
  return null;
}

/** A key or a value inside a sentence */
function Name(props: { children: React.ReactNode }) {
  return <code className="font-mono text-xs text-text">{props.children}</code>;
}

/** A read in words, as `describeRead` says it, with what it names set apart */
function ReadText(props: { read: unknown }) {
  return (
    <>
      {readParts(props.read)?.map((part, index) =>
        typeof part === "string" ? part : <Name key={index}>{part.name}</Name>,
      )}
    </>
  );
}

/** What each keyword asks with what it reads, as `range` words a written one: `at least variable minimumOrderTotal`. */
const READ_RULES: Record<
  (typeof READ_KEYWORDS)[number],
  (read: React.ReactNode) => React.ReactNode
> = {
  minimum: (read) => <>at least {read}</>,
  maximum: (read) => <>at most {read}</>,
  exclusiveMinimum: (read) => <>above {read}</>,
  exclusiveMaximum: (read) => <>below {read}</>,
  minLength: (read) => <>at least {read} characters</>,
  maxLength: (read) => <>up to {read} characters</>,
  minItems: (read) => <>at least {read} items</>,
  maxItems: (read) => <>up to {read} items</>,
  enum: (read) => <>one of {read}</>,
};

/** What each `format` asks of text, as a person reads it. */
const FORMAT_RULES: Record<string, string> = {
  date: "a date",
  "date-time": "a timestamp",
  semver: "a version",
};

/** A node's rules as a person reads them, rather than as keywords. */
function rulesOf(node: Node): React.ReactNode[] {
  const rules: React.ReactNode[] = [];
  const length = range(node.minLength, node.maxLength, "character");
  if (length) rules.push(length);
  const bounds = range(node.minimum, node.maximum);
  if (bounds) rules.push(bounds);
  for (const keyword of READ_KEYWORDS) {
    if (describeRead(node[keyword]))
      rules.push(READ_RULES[keyword](<ReadText read={node[keyword]} />));
  }
  if (typeof node.exclusiveMinimum === "number") rules.push(`above ${node.exclusiveMinimum}`);
  if (typeof node.exclusiveMaximum === "number") rules.push(`below ${node.exclusiveMaximum}`);
  if (typeof node.multipleOf === "number") rules.push(`a multiple of ${node.multipleOf}`);
  if (typeof node.pattern === "string") {
    rules.push(
      <>
        matches <Name>{node.pattern}</Name>
      </>,
    );
  }
  const format = typeof node.format === "string" ? FORMAT_RULES[node.format] : undefined;
  if (format) rules.push(format);
  const count = range(node.minItems, node.maxItems, "item");
  if (count) rules.push(count);
  if (node.uniqueItems === true) rules.push("no item twice");
  if ("const" in node && !isChoiceList(node)) {
    rules.push(
      <>
        always <Name>{JSON.stringify(node.const)}</Name>
      </>,
    );
  }
  // How a form reads the field: only what differs from the usual, an empty input that counts as missing.
  if (node.excluded === true) rules.push("left out until a mutation includes it");
  if (node.trim === true) rules.push("white space around it ignored");
  if (node.blank === "value") rules.push("empty counts as entered");
  // The fields it lists say so themselves. One listed elsewhere has nowhere else to say it.
  if (isNode(node.dependentRequired)) {
    const own = isNode(node.properties) ? node.properties : {};
    for (const [key, brings] of Object.entries(node.dependentRequired)) {
      const elsewhere = Array.isArray(brings) ? brings.filter((name) => !isNode(own[name])) : [];
      if (elsewhere.length > 0) {
        rules.push(
          <>
            <Name>{elsewhere.join(" and ")}</Name> required with <Name>{key}</Name>
          </>,
        );
      }
    }
  }
  if (node.additionalProperties === true) rules.push("any other keys too");
  // Without `properties` or `additionalProperties`, an object holds flat values only.
  if (node.type === "object" && !isNode(node.properties) && node.additionalProperties === undefined)
    rules.push("any keys, holding text, numbers, booleans or null");
  return rules;
}

function RuleList(props: { rules: React.ReactNode[] }) {
  if (props.rules.length === 0) return null;
  return (
    <ul className="flex flex-wrap text-ui leading-5 text-muted">
      {props.rules.map((rule, index) => (
        <li
          key={index}
          className="[overflow-wrap:anywhere] [&:not(:last-child)]:after:mx-1.5 [&:not(:last-child)]:after:text-faint [&:not(:last-child)]:after:content-['·']"
        >
          {rule}
        </li>
      ))}
    </ul>
  );
}

function ChoiceChips(props: { choices: Choice[] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {props.choices.map((choice, index) => (
        <li
          key={index}
          className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 rounded bg-raised px-1.5 py-0.5 text-xs leading-5"
        >
          <code className="font-mono text-xs text-text">{formatValue(choice.value)}</code>
          {choice.title && <span className="text-muted">{choice.title}</span>}
          {choice.fields.map(([name, value]) => (
            <span key={name} className="text-faint">
              {value === true ? name : `${name} ${formatValue(value)}`}
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** Names and values, such as annotations or messages by issue code, as a small grid. */
function NameValueGrid(props: { entries: [string, unknown][]; label?: string }) {
  if (props.entries.length === 0) return null;
  return (
    <div>
      {props.label && <p className="mb-1 text-xs text-faint">{props.label}</p>}
      <dl className="grid grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-ui leading-5">
        {props.entries.map(([name, value]) => (
          <React.Fragment key={name}>
            <dt className="font-mono text-xs leading-5 text-faint">{name}</dt>
            <dd className="text-text [overflow-wrap:anywhere]">{formatValue(value)}</dd>
          </React.Fragment>
        ))}
      </dl>
    </div>
  );
}

/** A `oneOf`'s branches, each with its type and rules. */
function Branches(props: { branches: Node[]; setKey?: string }) {
  return (
    <ul className="space-y-2">
      {props.branches.map((branch, index) => (
        <li key={index} className="flex flex-wrap items-center gap-2">
          <TypeLabel node={branch} setKey={props.setKey} />
          <RuleList rules={rulesOf(branch)} />
        </li>
      ))}
    </ul>
  );
}

/* ---------------------------------------------------------------------------
 * Fields
 * ------------------------------------------------------------------------- */

/** A field of an object, with what it shows and the fields inside it. */
/** Fields shown together: an object's, each item's, or those of one variant. */
interface FieldGroup {
  label?: string;
  /** A variant's rules that no one field's row holds. */
  rules?: React.ReactNode[];
  fields: Field[];
}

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
        fields: fieldsOf({ ...branch, properties }, prefix, [
          ...(scopes ?? messagesOf(node)),
          ...messagesOf(branch),
        ]),
      };
    }),
  ].filter((group: FieldGroup) => group.fields.length > 0 || Boolean(group.rules?.length));
}

/** Annotations shown in the grid: not the title, which leads, `options`, which the choices show, or `order`, which the fields follow. */
function gridAnnotations(annotations: Node): [string, unknown][] {
  return Object.entries(annotations).filter(
    ([name]) => name !== "title" && name !== "options" && name !== "order",
  );
}

/**
 * What changes a field, or a field inside the schema it references, whose own
 * fields have no rows here to say so.
 */
function changesOf(field: Field, changes: Changes): RuleLink[] {
  const own = changes.get(field.path) || [];
  if (typeof field.details.schema !== "string" && typeof field.items?.schema !== "string")
    return own;
  const inside = [...changes]
    .filter(([path]) => path.startsWith(`${field.path}.`))
    .flatMap(([, links]) => links)
    .filter(
      (link, index, all) =>
        all.findIndex((other) => other.key === link.key && other.kind === link.kind) === index,
    );
  return [...own, ...inside.filter((link) => !own.some((other) => other.key === link.key))];
}

function FieldRow(props: { field: Field; setKey?: string; nested?: boolean }) {
  const { field } = props;
  const changes = React.useContext(ChangesContext);
  const title = typeof field.annotations.title === "string" ? field.annotations.title : undefined;
  const branches = branchesOf(field.details);
  const rules = branches ? [] : rulesOf(field.details);
  const { items } = field;
  const choices = choicesOf(field.details) || (items && choicesOf(items));
  const itemRules = items && !field.children ? rulesOf(items) : [];
  // The vocabulary beside its choices: its own, a nullable list's enum branch's, or its items'.
  const vocabulary = choices
    ? [field.node, field.details, items].map((node) => node?.optionSchema).find(isNode)
    : undefined;
  const description =
    typeof field.node.description === "string" ? field.node.description.trim() : undefined;
  return (
    <li
      className={[
        "grid gap-x-6 gap-y-1.5",
        props.nested
          ? "py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]"
          : "px-4 py-3.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]",
      ].join(" ")}
    >
      <div className="min-w-0 leading-5">
        <code className="block font-mono text-ui font-medium text-text [overflow-wrap:anywhere]">
          {field.name === "*" ? "any other key" : field.name}
        </code>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <TypeLabel node={field.node} setKey={props.setKey} />
          {field.required ? (
            <span className="text-xs text-faint">required</span>
          ) : (
            field.requiredWith.length > 0 && (
              <span className="text-xs text-faint">
                required with{" "}
                <code className="font-mono text-muted">{field.requiredWith.join(" or ")}</code>
              </span>
            )
          )}
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        {title && <p className="text-ui font-medium leading-5 text-text">{title}</p>}
        {branches && <Branches branches={branches} setKey={props.setKey} />}
        <RuleList rules={[...rules, ...itemRules]} />
        {choices && <ChoiceChips choices={choices} />}
        <Vocabulary label="Choices follow" schema={vocabulary} setKey={props.setKey} />
        <NameValueGrid entries={gridAnnotations(field.annotations)} />
        <NameValueGrid entries={field.messages} label="When it fails" />
        <FieldChanges links={changesOf(field, changes)} />
        {description && <p className="text-ui text-muted">{description}</p>}
        {field.children?.map(({ label, rules, fields }, index) => (
          <div key={index}>
            {label && <p className="caption mb-1.5">{label}</p>}
            {rules && rules.length > 0 && (
              <div className="mb-1.5">
                <RuleList rules={rules} />
              </div>
            )}
            <ul className="divide-y divide-border border-l border-edge pl-4">
              {fields.map((child) => (
                <FieldRow key={child.name} field={child} setKey={props.setKey} nested />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </li>
  );
}

/** A vocabulary a schema's annotations or choices follow: a referenced schema, or one written inline. */
function Vocabulary(props: { label: string; schema: unknown; setKey?: string }) {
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
  // A field a mutation adds, or one the schema lists nowhere, has no row of its own.
  const known = new Set(props.fieldPaths || []);
  const added = props.fieldPaths
    ? [...changes.entries()].filter(
        ([path, links]) =>
          path !== "" &&
          !known.has(path) &&
          ![...known].some((field) => path.startsWith(`${field}.`)) &&
          links.some((link) => link.kind === "mutation"),
      )
    : [];
  const shown =
    title ||
    gridAnnotations(annotations).length > 0 ||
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
      <NameValueGrid entries={gridAnnotations(annotations)} />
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
      <NameValueGrid entries={messages} label="When it fails" />
      <FieldChanges links={own} />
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
  const isList = schema.type === "array" && isNode(schema.items);
  const items = isList ? (schema.items as Node) : undefined;
  const groups: FieldGroup[] = items
    ? isNode(items.properties) || variantsOf(items)
      ? groupsOf(items)
      : [{ fields: [toField("each item", NO_PATH, items, false, [])] }]
    : groupsOf(schema);
  const fields = groups.flatMap((group) => group.fields);

  return (
    <SchemaCard schema={schema} setKey={props.setKey} fieldPaths={pathsOf(fields)}>
      {rootRules.length > 0 && (
        <div className="border-b border-border px-4 py-3">
          <RuleList rules={rootRules} />
        </div>
      )}
      {groups.map(({ label, rules, fields }, index) => (
        <React.Fragment key={index}>
          {label && <p className="caption border-y border-border px-4 py-2">{label}</p>}
          {rules && rules.length > 0 && (
            <div className="border-b border-border px-4 py-3">
              <RuleList rules={rules} />
            </div>
          )}
          {fields.length > 0 && (
            <ul className="divide-y divide-border">
              {fields.map((field) => (
                <FieldRow key={field.path || field.name} field={field} setKey={props.setKey} />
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
  const branches = (props.schema.oneOf as Node[]) || [];
  return (
    <SchemaCard schema={props.schema} setKey={props.setKey}>
      <ul className="divide-y divide-border">
        {branches.map((branch, index) => {
          const annotations = getSchemaAnnotations(branch) || {};
          const title = typeof annotations.title === "string" ? annotations.title : undefined;
          return (
            <li
              key={index}
              className="grid gap-x-6 gap-y-1.5 px-4 py-3.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]"
            >
              <code className="font-mono text-ui font-medium text-text [overflow-wrap:anywhere]">
                {formatValue(branch.const)}
              </code>
              <div className="min-w-0 space-y-2">
                {title && <p className="text-ui font-medium leading-5 text-text">{title}</p>}
                <NameValueGrid entries={gridAnnotations(annotations)} />
                {!title && gridAnnotations(annotations).length === 0 && (
                  <p className="text-ui text-faint">No annotations</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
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
              {choices && <ChoiceChips choices={choices} />}
            </>
          )}
        </div>
      </div>
    </SchemaCard>
  );
}

/** A schema on its Overview: as choices, as one value, or as fields, whichever reads it best. */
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
      {usesSchemaStructureTable(schema as SchemaLike) ? (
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
          <p className="text-sm text-muted">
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
            <p className="text-sm text-text">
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
              <p className="text-sm text-muted">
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
