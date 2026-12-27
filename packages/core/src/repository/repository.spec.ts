import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { createRepositoryHandler } from "./handler";

// Git is started dozens of times in some of these
jest.setTimeout(30_000);

const ATTRIBUTE = "description: Country\ntype: string\n";
const FEATURE = `description: Checkout
tags: [all]
bucketBy: userId

rules:
  production:
    - key: everyone
      conditions: "*"
      percentage: 5
`;

describe("the repository of a project", () => {
  let directory: string;
  let root: string;
  let server: http.Server;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (file: string, text: string) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const remove = (file: string) => fs.rmSync(path.join(root, file));
  const status = () =>
    git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean);
  const hook = (name: string, lines: string[]) => {
    const file = path.join(root, git("rev-parse", "--git-path", `hooks/${name}`).trim());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  };

  const ask = async (request?: RepositoryRequest): Promise<RepositoryResponse> => {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${port}/`,
      request && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      },
    );
    return response.json() as Promise<RepositoryResponse>;
  };
  const read = async () => (await ask()).repository!;
  const askBranches = async () => {
    const { port } = server.address() as AddressInfo;
    const answer = await fetch(`http://127.0.0.1:${port}/?branches`);
    return ((await answer.json()) as RepositoryResponse).branches!;
  };
  /** Commits these files as they are now, or all there are */
  const commit = async (message: string, only?: string[]) => {
    const { files } = await read();
    return ask({
      commit: { message, files: files.filter(({ file }) => !only || only.includes(file)) },
    });
  };
  const listChanges = async () =>
    Object.fromEntries((await read()).files.map(({ file, change }) => [file, change]));

  async function start(at = "", options = "") {
    root = path.join(directory, at);
    fs.mkdirSync(root, { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: directory });
    for (const [name, value] of [
      ["user.name", "Frodo"],
      ["user.email", "frodo@example.com"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", ".git/hooks"],
    ])
      execFileSync("git", ["config", name, value], { cwd: directory });
    write(
      "featurevisor.config.js",
      `module.exports = { environments: ["staging", "production"], tags: ["all"], ${options} };\n`,
    );
    const handler = createRepositoryHandler({ rootDirectoryPath: root });
    server = http.createServer((request, response) => void handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }

  async function startWithCommit(at = "") {
    await start(at);
    write("features/checkout.yml", FEATURE);
    write("attributes/country.yml", ATTRIBUTE);
    git("add", "--all");
    git("commit", "--quiet", "--message=First");
  }

  beforeEach(() => {
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-repository-")));
  });

  afterEach(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("says nothing of a project that is in none", async () => {
    await start();
    fs.rmSync(path.join(directory, ".git"), { recursive: true, force: true });
    expect(await ask()).toEqual({});
    expect((await ask({ commit: { message: "One", files: [] } })).error?.message).toMatch(
      /not in a Git repository/,
    );
  });

  it("says what each file is, how it changed and what follows", async () => {
    await startWithCommit();
    expect(await read()).toEqual({ branch: "main", files: [], others: [] });

    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 2"));
    write("segments/countries/netherlands.yml", 'conditions: "*"\n');
    write("tests/guest.yml", "checks: []\n");
    remove("attributes/country.yml");
    write("README.md", "Read me\n");
    write("datafiles/all.json", "{}\n");
    const { files, others } = await read();
    expect(others).toEqual(["README.md"]);
    expect(files.map(({ file, change, definition }) => [file, change, definition])).toEqual([
      ["attributes/country.yml", "delete", { kind: "attribute", key: "country" }],
      ["features/checkout.yml", "update", { kind: "feature", key: "checkout" }],
      [
        "segments/countries/netherlands.yml",
        "create",
        { kind: "segment", key: "countries.netherlands" },
      ],
      ["tests/guest.yml", "create", { kind: "scenario", key: "guest" }],
    ]);
    const checkout = files[1];
    expect(checkout.diff).toContain("/rules/production/@everyone\n");
    expect(checkout.diff).toContain("-      percentage: 5\n+      percentage: 2\n");
    expect(checkout.hints.map(({ code }) => code)).toEqual(["rule_percentage_lowered"]);
  });

  it("commits what was chosen and leaves all else as it was, staged or not", async () => {
    await startWithCommit();
    write("package.json", "{}\n");
    write("attributes/country.yml", `${ATTRIBUTE}archived: true\n`);
    git("add", "package.json", "attributes/country.yml");
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("features/new [one] *.yml", FEATURE);

    const { committed, error, repository } = await commit("Roll out\n\nTo more of them", [
      "features/checkout.yml",
      "features/new [one] *.yml",
    ]);
    expect(error).toBeUndefined();
    expect(committed).toBe(git("rev-parse", "HEAD").trim());
    expect(git("log", "-1", "--pretty=%an|%B").trim()).toBe("Frodo|Roll out\n\nTo more of them");
    expect(git("show", "--name-only", "--pretty=", "HEAD").trim().split("\n")).toEqual([
      "features/checkout.yml",
      "features/new [one] *.yml",
    ]);
    expect(repository!.files.map(({ file }) => file)).toEqual(["attributes/country.yml"]);
    expect(status()).toEqual(["M  attributes/country.yml", "A  package.json"]);
  });

  it("commits a file whole, also where only a part of it was staged", async () => {
    await startWithCommit();
    write("attributes/country.yml", "description: Land\ntype: string\n");
    git("add", "attributes/country.yml");
    write("attributes/country.yml", "description: Land\ntype: string\narchived: true\n");
    await commit("Archive country");
    expect(git("show", "HEAD:attributes/country.yml")).toContain("archived: true");
    expect(status()).toEqual([]);
  });

  it("commits the first of a repository, and takes it back", async () => {
    await start();
    write("attributes/country.yml", ATTRIBUTE);
    write("attributes/city.yml", ATTRIBUTE);
    const { committed, repository } = await commit("First", ["attributes/country.yml"]);
    expect(Object.keys(repository!.files)).toHaveLength(2);
    const back = await ask({ undo: committed! });
    expect(back.error).toBeUndefined();
    expect(back.repository!.files).toHaveLength(3);
    expect(status()).toEqual([
      "?? attributes/city.yml",
      "?? attributes/country.yml",
      "?? featurevisor.config.js",
    ]);
  });

  it("knows what was renamed, and commits both sides of it", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE.replace("Checkout", "Payment"));
    remove("features/checkout.yml");
    const { files } = await read();
    expect(files).toEqual([
      expect.objectContaining({
        file: "features/payment.yml",
        from: "features/checkout.yml",
        previousKey: "checkout",
        change: "rename",
      }),
    ]);
    expect(files[0].hints[0].code).toBe("feature_renamed");
    await commit("Rename");
    expect(status()).toEqual([]);
    expect(git("show", "--summary", "--pretty=", "HEAD")).toContain("rename features/{checkout");
  });

  it("leaves nothing behind when a hook refuses, and says why", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    const before = status();
    hook("pre-commit", ["printf '\\033[31mlint\\033[0m: payment needs an owner\\n' >&2", "exit 1"]);
    const { committed, error, repository } = await commit("Add payment");
    expect(committed).toBeUndefined();
    expect(error).toEqual({
      message: "Nothing was committed, as Git or one of its hooks did not take it.",
      output: "lint: payment needs an owner",
    });
    expect(repository!.files).toHaveLength(2);
    expect(status()).toEqual(before);
    expect(git("log", "--oneline").trim().split("\n")).toHaveLength(1);
  });

  it("leaves nothing staged of what a hook changed on the way", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE);
    hook("pre-commit", [
      "sed 's/Checkout/Payment/' features/payment.yml > formatted",
      "mv formatted features/payment.yml",
      "echo made > made.txt",
      "git add features made.txt",
    ]);
    // The number of an issue is no comment, whatever is set up for messages that are typed in Git
    git("config", "commit.cleanup", "strip");
    const { committed } = await commit("#12 Add payment");
    expect(git("log", "-1", "--format=%s").trim()).toBe("#12 Add payment");
    expect(git("show", "HEAD:features/payment.yml")).toMatch(/^description: Payment/);
    expect(status()).toEqual([]);
    await ask({ undo: committed! });
    expect(status()).toEqual(["?? features/payment.yml", "?? made.txt"]);
  });

  it("does not wait for what a hook leaves running", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    hook("post-commit", ["sleep 8 &"]);
    const started = Date.now();
    expect((await commit("Add city")).committed).toBeDefined();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("commits nothing that nobody has seen", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    const { files } = await read();
    write("attributes/city.yml", `${ATTRIBUTE}archived: true\n`);
    const { error } = await ask({ commit: { message: "Add city", files } });
    expect(error?.message).toBe(
      "attributes/city.yml changed in the meantime, so nothing was committed. Have another look at it.",
    );
    expect((await ask({ commit: { message: " ", files } })).error?.message).toMatch(/message/);
    expect((await ask({ commit: { message: "None", files: [] } })).error?.message).toMatch(/one/);
    expect(git("log", "--oneline").trim().split("\n")).toHaveLength(1);
  });

  it("waits for a merge to be over", async () => {
    await startWithCommit();
    git("checkout", "--quiet", "-b", "other");
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Land"));
    git("commit", "--quiet", "--all", "--message=Land");
    git("checkout", "--quiet", "main");
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Pays"));
    git("commit", "--quiet", "--all", "--message=Pays");
    expect(() => git("merge", "other")).toThrow();
    expect((await read()).blocked).toBe(
      "Git has conflicts in attributes/country.yml. Settle them first.",
    );
    write("attributes/country.yml", ATTRIBUTE);
    git("add", "--all");
    expect((await read()).blocked).toMatch(/^A merge is not finished/);
    expect((await commit("Merge")).error?.message).toMatch(/^A merge is not finished/);
    const { error } = await ask({ branch: { name: "another", isNew: true } });
    expect(error?.message).toMatch(/^A merge is not finished/);
  });

  it("makes a branch with what is not committed, and takes it back", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    git("add", "features/checkout.yml");
    const before = status();
    const { repository } = await ask({ branch: { name: "roll-out/10", isNew: true } });
    expect(repository).toMatchObject({ branch: "roll-out/10", files: [{}, {}] });
    expect(status()).toEqual(before);
    expect((await askBranches()).map(({ name }) => name).sort()).toEqual(["main", "roll-out/10"]);

    const back = await ask({ branch: { name: "main", remove: "roll-out/10" } });
    expect(back.repository).toMatchObject({ branch: "main", files: [{}, {}] });
    expect(await askBranches()).toEqual([{ name: "main" }]);
    expect(status()).toEqual(before);

    // One that has a commit of its own by then stays, and so does one that was not made here
    await ask({ branch: { name: "city", isNew: true } });
    await commit("Add city");
    git("branch", "theirs");
    for (const remove of ["city", "theirs"]) await ask({ branch: { name: "main", remove } });
    expect(await askBranches()).toHaveLength(3);
  });

  it("reads what a definition said as of a commit", async () => {
    // Paths are from the project, wherever it is in its repository
    await startWithCommit("apps/flags");
    const first = git("rev-parse", "HEAD").trim();
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 50"));
    await commit("More");

    const { port } = server.address() as AddressInfo;
    const ask = async (at: string, file: string) => {
      const asked = new URLSearchParams({ commit: at, file });
      const answer = await fetch(`http://127.0.0.1:${port}/?${asked}`);
      return (await answer.json()) as RepositoryResponse;
    };
    expect(await ask(first, "features/checkout.yml")).toEqual({ version: FEATURE });
    expect((await ask(first, "features/other.yml")).error?.message).toBe(
      "features/other.yml is not there as of that commit.",
    );
    // Nothing else of the repository is, and nothing that is not a commit
    for (const [at, file] of [
      [first, "featurevisor.config.js"],
      [first, "../../features/checkout.yml"],
      ["HEAD", "features/checkout.yml"],
      ["--batch", "features/checkout.yml"],
    ]) {
      const { version, error } = await ask(at, file);
      expect(version).toBeUndefined();
      expect(error?.message).toMatch(/^Ask for the file of a definition/);
    }
  });

  it("switches between branches, unless that would lose something", async () => {
    await startWithCommit();
    git("checkout", "--quiet", "-b", "other");
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Land"));
    git("commit", "--quiet", "--all", "--message=Land");
    write("attributes/city.yml", ATTRIBUTE);
    expect((await ask({ branch: { name: "main" } })).repository).toMatchObject({
      branch: "main",
      files: [{ file: "attributes/city.yml" }],
    });

    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Pays"));
    const { error, repository } = await ask({ branch: { name: "other" } });
    expect(error?.message).toMatch(/^Still on main/);
    expect(error?.output).toContain("attributes/country.yml");
    expect(repository).toMatchObject({ branch: "main", files: [{}, {}] });

    // A hook that fails after it does not keep it from being so
    git("checkout", "--quiet", "attributes/country.yml");
    hook("post-checkout", ["exit 1"]);
    expect(await ask({ branch: { name: "other" } })).toMatchObject({
      repository: { branch: "other" },
    });
  });

  it("takes no name for a branch that Git would not, or would take for something else", async () => {
    await startWithCommit();
    git("branch", "taken");
    git("checkout", "--quiet", "taken");
    git("checkout", "--quiet", "main");
    for (const name of [
      "",
      "-",
      "--detach",
      "-f",
      "two words",
      "a..b",
      "@{-1}",
      "taken",
      "x.lock",
    ]) {
      const { error, repository } = await ask({ branch: { name, isNew: true } });
      expect([name, typeof error?.message]).toEqual([name, "string"]);
      expect(repository?.branch).toBe("main");
    }
    expect((await ask({ branch: { name: "nowhere" } })).error?.output).toContain("nowhere");
    expect(await askBranches()).toHaveLength(2);
  });

  it("goes on from a commit that no branch is on, and before there is any commit", async () => {
    await start();
    write("features/checkout.yml", FEATURE);
    const { repository } = await ask({ branch: { name: "first", isNew: true } });
    expect(repository?.branch).toBe("first");
    expect((await commit("First")).committed).toBeDefined();

    git("checkout", "--quiet", "--detach");
    write("attributes/city.yml", ATTRIBUTE);
    expect(await read()).not.toHaveProperty("branch");
    expect((await commit("Add city")).error?.message).toMatch(/^No branch/);
    await ask({ branch: { name: "city", isNew: true } });
    expect((await commit("Add city")).committed).toBeDefined();
    expect(git("branch", "--show-current").trim()).toBe("city");
  });

  it("pushes a branch to one of the same name, and says where Git does not", async () => {
    await startWithCommit();
    expect(await read()).not.toHaveProperty("remote");
    expect((await ask({ push: "main" })).error?.message).toMatch(/no remote/);
    const remote = path.join(directory, "remote.git");
    git("init", "--quiet", "--bare", "--initial-branch=main", remote);
    git("remote", "add", "origin", remote);
    const at = (branch: string) => git("--git-dir", remote, "rev-parse", branch).trim();
    const known = { name: "origin", isPushed: false, unpushed: 0, unpulled: 0, messages: [] };
    expect((await read()).remote).toEqual({ ...known, unpushed: 1, messages: ["First"] });
    expect((await ask({ push: "main" })).repository!.remote).toEqual({ ...known, isPushed: true });
    git("fetch", "--quiet");

    // It follows main, as it does where whoever made it has Git set up so, and is not pushed there
    git("checkout", "--quiet", "--track", "-b", "city", "origin/main");
    write("attributes/city.yml", ATTRIBUTE);
    expect((await read()).remote).toEqual(known);
    expect((await commit("Add city")).repository!.remote).toMatchObject({
      unpushed: 1,
      messages: ["Add city"],
    });
    const first = at("main");
    expect((await ask({ push: "main" })).error?.message).toMatch(/not checked out any more/);
    expect((await ask({ push: "city" })).error).toBeUndefined();
    expect([at("main"), at("city")]).toEqual([first, git("rev-parse", "HEAD").trim()]);

    // Somebody else was there in the meantime
    const other = git("commit-tree", "HEAD^{tree}", "-m", "Other").trim();
    git("push", "--quiet", "--force", "origin", `${other}:refs/heads/city`);
    git("update-ref", "refs/remotes/origin/city", "HEAD");
    write("attributes/city.yml", ATTRIBUTE.replace("Country", "City"));
    await commit("Describe city");
    const { error, repository } = await ask({ push: "city" });
    expect(error).toEqual({ message: expect.stringMatching(/a commit on city that is not here/) });
    expect(repository!.remote).toMatchObject({ isPushed: true, unpulled: 1 });
    git("remote", "set-url", "origin", path.join(directory, "gone.git"));
    expect((await ask({ push: "city" })).error).toEqual({
      message: "Nothing was pushed, as Git or origin did not take it.",
      output: expect.stringMatching(/gone\.git/),
    });
  });

  /** Stops what is being done once its hook runs */
  const stopOnce = async (asked: Promise<RepositoryResponse>) => {
    while (!fs.existsSync(path.join(root, "started"))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await ask({ stop: true });
    remove("started");
    return asked;
  };

  /** Has a remote, and what pushes to it as somebody else does, unknown here until it is asked for */
  const shareWithOthers = () => {
    const remote = path.join(directory, "remote.git");
    git("clone", "--quiet", "--bare", root, remote);
    git("remote", "add", "origin", remote);
    git("fetch", "--quiet");
    return (file: string, text: string) => {
      const env = { ...process.env, GIT_INDEX_FILE: path.join(directory, "index") };
      const other = (args: string[], input = "") =>
        execFileSync("git", args, { cwd: root, env, input, encoding: "utf8" }).trim();
      const parent = other(["--git-dir", remote, "rev-parse", "main"]);
      const blob = other(["hash-object", "-w", "--stdin"], text);
      other(["read-tree", parent]);
      other(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
      const made = other(["commit-tree", other(["write-tree"]), "-p", parent, "-m", file]);
      other(["push", "--quiet", remote, `${made}:refs/heads/main`]);
    };
  };

  it("pulls what others pushed, and leaves everything as it was where it cannot", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    const log = () => git("log", "--format=%s").trim().split("\n");
    expect(await ask({ pull: "main" })).toMatchObject({ pulled: 0 });

    push("attributes/city.yml", ATTRIBUTE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    const { pulled, undo, repository } = await ask({ pull: "main" });
    expect(pulled).toBe(1);
    expect(repository!.files).toHaveLength(1);
    expect(log()[0]).toBe("attributes/city.yml");
    expect((await ask({ undo })).repository!.remote).toMatchObject({ unpulled: 1 });
    expect(log()).toEqual(["First"]);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });

    // Along with a commit of its own
    await commit("Reach more");
    expect((await ask({ pull: "main" })).error).toBeUndefined();
    expect(log().slice(0, 2)).toEqual(["Merge branch 'main' of origin", "Reach more"]);
    await ask({ push: "main" });

    push("features/checkout.yml", FEATURE.replace("Checkout", "Theirs"));
    write("features/checkout.yml", FEATURE.replace("Checkout", "Ours"));
    const head = git("rev-parse", "HEAD");
    expect((await ask({ pull: "main" })).error?.message).toMatch(
      /checkout\.yml changed on origin too/,
    );
    await commit("Call it ours");
    const refused = await ask({ pull: "main" });
    expect(refused.error?.message).toMatch(/both sides changed the same lines/);
    expect(refused.repository).toMatchObject({ files: [], remote: { unpulled: 1, unpushed: 1 } });
    expect(refused.repository).not.toHaveProperty("blocked");
    expect(git("rev-parse", "HEAD~1")).toBe(head);
  });

  it("says what kept a pull from being done, and what was done of it", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    const more = (percentage: number) =>
      write("features/checkout.yml", FEATURE.replace("percentage: 5", `percentage: ${percentage}`));
    push("attributes/city.yml", ATTRIBUTE);
    more(10);
    await commit("Reach more");

    // Neither of these is about lines that both changed
    hook("pre-merge-commit", ["echo tests failed", "exit 1"]);
    const refused = await ask({ pull: "main" });
    expect(refused.error).toMatchObject({
      message: "Nothing was pulled, as Git or one of its hooks did not take it.",
      output: expect.stringContaining("tests failed"),
    });
    expect(refused.repository).not.toHaveProperty("blocked");
    hook("pre-merge-commit", []);

    git("config", "pull.rebase", "true");
    // It is left behind by one that was settled long ago
    git("update-ref", "REBASE_HEAD", "HEAD");
    more(20);
    expect((await ask({ pull: "main" })).error?.message).toMatch(/pulling rebases here/);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });
    git("config", "pull.rebase", "false");

    // All of it is here by the time that this one runs
    hook("post-merge", ["touch started", "sleep 30"]);
    const before = git("rev-parse", "HEAD");
    const { pulled, undo, error } = await stopOnce(ask({ pull: "main" }));
    expect([pulled, error]).toEqual([1, undefined]);
    expect(git("rev-parse", "HEAD")).not.toBe(before);
    expect((await ask({ undo })).repository).not.toHaveProperty("blocked");
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });
  });

  it("does what it is asked, also where it cannot read the project any more after it", async () => {
    await startWithCommit();
    hook("post-commit", [`echo "module.exports = {" > featurevisor.config.js`, "touch started"]);
    write("attributes/city.yml", ATTRIBUTE);
    const committing = commit("Add city");
    // Its configuration is as good as loaded again by whoever serves instructions beside it
    while (!fs.existsSync(path.join(root, "started"))) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    jest.resetModules();
    const { committed, undo, repository } = await committing;
    expect([committed, undo]).toEqual(Array(2).fill(git("rev-parse", "HEAD").trim()));
    expect(repository).toBeUndefined();
  });

  it("puts a file back as it is committed, and takes that back", async () => {
    await startWithCommit();
    const edited = FEATURE.replace("percentage: 5", "percentage: 10");
    write("features/checkout.yml", edited);
    git("add", "features/checkout.yml");
    write("features/more/beta.yml", ATTRIBUTE);
    remove("attributes/country.yml");
    const { files } = await read();
    const find = (file: string) => files.find((each) => each.file === file)!;
    const discard = ({ file, hash }: { file: string; hash: string }) =>
      ask({ discard: { file, hash } });

    expect((await discard({ ...find("features/checkout.yml"), hash: "" })).error?.message).toMatch(
      /changed in the meantime/,
    );
    const { undo } = await discard(find("features/checkout.yml"));
    expect(status()).toEqual([" D attributes/country.yml", "?? features/more/beta.yml"]);
    const { undo: another } = await discard(find("features/more/beta.yml"));
    expect(fs.existsSync(path.join(root, "features/more"))).toBe(false);
    await discard(find("attributes/country.yml"));
    expect(status()).toEqual([]);

    await ask({ undo });
    await ask({ undo: another });
    expect(await listChanges()).toEqual({
      "features/checkout.yml": "update",
      "features/more/beta.yml": "create",
    });
    expect(fs.readFileSync(path.join(root, "features/checkout.yml"), "utf8")).toBe(edited);
    expect((await ask({ undo })).error?.message).toMatch(/done here/);

    const renamed = (await read()).files.find(({ change }) => change === "create")!;
    const { undo: third } = await discard(renamed);
    write("features/more/beta.yml", FEATURE);
    expect((await ask({ undo: third })).error?.message).toMatch(/changed in the meantime/);
  });

  it("ends what waits, and says what came of it", async () => {
    await startWithCommit();
    hook("pre-commit", ["echo waiting", "touch started", "sleep 30"]);
    write("attributes/city.yml", ATTRIBUTE);
    expect((await stopOnce(commit("Add city"))).error).toEqual({
      message: "Nothing was committed, as it was stopped.",
      output: "waiting",
    });
    expect(status()).toEqual(["?? attributes/city.yml"]);

    // The commit is made by the time that this one runs
    hook("pre-commit", []);
    hook("post-commit", ["touch started", "sleep 30"]);
    expect((await stopOnce(commit("Add city"))).committed).toBe(git("rev-parse", "HEAD").trim());
  });

  it("knows the branches that are only on a remote", async () => {
    await startWithCommit();
    const remote = path.join(directory, "remote.git");
    git("clone", "--quiet", "--bare", root, remote);
    git("remote", "add", "origin", remote);
    git("--git-dir", remote, "branch", "theirs/one");
    // Whoever works in a fork has two of them, and Git would not know which one is meant
    git("remote", "add", "upstream", remote);
    git("fetch", "--quiet", "--all");
    git("remote", "set-head", "origin", "main");
    expect(await askBranches()).toEqual([
      { name: "main" },
      { name: "theirs/one", remote: "origin" },
    ]);
    const { repository } = await ask({ branch: { name: "theirs/one", remote: "origin" } });
    expect(repository).toMatchObject({
      branch: "theirs/one",
      remote: { name: "origin", isPushed: true },
    });
    // Going back is as if it had never been here
    await ask({ branch: { name: "main", remove: "theirs/one" } });
    expect(await askBranches()).toHaveLength(2);
    git("tag", "release");
    await ask({ branch: { name: "release", isNew: true } });
    expect((await read()).branch).toBe("release");
  });

  it("takes back the last commit made here while it is only here", async () => {
    await startWithCommit();
    const remote = path.join(directory, "remote.git");
    git("init", "--quiet", "--bare", remote);
    git("remote", "add", "origin", remote);
    git("push", "--quiet", "--set-upstream", "origin", "main");

    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("attributes/city.yml", ATTRIBUTE);
    const before = status();
    const { committed, repository } = await commit("Roll out");
    expect(repository).toMatchObject({ remote: { unpushed: 1 }, files: [] });
    expect((await ask({ undo: committed! })).repository!.files).toHaveLength(2);
    expect(status()).toEqual(before);
    expect((await ask({ undo: git("rev-parse", "HEAD").trim() })).error?.message).toMatch(
      /done here/,
    );

    const { committed: second } = await commit("Roll out", ["attributes/city.yml"]);
    const { committed: third } = await commit("Roll out more");
    expect((await ask({ undo: second! })).error?.message).toMatch(/newer commit/);
    git("push", "--quiet");
    expect((await ask({ undo: third! })).error?.message).toMatch(/pushed/);
  });

  it("knows a project within a repository, reached by a link", async () => {
    await startWithCommit("packages/flags");
    fs.writeFileSync(path.join(directory, "elsewhere.txt"), "");
    const link = path.join(directory, "link");
    fs.symlinkSync(root, link);
    write("attributes/city.yml", ATTRIBUTE);
    write("notes.txt", "");
    const handler = createRepositoryHandler({ rootDirectoryPath: link });
    server.removeAllListeners("request");
    server.on("request", (request, response) => void handler(request, response));
    expect((await read()).others).toEqual(["notes.txt"]);
    expect(await listChanges()).toEqual({ "attributes/city.yml": "create" });
    expect((await commit("Add city")).committed).toBeDefined();
    expect(git("show", "--name-only", "--pretty=", "HEAD").trim()).toBe(
      "packages/flags/attributes/city.yml",
    );
  });

  it("says which set a definition is in", async () => {
    await start("", "sets: true");
    write("sets/dev/features/checkout.yml", FEATURE);
    write("sets/notes.yml", "");
    const { files, others } = await read();
    expect(files.map(({ definition }) => definition)).toEqual([
      undefined,
      { kind: "feature", key: "checkout", set: "dev" },
    ]);
    expect(others).toEqual(["sets/notes.yml"]);
  });

  it("answers only this machine, and only what it knows", async () => {
    await startWithCommit();
    const { port } = server.address() as AddressInfo;
    const post = async (body: string, headers: Record<string, string>) =>
      (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers, body })).status;
    const json = { "Content-Type": "application/json" };
    const undo = JSON.stringify({ undo: "HEAD" });
    expect(await post(undo, { ...json, Origin: "https://example.com" })).toBe(403);
    expect(await post(undo, { "Content-Type": "text/plain" })).toBe(415);
    expect(await post("{}", json)).toBe(400);
    expect(await post('{"commit":{"message":"One","files":["a"]}}', json)).toBe(400);
    expect(await post(undo, json)).toBe(200);
  });
});
