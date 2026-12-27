import type {
  EntityReference,
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionsRequest,
  InstructionsResponse,
} from "@featurevisor/types";

import { getCatalogBasePath } from "../basePath";
import type { RepositoryBranch, RepositoryRequest, RepositoryResponse } from "../repository";
import { inPlainWords } from "./plainWords";

/** A definition, in the set it is in where the project has sets */
export interface Definition {
  kind: EntityType;
  key: string;
  set?: string;
}

export type Execute = (request: InstructionsRequest) => Promise<InstructionsResponse>;

/** How long a request may take, far beyond any that is still being worked on */
const PATIENCE = 60_000;

const listeners = new Set<() => void>();

/** Has something done each time that files of the project were written from here */
export function onWritten(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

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
  if (response.written) listeners.forEach((listener) => listener());
  const { errors, ...rest } = response;
  return { ...rest, errors: errors.filter(isFirstAt).map(inPlainWords) };
};

/**
 * What the repository of the project has that is not committed, or the same after something was asked
 * of it. That takes as long as its hooks do.
 */
export async function askRepository(request?: RepositoryRequest): Promise<RepositoryResponse> {
  const answer = await fetch(
    `${getCatalogBasePath()}repository`,
    request && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  return answer.json();
}

/** Every branch that the repository of the project has, here or on a remote */
export async function readBranches(): Promise<RepositoryBranch[]> {
  const answer = await fetch(`${getCatalogBasePath()}repository?branches`);
  return ((await answer.json()) as RepositoryResponse).branches ?? [];
}

/** What a file of the project said as of a commit, or why that is not known */
export async function readVersion(commit: string, file: string): Promise<RepositoryResponse> {
  const asked = new URLSearchParams({ commit, file });
  const answer = await fetch(`${getCatalogBasePath()}repository?${asked}`);
  return (await answer.json()) as RepositoryResponse;
}

/** One place is told one thing at a time, as what is written there next may settle the others */
function isFirstAt(issue: InstructionIssue, index: number, issues: InstructionIssue[]) {
  const toPlace = (each: InstructionIssue) => JSON.stringify([each.path, definitionOf(each)]);
  return (
    issue.path === undefined ||
    issues.findIndex((other) => toPlace(other) === toPlace(issue)) === index
  );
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
