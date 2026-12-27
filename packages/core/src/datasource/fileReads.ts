import * as fs from "node:fs";

/** Coarse filesystems record modification times in whole seconds, some in two. */
const RACY_FILE_MARGIN_MS = 2000;

/** What tells, without opening a file, whether it may have changed since it was read */
export interface FileStamp {
  size: number;
  mtimeMs: number;
  ino: number;
  readAt: number;
}

/**
 * What `read` makes of a file's bytes, or `before`, made from the file as it still is. A file
 * modified shortly before it was read may have changed again within the same timestamp, so it is
 * read again, as Git does for racily clean files.
 */
export function readWhenChanged<Read extends object>(
  filePath: string,
  before: (Read & FileStamp) | undefined,
  read: (bytes: Buffer) => Read,
): Read & FileStamp {
  const { size, mtimeMs, ino } = fs.statSync(filePath);
  if (
    before?.size === size &&
    before.mtimeMs === mtimeMs &&
    before.ino === ino &&
    mtimeMs < before.readAt - RACY_FILE_MARGIN_MS
  ) {
    return before;
  }
  const readAt = Date.now();
  return { ...read(fs.readFileSync(filePath)), size, mtimeMs, ino, readAt };
}
