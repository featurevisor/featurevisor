import * as fs from "node:fs";
import * as path from "node:path";

import type { EntityType } from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";
import { isEntityKey } from "@featurevisor/expressions";

import type { ProjectConfig } from "../config";
import { AttributeNamespaceError } from "../datasource/attributeNamespaces";
import { Datasource } from "../datasource/datasource";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { isScenarioSpec } from "../datasource/testSpecs";
import type { Dependencies } from "../dependencies";
import { suggestKey } from "../linter/diagnostics";
import { unifiedDiff } from "../rewrite/diff";
import { BUILT_IN_PARSERS } from "../rewrite/lines";
import {
  InstructionError,
  describe,
  kindName,
  messageOf,
  notFound,
  plural,
  reference,
} from "./errors";
import { hashText, isFormatted, renderFile } from "./files";
import { ENTITY_TYPES } from "./request";
import { stagedDatasource } from "./stagedDatasource";
import { clone } from "./values";
import type { FileWrite } from "./write";

/**
 * A request's view of the project: definitions as authored on disk, and the changes its
 * instructions have made, each held as the exact file text it would write, parsed back. Nothing
 * here writes. Previews read the staged project through `datasource`, as if it were on disk.
 */

export interface StageDependencies {
  rootDirectoryPath: string;
  projectConfig: ProjectConfig;
  datasource: Datasource;
}

/** A definition's file and value. A file is parsed only when its value is needed. */
interface State {
  /** Absolute path, for definitions kept in files */
  file?: string;
  text?: string;
  /** Whether the file is as `fmt` writes it, once a change to it has asked */
  formatted?: boolean;
  hash?: string;
  value?: unknown;
  /** Why it could not be read */
  error?: string;
  /** False when a change could not be merged into the file's lines, so it was written whole */
  merged?: boolean;
}

/** A definition as it is on disk */
interface Source extends State {
  exists: boolean;
}

/** A definition as the request leaves it */
interface Entry extends State {
  deleted: boolean;
  /** The last instruction that changed it */
  instruction: number;
}

export interface StagedChange {
  type: EntityType;
  key: string;
  change: "create" | "update" | "delete" | "rename";
  /** The key it had before a rename */
  from?: string;
  /** The file it is written to, and the one it was in, for definitions kept in files */
  path?: string;
  previousPath?: string;
  hash?: string;
  previousHash?: string;
  /** The file's new text */
  text?: string;
  diff: string;
  merged: boolean;
  instruction: number;
}

/** A definition as a request reads it */
export interface Definition {
  type: EntityType;
  key: string;
  value: unknown;
}

const id = (type: EntityType, key: string) => `${type}\0${key}`;

/**
 * Parsed files, by path, kept as long as the datasource they came through. A caller that keeps
 * one between requests, as a server does, has a file parsed again only once it changes. A custom
 * parser may read more than the file it is given, so its results are never kept.
 */
const parsedFiles = new WeakMap<Datasource, Map<string, { hash: string; value: unknown }>>();

/** Whether two keys, in parts, name one file or directory that they spell with other capitals */
function sharePlace(a: string[], b: string[]): boolean {
  const at = a.findIndex((part, i) => part !== b[i]);
  if (at < 0 || a[at].toLowerCase() !== b[at]?.toLowerCase()) return false;
  // a file and a directory have different names, whatever their capitals
  return (at === a.length - 1) === (at === b.length - 1);
}

export class Stage {
  readonly fileBacked: boolean;
  readonly parser: CustomParser;
  private sources = new Map<string, Source>();
  private lists = new Map<EntityType, Promise<Set<string>>>();
  private entries = new Map<string, Entry & { type: EntityType; key: string }>();
  /** Where each renamed definition started, by its new identity */
  private renames = new Map<string, { type: EntityType; from: string }>();
  private staged?: Datasource;
  /** What was worked out from the project as it is staged now */
  private derived = new Map<string, Promise<unknown>>();
  private parsed?: Map<string, { hash: string; value: unknown }>;

  /** `owner` is the datasource the caller keeps, which one made for a Set is not */
  constructor(
    readonly deps: StageDependencies,
    owner: Datasource = deps.datasource,
  ) {
    this.parser = deps.projectConfig.parser as CustomParser;
    // A custom adapter built on files keeps them where the filesystem adapter would
    this.fileBacked = deps.datasource.getAdapter() instanceof FilesystemAdapter;
    if (BUILT_IN_PARSERS.has(this.parser)) {
      if (!parsedFiles.has(owner)) parsedFiles.set(owner, new Map());
      this.parsed = parsedFiles.get(owner);
    }
  }

