import * as React from "react";
import { Link } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import { ValueParts, WORD_CLASS } from "./value";
import { describeRead, isNode, READ_KEYWORDS, readParts, type Node } from "./schemaNodes";

/**
 * What a schema says of one value, in the words a person would use: its type, its rules and its
 * choices. Schemas, attributes and variables all read the same because all of them take it from here.
 */

/** A node's annotations, or undefined when it has none. Only schema files carry them. */
export function getSchemaAnnotations(schema: unknown): Record<string, unknown> | undefined {
  const annotations =
    schema && typeof schema === "object" && !Array.isArray(schema)
      ? (schema as Node).annotations
      : undefined;
  return annotations &&
    typeof annotations === "object" &&
    !Array.isArray(annotations) &&
    Object.keys(annotations).length > 0
    ? (annotations as Record<string, unknown>)
    : undefined;
}

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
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

export function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (value === null || typeof value !== "object") return String(value);
  return JSON.stringify(value);
}

/** The branch of a nullable `oneOf` that is not `null`, or undefined for any other node. */
export function nullableOf(node: Node): Node | undefined {
  const branches = Array.isArray(node.oneOf) ? node.oneOf.filter(isNode) : [];
  if (branches.length !== 2) return undefined;
  const nulls = branches.filter((branch) => "const" in branch && branch.const === null);
  return nulls.length === 1 ? branches.find((branch) => !nulls.includes(branch)) : undefined;
}

export function isChoiceList(node: Node): boolean {
  return (
    Array.isArray(node.oneOf) &&
    node.oneOf.length > 0 &&
    node.oneOf.every((branch) => isNode(branch) && "const" in branch)
  );
}

