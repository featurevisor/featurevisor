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
  /** Where the branch is pushed to, in a repository that has such a place */
  remote?: {
    name: string;
    /** Whether the branch is there already, as far as is known here */
    isPushed: boolean;
    /** How many commits it has that are not there */
    unpushed: number;
    /** What the latest of them say in their first line, as a push takes all of them along */
    messages: string[];
    /** How many are there and not here, as of when Git asked last */
    unpulled: number;
  };
  /** Why nothing can be committed as things are */
  blocked?: string;
  files: UncommittedFile[];
  /** What else has changed in the project, and is no definition */
  others: string[];
}

export interface RepositoryBranch {
  name: string;
  /** The remote that has it, where it is not here yet */
  remote?: string;
}

/** One of these at a time */
export interface RepositoryRequest {
  commit?: { message: string; files: Array<Pick<UncommittedFile, "file" | "hash">> };
  /** Puts a file back as the last commit has it */
  discard?: Pick<UncommittedFile, "file" | "hash">;
  /** Checks out a branch, along with whatever is not committed */
  branch?: {
    name: string;
    /** Makes it first, from what is checked out */
    isNew?: boolean;
    /** Makes it first, from the one that this remote has */
    remote?: string;
    /** Removes the one that was made here, which is how making it is taken back */
    remove?: string;
  };
  /** Pushes this branch, which has to be the one that is checked out, to one of the same name */
  push?: string;
  /** Takes what the one of the same name has into this branch, which has to be checked out too */
  pull?: string;
  /** Takes back what was done here, by the `undo` that was answered for it */
  undo?: string;
  /** Ends whatever is being done, such as a hook that waits for something */
  stop?: true;
}

export interface RepositoryResponse {
  /** Nothing where the project is in no repository */
  repository?: RepositoryState;
  /** The latest first, those that are only on a remote after all others, where that was asked for */
  branches?: RepositoryBranch[];
  /** What a file said as of a commit, where that was asked for */
  version?: string;
  /** The hash of the commit that was made */
  committed?: string;
  /** How many commits there were to pull */
  pulled?: number;
  /** What to ask for to take back what was done */
  undo?: string;
  error?: {
    message: string;
    /** What Git and the hooks of the repository had to say */
    output?: string;
  };
}