  get config() {
    return this.deps.projectConfig;
  }

  /**
   * A key that follows the project's rules, so it can never name a file outside its directory, or
   * one that would be listed under another key, as `geo/be` would be as `geo.be`
   */
  private checkKey(type: EntityType, key: string) {
    const namespace = this.config.namespaceCharacter;
    const parts = key.split(namespace);
    const valid =
      key.length > 0 &&
      // as a file's name, with room for an extension, and as a property of a datafile
      key.length <= 200 &&
      key !== "__proto__" &&
      isEntityKey(key, { namespaceCharacter: namespace }) &&
      parts.every((part) => !["", ".", ".."].includes(part)) &&
      !(this.fileBacked && parts.some((part) => part.includes("/"))) &&
      (type !== "attribute" || /^[a-zA-Z0-9_-]+$/.test(key));
    if (!valid) {
      const characters = ["_", "-", ...(namespace === "." ? [] : ["."])];
      throw new InstructionError(
        "invalid_key",
        type === "attribute"
          ? `"${key}" is not a valid attribute key. Attribute keys use letters, digits, "_" and "-", up to 200 characters.`
          : `"${key}" is not a valid ${type} key. Keys use up to 200 letters, digits, ${characters.map((each) => `"${each}"`).join(", ")} and the namespace character "${namespace}", which separates parts that are never empty.`,
        reference(type, key),
      );
    }
  }

  /**
   * Refuses a new key whose file or directories another key spells with other capitals, since on
   * macOS and Windows both are one. A rename may change only case, so `leaving` does not count.
   */
  private async checkSpelling(type: EntityType, key: string, leaving?: string) {
    if (!this.fileBacked) return;
    const parts = (each: string) => each.split(this.config.namespaceCharacter);
    const other = (await this.keys(type)).find(
      (each) => each !== leaving && sharePlace(parts(each), parts(key)),
    );
    if (other !== undefined) {
      throw new InstructionError(
        "already_exists",
        `${describe(type, other, true)} already exists, and "${key}" would share its file or directory on macOS and Windows, which ignore capitals. Spell it the same way, or choose another key.`,
        reference(type, key),
      );
    }
  }

  /** Keys on disk */
  private baseKeys(type: EntityType): Promise<Set<string>> {
    let list = this.lists.get(type);
    if (!list) {
      list = this.deps.datasource
        .getAdapter()
        .listEntities(type)
        .catch((error) => {
          // nested attribute files are lint's to report, and the rest still read
          if (error instanceof AttributeNamespaceError) return error.validKeys;
          throw new InstructionError(
            "read_failed",
            `Could not list ${plural(type)}: ${messageOf(error)}`,
          );
        })
        .then((keys) => new Set(keys));
      this.lists.set(type, list);
    }
    return list;
  }

  /** Keys as the request leaves them, sorted */
  async keys(type: EntityType): Promise<string[]> {
    const keys = new Set(await this.baseKeys(type));
    for (const entry of this.entries.values()) {
      if (entry.type !== type) continue;
      if (entry.deleted) keys.delete(entry.key);
      else keys.add(entry.key);
    }
    return [...keys].sort();
  }

  /** A definition as it is on disk */
  async source(type: EntityType, key: string): Promise<Source> {
    const cached = this.sources.get(id(type, key));
    if (cached) return cached;

    const { datasource } = this.deps;
    // tests and scenarios share files, told apart by their contents, so a listed key decides
    const listed = (await this.baseKeys(type)).has(key);
    if (!listed) this.checkKey(type, key);
    const source: Source = { exists: false };
    if (this.fileBacked) {
      source.file = datasource.getEntitySourcePath(type, key);
      if (listed && source.file && fs.existsSync(source.file)) {
        const bytes = fs.readFileSync(source.file);
        source.exists = true;
        source.text = bytes.toString("utf8");
        source.hash = hashText(bytes);
      }
    } else if (listed) {
      source.exists = true;
      try {
        source.value = await datasource.readAuthoredEntity(type, key);
        source.hash = hashText(JSON.stringify(source.value));
      } catch (error) {
        source.error = messageOf(error);
      }
    }
    this.sources.set(id(type, key), source);
    return source;
  }

