import type { BucketBy } from "./bucket";
import type { DatafileContent } from "./datafile";
import type { EntityType } from "./history";
import type { MetadataKind } from "./metadata";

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

/** What each operation gives back, by its `op` */
export interface InstructionResults {
  describe: DescribeResult;
  list: ListResult;
  read: ReadResult;
  references: ReferencesResult;
  lint: LintInstructionResult;
  test: TestInstructionResult;
  evaluate: EvaluateResult;
  datafile: DatafileResult;
  create: WriteResult;
  replace: WriteResult;
  update: WriteResult;
  delete: DeleteResult;
  rename: RenameResult;
  copy: CopyResult;
}

export type InstructionOp = keyof InstructionResults;

/** The result of an instruction, or of one with a given `op` */
export type InstructionResult<Op extends InstructionOp = InstructionOp> = InstructionResults[Op];

export interface DescribeInstruction {
  op: "describe";
}

export interface ListInstruction {
  op: "list";
  /** One kind or several, every kind when left out */
  type?: EntityType | EntityType[];
  /** Patterns over keys, where `*` matches any characters, as in Targets */
  keys?: string | string[];
  /**
   * Pointers and the values found there, or contained there when the value is a list. `null` also
   * finds definitions with nothing there.
   */
  where?: Record<JsonPointer, unknown>;
  /** Include each definition's value, or only what these pointers find in it */
  values?: boolean | JsonPointer[];
  /** Include what each definition uses and is used by, as `references` gives it for one */
  references?: boolean;
}

export type ReadInstruction = {
  op: "read";
  path?: JsonPointer;
  /** Include the file's text, which a file that cannot be parsed still has */
  source?: boolean;
} & EntityReference;
export type ReferencesInstruction = { op: "references" } & EntityReference;
export type LintInstruction = { op: "lint" } & (EntityReference | {});
/**
 * Runs every spec, the specs of one definition, or one spec by its own key. A request whose specs
 * fail writes nothing.
 */
export type TestInstruction = { op: "test" } & (
  | { feature: string }
  | { segment: string }
  | { variable: string }
  | { schema: string }
  | { test: string }
  | { scenario: string }
  | {}
);
export type EvaluateInstruction = {
  op: "evaluate";
  context?: Record<string, unknown>;
  environment?: string;
  target?: string;
} & ({ feature: string } | { variable: string });

/** The datafile applications would load, for one Target or the whole project. Nothing is written. */
export interface DatafileInstruction {
  op: "datafile";
  environment?: string;
  target?: string;
}

/** A whole definition: its value, or its file's text, which is written as it is given */
export type InstructionContents =
  | { value: Record<string, unknown>; source?: never }
  | { source: string; value?: never };

export type CreateInstruction = { op: "create" } & InstructionContents & EntityReference;
export type ReplaceInstruction = {
  op: "replace";
  ifMatch?: InstructionHash;
} & InstructionContents &
  EntityReference;
export type UpdateInstruction = {
  op: "update";
  patch: PatchOperation[];
  ifMatch?: InstructionHash;
} & EntityReference;
export type DeleteInstruction = { op: "delete"; ifMatch?: InstructionHash } & EntityReference;
export type RenameInstruction = {
  op: "rename";
  to: string;
  /**
   * Rewrite what names the definition, true by default. A test's matrix and a Target's pattern stay
   * as they are, each with a warning.
   */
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
  | TestInstruction
  | EvaluateInstruction
  | DatafileInstruction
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
  /** The instruction behind it: the last to change the definition, or what the definition names */
  instruction?: number;
  /** Where in the definition, or in the request for `invalid_request` and `context_value_mismatch` */
  path?: JsonPointer;
  /** The definition's file, relative to the project */
  file?: string;
  hint?: string;
  /** Where in the file as the request leaves it, one based, for problems inside expressions and text */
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
  /**
   * What the change means for users that is easily missed, such as that every one of them is
   * bucketed again
   */
  hints?: { code: string; message: string }[];
  /**
   * The file's unified diff, as Git prints it. All of them joined are a patch for `git apply`.
   * After each `@@` is where in the definition it is, as a pointer.
   */
  diff: string;
};

