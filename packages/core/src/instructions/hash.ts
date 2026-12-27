import { createHash } from "node:crypto";

/** The version of a file's bytes: the first 16 hexadecimal characters of their SHA-256 */
export function hashText(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
