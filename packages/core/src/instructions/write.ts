import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { InstructionError } from "./errors";
import { hashText } from "./files";

/**
 * Writing a request's files. One request writes at a time per project, every file is checked to
 * be as the request read it before any is written, each is replaced whole through a temporary
 * sibling, and a failure restores whatever was already written.
 */

export interface FileWrite {
  file: string;
  /** The new text, or null to delete the file */
  text: string | null;
  /** The hash the file had when the request read it, or undefined when it did not exist */
  hash?: string;
}

/** Writers older than this have certainly finished or died, whatever their process says */
const STALE_LOCK_MS = 5 * 60 * 1000;

/** Where a project's write lock lives, outside the project */
export function lockPath(rootDirectoryPath: string) {
  let root = path.resolve(rootDirectoryPath);
  try {
    root = fs.realpathSync(root);
  } catch {
    // a missing root fails later, with a clearer error
  }
  const id = createHash("sha256").update(root).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), `featurevisor-${id}.lock`);
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether a lock was left by a writer that has finished or died */
function stale(lock: string): boolean {
  try {
    const { pid, at } = JSON.parse(fs.readFileSync(lock, "utf8"));
    return !alive(pid) || Date.now() - (at ?? 0) > STALE_LOCK_MS;
  } catch {
    // unreadable, it is a writer still taking it, or one that died doing so
    try {
      return Date.now() - fs.statSync(lock).mtimeMs >= 1000;
    } catch {
      return true;
    }
  }
}

/** Holds the project's write lock while `work` runs. Kept outside the project, so Git never sees it. */
export async function withLock<T>(rootDirectoryPath: string, work: () => Promise<T>): Promise<T> {
  const lock = lockPath(rootDirectoryPath);
  const busy = () =>
    new InstructionError(
      "busy",
      "Another request is writing to this project. Try again once it finishes.",
    );
  const take = () =>
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
  try {
    take();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !stale(lock)) throw busy();
    fs.rmSync(lock, { force: true });
    try {
      take();
    } catch {
      throw busy();
    }
  }
  try {
    return await work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function current(file: string): string | undefined {
  try {
    return hashText(fs.readFileSync(file));
  } catch (error) {
    // a file inside one that is missing, or inside a file, does not exist either
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** Replaces a file whole, so no reader ever sees half of it */
function replaceFile(file: string, content: string | Buffer, mode?: number) {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(temporary, content, mode === undefined ? undefined : { mode });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes every file, or none: each must still be as the request read it, and a failure part way
 * restores the files already written. Directories a deletion empties are removed, up to the
 * project's own definition directories, which `keep` names.
 */
export async function writeFiles(
  rootDirectoryPath: string,
  writes: FileWrite[],
  keep: string[],
): Promise<void> {
  await withLock(rootDirectoryPath, async () => {
    for (const write of writes) {
      if (current(write.file) !== write.hash) {
        const name = path.relative(rootDirectoryPath, write.file).split(path.sep).join("/");
        throw new InstructionError(
          "conflict",
          `${name} changed while the request ran. Nothing was written. Read it again and retry.`,
          { file: name },
        );
      }
    }

    const done: { file: string; previous?: Buffer; mode?: number }[] = [];
    const created: string[] = [];
    // writes first, so a deletion is the last thing that happens
    const ordered = [
      ...writes.filter((write) => write.text !== null),
      ...writes.filter((write) => write.text === null),
    ];
    try {
      for (const write of ordered) {
        const exists = fs.existsSync(write.file);
        const previous = exists ? fs.readFileSync(write.file) : undefined;
        const mode = exists ? fs.statSync(write.file).mode & 0o777 : undefined;
        if (write.text === null) {
          fs.rmSync(write.file);
        } else {
          let directory = path.dirname(write.file);
          const missing: string[] = [];
          while (!fs.existsSync(directory)) {
            missing.unshift(directory);
            directory = path.dirname(directory);
          }
          for (const directory of missing) {
            fs.mkdirSync(directory);
            created.push(directory);
          }
          replaceFile(write.file, write.text, mode);
        }
        done.push({ file: write.file, previous, mode });
      }
    } catch (error) {
      for (const { file, previous, mode } of done.reverse()) {
        try {
          if (previous === undefined) fs.rmSync(file, { force: true });
          else replaceFile(file, previous, mode);
        } catch {
          // restoring is best effort once writing has failed
        }
      }
      for (const directory of created.reverse()) {
        try {
          fs.rmdirSync(directory);
        } catch {
          // not empty, or already gone
        }
      }
      throw new InstructionError(
        "write_failed",
        `Writing failed, and every file already written was restored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // a deletion that empties a namespace directory removes it too
    const kept = new Set([
      path.resolve(rootDirectoryPath),
      ...keep.map((directory) => path.resolve(directory)),
    ]);
    for (const write of ordered) {
      if (write.text !== null) continue;
      let directory = path.dirname(path.resolve(write.file));
      while (!kept.has(directory) && directory.startsWith(path.resolve(rootDirectoryPath))) {
        try {
          if (fs.readdirSync(directory).length) break;
          fs.rmdirSync(directory);
        } catch {
          break;
        }
        directory = path.dirname(directory);
      }
    }
  });
}
