import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FeaturevisorCLIError } from "../error";

export interface DiffEndpoint {
  ref: string;
  commit?: string;
}

export interface DiffSelection {
  from: DiffEndpoint;
  to: DiffEndpoint;
  reason: "explicit" | "uncommitted" | "primary" | "branch" | "upstream";
  /** The branch HEAD is on, when it is on one and no references were given */
  branch?: string;
  /** The default branch, as the report names it, when it was looked for */
  defaultBranch?: string;
  /** The branch HEAD's commits are pushed to, as the report names it, when they are compared */
  upstream?: string;
  /**
   * Where HEAD's history leaves the default branch, or its upstream: the commit a branch is
   * compared from, so what the default branch gained since is not read as this branch's change
   */
  mergeBase?: string;
  /**
   * Commits on this branch since the default branch that change the project, when only
   * uncommitted changes are compared
   */
  aheadOfDefault?: number;
}

interface DefaultBranch {
  name: string;
  ref: string;
}

export interface GitFile {
  path: string;
  oid?: string;
  mode?: string;
}

/** A branch as the report names it: main, or origin/main when only the remote one exists */
function displayName(branch: DefaultBranch): string {
  return branch.ref.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\//, "");
}

export function diffError(message: string): never {
  throw new FeaturevisorCLIError(message, { code: "diff_error" });
}

/** Read Git without a shell, network access, or optional index refresh writes. */
export class DiffGit {
  readonly root: string;
  /**
   * The directory's path from the root, with a trailing slash, as Git resolves it, so a project
   * reached through a symbolic link or a substituted drive is found in its repository
   */
  readonly prefix: string;

  constructor(directory: string) {
    try {
      this.root = this.run(directory, ["rev-parse", "--show-toplevel"]).toString().trim();
      this.prefix = this.run(directory, ["rev-parse", "--show-prefix"]).toString().trim();
    } catch {
      diffError("The diff command requires a Featurevisor project in a Git working tree.");
    }
  }

