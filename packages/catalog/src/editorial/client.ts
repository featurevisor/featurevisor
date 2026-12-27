import type {
  EntityReference,
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionsRequest,
  InstructionsResponse,
  LintInstructionResult,
} from "@featurevisor/types";

import { getCatalogBasePath } from "../basePath";
import type { RepositoryBranch, RepositoryRequest, RepositoryResponse } from "../repository";
import { EDITORIAL_MARK, PROJECT_HEADER } from "../served";
import { inPlainWords } from "./plainWords";
import { isObject } from "./values";

/** A definition, in the set it is in where the project has sets */
export interface Definition {
  kind: EntityType;
  key: string;
  set?: string;
}

export type Execute = (request: InstructionsRequest) => Promise<InstructionsResponse>;

/** How long a request may take, far beyond any that is still being worked on */
const PATIENCE = 60_000;

/** The project that this page is of, as another one may be served from its address by now */
export function getProject(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const mark = document.querySelector(`meta[name="${EDITORIAL_MARK}"]`);
  return mark?.getAttribute("content") || undefined;
}

/** Asks the server about that project and no other, or with a body for something to be done in it */
async function ask<T>(address: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers = { "Content-Type": "application/json", [PROJECT_HEADER]: getProject() ?? "" };
  const answer = await fetch(`${getCatalogBasePath()}${address}`, {
    headers,
    signal,
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  });
  return answer.json();
}

type Listener = (files: string[]) => void;
const listeners = new Set<Listener>();

/** Has something done each time that files of the project were written from here, told which */
export function onWritten(listener: Listener) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const isOfLint = (result: unknown): result is LintInstructionResult =>
  isObject(result) && Array.isArray(result.errors);

/** Runs instructions on the server this page came from */
export const execute: Execute = async (request) => {
  const response = await ask<InstructionsResponse>(
    "instructions",
    request,
    AbortSignal.timeout(PATIENCE),
  ).catch(() => undefined);
  // Something else may be running at its address by now, or refuse what is of another project
  if (!Array.isArray(response?.errors) || !Array.isArray(response.results)) {
    const refusal = response?.errors?.[0]?.message;
    throw new Error(refusal ?? "The editor’s server does not answer. Is it still running?");
  }
  if (response.written) {
    const files = response.changes.flatMap(({ file }) => file ?? []);
    listeners.forEach((listener) => listener(files));
  }
  return {
    ...response,
    errors: pickFirsts(response.errors).map(inPlainWords),
    // In the same words, as what is wrong is told from what was before by what is said of it
    results: response.results.map((result) =>
      isOfLint(result) ? { ...result, errors: result.errors.map(inPlainWords) } : result,
    ),
  };
};

/**
 * What the repository of the project has that is not committed, or the same after something was asked
 * of it. That takes as long as its hooks do.
 */
export const askRepository = (request?: RepositoryRequest) =>
  ask<RepositoryResponse>("repository", request);

/** Every branch that the repository of the project has, here or on a remote */
export async function readBranches(): Promise<RepositoryBranch[]> {
  return (await ask<RepositoryResponse>("repository?branches")).branches ?? [];
}

/** What a file of the project said as of a commit, or why that is not known */
export const readVersion = (commit: string, file: string) =>
  ask<RepositoryResponse>(`repository?${new URLSearchParams({ commit, file })}`);

/** One place is told one thing at a time, as what is written there next may settle the others */
function pickFirsts(issues: InstructionIssue[]): InstructionIssue[] {
  const places = new Set<string>();
  return issues.filter((issue) => {
    if (issue.path === undefined) return true;
    const place = JSON.stringify([issue.path, definitionOf(issue)]);
    if (places.has(place)) return false;
    places.add(place);
    return true;
  });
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
