import childProcess from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getHistoryRanges } from "./historyRanges";

const paths = ["features", "tests"];
const small = { minCommitsPerPart: 2, maxParts: 4 };

interface Commit {
  parents?: number[];
  /** Seconds after the first one */
  at: number;
  files: Record<string, string>;
}

describe("core: history ranges", () => {
  let root: string;
  let output: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-ranges-"));
    output = path.join(root, "output");
    fs.mkdirSync(output);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const git = (args: string[], input?: string) =>
    childProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", input });

  /** A commit for each entry, whose parent is the one before it unless it says otherwise */
  function create(commits: Commit[]) {
    git(["init", "-q", "-b", "main"]);
    const stream = commits.map(({ parents, at, files }, index) => {
      const from = parents || (index ? [index - 1] : []);
      return [
        "commit refs/heads/main",
        `mark :${index + 1}`,
        `committer user-1 <user-1@example.com> ${1700000000 + at} +0000`,
        "data 1\nx",
        ...from.map((parent, place) => `${place ? "merge" : "from"} :${parent + 1}`),
        "deleteall",
        ...Object.entries(files).map(
          ([file, text]) => `M 100644 inline ${file}\ndata ${text.length}\n${text}`,
        ),
      ].join("\n");
    });
    git(["fast-import", "--quiet", "--force"], stream.join("\n") + "\n");
  }

  const readLog = (range: string) =>
    git(["log", "--format=%H", "--name-only", "--no-merges", range, "--", ...paths])
      .split("\n")
      .filter(Boolean);

  const expectSameLog = (ranges: string[] | undefined) =>
    expect(ranges!.flatMap(readLog)).toEqual(readLog("HEAD"));

  const line = (length: number): Commit[] =>
    Array.from({ length }, (_, index) => ({
      at: index * 60,
      files: { "features/a.yml": String(index) },
    }));

  it("reads one line of commits in as many parts as asked for, newest first", async () => {
    create(line(16));
    const ranges = await getHistoryRanges(root, output, small);
    expect(ranges).toHaveLength(4);
    expect(ranges![3]).not.toContain("..");
    expectSameLog(ranges);
    expect(readLog(ranges![0])).toHaveLength(8);
  });

  it("leaves short histories, folders outside Git and one processor to a single log", async () => {
    await expect(getHistoryRanges(root, output, small)).resolves.toBeUndefined();
    create(line(3));
    await expect(getHistoryRanges(root, output, small)).resolves.toBeUndefined();
    await expect(
      getHistoryRanges(root, output, { minCommitsPerPart: 1, maxParts: 1 }),
    ).resolves.toBeUndefined();
    // By default, no project of this size is worth several processes
    await expect(getHistoryRanges(root, output)).resolves.toBeUndefined();
  });

  it("never cuts inside a branch that is merged later", async () => {
    const commits: Commit[] = [{ at: 0, files: { "features/a.yml": "0" } }];
    // One side changes a file while the other changes another, all the way
    for (let index = 1; index <= 6; index++) {
      const both = { "features/a.yml": String(index), "tests/b.yml": String(index) };
      const base = commits.length - 1;
      commits.push(
        { at: index * 100, files: { ...commits[base].files, "features/a.yml": String(index) } },
        {
          parents: [base],
          at: index * 100 + 1,
          files: { ...commits[base].files, "tests/b.yml": String(index) },
        },
        { parents: [base + 1, base + 2], at: index * 100 + 2, files: both },
      );
    }
    create(commits);
    const ranges = await getHistoryRanges(root, output, small);
    expect(ranges!.length).toBeGreaterThan(1);
    expectSameLog(ranges);
  });

  it("cuts right below a merge that keeps only one side", async () => {
    // Git leaves out the side a merge gave up, also where a range ends at the side it kept
    const kept = { "features/a.yml": "kept" };
    create([
      { at: 0, files: { "features/a.yml": "0" } },
      { at: 60, files: { "features/a.yml": "1" } },
      { at: 120, files: kept },
      { at: 180, files: { "features/a.yml": "given up" } },
      { parents: [2, 3], at: 240, files: kept },
      { at: 300, files: { "features/a.yml": "2" } },
    ]);
    const ranges = await getHistoryRanges(root, output, {
      minCommitsPerPart: 1,
      maxParts: 6,
    });
    expect(readLog("HEAD")).toHaveLength(8);
    expect(ranges).toHaveLength(5);
    expectSameLog(ranges);
  });

  it("keeps the order where commit times run backwards", async () => {
    const commits: Commit[] = [{ at: 5000, files: { "features/a.yml": "0" } }];
    for (let index = 1; index <= 12; index++) {
      const base = commits.length - 1;
      const files = { "features/a.yml": String(index) };
      // Every other branch was committed on a computer whose clock is behind
      const at = 5000 + (index % 2 ? -index * 90 : index * 60);
      commits.push(
        { at, files: { ...files, "tests/c.yml": String(index) } },
        { parents: [base], at: at - 30, files: { ...files, "tests/d.yml": String(index) } },
        { parents: [base + 1, base + 2], at: at + 10, files },
      );
    }
    create(commits);
    const ranges = await getHistoryRanges(root, output, small);
    if (ranges) expectSameLog(ranges);
    const inTurn = commits.map((commit, index) => ({ ...commit, at: index * 60 }));
    fs.rmSync(path.join(root, ".git"), { recursive: true });
    create(inTurn);
    expectSameLog(await getHistoryRanges(root, output, small));
  });
});
