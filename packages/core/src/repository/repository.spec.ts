import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { createRepositoryHandler } from "./handler";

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
    expect((await read()).remote).toEqual({ name: "origin", isPushed: false, unpushed: 1 });
    expect((await ask({ push: "main" })).repository!.remote).toEqual({
      name: "origin",
      isPushed: true,
      unpushed: 0,
    });
    git("fetch", "--quiet");

    // It follows main, as it does where whoever made it has Git set up so, and is not pushed there
    git("checkout", "--quiet", "--track", "-b", "city", "origin/main");
    write("attributes/city.yml", ATTRIBUTE);
    expect((await read()).remote).toEqual({ name: "origin", isPushed: false, unpushed: 0 });
    expect((await commit("Add city")).repository!.remote).toMatchObject({ unpushed: 1 });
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
    expect(error).toEqual({
      message: "Nothing was pushed, as Git or origin did not take it.",
      output: expect.stringMatching(/rejected/),
    });
    expect(repository!.remote).toMatchObject({ isPushed: true, unpushed: 1 });
  });

  it("knows the branches that are only on a remote", async () => {
    await startWithCommit();
    const remote = path.join(directory, "remote.git");
    git("clone", "--quiet", "--bare", root, remote);
    git("remote", "add", "origin", remote);
    git("--git-dir", remote, "branch", "theirs/one");
    git("fetch", "--quiet");
    git("remote", "set-head", "origin", "main");
    expect(await askBranches()).toEqual([
      { name: "main" },
      { name: "theirs/one", remote: "origin" },
    ]);
    const { repository } = await ask({ branch: { name: "theirs/one" } });
    expect(repository).toMatchObject({ branch: "theirs/one", remote: { isPushed: true } });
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
      /made here/,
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
