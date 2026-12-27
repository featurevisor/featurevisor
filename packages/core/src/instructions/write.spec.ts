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

  async function failure(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      return error as InstructionError;
    }
    throw new Error("expected a failure");
  }

  it("writes, creates and deletes, and removes directories a deletion empties", async () => {
    await writeFiles(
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

  it("writes nothing when any file changed since it was read", async () => {
    const error = await failure(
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

  it("refuses to create a file that appeared since it was read", async () => {
    const error = await failure(
      writeFiles(root, [{ file: file("segments/a.yml"), text: "new\n" }], []),
    );
    expect(error.code).toBe("conflict");
  });

  it("restores every file already written when a later one fails", async () => {
    // a file where a directory must go makes the second write fail
    fs.writeFileSync(file("segments/blocked"), "");
    const error = await failure(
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

  it("lets one writer at a time hold a project, keeping the lock outside it", async () => {
    await withLock(root, async () => {
      expect(JSON.parse(fs.readFileSync(lockPath(root), "utf8")).pid).toBe(process.pid);
      expect(path.relative(root, lockPath(root)).startsWith("..")).toBe(true);
      expect((await failure(withLock(root, async () => undefined))).code).toBe("busy");
    });
    expect(fs.existsSync(lockPath(root))).toBe(false);
  });

  it("takes over a lock whose writer is gone, or that is too old to be live", async () => {
    fs.writeFileSync(lockPath(root), JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() }));
    await expect(withLock(root, async () => "after a dead writer")).resolves.toBe(
      "after a dead writer",
    );
    fs.writeFileSync(
      lockPath(root),
      JSON.stringify({ pid: process.pid, at: Date.now() - 60 * 60 * 1000 }),
    );
    await expect(withLock(root, async () => "after an old one")).resolves.toBe("after an old one");
    fs.writeFileSync(lockPath(root), "{ half written");
    expect((await failure(withLock(root, async () => undefined))).code).toBe("busy");
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath(root), past, past);
    await expect(withLock(root, async () => "after a torn one")).resolves.toBe("after a torn one");
  });
});
