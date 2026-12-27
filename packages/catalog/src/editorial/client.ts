import type {
  EntityReference,
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionsRequest,
  InstructionsResponse,
} from "@featurevisor/types";

import { getCatalogBasePath } from "../basePath";

/** A definition, in the set it is in where the project has sets */
export interface Definition {
  kind: EntityType;
  key: string;
  set?: string;
}

export type Execute = (request: InstructionsRequest) => Promise<InstructionsResponse>;

/** How long a request may take, far beyond any that is still being worked on */
const PATIENCE = 60_000;

/** Runs instructions on the server this page came from */
export const execute: Execute = async (request) => {
  const response: InstructionsResponse | undefined = await fetch(
    `${getCatalogBasePath()}instructions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(PATIENCE),
    },
  )
    .then((answer) => answer.json())
    .catch(() => undefined);
  // Something else may be running at its address by now
  if (!Array.isArray(response?.errors)) {
    throw new Error("The Catalog’s server does not answer. Is it still running?");
  }
  const { errors, ...rest } = response;
  return { ...rest, errors: errors.filter(isFirstAt).map(sayWhat) };
};

/** One place is told one thing at a time, as what is written there next may settle the others */
function isFirstAt(issue: InstructionIssue, index: number, issues: InstructionIssue[]) {
  const toPlace = (each: InstructionIssue) => JSON.stringify([each.path, definitionOf(each)]);
  return (
    issue.path === undefined ||
    issues.findIndex((other) => toPlace(other) === toPlace(issue)) === index
  );
}

/** The ways a missing field is told in a terminal, with the type it has or with who asks for it */
const MISSING =
  /^(?:Required|Missing required `[^`]+`\. Expected \w+\.|Missing `[^`]+`, which this project's metadataSchema requires\.)$/;

/** On a page a problem stands without the path that a terminal has beside it */
function sayWhat(issue: InstructionIssue): InstructionIssue {
  const what = issue.path?.split("/").pop();
  if (!what || !MISSING.test(issue.message)) return issue;
  const article = what.endsWith("s") ? "" : /^[aeiou]/i.test(what) ? "an " : "a ";
  return { ...issue, message: `It needs ${article}${what}.` };
}

/** How an instruction names a definition, such as `{ feature: "checkout" }` */
export function refer({ kind, key }: Definition): EntityReference {
  return { [kind]: key } as EntityReference;
}

export function idOf({ kind, key, set = "" }: Definition) {
  return [set, kind, key].join("\u0000");
}

/** The definition a problem, a change or a reference is about */
export function definitionOf(
  value: Partial<Record<EntityType, string>> | InstructionIssue,
  set?: string,
): Definition | undefined {
  const names = value as Partial<Record<EntityType, string>>;
  const kind = KINDS.find((each) => typeof names[each] === "string");
  return kind && { kind, key: names[kind]!, set };
}

const KINDS: EntityType[] = [
  "feature",
  "segment",
  "attribute",
  "variable",
  "schema",
  "target",
  "query",
  "test",
  "scenario",
];

/** Kinds whose own specs can be run */
const TESTED: EntityType[] = ["feature", "segment", "variable", "schema", "test", "scenario"];

/** What a spec is for, or the definition itself */
export function subjectOf(definition: Definition, value?: Record<string, unknown>): Definition {
  const kind = definition.kind === "test" && value && TESTED.find((each) => value[each]);
  return kind ? { kind, key: String(value[kind]), set: definition.set } : definition;
}

export function testOf(definition: Definition): Instruction[] {
  return TESTED.includes(definition.kind)
    ? [{ op: "test", ...refer(definition) } as Instruction]
    : [];
}
