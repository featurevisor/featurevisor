import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { InstructionError } from "./errors";
import { hashText } from "./hash";
import { lockPath, uninterrupted, withLock, writeFiles } from "./write";

// as they are, but open to jest.spyOn
jest.mock("fs", () => ({ __esModule: true, ...jest.requireActual("fs") }));
jest.mock("os", () => ({ __esModule: true, ...jest.requireActual("os") }));

describe("writing files", () => {
  let root: string;
  const file = (name: string) => path.join(root, name);
  const read = (name: string) => fs.readFileSync(file(name), "utf8");

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-write-"));
    fs.mkdirSync(file("segments/countries"), { recursive: true });
    fs.writeFileSync(file("segments/a.yml"), "a\n");
    fs.writeFileSync(file("segments/countries/nl.yml"), "nl\n");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function failure(work: () => unknown) {
    try {
      work();
    } catch (error) {
      return error as InstructionError;
    }
    throw new Error("expected a failure");
  }

  it("writes, creates and deletes, and removes directories a deletion empties", () => {
    writeFiles(
      root,
      [
        { file: file("segments/a.yml"), text: "changed\n", hash: hashText("a\n") },
        { file: file("segments/new/b.yml"), text: "b\n" },
        { file: file("segments/countries/nl.yml"), text: null, hash: hashText("nl\n") },
      ],
      [file("segments")],
    );
    expect(read("segments/a.yml")).toBe("changed\n");
    expect(read("segments/new/b.yml")).toBe("b\n");
    expect(fs.existsSync(file("segments/countries"))).toBe(false);
    expect(fs.existsSync(file("segments"))).toBe(true);
    expect(fs.readdirSync(file("segments")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("writes nothing when any file changed since it was read", () => {
    const error = failure(() =>
      writeFiles(
        root,
        [
          { file: file("segments/a.yml"), text: "changed\n", hash: hashText("a\n") },
          {
            file: file("segments/countries/nl.yml"),
            text: "x\n",
            hash: hashText("something else\n"),
          },
        ],
        [],
      ),
    );
    expect(error).toMatchObject({ code: "conflict", extra: { file: "segments/countries/nl.yml" } });
    expect(read("segments/a.yml")).toBe("a\n");
  });

  it("refuses to create a file that appeared since it was read", () => {
    const error = failure(() =>
      writeFiles(root, [{ file: file("segments/a.yml"), text: "new\n" }], []),
    );
    expect(error.code).toBe("conflict");
  });

  it("changes only the case of a name, and restores it when a later write fails", () => {
    const names = () => fs.readdirSync(file("segments")).filter((name) => /^a\.yml$/i.test(name));
    const move = { from: file("segments/a.yml"), file: file("segments/A.yml"), text: "a\n" };
    const rename = { ...move, hash: hashText("a\n") };
    fs.writeFileSync(file("segments/blocked"), "");
    const blocked = { file: file("segments/blocked/c.yml"), text: "c\n" };
    expect(failure(() => writeFiles(root, [rename, blocked], [])).code).toBe("write_failed");
    expect(names()).toEqual(["a.yml"]);
    writeFiles(root, [rename], []);
    expect(names()).toEqual(["A.yml"]);
  });

  it("restores every file already written when a later one fails", () => {
    // a file where a directory must go makes the second write fail
    fs.writeFileSync(file("segments/blocked"), "");
    const error = failure(() =>
      writeFiles(
        root,
        [
          { file: file("segments/a.yml"), text: "changed\n", hash: hashText("a\n") },
          { file: file("segments/new.yml"), text: "new\n" },
          { file: file("segments/blocked/c.yml"), text: "c\n" },
        ],
        [],
      ),
    );
    expect(error.code).toBe("write_failed");
    expect(read("segments/a.yml")).toBe("a\n");
    expect(fs.existsSync(file("segments/new.yml"))).toBe(false);
  });

  it("restores what a link leads to, and leaves the link", () => {
    fs.symlinkSync("countries/nl.yml", file("segments/linked.yml"));
    fs.writeFileSync(file("segments/blocked"), "");
    const linked = { file: file("segments/linked.yml"), text: "new\n", hash: hashText("nl\n") };
    const stuck = { file: file("segments/blocked/c.yml"), text: "c\n" };
    expect(failure(() => writeFiles(root, [linked, stuck], [])).code).toBe("write_failed");
    expect(read("segments/countries/nl.yml")).toBe("nl\n");
    expect(fs.readlinkSync(file("segments/linked.yml"))).toBe("countries/nl.yml");
  });

  it("names the files it could not restore", () => {
    const { renameSync } = fs;
    const full = jest.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("the disk is full");
    });
    full.mockImplementationOnce(renameSync);
    const error = failure(() =>
      writeFiles(
        root,
        [
          { file: file("segments/a.yml"), text: "changed\n", hash: hashText("a\n") },
          { file: file("segments/new.yml"), text: "new\n" },
        ],
        [],
      ),
    );
    full.mockRestore();
    expect(error.message).toContain("could not be undone in segments/a.yml: the disk is full");
    // by which the response says that something was written
    expect(error.extra).toEqual({ details: { left: ["segments/a.yml"] } });
    expect(read("segments/a.yml")).toBe("changed\n");
    expect(fs.readdirSync(file("segments"))).toEqual(["a.yml", "countries"]);
  });

  it("puts a link back as a link", () => {
    fs.symlinkSync("countries/nl.yml", file("segments/linked.yml"));
    const linked = { file: file("segments/linked.yml"), text: null, hash: hashText("nl\n") };
    fs.mkdirSync(file("sealed"));
    fs.writeFileSync(file("sealed/b.yml"), "b\n");
    const stuck = { file: file("sealed/b.yml"), text: null, hash: hashText("b\n") };
    fs.chmodSync(file("sealed"), 0o500);
    try {
      const error = failure(() => writeFiles(root, [linked, stuck], []));
      expect(error.code).toBe("write_failed");
      expect(error.message).toContain("every file already written was restored");
      expect(fs.readlinkSync(file("segments/linked.yml"))).toBe("countries/nl.yml");
    } finally {
      fs.chmodSync(file("sealed"), 0o700);
    }
  });

  it.each([
    ["changes", (name: string) => fs.writeFileSync(name, "theirs\n"), "theirs\n"],
    ["deletes", (name: string) => fs.rmSync(name), undefined],
  ])("leaves alone what somebody else %s once writing has begun", (_, work, theirs) => {
    const now = (name: string) => (fs.existsSync(file(name)) ? read(name) : undefined);
    const writes = [
      { file: file("segments/deep/new.yml"), text: "new\n" },
      { file: file("segments/a.yml"), text: "changed\n", hash: hashText("a\n") },
      { file: file("segments/countries/nl.yml"), text: null, hash: hashText("nl\n") },
    ];
    const { renameSync } = fs;
    /** Has somebody be there right after these were written */
    const writeWith = (count: number, others: string[]) => {
      const place = jest.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        renameSync(from, to);
        if (--count === 0) others.forEach((name) => work(file(name)));
      });
      const error = failure(() => writeFiles(root, writes, [file("segments")]));
      place.mockRestore();
      return error;
    };

    // one that was still to be written has nothing written of it, nor of the others
    const before = writeWith(1, ["segments/a.yml"]);
    expect(before).toMatchObject({ code: "conflict", extra: { file: "segments/a.yml" } });
    expect(["segments/a.yml", "segments/countries/nl.yml"].map(now)).toEqual([theirs, "nl\n"]);
    expect(fs.existsSync(file("segments/deep"))).toBe(false);

    // one that was written by then is not put back over what they did, and is named
    fs.writeFileSync(file("segments/a.yml"), "a\n");
    const after = writeWith(2, ["segments/a.yml", "segments/countries/nl.yml"]);
    expect(after).toMatchObject({
      code: "write_failed",
      message:
        "Writing failed, and could not be undone in segments/a.yml: segments/countries/nl.yml changed while the request ran",
      extra: { details: { left: ["segments/a.yml"] } },
    });
    expect(["segments/a.yml", "segments/countries/nl.yml"].map(now)).toEqual([theirs, theirs]);
    expect(fs.existsSync(file("segments/deep"))).toBe(false);
  });

  it("writes one file under two names only once", () => {
    for (const name of ["one", "two"]) fs.symlinkSync("a.yml", file(`segments/${name}.yml`));
    const writes = ["one", "two"].map((name) => ({
      file: file(`segments/${name}.yml`),
      text: `${name}\n`,
      hash: hashText("a\n"),
    }));
    expect(failure(() => writeFiles(root, writes, [])).code).toBe("conflict");
    expect(read("segments/a.yml")).toBe("a\n");
  });

  it("keeps whether a file can be run, unless it is told otherwise", () => {
    const canRun = () => (fs.statSync(file("segments/a.yml")).mode & 0o111) !== 0;
    const put = (isExecutable?: boolean) => {
      const hash = hashText(read("segments/a.yml"));
      writeFiles(root, [{ file: file("segments/a.yml"), text: "b\n", hash, isExecutable }], []);
      return canRun();
    };
    expect([put(), put(true), put(), put(false)]).toEqual([false, true, true, false]);
  });

  it("finishes a write before a signal stops the process, which hears it then", async () => {
    const heard: string[] = [];
    const kill = jest.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      heard.push(`${signal}`);
      return true;
    });
    const interrupted = () => {
      process.emit("SIGINT", "SIGINT");
      heard.push("written");
    };
    await uninterrupted(interrupted);
    expect(heard).toEqual(["written", "SIGINT"]);
    const failing = () => {
      setImmediate(() => process.emit("SIGTERM", "SIGTERM"));
      throw new Error("No space left");
    };
    await expect(uninterrupted(failing)).rejects.toThrow("No space left");
    expect(heard).toEqual(["written", "SIGINT", "SIGTERM"]);

    // a program that listens to it decides for itself what it does
    const listener = () => heard.push("listener");
    process.on("SIGINT", listener);
    heard.length = 0;
    await uninterrupted(interrupted);
    process.off("SIGINT", listener);
    expect(heard).toEqual(["listener", "written"]);
    expect(process.listenerCount("SIGINT")).toBe(0);
    kill.mockRestore();
  });

  it("gives the project to one request at a time, keeping the lock outside it", async () => {
    const order: string[] = [];
    const work = (name: string) => async () => {
      expect(JSON.parse(fs.readFileSync(lockPath(root), "utf8")).pid).toBe(process.pid);
      order.push(`${name} starts`);
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push(`${name} ends`);
    };
    await Promise.all([withLock(root, work("one")), withLock(root, work("two"))]);
    expect(order).toEqual(["one starts", "one ends", "two starts", "two ends"]);
    expect(path.relative(root, lockPath(root)).startsWith("..")).toBe(true);
    expect(fs.existsSync(lockPath(root))).toBe(false);
  });

  it("gives up on a writer that does not finish, and gives the lock back after a failure", async () => {
    await withLock(root, async () => {
      await expect(withLock(root, async () => undefined, 0)).rejects.toMatchObject({
        code: "busy",
      });
    });
    const failing = withLock(root, () => Promise.reject(new Error("broken")));
    await expect(failing).rejects.toThrow("broken");
    expect(fs.existsSync(lockPath(root))).toBe(false);
  });

  it("leaves the lock to whoever took it over meanwhile", async () => {
    const lock = lockPath(root);
    await withLock(root, async () => fs.writeFileSync(lock, "another's"));
    expect(fs.readFileSync(lock, "utf8")).toBe("another's");
    fs.rmSync(lock);
  });

  it("takes over a lock whose writer is gone, and never one from a writer that lives", async () => {
    const takes = () => withLock(root, async () => true, 0);
    const leave = (pid: number, at: number) =>
      fs.writeFileSync(lockPath(root), JSON.stringify({ pid, at }));
    const uptime = jest.spyOn(os, "uptime").mockReturnValue(2 * 60 * 60);
    leave(2 ** 22 + 7, Date.now());
    expect(await takes()).toBe(true);
    // however long it takes, as one that waits for a hook
    leave(process.pid, Date.now() - 60 * 60 * 1000);
    await expect(takes()).rejects.toMatchObject({
      code: "busy",
      message: expect.stringContaining(`If nothing is running, remove ${lockPath(root)}`),
    });
    // from before the machine started, by which its number is another one's
    leave(process.pid, Date.now() - 3 * 60 * 60 * 1000);
    expect(await takes()).toBe(true);
    uptime.mockRestore();
    fs.writeFileSync(lockPath(root), "{ half written");
    await expect(takes()).rejects.toMatchObject({ code: "busy" });
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath(root), past, past);
    expect(await takes()).toBe(true);
  });

  it("lets one at a time take over a lock that was left behind", async () => {
    const dead = JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() });
    const theirs = JSON.stringify({ pid: process.pid, at: Date.now() });
    const lock = lockPath(root);
    const takes = () => withLock(root, async () => true, 0);
    fs.writeFileSync(lock, dead);
    // while another one has its turn it only waits
    fs.writeFileSync(`${lock}.turn`, theirs);
    await expect(takes()).rejects.toMatchObject({ code: "busy" });
    expect(fs.readFileSync(lock, "utf8")).toBe(dead);
    fs.rmSync(`${lock}.turn`);

    // one that has it by the time of its own turn keeps it
    const { writeFileSync } = fs;
    const write = jest.spyOn(fs, "writeFileSync").mockImplementation((name, ...how) => {
      writeFileSync(name, ...how);
      if (name === `${lock}.turn`) writeFileSync(lock, theirs);
    });
    await expect(takes()).rejects.toMatchObject({ code: "busy" });
    write.mockRestore();
    expect(fs.readFileSync(lock, "utf8")).toBe(theirs);
    expect(fs.existsSync(`${lock}.turn`)).toBe(false);

    // and one that was gone before it was done with its turn is in nobody's way
    fs.writeFileSync(lock, dead);
    fs.writeFileSync(`${lock}.turn`, dead);
    expect(await withLock(root, async () => true)).toBe(true);
    expect([lock, `${lock}.turn`].filter((name) => fs.existsSync(name))).toEqual([]);
  });
});