export interface DescribeResult {
  version: 1;
  ops: InstructionOp[];
  /** One hash for every definition and the settings they follow, of the project or the selected Set */
  hash?: InstructionHash;
  set?: string;
  /** The project's Sets, or false without them */
  sets: string[] | false;
  /** The extension of the project's definition files */
  extension: string;
  /** Whether every request is written all or nothing */
  atomic: boolean;
  config: DescribedConfig;
  counts?: Partial<Record<EntityType, number>>;
}

/**
 * The settings in `featurevisor.config.js` that decide what a valid definition is and how it is
 * written, each as the project has it. Those it leaves out, and has no default for, are absent.
 */
export interface DescribedConfig {
  environments?: string[] | false;
  inheritEnvironments?: Record<string, { from: string }>;
  requireRulesIn?: string[];
  requireOverridesIn?: string[];
  tags: string[];
  namespaceCharacter: string;
  reservedKeys?: string[];
  defaultBucketBy: BucketBy;
  /** A schema for the `metadata` of every definition, with the keywords of reusable schemas */
  metadataSchema?: Record<string, unknown>;
  requireMetadataIn?: MetadataKind[];
  conditionExpressions?: boolean;
  simplifyConditions?: boolean;
  /** The kinds of condition each location accepts */
  allowedConditions?: Record<string, string[]>;
  disallowOperators?: string[];
  schemaMessagePattern?: string;
  schemaInput?: { blank?: "absent" | "value"; trim?: boolean };
  allowFeatureAndVariableKeyCollisions?: boolean;
  requireOverrideKeysInFeatures?: boolean;
  enforceCatchAllRule?: boolean;
  maxVariableStringLength?: number;
  maxVariableArrayStringifiedLength?: number;
  maxVariableObjectStringifiedLength?: number;
  maxVariableJSONStringifiedLength?: number;
  /** The Sets definitions are promoted between */
  promotionFlows?: { from: string; to: string }[];
}

export type ListItem = EntityReference & {
  hash: InstructionHash;
  value?: unknown;
  /** What each pointer in the instruction's `values` found, without those that found nothing */
  values?: Record<JsonPointer, unknown>;
  uses?: ReferenceLocation[];
  usedBy?: ReferenceLocation[];
};

export interface ListResult {
  items: ListItem[];
}

export type ReadResult = EntityReference & {
  hash: InstructionHash;
  file?: string;
  path?: JsonPointer;
  /** Left out for a file that cannot be parsed, when its `source` was asked for */
  value?: unknown;
  source?: string;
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

export interface TestInstructionResult {
  /** Whether every assertion passed, as it is when there are none */
  passed: boolean;
  /** How many assertions ran, each combination of a matrix counting as one */
  assertions: { passed: number; failed: number };
  /** Each expectation that did not hold, with its spec, and what was expected and received */
  failures: InstructionIssue[];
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

export interface DatafileResult {
  /** Its revision is a hash of what it holds, so it changes whenever the datafile does */
  datafile: DatafileContent;
}

export type WriteResult = EntityReference & { hash: InstructionHash };
export type DeleteResult = EntityReference;
export type RenameResult = EntityReference & {
  from: string;
  hash: InstructionHash;
  updated: EntityReference[];
};
export type CopyResult = EntityReference & { from: string; hash: InstructionHash };

export interface InstructionsResponse {
  version: 1;
  /** Every instruction succeeded, and the changes, if any, are valid and passed their tests */
  ok: boolean;
  dryRun: boolean;
  /**
   * Definitions changed. Also true with `ok` false when a write failed part way and could not be
   * undone: in a project with its own adapter, which nothing can undo, or when a file could not be
   * put back.
   */
  written: boolean;
  /** One per instruction, in order, up to the first that failed */
  results: InstructionResult[];
  /** One per definition the request changes */
  changes: EntityChange[];
  errors: InstructionIssue[];
  warnings: InstructionIssue[];
}

/**
 * What a server of instructions tells whoever listens when definitions change, through it or in any
 * other way. The first tells only the `hash`, so a client that lost its connection knows whether it
 * missed something.
 */
export interface ProjectEvent {
  /** The Set it is about, in a project with Sets */
  set?: string;
  /** The project's hash now, as `describe` gives it */
  hash: InstructionHash;
  /** The configuration changed too, or can no longer be loaded, so describe the project again */
  config?: true;
  /** A rename is a deletion and a creation. A change of one's own has the hash its response gave. */
  changes: ProjectEventChange[];
}

export type ProjectEventChange = EntityReference &
  ({ change: "create" | "update"; hash: InstructionHash } | { change: "delete" });
