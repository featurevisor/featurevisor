import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { InstructionError, messageOf } from "./errors";
import { hashText } from "./hash";

/**
 * Writing a request's files. One request that writes runs at a time per project, from its first
 * read to its last write, so two that are each valid alone can never break the project together.
 * Other programs take no lock, so every file is checked to be as the request read it before any is
 * written. Each is replaced whole through a temporary sibling, and a failure restores whatever was
 * already written.
 */

export interface FileWrite {
  file: string;
  /** The new text, or null to delete the file */
  text: string | null;
  /** The hash the file had when the request read it, or undefined when it did not exist */
  hash?: string;
  /** The name the file had, removed first, when only its case changes */
  from?: string;
}

/** Writers older than this have certainly finished or died, whatever their process says */
const STALE_LOCK_MS = 5 * 60 * 1000;
/** How long a request waits for the one before it, and how often it looks */
const LOCK_WAIT_MS = 10 * 1000;
const LOCK_POLL_MS = 20;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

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
    return codeOf(error) === "EPERM";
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
      return false; // given back meanwhile, and perhaps already another's
    }
  }
}

/** Creates the lock, or says that another request has it */
function take(lock: string, owner: string): boolean {
  try {
    fs.writeFileSync(lock, owner, { flag: "wx" });
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw new InstructionError(
      "write_failed",
      `Nothing was written, since the project's write lock could not be taken: ${messageOf(error)}`,
    );
  }
}

/**
 * Holds the project's write lock while `work` runs, once whoever has it is done. It is kept outside
 * the project, so Git never sees it.
 */
export async function withLock<T>(
  rootDirectoryPath: string,
  work: () => Promise<T>,
  wait = LOCK_WAIT_MS,
): Promise<T> {
  const lock = lockPath(rootDirectoryPath);
  const owner = JSON.stringify({ pid: process.pid, at: Date.now(), id: randomUUID() });
  const until = Date.now() + wait;
  while (!take(lock, owner)) {
    if (stale(lock)) {
      fs.rmSync(lock, { force: true });
    } else if (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    } else {
      throw new InstructionError(
        "busy",
        "Another request is still writing to this project. Try again once it finishes.",
      );
    }
  }
  try {
    return await work();
  } finally {
    // one that ran so long it was taken for dead no longer has the lock to give back
    if (read(lock)?.toString() === owner) fs.rmSync(lock, { force: true });
  }
}

/** A file's bytes, or undefined when it does not exist */
function read(file: string): Buffer | undefined {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    // a file inside one that is missing, or inside a file, does not exist either
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return undefined;
    throw error;
  }
}

const hashOf = (file: string) => {
  const bytes = read(file);
  return bytes && hashText(bytes);
};

/** Removes a file, then its directory and those above it while they are empty, up to one in `keep` */
function removeFile(file: string, keep: ReadonlySet<string>) {
  fs.rmSync(file, { force: true });
  let directory = path.dirname(file);
  while (!keep.has(directory) && path.dirname(directory) !== directory) {
    try {
      fs.rmdirSync(directory);
    } catch (error) {
      if (codeOf(error) !== "ENOENT") return; // not empty
    }
    directory = path.dirname(directory);
  }
}

/**
 * Puts a file or link in place whole, so no reader ever sees half of it, making the directories it
 * needs. When it fails, everything is as it was.
 */
function placeFile(file: string, keep: ReadonlySet<string>, create: (temporary: string) => void) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const name = `.${path.basename(file)}.${randomUUID().slice(0, 8)}.tmp`;
  const temporary = path.join(path.dirname(file), name);
  try {
    create(temporary);
    fs.renameSync(temporary, file);
  } catch (error) {
    removeFile(temporary, keep);
    throw error;
  }
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Lets a write end before Ctrl+C or another signal stops the process, so it never leaves some of a
 * request's files behind. `write` cannot be interrupted, so the signal is heard once it is done.
 */
export async function uninterrupted(write: () => void): Promise<void> {
  // one the program listens to itself does not stop it here
  const signals = STOP_SIGNALS.filter((signal) => !process.listenerCount(signal));
  let asked: NodeJS.Signals | undefined;
  const wait = (signal: NodeJS.Signals) => (asked = signal);
  signals.forEach((signal) => process.on(signal, wait));
  try {
    write();
  } finally {
    await new Promise((resolve) => setImmediate(resolve));
    signals.forEach((signal) => process.off(signal, wait));
    if (asked) process.kill(process.pid, asked);
  }
}

/**
 * Writes every file, or none: each must still be as the request read it, and a failure part way
 * restores the files already written. Directories a deletion empties are removed, up to the
 * project's own definition directories, which `keep` names.
 */
export function writeFiles(rootDirectoryPath: string, writes: FileWrite[], keep: string[]): void {
  const kept = new Set([rootDirectoryPath, ...keep].map((directory) => path.resolve(directory)));
  const relative = (file: string) =>
    path.relative(rootDirectoryPath, file).split(path.sep).join("/");
  for (const { file, from = file, hash } of writes) {
    const moved = from !== file ? hashOf(file) : undefined;
    // where capitals count, the new name of a file must still be free
    const changed = hashOf(from) !== hash ? from : moved && moved !== hash ? file : undefined;
    if (!changed) continue;
    const name = relative(changed);
    throw new InstructionError(
      "conflict",
      `${name} changed while the request ran. Nothing was written. Read it again and retry.`,
      { file: name },
    );
  }

  const undo: { file: string; restore: () => void }[] = [];
  const place = (file: string, content: string | Buffer, mode?: number) =>
    placeFile(file, kept, (temporary) => {
      fs.writeFileSync(temporary, content);
      if (mode !== undefined) fs.chmodSync(temporary, mode);
    });
  /** Writes or deletes a file, noting how to put back what was there, and returns its mode */
  const put = (file: string, text: string | null, mode?: number) => {
    // a linked file is written where it is
    const at = text !== null && fs.existsSync(file) ? fs.realpathSync(file) : file;
    const previous = read(at);
    let restore = () => removeFile(at, kept);
    if (previous) {
      mode = fs.statSync(at).mode & 0o777;
      restore = () => place(at, previous, mode);
      if (text === null && fs.lstatSync(file).isSymbolicLink()) {
        const target = fs.readlinkSync(file);
        restore = () => placeFile(file, kept, (temporary) => fs.symlinkSync(target, temporary));
      }
    }
    if (text === null) removeFile(file, kept);
    else place(at, text, mode);
    undo.push({ file, restore });
    return mode;
  };
  try {
    for (const { file, from, text } of writes) {
      if (text === null) continue;
      const mode = from === undefined ? undefined : put(from, null);
      put(file, text, mode);
    }
    // deletions go last, so stopping part way leaves a definition twice rather than not at all
    for (const { file, text } of writes) if (text === null) put(file, null);
  } catch (error) {
    const left: string[] = [];
    for (const { file, restore } of undo.reverse()) {
      try {
        restore();
      } catch {
        left.push(relative(file));
      }
    }
    throw new InstructionError(
      "write_failed",
      `Writing failed, and ${left.length ? `could not be undone in ${left.join(", ")}` : "every file already written was restored"}: ${messageOf(error)}`,
      left.length ? { details: { left } } : {},
    );
  }
}
