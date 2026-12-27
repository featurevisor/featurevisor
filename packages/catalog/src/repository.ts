import type { EntityType } from "@featurevisor/types";

/*
 * What the server of `featurevisor editor` says of the Git repository that a project is in, and what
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
  /**
   * Of all that makes it this change: what is in it by now, what it is a change of, and what Git has
   * staged of it. Whatever is done with it names this, so that nothing is done that nobody has seen.
   */
  hash: string;
  /** Git has something of it staged that is neither in the last commit nor in the file */
  isStagedApart?: boolean;
  /** In Git's own format, with where in the definition each part of it is */
  diff: string;
  /** What follows from it for users */
  hints: Array<{ code: string; message: string }>;
}

export interface RepositoryState {
  /** The branch that a commit would be on. Without one nothing can be committed. */
  branch?: string;
  /** The last commit. A new repository has none. */
  head?: string;
  /** What that says in its first line, for as long as it can be taken back */
  last?: string;
  /** Where the branch is pushed to, in a repository that has such a place */
  remote?: {
    name: string;
    /** Whether the branch is there already, as far as is known here */
    isPushed: boolean;
    /**
     * The remote that what others do comes from, which is another one where somebody works in a fork.
     * Nothing where none has the branch.
     */
    from?: string;
    /** It was there and is not any more, which is what becomes of most once they are merged */
    isGone?: boolean;
    /** How many commits it has that are not there */
    unpushed: number;
    /** What the latest of them say in their first line, as a push takes all of them along */
    messages: string[];
    /** How many are there to pull and not here, as of when Git asked last */
    unpulled: number;
    /** What the latest of those say in their first line, and who made them */
    arriving: Array<{ message: string; author: string }>;
  };
  /**
   * The branch that others are made from and merged to, as its remote has it, and how far apart that
   * and what is checked out are. Nothing where no remote is known to have one.
   */
  main?: {
    remote: string;
    branch: string;
    /** How many commits it has that are not here, as of when Git asked last */
    missing: number;
    /** How many there are here that it does not have */
    own: number;
  };
  /** When Git last asked a remote what there is, wherever that was asked for */
  askedAt?: string;
  /** Why nothing can be committed as things are */
  blocked?: string;
  files: UncommittedFile[];
  /** What else has changed in the project, and is not what a definition says */
  others: string[];
  /** Definitions that are as the last commit has them, while Git has something else of them staged */
  stagedApart: string[];
}

export interface RepositoryBranch {
  name: string;
  /** The remote that has it, where it is not here yet */
  remote?: string;
  /** When it was committed to last, and by whom */
  at: string;
  author: string;
}

/** One thing to do at a time */
export interface RepositoryRequest {
  /** What whoever asks calls this, which is how it is stopped */
  id?: string;
  /**
   * Which branch and which commit whoever asks has seen. With others by now nothing is done. It goes
   * along with a commit, a discard, a push, a pull, and with `undoLast`.
   */
  on?: Pick<RepositoryState, "branch" | "head">;
  commit?: { message: string; files: Array<Pick<UncommittedFile, "file" | "hash">> };
  /** Puts a file back as the last commit has it */
  discard?: Pick<UncommittedFile, "file" | "hash">;
  /** Checks out a branch, along with whatever is not committed */
  branch?: {
    name: string;
    /** Makes it first, from what is checked out */
    isNew?: boolean;
    /** Makes it from the main branch as its remote has it, in place of what is checked out */
    from?: Pick<NonNullable<RepositoryState["main"]>, "remote" | "branch">;
    /** Makes it first, from the one that this remote has */
    remote?: string;
    /** Removes the one that was made here, which is how making it is taken back */
    remove?: string;
  };
  /** Pushes the branch as it was seen to this remote, to one of the same name */
  push?: string;
  /**
   * Takes what this remote has on a branch, which is the one that is checked out, or the main one
   * for that to have what others did since
   */
  pull?: { remote: string; branch: string };
  /**
   * Asks the remotes what there is by now, which changes nothing of what is here. Nobody waits for
   * one that is done `quietly`, so it asks nobody for a password either, and gives up soon.
   */
  fetch?: { quietly?: boolean };
  /** Takes back what was done here, by the `undo` that was answered for it and nothing else */
  undo?: string;
  /** Takes back the last commit, whoever made it, for as long as no remote has it */
  undoLast?: boolean;
  /** Ends what was asked for by this id, such as where a hook waits for something */
  stop?: string;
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
  /** Where no commit was made, which of its files a hook changed as it was tried */
  rewritten?: string[];
  /** How many commits there were to pull */
  pulled?: number;
  /** What to ask for to take back what was done */
  undo?: string;
  /** What the commit said that was taken back, for the one that comes in its place */
  message?: string;
  /** What there is to know of how it was done, such as that a hook changed a file on the way */
  note?: string;
  error?: {
    message: string;
    /** What Git and the hooks of the repository had to say */
    output?: string;
  };
}