  /** A definition as the request has it so far, or undefined when there is none */
  private async current(type: EntityType, key: string): Promise<State | undefined> {
    const entry = this.entries.get(id(type, key));
    if (entry) return entry.deleted ? undefined : entry;
    const source = await this.source(type, key);
    return source.exists ? source : undefined;
  }

  async exists(type: EntityType, key: string): Promise<boolean> {
    return (await this.current(type, key)) !== undefined;
  }

  /** What a missing key may stand for: one spelt almost the same, or in a namespace, or of another kind */
  private async suggestion(type: EntityType, key: string): Promise<string> {
    const keys = await this.keys(type);
    const close = suggestKey(key, keys);
    if (close) return close;
    const longer = keys.filter((each) => each.endsWith(`${this.config.namespaceCharacter}${key}`));
    if (longer.length) {
      return ` Did you mean ${longer
        .slice(0, 3)
        .map((each) => `"${each}"`)
        .join(" or ")}?`;
    }
    for (const kind of ENTITY_TYPES) {
      if ((await this.keys(kind)).includes(key)) {
        return ` There is ${kind === "attribute" ? "an" : "a"} ${kindName(kind)} with this key.`;
      }
    }
    return "";
  }

  /** Requires a definition, and with `ifMatch`, that it is still as the client read it */
  async expect(type: EntityType, key: string, ifMatch?: string) {
    if (!(await this.exists(type, key))) {
      throw notFound(type, key, await this.suggestion(type, key));
    }
    if (ifMatch === undefined) return;
    // guards compare with the definition as it was read, before this request
    const actual = (await this.source(type, key)).hash;
    if (actual !== ifMatch) {
      throw new InstructionError(
        "conflict",
        `${describe(type, key, true)} changed since it was read. Read it again, then retry with its new hash.`,
        { ...reference(type, key), details: { expected: ifMatch, actual } },
      );
    }
  }

  /** Requires a valid key no definition has. `leaving` is the key a rename gives up for it. */
  async expectFree(type: EntityType, key: string, leaving?: string) {
    this.checkKey(type, key);
    if (await this.exists(type, key)) {
      throw new InstructionError(
        "already_exists",
        `${describe(type, key, true)} already exists.`,
        reference(type, key),
      );
    }
    await this.checkSpelling(type, key, leaving);
  }

  /** The definition's value, as the request has it so far */
  async read(type: EntityType, key: string): Promise<unknown> {
    const current = await this.current(type, key);
    if (!current) throw notFound(type, key);
    const { file, text, hash } = current;
    if (text !== undefined && current.value === undefined && current.error === undefined) {
      try {
        current.value = this.parse(file!, text, hash!);
      } catch (error) {
        current.error = messageOf(error);
      }
    }
    if (current.error !== undefined) {
      throw new InstructionError(
        "read_failed",
        `${describe(type, key, true)} could not be read: ${current.error}`,
        { ...reference(type, key), file: this.relative(file), details: { hash } },
      );
    }
    return clone(current.value);
  }

  /** A file's value, parsed once for as long as the file stays the same */
  private parse(file: string, text: string, hash: string): unknown {
    const known = this.parsed?.get(file);
    if (known?.hash === hash) return known.value;
    const value = this.parser.parse(text, file);
    if (value === undefined || value === null) throw new Error("The file holds no value.");
    this.parsed?.set(file, { hash, value });
    return value;
  }

  /**
   * Every definition of the given kinds that can be read, one at a time, as the request has them so
   * far. An unreadable one is lint's to report. With `naming`, a definition whose file cannot hold
   * that key is left out without being parsed: a built in format writes a key as it is, unless a
   * backslash escapes part of it.
   */
  async *definitions(
    types: readonly EntityType[] = ENTITY_TYPES,
    naming?: string,
  ): AsyncGenerator<Definition> {
    for (const type of types) {
      for (const key of await this.keys(type)) {
        if (naming !== undefined && this.parsed) {
          const text = (await this.current(type, key))?.text;
          if (text !== undefined && !text.includes(naming) && !text.includes("\\")) continue;
        }
        let value: unknown;
        try {
          value = await this.read(type, key);
        } catch {
          continue;
        }
        yield { type, key, value };
      }
    }
  }

  /** The result of `work` on the project as it is staged now, worked out once until it changes */
  derive<T>(name: string, work: () => Promise<T>): Promise<T> {
    if (!this.derived.has(name)) this.derived.set(name, work());
    return this.derived.get(name) as Promise<T>;
  }

