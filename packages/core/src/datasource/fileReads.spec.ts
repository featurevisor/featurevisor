import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { readWhenChanged, type FileStamp } from "./fileReads";

describe("reading a file when it changed", () => {
  let directory: string;
  let file: string;
  let reads: number;
  let before: ({ text: string } & FileStamp) | undefined;
  const read = () => {
    before = readWhenChanged(file, before, (bytes) => {
      reads++;
      return { text: bytes.toString("utf8") };
    });
    return before.text;
  };
  /** Writes the file as if some seconds ago, long enough that a second change would show */
  const write = (text: string, secondsAgo = 60) => {
    fs.writeFileSync(file, text);
    const at = new Date(Date.now() - secondsAgo * 1000);
    fs.utimesSync(file, at, at);
  };

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-reads-"));
    file = path.join(directory, "checkout.yml");
    reads = 0;
    before = undefined;
  });
  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it("reads once while the file stays as it is, and again when its time or size differs", () => {
    write("one");
    expect([read(), read(), read()]).toEqual(["one", "one", "one"]);
    expect(reads).toBe(1);
    write("two", 50);
    expect(read()).toBe("two");
    fs.appendFileSync(file, "!");
    expect(read()).toBe("two!");
  });

  it("notices another file moved to its place with the same size and time", () => {
    write("one");
    read();
    const { mtime } = fs.statSync(file);
    const other = path.join(directory, "other.yml");
    fs.writeFileSync(other, "two");
    fs.utimesSync(other, mtime, mtime);
    fs.renameSync(other, file);
    expect(read()).toBe("two");
  });

  it("notices one copied over it in place, which keeps the older time of what it copies", () => {
    write("one");
    read();
    const { mtime } = fs.statSync(file);
    fs.writeFileSync(file, "two");
    fs.utimesSync(file, mtime, mtime);
    expect(read()).toBe("two");
  });

  it("reads a file written just before again, since a second change may share its time", () => {
    write("one", 0);
    const { mtime } = fs.statSync(file);
    read();
    fs.writeFileSync(file, "two");
    fs.utimesSync(file, mtime, mtime);
    expect(read()).toBe("two");
  });

  it("leaves a missing file to its caller", () => {
    expect(read).toThrow(expect.objectContaining({ code: "ENOENT" }));
  });
});