  private run(directory: string, args: string[], input?: string): Buffer {
    return execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd: directory,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  read(args: string[], input?: string): Buffer {
    try {
      return this.run(this.root, args, input);
    } catch {
      diffError(
        `Could not read Git data (${args[0]}). Check the repository and available history.`,
      );
    }
  }

  private optional(args: string[]): string | undefined {
    try {
      return this.run(this.root, args).toString().trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private resolve(ref: string): DiffEndpoint {
    if (typeof ref !== "string") diffError("Pass a single string for each diff reference.");
    if (ref === "working-tree") return { ref };
    if (!ref.trim()) diffError("Diff references must not be empty.");
    const commit = this.optional(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    if (!commit) diffError(`Cannot resolve Git reference ${JSON.stringify(ref)} to a commit.`);
    return { ref, commit };
  }

  /** Whether the project has uncommitted changes, counting only files `counts` accepts */
  private uncommitted(pathspecs: string[], counts: (file: string) => boolean): boolean {
    const status = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...pathspecs];
    const entries = this.read(status).toString().split("\0");
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (!entry) continue;
      if (counts(entry.slice(3))) return true;
      // a rename or copy names the file it came from next
      if (entry[0] === "R" || entry[0] === "C") {
        const original = entries[++index];
        if (original && counts(original)) return true;
      }
    }
    return false;
  }

  /** Commits in `range` that change the project's own files */
  private count(range: string, pathspecs: string[]): number {
    return Number(this.optional(["rev-list", "--count", range, "--", ...pathspecs])) || 0;
  }

  /** Where HEAD's history and a branch's meet, when they share one */
  private mergeBase(ref: string): string | undefined {
    return this.optional(["merge-base", ref, "HEAD"]);
  }

  /**
   * What to compare: the references given, or uncommitted changes to the project's own files
   * (`pathspecs`, of which only files `counts` accepts count, such as definitions and not a
   * stray backup), or this branch since it left the default branch, or the default branch's
   * unpushed commits.
   */
  select(
    from: string | undefined,
    to: string | undefined,
    pathspecs: string[],
    counts: (file: string) => boolean = () => true,
  ): DiffSelection {
    if (from !== undefined || to !== undefined) {
      return {
        from: this.resolve(from ?? "HEAD"),
        to: this.resolve(to ?? "working-tree"),
        reason: "explicit",
      };
    }
    const head = this.resolve("HEAD");
    const branch = this.optional(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const onBranch = branch ? { branch } : {};
    // Only the project's own files count, so a file changed elsewhere in a monorepo does not
    // hide the branch's commits.
    if (this.uncommitted(pathspecs, counts)) {
      const primary = this.defaultBranch(branch);
      const ahead =
        primary && branch && branch !== primary.name
          ? this.count(`${primary.ref}..HEAD`, pathspecs)
          : 0;
      const base = ahead ? this.mergeBase(primary!.ref) : undefined;
      return {
        from: head,
        to: { ref: "working-tree" },
        reason: "uncommitted",
        ...onBranch,
        ...(primary ? { defaultBranch: displayName(primary) } : {}),
        ...(base ? { mergeBase: base } : {}),
        ...(ahead ? { aheadOfDefault: ahead } : {}),
      };
    }
    const primary = this.defaultBranch(branch);
    if (!primary) {
      diffError("Cannot identify the primary branch. Specify --from and --to explicitly.");
    }
    const named = { ...onBranch, defaultBranch: displayName(primary) };
    if (branch === primary.name) {
      // commits on the default branch not pushed yet are what is about to be shared
      const upstream = this.optional(["rev-parse", "--symbolic-full-name", "@{upstream}"]);
      const unpushed = upstream ? this.count(`${upstream}..HEAD`, pathspecs) : 0;
      const base = upstream && unpushed ? this.mergeBase(upstream) : undefined;
      if (upstream && base) {
        return {
          from: { ref: upstream, commit: base },
          to: head,
          reason: "upstream",
          ...named,
          upstream: upstream.replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, ""),
          mergeBase: base,
        };
      }
      return { from: head, to: head, reason: "primary", ...named };
    }
    // Where the branch left the default branch, as a pull request compares, so what the default
    // branch gained since is not read as this branch undoing it. Unrelated histories compare
    // with the default branch itself.
    const tip = this.resolve(primary.ref);
    const base = this.mergeBase(primary.ref);
    return base
      ? { from: { ...tip, commit: base }, to: head, reason: "branch", ...named, mergeBase: base }
      : { from: tip, to: head, reason: "branch", ...named };
  }

  /**
   * The default branch, offline: the upstream remote's HEAD, then origin's and the other
   * remotes', then a local main, master or init.defaultBranch, then a remote main or master.
   * A local branch wins over its remote tracking ref.
   */
  private defaultBranch(branch: string | undefined): DefaultBranch | undefined {
    const upstream = branch && this.optional(["config", "--get", `branch.${branch}.remote`]);
    const remotes = this.read(["remote"]).toString().trim().split("\n").filter(Boolean);
    const orderedRemotes = Array.from(new Set([upstream, "origin", ...remotes])).filter(
      (remote): remote is string => !!remote && remote !== ".",
    );
    let primary: string | undefined;
    let primaryRef: string | undefined;
    for (const remote of orderedRemotes) {
      const prefix = `refs/remotes/${remote}/`;
      const remoteHead = this.optional(["symbolic-ref", "--quiet", `${prefix}HEAD`]);
      if (!remoteHead?.startsWith(prefix)) continue;
      primary = remoteHead.slice(prefix.length);
      primaryRef = this.optional(["show-ref", "--verify", `refs/heads/${primary}`])
        ? `refs/heads/${primary}`
        : remoteHead;
      break;
    }
    if (!primaryRef) {
      const configured = this.optional(["config", "--get", "init.defaultBranch"]);
      for (const candidate of ["main", "master", configured]) {
        if (candidate && this.optional(["show-ref", "--verify", `refs/heads/${candidate}`])) {
          primary = candidate;
          primaryRef = `refs/heads/${candidate}`;
          break;
        }
      }
    }
    if (!primaryRef) {
      for (const remote of orderedRemotes) {
        for (const candidate of ["main", "master"]) {
          const ref = `refs/remotes/${remote}/${candidate}`;
          if (this.optional(["show-ref", "--verify", ref])) {
            primary = candidate;
            primaryRef = ref;
            break;
          }
        }
        if (primaryRef) break;
      }
    }
    return primary && primaryRef ? { name: primary, ref: primaryRef } : undefined;
  }

  /** The paths whose content may differ between two endpoints, which are all that is read */
  changed(
    from: DiffEndpoint,
    to: DiffEndpoint,
    fromFiles: GitFile[],
    toFiles: GitFile[],
    pathspecs: string[],
  ): Set<string> {
    if (from.commit && to.commit) {
      const blob = (file: GitFile) => `${file.mode} ${file.oid}`;
      const before = new Map(fromFiles.map((file) => [file.path, blob(file)]));
      const after = new Map(toFiles.map((file) => [file.path, blob(file)]));
      const paths = new Set<string>();
      for (const [file, id] of after) if (before.get(file) !== id) paths.add(file);
      for (const file of before.keys()) if (!after.has(file)) paths.add(file);
      return paths;
    }
    const commit = from.commit ?? to.commit;
    if (!commit) return new Set();
    const list = (args: string[]) =>
      this.read([...args, "--", ...pathspecs])
        .toString()
        .split("\0")
        .filter(Boolean);
    return new Set([
      ...list(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", commit]),
      ...list(["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
  }

  /** The files at an endpoint under the project's own paths, `pathspecs` */
  files(endpoint: DiffEndpoint, pathspecs: string[] = ["."]): GitFile[] {
    // ls-tree takes plain paths, and the root is every path
    const paths = pathspecs.includes(".") ? [] : ["--", ...pathspecs];
    if (endpoint.commit) {
      return this.read(["ls-tree", "-r", "-z", "--full-tree", endpoint.commit, ...paths])
        .toString()
        .split("\0")
        .filter(Boolean)
        .map((record) => {
          const tab = record.indexOf("\t");
          const [mode, , oid] = record.slice(0, tab).split(" ");
          return { path: record.slice(tab + 1), mode, oid };
        });
    }
    // only a conflict in the project's own files stops the comparison
    if (this.read(["ls-files", "--unmerged", "-z", "--", ...pathspecs]).length) {
      diffError("Resolve Git merge conflicts before comparing the working tree.");
    }
    return Array.from(
      new Set(
        this.read([
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          ...pathspecs,
        ])
          .toString()
          .split("\0")
          .filter(Boolean),
      ),
    ).map((filePath) => ({ path: filePath }));
  }

  /** Read selected blobs in one process, not one Git process per definition. */
  contents(files: GitFile[], endpoint: DiffEndpoint): Map<string, string> {
    const result = new Map<string, string>();
    if (!endpoint.commit) {
      for (const file of files) {
        const absolutePath = path.join(this.root, file.path);
        try {
          let current = this.root;
          for (const part of file.path.split("/")) {
            current = path.join(current, part);
            if (fs.lstatSync(current).isSymbolicLink()) {
              diffError(`Cannot compare symbolic link: ${file.path}`);
            }
          }
          if (!fs.statSync(absolutePath).isFile()) {
            diffError(`Not a regular definition file: ${file.path}`);
          }
          result.set(file.path, fs.readFileSync(absolutePath, "utf8"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          if (error instanceof FeaturevisorCLIError) throw error;
          diffError(`Cannot read definition file: ${file.path}`);
        }
      }
      return result;
    }
    if (!files.length) return result;
    for (const file of files) {
      if (file.mode !== "100644" && file.mode !== "100755") {
        diffError(`Cannot compare nonregular definition file: ${file.path}`);
      }
    }
    const output = this.read(
      ["cat-file", "--batch"],
      files.map((file) => file.oid).join("\n") + "\n",
    );
    let offset = 0;
    for (const file of files) {
      const end = output.indexOf(10, offset);
      const [, type, length] = output.subarray(offset, end).toString().split(" ");
      const size = Number(length);
      if (end < 0 || type !== "blob" || !Number.isSafeInteger(size) || size < 0) {
        diffError(`Cannot read Git blob: ${file.path}`);
      }
      offset = end + 1;
      result.set(file.path, output.subarray(offset, offset + size).toString("utf8"));
      offset += size + 1;
    }
    return result;
  }
}