  /** The definition's hash, as the request has it so far */
  async hash(type: EntityType, key: string): Promise<string | undefined> {
    return (await this.current(type, key))?.hash;
  }

  /** The definition's file, relative to the project */
  async file(type: EntityType, key: string): Promise<string | undefined> {
    return this.relative((await this.current(type, key))?.file);
  }

  /** A definition file's text as the request leaves it, for lint to point into */
  text(file: string): string {
    for (const entry of this.entries.values()) {
      if (entry.file === file && entry.text !== undefined) return entry.text;
    }
    return fs.readFileSync(file, "utf8");
  }

  relative(file: string | undefined): string | undefined {
    if (!file) return undefined;
    return path.relative(this.deps.rootDirectoryPath, file).split(path.sep).join("/");
  }

  /** The instruction that last changed a definition, if any did */
  touchedBy(type: EntityType, key: string): number | undefined {
    return this.entries.get(id(type, key))?.instruction;
  }

  /**
   * Stages a definition's new value. `template` is the file a new definition's text starts from,
   * as a renamed or copied one starts from its source, so its comments come along.
   */
  async write(
    type: EntityType,
    key: string,
    value: unknown,
    instruction: number,
    { template }: { template?: { type: EntityType; key: string } } = {},
  ) {
    // a caller in Node may use one object twice, or leave a field undefined
    value = clone(value);
    if (
      (type === "test" || type === "scenario") &&
      isScenarioSpec(value) !== (type === "scenario")
    ) {
      throw new InstructionError(
        "invalid_value",
        type === "scenario"
          ? `A scenario has root "checks" and no "feature", "segment", "variable" or "schema". Write a spec about one definition as a test.`
          : `This value has root "checks", so it is a scenario. Write it as { "scenario": "${key}" }.`,
        reference(type, key),
      );
    }
    const other = type === "test" ? "scenario" : type === "scenario" ? "test" : undefined;
    if (other && (await this.exists(other, key))) {
      throw new InstructionError(
        "already_exists",
        `${describe(other, key, true)} already uses this key, and tests and scenarios share their keys.`,
        reference(type, key),
      );
    }

    const written = this.fileBacked
      ? await this.render(type, key, value, template)
      : { value, hash: hashText(JSON.stringify(value)) };
    this.stage(type, key, { ...written, deleted: false, instruction });
  }

  /**
   * The file a definition's value makes: an edit of its text as the request has it so far, or of
   * its template's, or for a definition that is new, a file of its own
   */
  private async render(
    type: EntityType,
    key: string,
    value: unknown,
    template = { type, key },
  ): Promise<State> {
    const { config } = this;
    const file = (await this.source(type, key)).file!;
    const from = await this.current(template.type, template.key);
    let original: { text: string; formatted: boolean } | undefined;
    if (from?.text !== undefined) {
      from.formatted ??= isFormatted(type, from.text, file, config);
      original = { text: from.text, formatted: from.formatted };
    }
    try {
      const rendered = renderFile(type, value, file, config, original);
      return {
        ...rendered,
        value: this.parser.parse(rendered.text, file),
        hash: hashText(rendered.text),
        file,
        merged: rendered.merged && from?.merged !== false,
      };
    } catch (error) {
      throw new InstructionError(
        "invalid_value",
        `${describe(type, key, true)} cannot be written: ${messageOf(error)}`,
        reference(type, key),
      );
    }
  }

  async delete(type: EntityType, key: string, instruction: number) {
    await this.source(type, key);
    // one renamed and then deleted is gone, and what takes its key later is something else
    this.renames.delete(id(type, key));
    this.stage(type, key, { deleted: true, instruction });
  }

  private stage(type: EntityType, key: string, entry: Entry) {
    this.entries.set(id(type, key), { ...entry, type, key });
    this.derived.clear();
  }

  /** Deletes one key of a definition staged at another, so the two changes read as one rename */
  async renamed(type: EntityType, from: string, to: string, instruction: number) {
    const origin = this.renames.get(id(type, from))?.from ?? from;
    await this.delete(type, from, instruction);
    this.renames.set(id(type, to), { type, from: origin });
  }

