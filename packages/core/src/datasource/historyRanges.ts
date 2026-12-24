import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** Fewer commits than this for each part are read sooner by one process than by several. */
const MIN_COMMITS_PER_PART = 500;
const MAX_PARTS = 4;

/** Runs Git to its end with what it says in a file, and gives its exit code */
function runToFile(args: string[], cwd: string, outputPath: string) {
  return new Promise<number | null>((resolve) => {
    const output = fs.openSync(outputPath, "w");
    const child = spawn("git", args, { cwd, stdio: ["ignore", output, "ignore"] });
    fs.closeSync(output);
    child.on("error", () => resolve(null));
    child.on("close", resolve);
  });
}

/**
 * Consecutive ranges of commits, newest first, whose logs joined together are exactly the log of
 * the current commit, whichever paths it is for, so that several processes can read a long history
 * at once. Most of the time a log takes goes to comparing directories, one commit after another.
 *
 * A cut is made only at a commit that every newer one leads to, so no branch goes around it. Git
 * goes by commit times, so all newer commits have to be newer by their time too, or one line, for
 * it to list them first.
 *
 * Returns undefined where one log should read everything, for short histories and outside Git.
 */
export async function getHistoryRanges(
  rootDirectoryPath: string,
  /** For what Git writes meanwhile */
  directory: string,
  options: { minCommitsPerPart?: number; maxParts?: number } = {},
): Promise<string[] | undefined> {
  const maxParts = options.maxParts ?? Math.min(MAX_PARTS, os.cpus().length);
  const minCommits = options.minCommitsPerPart ?? MIN_COMMITS_PER_PART;
  if (maxParts < 2) return undefined;

  // Written to a file, as it is a line for each commit and a pipe holds only so many
  const listPath = path.join(directory, "commits");
  const code = await runToFile(
    ["rev-list", "--topo-order", "--timestamp", "--parents", "HEAD"],
    rootDirectoryPath,
    listPath,
  );
  if (code !== 0) return undefined;

  // Children come before their parents, so a commit is a cut when nothing else is waited for
  const awaited = new Set<string>();
  /** Where the history can be cut in two, by how many commits are newer */
  const cuts: Array<{ commit: string; position: number }> = [];
  let head = "";
  let position = 0;
  let oldest = Infinity;
  /** The only parent of a commit that Git reaches after all newer ones, which comes next then */
  let next: string | undefined;
  // Read at once, since others would keep this waiting for longer than it takes
  for (const line of fs.readFileSync(listPath, "latin1").split("\n")) {
    if (!line) continue;
    const [timestamp, commit, ...parents] = line.split(" ");
    const time = Number(timestamp);
    awaited.delete(commit);
    const last = awaited.size === 0 && (time < oldest || commit === next);
    if (!head) head = commit;
    else if (last) cuts.push({ commit, position });
    next = last && parents.length === 1 ? parents[0] : undefined;
    oldest = Math.min(oldest, time);
    parents.forEach((parent) => awaited.add(parent));
    position++;
  }

  const parts = Math.min(maxParts, Math.floor(position / minCommits));
  if (parts < 2) return undefined;
  const size = position / parts;
  const chosen: string[] = [];
  for (let index = 1; index < parts; index++) {
    const distance = (cut: { position: number }) => Math.abs(cut.position - size * index);
    const nearest = cuts.reduce<(typeof cuts)[number] | undefined>(
      (best, cut) => (best && distance(best) <= distance(cut) ? best : cut),
      undefined,
    );
    // One that is nearer to another part would leave this one with little to read
    if (nearest && distance(nearest) < size / 2) chosen.push(nearest.commit);
  }
  if (!chosen.length) return undefined;
  return [head, ...chosen].map((newest, index) =>
    index < chosen.length ? `${chosen[index]}..${newest}` : newest,
  );
}
