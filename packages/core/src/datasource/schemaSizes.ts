import { gzipSync } from "zlib";

/** A size in bytes, as written and as a server sends it. */
export interface FileSize {
  size: number;
  gzipSize: number;
}

/** What the schemas of a datafile cost the applications that load it. */
export interface SchemasSize extends FileSize {
  count: number;
  /** Each schema on its own, the largest once compressed first. */
  byKey: ({ key: string } & FileSize)[];
}

function sizeOf(content: string): FileSize {
  return { size: Buffer.byteLength(content), gzipSize: gzipSync(content).length };
}

/**
 * What a datafile would save without its schemas, given its content and sizes,
 * or undefined when it delivers none. Compressed, that is less than the sum of
 * its schemas, which share words with each other and with the rest of the file.
 */
export function measureSchemas(content: string, file?: FileSize): SchemasSize | undefined {
  let datafile: { schemas?: Record<string, unknown> };
  try {
    datafile = JSON.parse(content);
  } catch {
    // Not a datafile. Listing files is not the place to say so.
    return undefined;
  }
  const { schemas, ...rest } = datafile || {};
  if (!schemas || typeof schemas !== "object" || Object.keys(schemas).length === 0)
    return undefined;

  // Written as the file itself is, so that the difference is only what schemas add.
  const write = (value: unknown) =>
    content.includes("\n") ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  const whole = file || sizeOf(content);
  const without = sizeOf(write(rest));
  return {
    count: Object.keys(schemas).length,
    size: whole.size - without.size,
    gzipSize: whole.gzipSize - without.gzipSize,
    byKey: Object.entries(schemas)
      .map(([key, schema]) => ({ key, ...sizeOf(write(schema)) }))
      .sort((a, b) => b.gzipSize - a.gzipSize || a.key.localeCompare(b.key)),
  };
}