  /** Every definition the request changes, against what is on disk */
  async changes(): Promise<StagedChange[]> {
    const changes = new Map<string, StagedChange>();
    for (const [at, entry] of this.entries) {
      const { type, key, instruction, merged = true } = entry;
      const source = await this.source(type, key);
      if (entry.deleted) {
        if (!source.exists) continue;
        changes.set(at, {
          type,
          key,
          change: "delete",
          previousPath: source.file,
          previousHash: source.hash,
          diff: this.diff(type, key, source, undefined),
          merged,
          instruction,
        });
      } else if (!source.exists || source.hash !== entry.hash) {
        changes.set(at, {
          type,
          key,
          change: source.exists ? "update" : "create",
          path: entry.file,
          ...(source.exists ? { previousPath: source.file, previousHash: source.hash } : {}),
          hash: entry.hash,
          text: entry.text,
          diff: this.diff(type, key, source.exists ? source : undefined, entry),
          merged,
          instruction,
        });
      }
    }

    // A definition deleted from one key and created at another is one rename
    for (const [at, { type, from }] of this.renames) {
      const created = changes.get(at);
      const deleted = changes.get(id(type, from));
      if (created?.change !== "create" || deleted?.change !== "delete") continue;
      Object.assign(created, {
        change: "rename",
        from,
        previousPath: deleted.previousPath,
        previousHash: deleted.previousHash,
        diff: this.diff(
          type,
          created.key,
          await this.source(type, from),
          this.entries.get(at),
          from,
        ),
      });
      changes.delete(id(type, from));
    }
    return [...changes.values()];
  }

  /** The files changes write. A spec turned from a test into a scenario keeps its one file. */
  writes(changes: StagedChange[]): FileWrite[] {
    const writes = new Map<string, FileWrite>();
    const add = (write: FileWrite) => {
      const earlier = writes.get(write.file);
      writes.set(write.file, {
        ...write,
        text: earlier?.text ?? write.text,
        hash: earlier?.hash ?? write.hash,
      });
    };
    for (const { change, path, previousPath, previousHash, text } of changes) {
      if (previousPath && previousPath !== path) {
        add({ file: previousPath, text: null, hash: previousHash });
      }
      if (path)
        add({ file: path, text: text!, hash: change === "update" ? previousHash : undefined });
    }
    // to macOS and Windows a name in other capitals is the same file, so a new one that takes the
    // place of one deleted is moved there, never written and then deleted
    const created = new Map<string, FileWrite>();
    for (const write of writes.values()) {
      if (write.text !== null && !write.hash) created.set(write.file.toLowerCase(), write);
    }
    for (const { file, text, hash } of [...writes.values()]) {
      const taking = text === null ? created.get(file.toLowerCase()) : undefined;
      if (!taking) continue;
      Object.assign(taking, { from: file, hash });
      writes.delete(file);
    }
    return [...writes.values()];
  }

  /**
   * A unified diff as Git prints it, so `git apply` makes a response's changes from their diffs
   * joined together, and with -R takes them back. A definition without a file is named by its key.
   */
  private diff(
    type: EntityType,
    key: string,
    before: { file?: string; text?: string; value?: unknown } | undefined,
    after: { file?: string; text?: string; value?: unknown } | undefined,
    previousKey = key,
  ) {
    const name = (side: { file?: string } | undefined, sideKey: string) =>
      side && (this.relative(side.file) ?? `${type}/${sideKey}`);
    const text = (side: { text?: string; value?: unknown } | undefined) =>
      side === undefined ? "" : (side.text ?? `${JSON.stringify(side.value, null, 2)}\n`);
    const [from, to] = [name(before, previousKey), name(after, key)];
    const header = [`diff --git a/${from ?? to} b/${to ?? from}`];
    if (!from) header.push("new file mode 100644");
    else if (!to) header.push("deleted file mode 100644");
    else if (from !== to) header.push(`rename from ${from}`, `rename to ${to}`);
    const [was, is] = [text(before), text(after)];
    const lines =
      was === is
        ? ""
        : unifiedDiff(from ? `a/${from}` : "/dev/null", to ? `b/${to}` : "/dev/null", was, is);
    return `${header.join("\n")}\n${lines}`;
  }

  /** What Core's commands take, to run on the project as the request leaves it */
  get dependencies(): Dependencies {
    const { rootDirectoryPath, projectConfig } = this.deps;
    return { rootDirectoryPath, projectConfig, datasource: this.datasource, options: {} };
  }

  /** The project as the request leaves it, for lint, tests and evaluation. It never writes. */
  get datasource(): Datasource {
    return (this.staged ??= stagedDatasource(this));
  }
}
