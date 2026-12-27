import type { EntityType } from "@featurevisor/types";

/*
 * What the server of `catalog --editorial` says of the Git repository that a project is in, and what
 * it can be asked to do there. Core answers and the editor asks, so it is written down once.
 */

/** A file of the project that is not as the last commit has it */
export interface UncommittedFile {
  /** From the root of the project, with slashes on every system */
  file: string;
  change: "create" | "update" | "delete" | "rename";
  /** Where it was before it was renamed */
  from?: string;
  /** The definition that it is, or was. The configuration of the project is none. */
  definition?: { kind: EntityType; key: string; set?: string };
  /** What was called that before it was renamed */
  previousKey?: string;
  /** Of what is in it by now. A commit names it, so that nothing goes in that nobody has seen. */
  hash: string;
  /** In Git's own format, with where in the definition each part of it is */
  diff: string;
  /** What follows from it for users */
  hints: Array<{ code: string; message: string }>;
}

export interface RepositoryState {
  /** The branch that a commit would be on. Without one nothing can be committed. */
  branch?: string;
  /** How many commits the branch has that are not pushed, where it is pushed anywhere */
  unpushed?: number;
  /** Why nothing can be committed as things are */
  blocked?: string;
  files: UncommittedFile[];
  /** What else has changed in the project, and is no definition */
  others: string[];
}

export interface RepositoryRequest {
  commit?: { message: string; files: Array<Pick<UncommittedFile, "file" | "hash">> };
  /** Takes back a commit that was made here, by its hash, and leaves its files as they are */
  undo?: string;
}

export interface RepositoryResponse {
  /** Nothing where the project is in no repository */
  repository?: RepositoryState;
  /** The hash of the commit that was made */
  committed?: string;
  error?: {
    message: string;
    /** What Git and the hooks of the repository had to say */
    output?: string;
  };
}
