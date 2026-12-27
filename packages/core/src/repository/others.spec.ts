import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { createRepositoryHandler } from "./handler";

/*
 * Nothing locks others out of a repository, who are at work in it with a Git of their own. What they
 * did stays theirs, whenever they do it.
 */

// Git is started dozens of times in some of these
jest.setTimeout(30_000);

const COUNTRY = "attributes/country.yml";
const attribute = (description: string) => `description: ${description}\ntype: string\n`;

describe("a repository that others work in as well", () => {
  const { PATH } = process.env;
  let directory: string;
  let root: string;
  let servers: http.Server[];

  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH },
    }).trim();
  const resolve = (file: string) => path.join(root, file);
  const readText = (file: string) => fs.readFileSync(resolve(file), "utf8");
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(resolve(file)), { recursive: true });
    fs.writeFileSync(resolve(file), text);
  };
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const log = () => git("log", "--format=%s").split("\n");
  const commitAll = (message: string) => {
    git("add", "--all");
    git("commit", "--quiet", `--message=${message}`);
  };
  const hook = (name: string, ...lines: string[]) => {
    const file = resolve(`.git/hooks/${name}`);
    fs.writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  };

  /**
   * Has somebody do something at the very moment that the handler starts a Git, by what that is given.
   * They come once, or by the first time that their lines do not fail.
   */
  const meanwhile = (command: string, ...lines: string[]) => {
    const bin = path.join(directory, "bin");
    const [wrapper, theirs] = [path.join(bin, "git"), path.join(bin, "theirs")];
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(theirs, ["set -e", ...lines].join("\n"));
    fs.writeFileSync(
      wrapper,
      [
        "#!/bin/sh",
        `export PATH="${PATH}"`,
        'case "$*" in',
        `"${command}"*) [ -f "${theirs}" ] && (unset GIT_INDEX_FILE; sh "${theirs}") >&2 && rm "${theirs}" ;;`,
        "esac",
        'exec git "$@"',
      ].join("\n"),
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:${PATH}`;
    return { isOver: () => !fs.existsSync(theirs) };
  };

  const serve = async () => {
    const handler = createRepositoryHandler({ rootDirectoryPath: root });
    const server = http.createServer((request, response) => void handler(request, response));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    servers.push(server);
  };
  const send = async (request?: RepositoryRequest): Promise<RepositoryResponse> => {
    const { port } = servers[servers.length - 1].address() as AddressInfo;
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
  /** Asks for something where the repository is right now */
  const ask = async (request: RepositoryRequest) => {
    const { branch, head } = await read();
    return send({ on: { branch, head }, ...request });
  };
  /** Commits every file as it is now */
  const commit = async (message: string) =>
    ask({ commit: { message, files: (await read()).files } });
  const discard = async (file: string) =>
    ask({ discard: (await read()).files.find((each) => each.file === file)! });
  const listChanges = async () =>
    (await read()).files.map(({ file, change }) => `${change} ${file}`).sort();

  beforeEach(async () => {
    servers = [];
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-others-")));
    root = path.join(directory, "project");
    fs.mkdirSync(root);
    git("init", "--quiet", "--initial-branch=main");
    for (const [name, value] of [
      ["user.name", "Frodo"],
      ["user.email", "frodo@example.com"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", ".git/hooks"],
    ])
      git("config", name, value);
    fs.mkdirSync(resolve(".git/hooks"), { recursive: true });
    write("featurevisor.config.js", "module.exports = { tags: [] };\n");
    write(COUNTRY, attribute("Country"));
    commitAll("First");
    await serve();
  });

  afterEach(async () => {
    process.env.PATH = PATH;
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  describe("a commit", () => {
    it.each([
      ["the same", []],
      ["the same on top of another one", ["git commit --quiet --allow-empty -m 'Theirs too'"]],
    ])("is not theirs where they commit %s", async (_, before) => {
      write(COUNTRY, attribute("Land"));
      const { isOver } = meanwhile(
        "commit ",
        ...before,
        `git add ${COUNTRY}`,
        "git commit --quiet -m Theirs",
      );
      const { committed, undo, error } = await commit("Mine");
      expect(isOver()).toBe(true);
      expect([committed, undo]).toEqual([undefined, undefined]);
      expect(error?.message).toMatch(/^The last commit on main may be this one or somebody else’s/);
      expect(log()).toEqual(["Theirs", ...(before.length > 0 ? ["Theirs too"] : []), "First"]);
      expect(status()).toBe("");
    });

    it("is not made where it would take back what they committed", async () => {
      write(COUNTRY, attribute("Land"));
      meanwhile(
        "commit ",
        "echo Theirs > notes.txt",
        "git add notes.txt",
        "git commit --quiet -m Theirs",
      );
      const { error } = await commit("Mine");
      expect(error?.message).toMatch(/^Somebody else committed on main just now/);
      expect(log()).toEqual(["Theirs", "First"]);
      expect(status()).toBe(`M ${COUNTRY}`);
    });

    it("is known under one of theirs", async () => {
      write(COUNTRY, attribute("Land"));
      hook("post-commit", '[ -n "$THEIRS" ] || THEIRS=1 git commit --allow-empty -m Theirs');
      const { committed, undo } = await commit("Mine");
      expect(committed).toBe(git("rev-parse", "HEAD^"));
      expect((await send({ undo })).error?.message).toMatch(/^Another commit is the last one/);
      expect(log()).toEqual(["Theirs", "Mine", "First"]);
    });

    it("is known where a hook amends it", async () => {
      write(COUNTRY, attribute("Land"));
      hook(
        "post-commit",
        '[ -n "$AGAIN" ] && exit 0',
        `echo "# Checked" >> ${COUNTRY}`,
        `git add ${COUNTRY}`,
        "AGAIN=1 git commit --quiet --amend --no-edit",
      );
      const { committed, undo, note } = await commit("Mine");
      expect(committed).toBe(git("rev-parse", "HEAD"));
      expect(note).toBe("A hook changed country.yml on the way.");
      expect(status()).toBe("");
      expect((await send({ undo })).error).toBeUndefined();
      expect([log(), status()]).toEqual([["First"], `M ${COUNTRY}`]);
    });

    it("takes nothing along that they staged since somebody looked", async () => {
      write(COUNTRY, attribute("Land"));
      meanwhile(
        "ls-files --stage",
        `echo "description: Pays" > ${COUNTRY}`,
        `git add ${COUNTRY}`,
        `printf 'description: Land\\ntype: string\\n' > ${COUNTRY}`,
      );
      const { error } = await commit("Mine");
      expect(error?.message).toMatch(/^attributes\/country.yml changed in the meantime/);
      expect(git("show", `:${COUNTRY}`)).toBe("description: Pays");
    });

    it("is only taken back on its own branch, and by what was answered for it", async () => {
      write(COUNTRY, attribute("Land"));
      const { committed, undo } = await commit("Mine");
      git("switch", "--quiet", "--create", "other");
      expect((await ask({ undo })).error?.message).toMatch(/^It is on main, which is not checked/);
      // The hash of a commit says nothing of who wants what
      expect((await ask({ undo: committed })).error?.message).toMatch(/^It stays, as only/);
      git("switch", "--quiet", "--detach");
      expect((await ask({ undo })).error?.message).toMatch(/^No branch is checked out/);
      expect([git("rev-parse", "main"), git("rev-parse", "other")]).toEqual([committed, committed]);

      // Another one knows nothing of it any more, and does not take that for the last one
      git("switch", "--quiet", "other");
      await serve();
      expect((await ask({ undo })).error?.message).toMatch(/^It stays, as only/);
      expect((await ask({ undoLast: true })).message).toBe("Mine");
      expect([git("rev-parse", "main"), log()]).toEqual([committed, ["First"]]);
    });

    it("stays where the one before it is not here", async () => {
      write(COUNTRY, attribute("Land"));
      commitAll("Mine");
      const clone = path.join(directory, "clone");
      git("clone", "--quiet", "--depth=1", `file://${root}`, clone);
      root = clone;
      // Or it would stay as it is pushed
      git("remote", "remove", "origin");
      await serve();
      const { head, last } = await read();
      expect(last).toBeUndefined();
      expect((await ask({ undoLast: true })).error?.message).toMatch(/is not in this clone/);
      expect([git("rev-parse", "main"), status()]).toEqual([head, ""]);
    });

    it("is not taken back once that is stopped, unless it was by then", async () => {
      write(COUNTRY, attribute("Land"));
      const { undo } = await commit("Mine");
      for (const [state, message] of [
        ["prepared", "The commit stays, as it was stopped."],
        ["committed", undefined],
      ]) {
        hook("reference-transaction", `[ "$1" = ${state} ] || exit 0`, "touch started", "sleep 20");
        const undoing = ask({ id: "undo", undo });
        while (!fs.existsSync(resolve("started")))
          await new Promise((done) => setTimeout(done, 20));
        await send({ stop: "undo" });
        expect((await undoing).error?.message).toBe(message);
        fs.rmSync(resolve("started"));
        fs.rmSync(resolve(".git/hooks/reference-transaction"));
        expect(log()).toEqual(message ? ["Mine", "First"] : ["First"]);
      }
      expect(status()).toBe(`M ${COUNTRY}`);
    });
  });

  describe("what is put back", () => {
    it.each([
      ["before that", "ls-files --stage", "description: Land"],
      ["right after it", "ls-files --stage", "description: Country"],
    ])("leaves what they stage %s", async (when, command, first) => {
      write(COUNTRY, attribute("Land"));
      const now = first.replace("description: ", "");
      const { isOver } = meanwhile(
        command,
        `grep -q "${first}" ${COUNTRY}`,
        `echo "description: Pays" > ${COUNTRY}`,
        `git add ${COUNTRY}`,
        `printf 'description: ${now}\\ntype: string\\n' > ${COUNTRY}`,
      );
      const { error, note } = await discard(COUNTRY);
      expect(isOver()).toBe(true);
      expect(git("show", `:${COUNTRY}`)).toBe("description: Pays");
      expect(readText(COUNTRY)).toBe(attribute(now));
      if (when === "before that") expect(error?.message).toMatch(/changed in the meantime/);
      else expect([error, note]).toEqual([undefined, expect.stringMatching(/^Check what Git/)]);
    });

    it("can be run as before, or is left to Git where it is a link", async () => {
      fs.chmodSync(resolve(COUNTRY), 0o755);
      write("shared.yml", attribute("City"));
      fs.symlinkSync("../shared.yml", resolve("attributes/city.yml"));
      commitAll("Second");
      fs.rmSync(resolve(COUNTRY));
      fs.rmSync(resolve("attributes/city.yml"));
      const { files, others } = await read();
      expect(files).toMatchObject([{ change: "delete", file: COUNTRY }]);
      expect(others).toEqual(["attributes/city.yml"]);
      const { undo } = await discard(COUNTRY);
      expect(status()).toBe("D attributes/city.yml");
      await send({ undo });
      expect(fs.existsSync(resolve(COUNTRY))).toBe(false);
      git("checkout", "--quiet", ".");

      // That it can be run is all that changed, which is nothing that a definition says
      fs.chmodSync(resolve(COUNTRY), 0o644);
      expect(await read()).toMatchObject({ files: [], others: [COUNTRY] });
      write(COUNTRY, attribute("Land"));
      const { undo: again } = await discard(COUNTRY);
      expect(status()).toBe("");
      await send({ undo: again });
      expect([readText(COUNTRY), fs.statSync(resolve(COUNTRY)).mode & 0o111]).toEqual([
        attribute("Land"),
        0,
      ]);
    });

    it("takes two files for one only where that is hardly a guess", async () => {
      write("attributes/email.yml", attribute("How to reach somebody"));
      fs.rmSync(resolve(COUNTRY));
      expect(await listChanges()).toEqual([`create attributes/email.yml`, `delete ${COUNTRY}`]);
      await discard("attributes/email.yml");
      expect(status()).toBe(`D ${COUNTRY}`);

      // A word of it, or the lines between its parts, make it no other one
      const long = (text: string) => `${attribute("Where somebody lives by their address")}${text}`;
      write(COUNTRY, long("\n# Two letters\n"));
      commitAll("Second");
      fs.rmSync(resolve(COUNTRY));
      write("attributes/address/country.yml", long("\n\n# Two letter\n"));
      expect(await listChanges()).toEqual(["rename attributes/address/country.yml"]);
      // With two of them nobody knows which one it is
      write("attributes/land.yml", long("\n# Two letters\n"));
      write("attributes/pays.yml", long("\n# Two letters\n"));
      expect(await listChanges()).toEqual([
        "create attributes/address/country.yml",
        "create attributes/land.yml",
        "create attributes/pays.yml",
        `delete ${COUNTRY}`,
      ]);
    });

    it("knows as many that were renamed as there are", async () => {
      const count = 120;
      const fill = (at: string) => {
        for (let index = 0; index < count; index++) {
          write(`attributes/${at}/a${index}.yml`, attribute(`One that is the number ${index}`));
        }
      };
      fill("old");
      commitAll("Second");
      fs.rmSync(resolve("attributes/old"), { recursive: true });
      fill("new");
      const { files } = await read();
      expect(files).toHaveLength(count);
      expect(files.every(({ from, file }) => from === file.replace("new", "old"))).toBe(true);
    });
  });

  describe("a branch", () => {
    it("is only made where there is none of that name, also before its first commit", async () => {
      git("branch", "existing");
      const head = git("rev-parse", "HEAD");
      for (const name of ["existing", "main"]) {
        const { error, repository } = await ask({ branch: { name, isNew: true } });
        expect(error?.message).toBe(`There is a branch called ${name} already.`);
        expect(repository!.branch).toBe("main");
      }
      // Making it did not begin, so there is nothing to take back of it
      await ask({ branch: { name: "existing", remove: "main" } });
      expect(git("branch", "--format=%(refname:short)").split("\n")).toEqual(["existing", "main"]);

      git("switch", "--quiet", "--orphan", "fresh");
      write("featurevisor.config.js", "module.exports = { tags: [] };\n");
      write("attributes/city.yml", attribute("City"));
      const refused = await ask({ branch: { name: "existing", isNew: true } });
      expect(refused.error?.message).toBe("There is a branch called existing already.");
      expect(refused.repository).toMatchObject({ branch: "fresh" });
      expect((await ask({ branch: { name: "fresher", isNew: true } })).repository).toMatchObject({
        branch: "fresher",
      });

      // One that has something is checked out as anywhere else, and takes no file from anybody
      const inTheWay = await ask({ branch: { name: "existing" } });
      expect(inTheWay.error?.message).toMatch(/^Still on fresher, as/);
      expect(readText("attributes/city.yml")).toBe(attribute("City"));
      fs.rmSync(resolve("featurevisor.config.js"));
      git("switch", "--quiet", "existing");
      expect(await read()).toMatchObject({ branch: "existing", head });
      expect(await listChanges()).toEqual(["create attributes/city.yml"]);
    });
  });

  describe("a pull", () => {
    const MAIN = { remote: "origin", branch: "main" };
    /** Has a remote that somebody pushed another commit to */
    const share = () => {
      const [remote, theirs] = [path.join(directory, "remote.git"), path.join(directory, "theirs")];
      git("clone", "--quiet", "--bare", root, remote);
      git("remote", "add", "origin", remote);
      git("clone", "--quiet", remote, theirs);
      const other = (...args: string[]) =>
        git("-C", theirs, "-c", "user.name=Sam", "-c", "user.email=sam@example.com", ...args);
      fs.writeFileSync(path.join(theirs, "attributes/city.yml"), attribute("City"));
      other("add", "--all");
      other("commit", "--quiet", "--message=Theirs");
      other("push", "--quiet", "origin", "main");
      git("fetch", "--quiet");
      return remote;
    };

    it.each([
      [
        "a clone of another one only",
        ["remote.origin.fetch", "+refs/heads/x:refs/remotes/origin/x"],
      ],
      ["a clone that forgets nothing", ["fetch.prune", "false"]],
    ])("takes nothing that the remote does not have any more, in %s", async (_, setting) => {
      const remote = share();
      git("config", ...setting);
      git("--git-dir", remote, "branch", "x");
      git("--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/x");
      git("--git-dir", remote, "branch", "--delete", "--force", "main");
      const head = git("rev-parse", "HEAD");
      const { error, pulled } = await ask({ pull: MAIN });
      expect(pulled).toBeUndefined();
      expect(error).toMatchObject({
        message: "Nothing was pulled, as Git could not get main from origin.",
        output: expect.stringMatching(/refs\/heads\/main/),
      });
      expect([git("rev-parse", "HEAD"), status()]).toEqual([head, ""]);
    });

    it("is not taken back along with what they committed on top of it", async () => {
      share();
      hook("post-merge", "git commit --quiet --allow-empty -m 'On top'");
      const { pulled, undo } = await ask({ pull: MAIN });
      expect([pulled, undo]).toEqual([1, undefined]);
      expect(log()).toEqual(["On top", "Theirs", "First"]);
    });

    it("says what it is where neither it nor the way back is done", async () => {
      share();
      write("attributes/city.yml", attribute("Town"));
      commitAll("Mine");
      const { isOver } = meanwhile("merge --abort", "touch .git/index.lock");
      const { error, repository, undo } = await ask({ pull: MAIN });
      expect([isOver(), undo]).toEqual([true, undefined]);
      expect(error?.message).toMatch(/^The pull stopped halfway, .* A merge is not finished yet/);
      expect(repository!.blocked).toMatch(/conflicts in attributes\/city.yml/);
    });

    it("did nothing where its branch is as it was, whatever is checked out by then", async () => {
      share();
      meanwhile("-c merge.autoStash=false", "git switch --quiet --create other");
      const { error, pulled, undo } = await ask({ pull: MAIN });
      expect([pulled, undo]).toEqual([undefined, undefined]);
      expect(error?.message).toMatch(/^Git pulled, but main does not have it/);
      expect(git("log", "-1", "--format=%s", "main")).toBe("First");
    });
  });
});
