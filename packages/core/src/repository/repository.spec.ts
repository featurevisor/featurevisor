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

/** The main branch as its remote has it */
const MAIN = { remote: "origin", branch: "main" };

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

  const send = async (request?: RepositoryRequest): Promise<RepositoryResponse> => {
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
  const read = async () => (await send()).repository!;
  /** What is checked out, as whoever asks for something has seen it */
  const look = async () => {
    const { branch, head } = (await read()) ?? {};
    return { branch, head };
  };
  /** Asks for something where the repository is right now */
  const ask = async (request: RepositoryRequest) => send({ on: await look(), ...request });
  const askBranches = async () => {
    const { port } = server.address() as AddressInfo;
    const answer = await fetch(`http://127.0.0.1:${port}/?branches`);
    return ((await answer.json()) as RepositoryResponse).branches!;
  };
  /** Commits these files as they are now, or all there are */
  const commit = async (message: string, only?: string[], id?: string) => {
    const { branch, head, files } = await read();
    return send({
      id,
      on: { branch, head },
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
    expect(await send()).toEqual({});
    expect((await ask({ commit: { message: "One", files: [] } })).error?.message).toMatch(
      /not in a Git repository/,
    );
  });

  it("says what each file is, how it changed and what follows", async () => {
    await startWithCommit();
    const head = git("rev-parse", "HEAD").trim();
    expect(await read()).toEqual({ branch: "main", head, files: [], others: [], stagedApart: [] });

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

  it("commits what is as long as before and was written in the same second", async () => {
    await startWithCommit();
    git("config", "core.trustctime", "false");
    const file = path.join(root, "features/checkout.yml");
    const second = Math.floor(Date.now() / 1000) - 60;
    fs.utimesSync(file, second, second);
    git("add", "--all");
    const text = fs.readFileSync(file, "utf8").replace("Checkout", "CHECKOUT");
    write("features/checkout.yml", text);
    for (const each of [file, path.join(root, ".git/index")]) fs.utimesSync(each, second, second);
    expect((await commit("Shout")).error).toBeUndefined();
    expect(git("show", "HEAD:features/checkout.yml")).toBe(text);
  });

  it("commits and takes back nothing while another Git is at work", async () => {
    await startWithCommit();
    write("attributes/country.yml", `${ATTRIBUTE}archived: true\n`);
    const lock = path.join(root, ".git/index.lock");
    fs.writeFileSync(lock, "");
    expect((await commit("Archive country")).error?.message).toMatch(/another Git is at work/);
    expect(git("log", "--oneline").trim().split("\n")).toHaveLength(1);
    fs.rmSync(lock);
    const { undo } = await commit("Archive country");
    fs.writeFileSync(lock, "");
    expect((await ask({ undo })).error?.message).toMatch(/^The commit stays/);
    fs.rmSync(lock);
    expect((await ask({ undo })).error).toBeUndefined();
    expect(status()).toEqual([" M attributes/country.yml"]);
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
    const { undo, repository } = await commit("First", ["attributes/country.yml"]);
    expect(Object.keys(repository!.files)).toHaveLength(2);
    const back = await ask({ undo });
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
    const { undo } = await commit("#12 Add payment");
    expect(git("log", "-1", "--format=%s").trim()).toBe("#12 Add payment");
    expect(git("show", "HEAD:features/payment.yml")).toMatch(/^description: Payment/);
    expect(status()).toEqual([]);
    await ask({ undo });
    expect(status()).toEqual(["?? features/payment.yml", "?? made.txt"]);
  });

  it("says what a hook changed though it refused it, so that it can be tried again", async () => {
    await startWithCommit();
    write("features/payment.yml", FEATURE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    // As one that formats does
    hook("pre-commit", [
      "grep -q Payment features/payment.yml && exit 0",
      "sed 's/Checkout/Payment/' features/payment.yml > formatted",
      "mv formatted features/payment.yml",
      "exit 1",
    ]);
    const refused = await commit("Add payment");
    expect(refused.committed).toBeUndefined();
    expect(refused.rewritten).toEqual(["features/payment.yml"]);
    expect(refused.error!.message).toMatch(/A hook changed payment.yml on the way, and the next/);
    expect((await commit("Add payment")).committed).toBeDefined();
    expect(git("show", "HEAD:features/payment.yml")).toMatch(/^description: Payment/);
  });

  it("leaves to others what they staged of what a hook takes along", async () => {
    await startWithCommit();
    write("notes.txt", "one\n");
    write("other.txt", "one\n");
    git("add", "--all");
    git("commit", "--quiet", "--message=Notes");
    write("notes.txt", "staged\n");
    git("add", "notes.txt");
    write("notes.txt", "later\n");
    write("other.txt", "later\n");
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    hook("pre-commit", ["git add --update"]);
    const { undo, note } = await commit("Reach more");
    expect(note).toBe("A hook changed notes.txt and other.txt on the way.");
    expect([git("show", ":notes.txt"), status()]).toEqual(["staged\n", ["MM notes.txt"]]);
    await ask({ undo });
    expect(git("show", ":notes.txt")).toBe("staged\n");
    expect(status()).toEqual([" M features/checkout.yml", "MM notes.txt", " M other.txt"]);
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
    // The one that is checked out is the first one
    expect((await askBranches()).map(({ name }) => name)).toEqual(["roll-out/10", "main"]);

    const back = await ask({ branch: { name: "main", remove: "roll-out/10" } });
    expect(back.repository).toMatchObject({ branch: "main", files: [{}, {}] });
    expect(await askBranches()).toMatchObject([{ name: "main" }]);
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
    expect(error).toEqual({
      message:
        "Still on main, as attributes/country.yml is different on other. Commit or discard yours first.",
    });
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
    expect((await ask({ push: "origin" })).error?.message).toMatch(/not pushed to origin/);
    const remote = path.join(directory, "remote.git");
    git("init", "--quiet", "--bare", "--initial-branch=main", remote);
    git("remote", "add", "origin", remote);
    const at = (branch: string) => git("--git-dir", remote, "rev-parse", branch).trim();
    const known = {
      name: "origin",
      isPushed: false,
      unpushed: 0,
      messages: [],
      unpulled: 0,
      arriving: [],
    };
    expect((await read()).remote).toEqual({ ...known, unpushed: 1, messages: ["First"] });
    expect((await ask({ push: "origin" })).repository!.remote).toEqual({
      ...known,
      isPushed: true,
      from: "origin",
    });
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
    expect((await ask({ push: "origin" })).error).toBeUndefined();
    expect([at("main"), at("city")]).toEqual([first, git("rev-parse", "HEAD").trim()]);

    // Somebody else was there in the meantime
    const other = git("commit-tree", "HEAD^{tree}", "-m", "Other").trim();
    git("push", "--quiet", "--force", "origin", `${other}:refs/heads/city`);
    git("update-ref", "refs/remotes/origin/city", "HEAD");
    write("attributes/city.yml", ATTRIBUTE.replace("Country", "City"));
    await commit("Describe city");
    const { error, repository } = await ask({ push: "origin" });
    expect(error).toEqual({ message: expect.stringMatching(/a commit on city that is not here/) });
    expect(repository!.remote).toMatchObject({ isPushed: true, unpulled: 1 });
    git("remote", "set-url", "origin", path.join(directory, "gone.git"));
    expect((await ask({ push: "origin" })).error).toEqual({
      message: "Nothing was pushed, as Git or origin did not take it.",
      output: expect.stringMatching(/gone\.git/),
    });
  });

  const waitForHook = async () => {
    while (!fs.existsSync(path.join(root, "started"))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  /** Has a hook wait for as long as something else takes, which nobody knows of a busy machine */
  const HELD = ["touch started", "until [ -e .git/go ]; do sleep 0.1; done"];
  const letHookGo = () => write(".git/go", "");
  /** Stops what is being done once its hook runs */
  const stopOnce = async (asked: Promise<RepositoryResponse>) => {
    await waitForHook();
    await send({ stop: "slow" });
    remove("started");
    return asked;
  };

  /** Has a remote, and what pushes to it as somebody else does, unknown here until it is asked for */
  const shareWithOthers = () => {
    const remote = path.join(directory, "remote.git");
    const author = ["--config=user.name=Frodo", "--config=user.email=frodo@example.com"];
    git("clone", "--quiet", "--bare", ...author, root, remote);
    git("remote", "add", "origin", remote);
    git("fetch", "--quiet");
    // Made over there, as what is pushed from here is known here at once since Git 2.56
    const env = {
      ...process.env,
      GIT_DIR: remote,
      GIT_INDEX_FILE: path.join(directory, "index"),
    };
    const other = (args: string[], input = "") =>
      execFileSync("git", args, { cwd: directory, env, input, encoding: "utf8" }).trim();
    return (file: string, text: string, branch = "main") => {
      const parent = other(["rev-parse", branch]);
      const blob = other(["hash-object", "-w", "--stdin"], text);
      other(["read-tree", parent]);
      other(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
      const made = other(["commit-tree", other(["write-tree"]), "-p", parent, "-m", file]);
      other(["update-ref", `refs/heads/${branch}`, made]);
    };
  };

  it("pulls what others pushed, and leaves everything as it was where it cannot", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    expect(await ask({ pull: MAIN })).toMatchObject({ pulled: 0 });

    push("attributes/city.yml", ATTRIBUTE);
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    const { pulled, undo, repository } = await ask({ pull: MAIN });
    expect(pulled).toBe(1);
    expect(repository!.files).toHaveLength(1);
    expect(log()[0]).toBe("attributes/city.yml");
    expect((await ask({ undo })).repository!.remote).toMatchObject({ unpulled: 1 });
    expect(log()).toEqual(["First"]);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });

    // Along with a commit of its own
    await commit("Reach more");
    expect((await ask({ pull: MAIN })).error).toBeUndefined();
    expect(log().slice(0, 2)).toEqual(["Merge branch 'main' of origin", "Reach more"]);
    await ask({ push: "origin" });

    push("features/checkout.yml", FEATURE.replace("Checkout", "Theirs"));
    write("features/checkout.yml", FEATURE.replace("Checkout", "Ours"));
    const head = git("rev-parse", "HEAD");
    expect((await ask({ pull: MAIN })).error?.message).toMatch(
      /checkout\.yml changed on origin too/,
    );
    await commit("Call it ours");
    const refused = await ask({ pull: MAIN });
    expect(refused.error?.message).toMatch(
      /same lines of features\/checkout\.yml\. Run `git pull --no-rebase origin main` in/,
    );
    // What Git says of it is no use by now
    expect(refused.error).not.toHaveProperty("output");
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
    const refused = await ask({ pull: MAIN });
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
    expect((await ask({ pull: MAIN })).error?.message).toMatch(/pulling rebases here/);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });
    git("config", "pull.rebase", "false");

    // All of it is here by the time that this one runs
    hook("post-merge", ["touch started", "sleep 30"]);
    const before = git("rev-parse", "HEAD");
    const { pulled, undo, error } = await stopOnce(ask({ id: "slow", pull: MAIN }));
    expect([pulled, error]).toEqual([1, undefined]);
    expect(git("rev-parse", "HEAD")).not.toBe(before);
    expect((await ask({ undo })).repository).not.toHaveProperty("blocked");
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });
  });

  const log = () => git("log", "--format=%s").trim().split("\n");

  it("asks the remotes what there is, and changes nothing here by it", async () => {
    await startWithCommit();
    // Without one there is nobody to ask
    expect(await send({ fetch: { quietly: true } })).toEqual({});
    const push = shareWithOthers();
    const askedAt = (await read()).askedAt;
    push("attributes/city.yml", ATTRIBUTE);
    git("--git-dir", path.join(directory, "remote.git"), "branch", "theirs");
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    expect(await read()).toMatchObject({ main: { ...MAIN, missing: 0, own: 0 } });

    expect(await send({ fetch: { quietly: true } })).toEqual({});
    const now = await read();
    expect(now).toMatchObject({
      remote: {
        unpulled: 1,
        arriving: [{ message: "attributes/city.yml", author: "Frodo" }],
      },
      main: { ...MAIN, missing: 1, own: 0 },
      files: [{ file: "features/checkout.yml" }],
    });
    expect(Date.parse(now.askedAt!)).toBeGreaterThanOrEqual(Date.parse(askedAt!));
    expect(log()).toEqual(["First"]);
    expect(await askBranches()).toEqual([
      { name: "main", at: expect.stringMatching(/^\d{4}-/), author: "Frodo" },
      { name: "theirs", remote: "origin", at: expect.any(String), author: "Frodo" },
    ]);

    // The same for somebody who waits for it, who is told what there is right away
    push("attributes/town.yml", ATTRIBUTE);
    const { askedAt: last, remote } = (await ask({ fetch: {} })).repository!;
    expect(remote).toMatchObject({ unpulled: 2 });

    git("remote", "set-url", "origin", path.join(directory, "gone.git"));
    const { error } = await send({ fetch: { quietly: true } });
    expect(error).toEqual({
      message: "origin could not be reached.",
      output: expect.stringContaining("gone.git"),
    });
    // Nothing was answered, so what is known is as old as before
    expect(await read()).toMatchObject({ askedAt: last, remote: { unpulled: 2 } });
  });

  it("is kept from nothing by a remote that does not answer", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    push("attributes/city.yml", ATTRIBUTE);
    const answer = (command: string) => git("config", "remote.origin.uploadpack", command);
    answer("touch started; sleep 30; git-upload-pack");
    const looking = send({ fetch: { quietly: true } });
    await waitForHook();
    write("attributes/town.yml", ATTRIBUTE);
    expect((await commit("Add town")).committed).toBeDefined();
    expect((await ask({ branch: { name: "town", isNew: true } })).error).toBeUndefined();
    expect((await ask({ branch: { name: "main" } })).error).toBeUndefined();

    // It would be in the way of what somebody waits for, which asks the same
    answer("git-upload-pack");
    expect(await ask({ pull: MAIN })).toMatchObject({ pulled: 1 });
    expect(await looking).toEqual({});
  });

  it("makes a branch from the main one, whatever is checked out", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    push("attributes/town.yml", ATTRIBUTE);
    await send({ fetch: {} });
    expect((await read()).main).toEqual({ ...MAIN, missing: 1, own: 1 });

    const { undo, error, repository } = await ask({ branch: { name: "next", from: MAIN } });
    expect([undo, error]).toEqual([undefined, undefined]);
    expect(repository).toMatchObject({ branch: "next", main: { missing: 0, own: 0 } });
    // It is not pushed to where it was made from
    expect(repository!.remote).toMatchObject({ isPushed: false, unpushed: 0 });
    expect(log()).toEqual(["attributes/town.yml", "First"]);

    // Making it is taken back whole, though main here has less than it
    await ask({ branch: { name: "main", remove: "next" } });
    expect((await askBranches()).map(({ name }) => name)).toEqual(["main"]);
    expect(log()).toEqual(["Add city", "First"]);

    // A file that is another one there stays as it is, along with everything else
    push("features/checkout.yml", FEATURE.replace("Checkout", "Theirs"));
    write("features/checkout.yml", FEATURE.replace("Checkout", "Ours"));
    await send({ fetch: {} });
    expect((await ask({ branch: { name: "next", from: MAIN } })).error).toEqual({
      message:
        "Still on main, as features/checkout.yml is different on main. Commit or discard yours first.",
    });
    const nowhere = { remote: "origin", branch: "first" };
    expect((await ask({ branch: { name: "next", from: nowhere } })).error?.message).toMatch(
      /does not have first as its main branch/,
    );
    expect(await listChanges()).toEqual({ "features/checkout.yml": "update" });
  });

  it("has on a branch what came to the main one since", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    await ask({ branch: { name: "city", isNew: true } });
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    push("attributes/town.yml", ATTRIBUTE);
    const { pulled, undo, repository } = await ask({ pull: MAIN });
    expect(pulled).toBe(1);
    expect(repository).toMatchObject({ branch: "city", main: { missing: 0, own: 2 } });
    expect(log()[0]).toBe("Merge branch 'main' of origin into city");
    expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "origin/main"));
    await ask({ undo });
    expect(log()).toEqual(["Add city", "First"]);

    // On top of it where that is how somebody works, for as long as nobody else has it
    git("config", "pull.rebase", "true");
    await ask({ pull: MAIN });
    expect(log()).toEqual(["Add city", "attributes/town.yml", "First"]);
    await ask({ push: "origin" });
    push("attributes/village.yml", ATTRIBUTE);
    await ask({ pull: MAIN });
    expect(log()[0]).toBe("Merge branch 'main' of origin into city");
    expect((await ask({ push: "origin" })).error).toBeUndefined();

    push("attributes/city.yml", ATTRIBUTE.replace("Country", "Theirs"));
    const head = git("rev-parse", "HEAD");
    const { error } = await ask({ pull: MAIN });
    expect(error?.message).toMatch(/both sides changed the same lines/);
    expect([git("rev-parse", "HEAD"), await listChanges()]).toEqual([head, {}]);
    write("attributes/city.yml", ATTRIBUTE.replace("Country", "Ours"));
    git("config", "pull.rebase", "false");
    expect((await ask({ pull: MAIN })).error?.message).toMatch(
      /attributes\/city\.yml changed on main too/,
    );
  });

  it("knows what is on a remote in a clone of one branch only", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    git("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    await ask({ branch: { name: "city", isNew: true } });
    write("attributes/city.yml", ATTRIBUTE);
    const { undo } = await commit("Add city");
    const pushed = await ask({ push: "origin" });
    expect(pushed.repository!.remote).toMatchObject({ isPushed: true, unpushed: 0 });
    expect((await ask({ undo })).error?.message).toMatch(/pushed already/);

    push("attributes/town.yml", ATTRIBUTE, "city");
    expect(await send({ fetch: { quietly: true } })).toEqual({});
    expect((await read()).remote).toMatchObject({ from: "origin", unpulled: 1 });
    push("attributes/village.yml", ATTRIBUTE, "city");
    expect(await ask({ pull: { remote: "origin", branch: "city" } })).toMatchObject({ pulled: 2 });
  });

  it("forgets what a remote does not have any more, and says so of the branch", async () => {
    await startWithCommit();
    shareWithOthers();
    const remote = path.join(directory, "remote.git");
    git("--git-dir", remote, "branch", "theirs");
    await ask({ branch: { name: "city", isNew: true } });
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    await ask({ push: "origin" });
    expect((await read()).remote).not.toHaveProperty("isGone");
    await send({ fetch: { quietly: true } });
    expect((await askBranches()).map(({ name }) => name)).toEqual(["city", "main", "theirs"]);

    // As a pull request that was merged leaves it
    git("--git-dir", remote, "update-ref", "refs/heads/main", "refs/heads/city");
    git("--git-dir", remote, "branch", "--delete", "--force", "city", "theirs");
    const { repository } = await ask({ fetch: {} });
    expect(repository).toMatchObject({ remote: { isGone: true, unpushed: 0 }, main: { own: 0 } });
    expect((await askBranches()).map(({ name }) => name)).toEqual(["city", "main"]);

    // Unless whoever set this up wants to keep them
    git("--git-dir", remote, "branch", "theirs");
    await ask({ fetch: {} });
    git("config", "fetch.prune", "false");
    git("--git-dir", remote, "branch", "--delete", "--force", "theirs");
    await ask({ fetch: {} });
    expect((await askBranches()).map(({ name }) => name)).toEqual(["city", "main", "theirs"]);
  });

  it("merges where Git is told to do less, and says what it wants first", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    git("config", "merge.ff", "only");
    await ask({ branch: { name: "city", isNew: true } });
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    push("attributes/town.yml", ATTRIBUTE);
    write("notes.txt", "Notes\n");
    git("add", "notes.txt");
    expect((await ask({ pull: MAIN })).error?.message).toMatch(/only once nothing is staged/);
    git("reset", "--quiet", "notes.txt");
    const { pulled, undo } = await ask({ pull: MAIN });
    expect(pulled).toBe(1);

    // What is staged is somebody's work as well
    git("add", "notes.txt");
    write("notes.txt", "More\n");
    expect((await ask({ undo })).error).toBeUndefined();
    expect([log()[0], git("show", ":notes.txt")]).toEqual(["Add city", "Notes\n"]);
  });

  it("keeps the merges of a branch where that is how it is rebased", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    git("checkout", "--quiet", "-b", "side");
    git("commit", "--quiet", "--allow-empty", "--message=Side");
    git("checkout", "--quiet", "-b", "city", "main");
    git("merge", "--quiet", "--no-ff", "--message=Merge side", "side");
    push("attributes/town.yml", ATTRIBUTE);
    git("config", "pull.rebase", "merges");
    expect((await ask({ pull: MAIN })).pulled).toBe(1);
    expect(log()[0]).toBe("Merge side");
    expect(git("log", "-1", "--format=%s", "HEAD^2").trim()).toBe("Side");
    expect(git("merge-base", "HEAD^2", "origin/main")).toBe(git("rev-parse", "origin/main"));
  });

  it("does not say that nothing was pushed where nobody knows", async () => {
    await startWithCommit();
    shareWithOthers();
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    const received = path.join(directory, "remote.git/hooks/post-receive");
    fs.mkdirSync(path.dirname(received), { recursive: true });
    fs.writeFileSync(received, `#!/bin/sh\ntouch "${root}/started"\nsleep 30\n`, { mode: 0o755 });
    const { error } = await stopOnce(ask({ id: "slow", push: "origin" }));
    expect(error?.message).toBe(
      "The push was not waited for, as it was stopped. origin may have it by now. Sync to see.",
    );
    expect((await ask({ fetch: {} })).repository!.remote).toMatchObject({ unpushed: 0 });
  });

  it("asks every remote, also where one of them does not answer", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    git("remote", "rename", "origin", "upstream");
    git("remote", "add", "origin", path.join(directory, "gone.git"));
    git("config", "branch.main.remote", "origin");
    push("attributes/town.yml", ATTRIBUTE);
    const { error, repository } = await ask({ fetch: {} });
    expect(error?.message).toBe("origin could not be reached.");
    expect(repository!.main).toMatchObject({ remote: "upstream", missing: 1 });
  });

  it("makes a branch from the main one as that is by now, where it is asked for", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    push("attributes/town.yml", ATTRIBUTE);
    git("config", "remote.origin.uploadpack", "touch started; sleep 1; git-upload-pack");
    const looking = send({ fetch: { quietly: true } });
    await waitForHook();
    await ask({ branch: { name: "next", from: MAIN } });
    expect(log()).toEqual(["attributes/town.yml", "First"]);
    await looking;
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
    expect(committed).toBe(git("rev-parse", "HEAD").trim());
    expect(undo).toBeDefined();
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
    expect((await ask({ undo })).error?.message).toMatch(/only the latest/);

    const renamed = (await read()).files.find(({ change }) => change === "create")!;
    const { undo: third } = await discard(renamed);
    write("features/more/beta.yml", FEATURE);
    expect((await ask({ undo: third })).error?.message).toMatch(/changed in the meantime/);
  });

  it("ends what waits, and says what came of it", async () => {
    await startWithCommit();
    hook("pre-commit", ["echo waiting", "touch started", "sleep 30"]);
    write("attributes/city.yml", ATTRIBUTE);
    expect((await stopOnce(commit("Add city", undefined, "slow"))).error).toEqual({
      message: "Nothing was committed, as it was stopped.",
      output: "waiting",
    });
    expect(status()).toEqual(["?? attributes/city.yml"]);

    // The commit is made by the time that this one runs
    hook("pre-commit", []);
    hook("post-commit", ["touch started", "sleep 30"]);
    const late = await stopOnce(commit("Add city", undefined, "slow"));
    expect(log()[0]).toBe("Add city");
    // which Git had not said yet, and somebody else can have made it
    expect(late.error?.message).toMatch(/^The last commit on main may be this one/);
    expect([late.committed, late.undo]).toEqual([undefined, undefined]);
    expect((await ask({ undoLast: true })).message).toBe("Add city");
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
    expect(await askBranches()).toMatchObject([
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
    const { undo, repository } = await commit("Roll out");
    expect(repository).toMatchObject({ remote: { unpushed: 1 }, files: [] });
    expect((await ask({ undo })).repository!.files).toHaveLength(2);
    expect(status()).toEqual(before);
    expect((await ask({ undoLast: true })).error?.message).toMatch(/pushed/);
    // What one is taken back by comes from here, and no commit is named by it
    for (const id of [undo, "somewhere", git("rev-parse", "HEAD").trim()]) {
      expect((await ask({ undo: id })).error?.message).toMatch(/only the latest/);
    }

    const { undo: second } = await commit("Roll out", ["attributes/city.yml"]);
    const { undo: third } = await commit("Roll out more");
    expect((await ask({ undo: second })).error?.message).toMatch(/Another commit/);
    git("push", "--quiet");
    expect((await ask({ undo: third })).error?.message).toMatch(/pushed/);
  });

  it("takes back the last commit of anybody, for as long as no remote has it", async () => {
    await startWithCommit();
    // What everything began with has nothing before it to go back to
    expect(await read()).not.toHaveProperty("last");
    const push = shareWithOthers();
    expect(await read()).not.toHaveProperty("last");

    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("notes.txt", "Mine");
    git("add", "--all");
    git("commit", "--quiet", "--message", "Reach more\n\nThey asked for it");
    write("attributes/city.yml", ATTRIBUTE);
    git("add", "attributes/city.yml");
    expect((await read()).last).toBe("Reach more");
    const { error, message, repository } = await ask({ undoLast: true });
    expect([error, message]).toEqual([undefined, "Reach more\n\nThey asked for it"]);
    expect(repository).not.toHaveProperty("last");
    expect(repository!.others).toContain("notes.txt");
    // Only what was staged since is
    expect(status()).toEqual(
      expect.arrayContaining([
        " M features/checkout.yml",
        "A  attributes/city.yml",
        "?? notes.txt",
      ]),
    );

    // One that merges is made of more than what was done here
    await commit("Reach more");
    push("attributes/town.yml", ATTRIBUTE);
    await ask({ pull: MAIN });
    expect(log()[0]).toBe("Merge branch 'main' of origin");
    expect(await read()).not.toHaveProperty("last");
    expect((await ask({ undoLast: true })).error?.message).toMatch(/merges another branch/);
  });

  it("takes back a commit on the branch that was made to have it", async () => {
    await startWithCommit();
    write("attributes/city.yml", ATTRIBUTE);
    const { committed, undo } = await commit("Add city");
    await ask({ branch: { name: "city", isNew: true } });
    expect((await ask({ undo })).error?.message).toMatch(/^It is on main/);
    const { error, repository } = await ask({ undoLast: true });
    expect(error).toBeUndefined();
    expect(repository).toMatchObject({ branch: "city", files: [{ file: "attributes/city.yml" }] });
    // The other one keeps it
    expect(git("rev-parse", "main").trim()).toBe(committed);
  });

  it("leaves alone a last commit that changed more than the project", async () => {
    await startWithCommit("apps/flags");
    write("attributes/city.yml", ATTRIBUTE);
    expect((await commit("Add city")).repository!.last).toBe("Add city");
    write("attributes/town.yml", ATTRIBUTE);
    fs.writeFileSync(path.join(directory, "index.js"), "");
    execFileSync("git", ["add", "--all"], { cwd: directory });
    git("commit", "--quiet", "--message=Add the web app");
    expect(await read()).not.toHaveProperty("last");
  });

  it("commits where Git shows signatures of commits by itself", async () => {
    await startWithCommit();
    const signer = path.join(directory, "sign");
    const lines = [
      "#!/bin/sh",
      'case "$*" in',
      '*--verify*) echo "Good signature" >&2; echo "[GNUPG:] GOODSIG 1 Frodo" ;;',
      '*) cat > /dev/null; echo "[GNUPG:] SIG_CREATED " >&2',
      'echo "-----BEGIN PGP SIGNATURE-----"; echo; echo "-----END PGP SIGNATURE-----" ;;',
      "esac",
    ];
    fs.writeFileSync(signer, lines.join("\n"), { mode: 0o755 });
    git("config", "gpg.program", signer);
    git("config", "commit.gpgSign", "true");
    git("config", "log.showSignature", "true");
    write("attributes/city.yml", ATTRIBUTE);
    const { error, committed, undo, repository } = await commit("Add city");
    expect(git("log", "-1")).toContain("Good signature");
    expect([error, committed]).toEqual([undefined, repository!.head]);
    expect(repository).toMatchObject({ files: [], last: "Add city" });
    expect(status()).not.toContain("MM attributes/city.yml");
    expect((await ask({ undo })).message).toBe("Add city");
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

  it("does nothing where something else is checked out or committed than was seen", async () => {
    await startWithCommit();
    const share = shareWithOthers();
    git("branch", "other");
    write("attributes/city.yml", ATTRIBUTE);
    const { branch, head, files } = await read();
    const on = { branch, head };
    const wanted: RepositoryRequest[] = [
      { commit: { message: "Add city", files } },
      { discard: files[0] },
      { push: "origin" },
      { pull: MAIN },
      { branch: { name: "city", isNew: true } },
    ];
    git("switch", "--quiet", "other");
    for (const each of wanted) {
      const { error, repository } = await send({ on, ...each });
      expect(error?.message).toMatch(/^Nothing was done, as other is checked out by now/);
      expect(repository).toMatchObject({ branch: "other", files: [{}] });
    }
    git("switch", "--quiet", "main");
    git("commit", "--quiet", "--allow-empty", "--message=More");
    for (const each of wanted) {
      const { error } = await send({ on, ...each });
      expect(error?.message).toMatch(/^Nothing was done, as main is at another commit by now/);
    }
    expect(await askBranches()).toHaveLength(2);

    // What was done on one branch is not taken back on another
    const { undo: commits } = await commit("Add city");
    write("attributes/country.yml", FEATURE);
    const { undo: discards } = await ask({ discard: (await read()).files[0] });
    share("attributes/town.yml", ATTRIBUTE);
    const { undo: pulls } = await ask({ pull: MAIN });
    git("switch", "--quiet", "-c", "third");
    for (const undo of [commits, discards, pulls]) {
      expect((await send({ undo })).error?.message).toMatch(
        /not checked out any more|another branch|Another commit/,
      );
    }
    git("switch", "--quiet", "main");
    expect((await send({ undo: pulls })).error).toBeUndefined();
    expect((await send({ undo: commits })).error).toBeUndefined();
    expect((await send({ undo: discards })).error).toBeUndefined();
    expect(await listChanges()).toEqual({
      "attributes/city.yml": "create",
      "attributes/country.yml": "update",
    });
  });

  it("keeps what only Git has staged", async () => {
    await startWithCommit();
    const [staged, edited] = [10, 20].map((percentage) =>
      FEATURE.replace("percentage: 5", `percentage: ${percentage}`),
    );
    const show = () => git("show", ":features/checkout.yml");
    write("features/checkout.yml", staged);
    git("add", "features/checkout.yml");
    // Neither the last commit nor the file has it
    write("features/checkout.yml", FEATURE);
    expect(await read()).toMatchObject({ files: [], stagedApart: ["features/checkout.yml"] });
    write("features/checkout.yml", edited);
    const { files, stagedApart } = await read();
    expect(stagedApart).toEqual([]);
    expect(files).toMatchObject([{ change: "update", isStagedApart: true }]);
    expect((await ask({ discard: files[0] })).error?.message).toMatch(/staged that is neither/);
    expect([show(), status()]).toEqual([staged, ["MM features/checkout.yml"]]);

    // Taking a commit back brings back what was staged before it, and nothing that was staged since
    const { undo } = await commit("Reach more");
    expect(status()).toEqual([]);
    await ask({ undo });
    expect([show(), status()]).toEqual([staged, ["MM features/checkout.yml"]]);
    const { undo: again } = await commit("Reach more");
    write("features/checkout.yml", staged.replace("Checkout", "Paying"));
    git("add", "features/checkout.yml");
    await ask({ undo: again });
    expect(show()).toBe(staged.replace("Checkout", "Paying"));

    // One that was only announced is not there yet, rather than there with nothing in it
    write("features/payment.yml", FEATURE);
    git("add", "--intent-to-add", "features/payment.yml");
    const { undo: first } = await commit("Add payment", ["features/payment.yml"]);
    await ask({ undo: first });
    expect(status()).toContain("?? features/payment.yml");
    remove("features/payment.yml");

    // As it does where a file is put back that was staged as it is
    const { undo: discarded } = await ask({ discard: (await read()).files[0] });
    expect(status()).toEqual([]);
    await ask({ undo: discarded });
    expect(status()).toEqual(["M  features/checkout.yml"]);
  });

  it("never takes what it cannot read for something that is not there", async () => {
    await startWithCommit();
    write("features/checkout.yml", FEATURE.replace("percentage: 5", "percentage: 10"));
    write("attributes/country.yml", ATTRIBUTE.replace("Country", "Land"));
    const { branch, head, files } = await read();
    const blob = git("rev-parse", "HEAD:features/checkout.yml").trim();
    const object = path.join(root, ".git/objects", blob.slice(0, 2), blob.slice(2));
    fs.renameSync(object, path.join(root, ".git/object"));
    const { error, repository } = await send();
    expect(error?.message).toMatch(/^Git could not read what the last commit has/);
    expect(repository).toBeUndefined();
    const discarded = await send({ on: { branch, head }, discard: files[1] });
    expect(discarded.error?.message).toMatch(/^Git could not read/);
    expect(status()).toHaveLength(2);

    fs.renameSync(path.join(root, ".git/object"), object);
    fs.writeFileSync(path.join(root, ".git/index"), "This is none");
    expect((await send()).error?.message).toMatch(/^Git could not read what is not committed/);
  });

  it("commits what was seen, whatever becomes of the files meanwhile", async () => {
    await startWithCommit();
    const seen = FEATURE.replace("percentage: 5", "percentage: 10");
    write("features/checkout.yml", seen);
    hook("pre-commit", ["sed -i.bak s/10/100/ features/checkout.yml", "rm features/*.bak"]);
    const { committed, note } = await commit("Reach more");
    expect(committed).toBeDefined();
    expect(note).toBeUndefined();
    expect(git("show", "HEAD:features/checkout.yml")).toBe(seen);
    expect(status()).toEqual([" M features/checkout.yml"]);

    // A hook may have a say in it, as one that formats does, which is told
    hook("pre-commit", ["echo '# Formatted' >> features/checkout.yml", "git add features"]);
    expect(await commit("Reach all")).toMatchObject({
      committed: expect.any(String),
      note: "A hook changed checkout.yml on the way.",
      repository: { files: [] },
    });
    expect(git("show", "HEAD:features/checkout.yml")).toContain("# Formatted");
    expect(status()).toEqual([]);

    // Somebody else commits while a hook of this one runs, and what they did stays
    hook("pre-commit", ['[ -n "$OTHER" ] && exit 0', ...HELD]);
    write("features/checkout.yml", FEATURE);
    const committing = commit("Reach few");
    await waitForHook();
    write("attributes/city.yml", ATTRIBUTE);
    execFileSync("git", ["add", "attributes/city.yml"], { cwd: root });
    execFileSync("git", ["commit", "--quiet", "--message=Theirs", "attributes/city.yml"], {
      cwd: root,
      env: { ...process.env, OTHER: "yes" },
    });
    letHookGo();
    const { error } = await committing;
    expect(error?.message).toMatch(/^Nothing was committed|just now, so nothing was committed/);
    expect(git("log", "-1", "--format=%s").trim()).toBe("Theirs");
    expect(git("ls-files", "attributes").trim().split("\n")).toHaveLength(2);
    remove("started");
    expect(status()).toEqual([" M features/checkout.yml"]);
  });

  it("stops what it is told to, and nothing else", async () => {
    await startWithCommit();
    hook("pre-commit", HELD);
    write("attributes/city.yml", ATTRIBUTE);
    write("attributes/town.yml", ATTRIBUTE);
    const files = (await read()).files;
    const first = commit("Add city", ["attributes/city.yml"], "first");
    await waitForHook();
    const second = send({
      id: "second",
      on: await look(),
      discard: files.find(({ file }) => file === "attributes/town.yml")!,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await send({ stop: "unknown" });
    await send({ stop: "second" });
    letHookGo();
    expect((await first).committed).toBeDefined();
    expect((await second).error?.message).toMatch(/stopped before its turn/);
    remove("started");
    expect(status()).toEqual(["?? attributes/town.yml"]);
  });

  it("checks out nothing that leaves no way back", async () => {
    await start("packages/flags");
    const config = fs.readFileSync(path.join(root, "featurevisor.config.js"), "utf8");
    remove("featurevisor.config.js");
    write("notes.txt", "Notes\n");
    git("add", "--all");
    git("commit", "--quiet", "--message=First");
    git("checkout", "--quiet", "-b", "add-flags");
    write("featurevisor.config.js", config);
    git("add", "--all");
    git("commit", "--quiet", "--message=Add flags");
    expect((await ask({ branch: { name: "main" } })).error).toEqual({
      message: "Still on add-flags, as main does not have this project.",
    });

    git("checkout", "--quiet", "--detach");
    git("commit", "--quiet", "--allow-empty", "--message=Try");
    expect((await ask({ branch: { name: "add-flags" } })).error?.message).toMatch(
      /^Nothing was checked out, as there are commits here that no branch has/,
    );
    expect((await ask({ branch: { name: "try", isNew: true } })).error).toBeUndefined();
    expect((await ask({ branch: { name: "add-flags" } })).error).toBeUndefined();
  });

  it("knows a remote by all of its name", async () => {
    await startWithCommit();
    shareWithOthers();
    git("--git-dir", path.join(directory, "remote.git"), "branch", "sam");
    git("remote", "rename", "origin", "team/fork");
    git("fetch", "--quiet", "team/fork");
    expect(await askBranches()).toMatchObject([
      { name: "main" },
      { name: "sam", remote: "team/fork" },
    ]);
    const { repository } = await ask({ branch: { name: "sam", remote: "team/fork" } });
    expect(repository).toMatchObject({ branch: "sam", remote: { name: "team/fork" } });
  });

  it("does not rebase what is on a fork already", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    const fork = path.join(directory, "fork.git");
    git("clone", "--quiet", "--bare", root, fork);
    git("remote", "rename", "origin", "upstream");
    git("remote", "add", "origin", fork);
    git("fetch", "--quiet", "--all");
    git("branch", "--quiet", "--set-upstream-to=upstream/main");
    git("config", "remote.pushDefault", "origin");
    git("config", "pull.rebase", "true");
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    await ask({ push: "origin" });
    push("attributes/town.yml", ATTRIBUTE);
    await ask({ pull: { remote: "upstream", branch: "main" } });
    expect((await ask({ push: "origin" })).error).toBeUndefined();
  });

  it("pulls from where others push to, and pushes to a fork", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    const fork = path.join(directory, "fork.git");
    git("clone", "--quiet", "--bare", root, fork);
    git("remote", "rename", "origin", "upstream");
    git("remote", "add", "origin", fork);
    git("fetch", "--quiet", "--all");
    git("branch", "--quiet", "--set-upstream-to=upstream/main");
    git("config", "remote.pushDefault", "origin");
    push("attributes/town.yml", ATTRIBUTE);
    write("attributes/city.yml", ATTRIBUTE);
    await commit("Add city");
    expect((await read()).remote).toMatchObject({ name: "origin", from: "upstream", unpushed: 1 });
    expect((await ask({ pull: MAIN })).error?.message).toMatch(/not pulled from origin\/main/);
    expect(await ask({ pull: { remote: "upstream", branch: "main" } })).toMatchObject({
      pulled: 1,
    });
    expect((await ask({ push: "upstream" })).error?.message).toMatch(/not pushed to upstream/);
    expect((await ask({ push: "origin" })).repository!.remote).toMatchObject({ unpushed: 0 });
    expect(git("--git-dir", fork, "rev-parse", "main")).toBe(git("rev-parse", "HEAD"));
    expect(git("config", "branch.main.remote").trim()).toBe("upstream");
  });

  it("has in a fork what came to where it was made from", async () => {
    await startWithCommit();
    const push = shareWithOthers();
    const fork = path.join(directory, "fork.git");
    git("clone", "--quiet", "--bare", root, fork);
    git("remote", "rename", "origin", "upstream");
    git("remote", "add", "origin", fork);
    git("fetch", "--quiet", "--all");
    // As a clone of the fork has it
    git("branch", "--quiet", "--set-upstream-to=origin/main");
    push("attributes/town.yml", ATTRIBUTE);
    const upstream = { remote: "upstream", branch: "main" };
    expect((await ask({ fetch: {} })).repository).toMatchObject({
      remote: { name: "origin", from: "origin", unpulled: 0 },
      main: { ...upstream, missing: 1, own: 0 },
    });
    expect(await ask({ pull: upstream })).toMatchObject({
      pulled: 1,
      repository: { remote: { name: "origin", unpushed: 1 }, main: { missing: 0 } },
    });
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
    expect(await post('{"on":{},"commit":{"message":"One","files":["a"]}}', json)).toBe(400);
    expect(await post('{"commit":{"message":"One","files":[]}}', json)).toBe(400);
    expect(await post(undo, json)).toBe(200);
  });
});
