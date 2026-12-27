import type { EntityType } from "./history";

/**
 * Instructions: JSON that reads and changes a Featurevisor project, the same through the CLI's
 * `featurevisor execute`, Node's `executeInstructions` and any other transport.
 */

/** A definition, named the way Featurevisor names it everywhere: `{ "feature": "checkout" }` */
export type EntityReference = {
  [T in EntityType]: { [K in T]: string } & { [K in Exclude<EntityType, T>]?: never };
}[EntityType];

/** An opaque version of a definition or project, compared, never computed */
export type InstructionHash = string;

/**
 * A JSON Pointer, RFC 6901. In a list, a token starting with "@" names an item by its identity:
 * an object by its `key`, a variation by its `value`, and a string by itself, as in
 * `/rules/production/@everyone`. A key that starts with "@" is written with one more, as in
 * `/rules/production/@@beta`.
 */
export type JsonPointer = string;

/** A JSON Patch operation, RFC 6902, over pointers that may name list items by identity */
export type PatchOperation =
  | { op: "add"; path: JsonPointer; value: unknown }
  | { op: "remove"; path: JsonPointer }
  | { op: "replace"; path: JsonPointer; value: unknown }
  | { op: "move"; from: JsonPointer; path: JsonPointer }
  | { op: "copy"; from: JsonPointer; path: JsonPointer }
  | { op: "test"; path: JsonPointer; value: unknown };

export type InstructionOp =
  | "describe"
  | "list"
  | "read"
  | "references"
  | "lint"
  | "evaluate"
  | "create"
  | "replace"
  | "update"
  | "delete"
  | "rename"
  | "copy";

export interface DescribeInstruction {
  op: "describe";
}

export interface ListInstruction {
  op: "list";
  /** One kind or several, every kind when left out */
  type?: EntityType | EntityType[];
  /** Globs over keys, where `*` matches any characters and `?` one */
  keys?: string | string[];
  /** Pointers and the values found there, or contained there when the value is a list */
  where?: Record<JsonPointer, unknown>;
  /** Include each definition's value */
  values?: boolean;
}

export type ReadInstruction = { op: "read"; path?: JsonPointer } & EntityReference;
export type ReferencesInstruction = { op: "references" } & EntityReference;
export type LintInstruction = { op: "lint" } & (EntityReference | {});
export type EvaluateInstruction = {
  op: "evaluate";
  context?: Record<string, unknown>;
  environment?: string;
  target?: string;
} & ({ feature: string } | { variable: string });

export type CreateInstruction = { op: "create"; value: Record<string, unknown> } & EntityReference;
export type ReplaceInstruction = {
  op: "replace";
  value: Record<string, unknown>;
  ifMatch?: InstructionHash;
} & EntityReference;
export type UpdateInstruction = {
  op: "update";
  patch: PatchOperation[];
  ifMatch?: InstructionHash;
} & EntityReference;
export type DeleteInstruction = { op: "delete"; ifMatch?: InstructionHash } & EntityReference;
export type RenameInstruction = {
  op: "rename";
  to: string;
  /** Rewrite every reference to the definition, true by default */
  updateReferences?: boolean;
  ifMatch?: InstructionHash;
} & EntityReference;
export type CopyInstruction = {
  op: "copy";
  to: string;
  ifMatch?: InstructionHash;
} & EntityReference;

export type Instruction =
  | DescribeInstruction
  | ListInstruction
  | ReadInstruction
  | ReferencesInstruction
  | LintInstruction
  | EvaluateInstruction
  | CreateInstruction
  | ReplaceInstruction
  | UpdateInstruction
  | DeleteInstruction
  | RenameInstruction
  | CopyInstruction;

export interface InstructionsRequest {
  /** The protocol version, 1 when left out */
  version?: 1;
  instructions: Instruction[];
  /** Do everything except writing */
  dryRun?: boolean;
  /** The Set every instruction works in, in projects with Sets */
  set?: string;
  /** The project's hash, as `describe` returned it */
  ifMatch?: InstructionHash;
}