/** A node's variants: branches that are objects, each giving one field a constant of its own. */
export function variantsOf(node: Node): { key: string; branches: [unknown, Node][] } | undefined {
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

/**
 * The branches of a `oneOf` that is neither a list of choices, nor a nullable value, nor variants,
 * where any of them says more than its type, as the types alone make the node's own name.
 */
export function branchesOf(node: Node): Node[] | undefined {
  if (!Array.isArray(node.oneOf) || isChoiceList(node) || nullableOf(node) || variantsOf(node))
    return undefined;
  const branches = node.oneOf.filter(isNode);
  return branches.every(({ type, ...rest }) => type && Object.keys(rest).length === 0)
    ? undefined
    : branches;
}

/** One choice: its value, the title it shows and what else its vocabulary gives it. */
export interface Choice {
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
export function choicesOf(node: Node): Choice[] | undefined {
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

/** A node's type in a word, such as "string", "string[]" or "string or integer" */
export function getTypeName(node: Node): string | undefined {
  if (node.type === "array" && isNode(node.items)) {
    const { schema, oneOf } = node.items;
    // Of several kinds of the same type, that is what they are
    const forms = Array.isArray(oneOf) && !isChoiceList(node.items) ? oneOf : [node.items];
    const names = forms.map((form) => (isNode(form) && getTypeName(form)) || "any");
    const name = typeof schema === "string" ? schema : [...new Set(names)].join(" or ");
    return name.includes(" ") ? `(${name})[]` : `${name}[]`;
  }
  if (typeof node.type === "string") return node.type;
  if (isChoiceList(node)) return "choice";
  if (!Array.isArray(node.oneOf)) return undefined;
  // Its forms are told one by one where they say more than their types
  if (branchesOf(node) || variantsOf(node)) return "one of";
  return node.oneOf.map((form) => (isNode(form) ? getTypeName(form) : "any")).join(" or ");
}

/** What a node's type reads as, with a link for a referenced schema. */
export function TypeLabel(props: { node: Node; setKey?: string }) {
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
  const { items } = node;
  if (node.type === "array" && isNode(items) && typeof items.schema === "string") {
    return (
      <span className="inline-flex items-center gap-1">
        <SchemaRefLink name={items.schema} setKey={props.setKey} />
        <TypeBadge>[]</TypeBadge>
      </span>
    );
  }
  const name = getTypeName(node);
  return name ? <TypeBadge>{name}</TypeBadge> : null;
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

type ReadKeyword = (typeof READ_KEYWORDS)[number];

/** What each keyword asks with what it reads, as `range` words a written one: `at least variable minimumOrderTotal`. */
const READ_RULES: Record<ReadKeyword, (read: React.ReactNode) => React.ReactNode> = {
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

/** A keyword's rule where it reads its value, with what goes while there is nothing to read */
function readRule(keyword: ReadKeyword, read: unknown): React.ReactNode {
  if (!isNode(read) || !describeRead(read)) return undefined;
  const { ifMissing } = read;
  return (
    <>
      {READ_RULES[keyword](<ReadText read={read} />)}
      {ifMissing === "skip" && ", if there is one"}
      {isNode(ifMissing) && (
        <>
          , or else <Name>{formatValue(ifMissing.value)}</Name>
        </>
      )}
    </>
  );
}

/** What each `format` asks of text, as a person reads it. */
const FORMAT_RULES: Record<string, string> = {
  date: "a date",
  "date-time": "a timestamp",
  semver: "a version",
};

/** A node's rules as a person reads them, rather than as keywords. */
export function rulesOf(node: Node): React.ReactNode[] {
  const rules: React.ReactNode[] = [];
  /** Two bounds as one range, or each by itself where either is read from elsewhere */
  const bounds = (low: ReadKeyword, high: ReadKeyword, unit?: string) => {
    const areRead = [low, high].some((keyword) => describeRead(node[keyword]));
    if (!areRead) return rules.push(...[range(node[low], node[high], unit)].filter(Boolean));
    for (const keyword of [low, high]) {
      const [min, max] = keyword === low ? [node[low]] : [undefined, node[high]];
      const rule = readRule(keyword, node[keyword]) ?? range(min, max, unit);
      if (rule) rules.push(rule);
    }
  };
  bounds("minLength", "maxLength", "character");
  bounds("minimum", "maximum");
  for (const [keyword, word] of [
    ["exclusiveMinimum", "above"],
    ["exclusiveMaximum", "below"],
  ] as const) {
    const bound = node[keyword];
    const rule = typeof bound === "number" ? `${word} ${bound}` : readRule(keyword, bound);
    if (rule) rules.push(rule);
  }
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
  bounds("minItems", "maxItems", "item");
  if (node.uniqueItems === true) rules.push("no item twice");
  if ("const" in node && !isChoiceList(node)) {
    rules.push(
      <>
        always <Name>{JSON.stringify(node.const)}</Name>
      </>,
    );
  }
  // How a form reads the field: only what differs from the usual, an empty input that counts as missing.
  if (node.trim === true) rules.push("white space around it ignored");
  if (node.blank === "value") rules.push("empty counts as entered");
  if (node.excluded === true) rules.push("left out until a mutation includes it");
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
  // What it can be, which are chips after its rules where they are written in place, comes last
  const choices = readRule("enum", node.enum);
  if (choices) rules.push(choices);
  if (node.additionalProperties === true) rules.push("any other keys too");
  // Without `properties` or `additionalProperties`, an object holds flat values only.
  if (node.type === "object" && !isNode(node.properties) && node.additionalProperties === undefined)
    rules.push("any keys, holding text, numbers, booleans or null");
  return rules;
}

export function RuleList(props: { rules: React.ReactNode[] }) {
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

/**
 * Whether choices are read in rows, which is once any of them says more than what it is called or
 * could. Until then they are words in a line, each with its title.
 */
export const areRows = (choices: Choice[], hasVocabulary = false) =>
  hasVocabulary || choices.some(({ fields }) => fields.length > 0);

/** The choices of a value, as its editor has them as well: see `ChoicesInput` */
export function Choices(props: { choices: Choice[]; hasVocabulary?: boolean }) {
  const { choices } = props;
  if (areRows(choices, props.hasVocabulary)) {
    const rows = choices.map(({ value, title, fields }) => ({
      value,
      ...(title === undefined ? {} : { title }),
      ...Object.fromEntries(fields),
    }));
    return (
      <div className="@container min-w-0">
        <ValueParts value={rows} />
      </div>
    );
  }
  return (
    <ul className={CHOICES_CLASS}>
      {choices.map((choice, index) => (
        <li key={index} className={CHOICE_CLASS}>
          <span className="[overflow-wrap:anywhere]">{formatValue(choice.value)}</span>
          {choice.title && <span className="font-sans text-muted">{choice.title}</span>}
        </li>
      ))}
    </ul>
  );
}

export const CHOICES_CLASS = "flex min-w-0 max-w-full flex-wrap items-center gap-x-1";
export const CHOICE_CLASS = `${WORD_CLASS} flex-wrap items-baseline gap-x-1.5`;

/** A `oneOf`'s branches, each with its type and rules. */
export function Branches(props: { branches: Node[]; setKey?: string }) {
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

/** What a node says beside its type: its rules in words, its choices, its forms and why it is there */
export function readNode(node: Node) {
  const details = nullableOf(node) || node;
  const items = details.type === "array" && isNode(details.items) ? details.items : undefined;
  return {
    rules: [...rulesOf(details), ...(items ? rulesOf(items) : [])],
    choices: choicesOf(details) || (items && choicesOf(items)),
    forms: branchesOf(details) || (items && branchesOf(items)),
    description: [node, items]
      .map((each) => each?.description)
      .find((text): text is string => typeof text === "string" && text.trim() !== "")
      ?.trim(),
  };
}

/** What a value may be, in a line or two */
export function AllowedValues(props: { node: Node; setKey?: string }) {
  const { rules, choices, forms } = readNode(props.node);
  return (
    <div className="space-y-1.5">
      {forms && <Branches branches={forms} setKey={props.setKey} />}
      <RuleList rules={rules} />
      {choices && <Choices choices={choices} />}
    </div>
  );
}
