import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { InstructionError } from "./errors";
import { hashText } from "./files";
import { lockPath, withLock, writeFiles } from "./write";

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

  it("puts a link back as a link, and says what it could not undo", () => {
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

  it("takes over a lock whose writer is gone, or that is too old to be live", async () => {
    const takes = () => withLock(root, async () => true, 0);
    fs.writeFileSync(lockPath(root), JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() }));
    expect(await takes()).toBe(true);
    const old = Date.now() - 60 * 60 * 1000;
    fs.writeFileSync(lockPath(root), JSON.stringify({ pid: process.pid, at: old }));
    expect(await takes()).toBe(true);
    fs.writeFileSync(lockPath(root), "{ half written");
    await expect(takes()).rejects.toMatchObject({ code: "busy" });
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath(root), past, past);
    expect(await takes()).toBe(true);
  });
});