/** A problem, with the definition, file and place it is about where it has them */
export type InstructionIssue = {
  code: string;
  message: string;
  /** The instruction it came from */
  instruction?: number;
  /** Where in the definition, or in the request for `invalid_request` and `context_value_mismatch` */
  path?: JsonPointer;
  /** The definition's file, relative to the project */
  file?: string;
  hint?: string;
  /** Where inside a condition expression, one based */
  line?: number;
  column?: number;
  details?: Record<string, unknown>;
} & (EntityReference | {});

export type EntityChange = EntityReference & {
  change: "create" | "update" | "delete" | "rename";
  /** The key it had before a rename */
  from?: string;
  /** The file, relative to the project */
  file?: string;
  /** The file it had before a rename moved it */
  previousFile?: string;
  hash?: InstructionHash;
  previousHash?: InstructionHash;
  /** A unified diff of the file */
  diff: string;
};

export interface DescribeResult {
  version: 1;
  ops: InstructionOp[];
  /** The project's hash, or the selected Set's */
  hash?: InstructionHash;
  set?: string;
  /** The project's Sets, or false without them */
  sets: string[] | false;
  environments: string[] | false;
  tags: string[];
  namespaceCharacter: string;
  extension: string;
  conditionExpressions: boolean;
  /** Whether every request is written all or nothing */
  atomic: boolean;
  counts?: Partial<Record<EntityType, number>>;
}

export interface ListResult {
  items: (EntityReference & { hash: InstructionHash; value?: unknown })[];
}

export type ReadResult = EntityReference & {
  hash: InstructionHash;
  file?: string;
  path?: JsonPointer;
  value: unknown;
};

export type ReferenceLocation = EntityReference & { path: JsonPointer };

export type ReferencesResult = EntityReference & {
  uses: ReferenceLocation[];
  usedBy: ReferenceLocation[];
};

export interface LintInstructionResult {
  valid: boolean;
  errors: InstructionIssue[];
  warnings: InstructionIssue[];
}

/** Why the SDK gave a value, in the words of its evaluation */
export interface EvaluationDetails {
  /** Such as "rule", "allocated", "forced", "disabled" or "variable_default" */
  reason: string;
  /** The rule that decided, when one did */
  ruleKey?: string;
  /** The force entry that decided, by its index in the environment's force list, when one did */
  forceIndex?: number;
  /** Where the user fell in the bucket, from 0 to 100,000, when bucketing decided */
  bucketValue?: number;
}

export type EvaluateResult =
  | {
      feature: string;
      enabled: boolean;
      variation: string | null;
      variables: Record<string, unknown>;
      /** Why, for the flag, the variation and each variable, as `featurevisor evaluate` names them */
      evaluations: {
        flag: EvaluationDetails;
        variation: EvaluationDetails;
        variables: Record<string, EvaluationDetails>;
      };
    }
  | { variable: string; value: unknown; evaluation: EvaluationDetails };

export type WriteResult = EntityReference & { hash: InstructionHash };
export type DeleteResult = EntityReference;
export type RenameResult = EntityReference & {
  from: string;
  hash: InstructionHash;
  updated: EntityReference[];
};
export type CopyResult = EntityReference & { from: string; hash: InstructionHash };

export type InstructionResult =
  | DescribeResult
  | ListResult
  | ReadResult
  | ReferencesResult
  | LintInstructionResult
  | EvaluateResult
  | WriteResult
  | DeleteResult
  | RenameResult
  | CopyResult;

export interface InstructionsResponse {
  version: 1;
  /** Every instruction succeeded and validation passed */
  ok: boolean;
  dryRun: boolean;
  /** Files changed on disk */
  written: boolean;
  /** One per instruction, in order, up to the first that failed */
  results: InstructionResult[];
  /** One per definition the request changes */
  changes: EntityChange[];
  errors: InstructionIssue[];
  warnings: InstructionIssue[];
}
