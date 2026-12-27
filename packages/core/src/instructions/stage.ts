import * as fs from "node:fs";
import * as path from "node:path";

import type { EntityType } from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";
import { isEntityKey } from "@featurevisor/expressions";

import type { ProjectConfig } from "../config";
import { Adapter, type DatafileOptions } from "../datasource/adapter";
import { AttributeNamespaceError } from "../datasource/attributeNamespaces";
import { Datasource } from "../datasource/datasource";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { isScenarioSpec } from "../datasource/testSpecs";
import { unifiedDiff } from "../rewrite/diff";
import { InstructionError, describe, notFound, plural } from "./errors";
import { hashText, renderFile } from "./files";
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

/** A definition as it is on disk. Its file is parsed only when its value is needed. */
interface Source {
  exists: boolean;
  /** Absolute path, for definitions kept in files */
  file?: string;
  text?: string;
  hash?: string;
  value?: unknown;
  /** Why it could not be read */
  error?: string;
}

/** A definition as the request leaves it */
interface Entry {
  deleted: boolean;
  value?: unknown;
  text?: string;
  hash?: string;
  file?: string;
  /** False when the file had to be rewritten as a whole */
  merged: boolean;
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

const id = (type: EntityType, key: string) => `${type}\0${key}`;

const LIST: Record<EntityType, (datasource: Datasource) => Promise<string[]>> = {
  attribute: (datasource) => datasource.listAttributes(),
  segment: (datasource) => datasource.listSegments(),
  feature: (datasource) => datasource.listFeatures(),
  variable: (datasource) => datasource.listVariables(),
  schema: (datasource) => datasource.listSchemas(),
  target: (datasource) => datasource.listTargets(),
  test: (datasource) => datasource.listTests(),
  scenario: (datasource) => datasource.listScenarios(),
  query: (datasource) => datasource.listQueries(),
};

export class Stage {
  readonly fileBacked: boolean;
  readonly parser: CustomParser;
  private sources = new Map<string, Source>();
  private lists = new Map<EntityType, Promise<Set<string>>>();
  private entries = new Map<string, Entry & { type: EntityType; key: string }>();
  /** Where each renamed definition started, by its new identity */
  private renames = new Map<string, { type: EntityType; from: string }>();
  private staged?: Datasource;

  constructor(readonly deps: StageDependencies) {
    this.parser = deps.projectConfig.parser as CustomParser;
    // A custom adapter built on files keeps them where the filesystem adapter would
    this.fileBacked = deps.datasource.getAdapter() instanceof FilesystemAdapter;
  }

  get config() {
    return this.deps.projectConfig;
  }

  /** A key that follows the project's rules, so it can never name a file outside its directory */
  checkKey(type: EntityType, key: string) {
    const namespace = this.config.namespaceCharacter;
    const parts = key.split(namespace).flatMap((part) => part.split("/"));
    const valid =
      key.length > 0 &&
      key.length <= 512 &&
      isEntityKey(key, { namespaceCharacter: namespace }) &&
      parts.every((part) => part !== "" && part !== "." && part !== "..") &&
      (type !== "attribute" || /^[a-zA-Z0-9_-]+$/.test(key));
    if (!valid) {
      throw new InstructionError(
        "invalid_key",
        type === "attribute"
          ? `"${key}" is not a valid attribute key. Attribute keys use letters, digits, "_" and "-".`
          : `"${key}" is not a valid ${type} key. Keys use letters, digits, "_", "-", "." and "/", and the namespace character "${namespace}", with no empty, "." or ".." parts.`,
        { [type]: key },
      );
    }
  }

  /** Keys on disk */
  private baseKeys(type: EntityType): Promise<Set<string>> {
    let list = this.lists.get(type);
    if (!list) {
      list = LIST[type](this.deps.datasource).then(
        (keys) => new Set(keys),
        (error) => {
          // nested attribute files are lint's to report, and the rest still read
          if (error instanceof AttributeNamespaceError) return new Set(error.validKeys);
          throw new InstructionError(
            "read_failed",
            `Could not list ${plural(type)}: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
      this.lists.set(type, list);
    }
    return list;
  }

  /** A key on disk names a real file, and only a key a request brings needs checking */
  private async checkNewKey(type: EntityType, key: string) {
    if (!(await this.baseKeys(type)).has(key)) this.checkKey(type, key);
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
    await this.checkNewKey(type, key);

    const { datasource } = this.deps;
    // tests and scenarios share files, told apart by their contents, so a listed key decides
    const listed = (await this.baseKeys(type)).has(key);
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
        source.error = error instanceof Error ? error.message : String(error);
      }
    }
    this.sources.set(id(type, key), source);
    return source;
  }

  async exists(type: EntityType, key: string): Promise<boolean> {
    const entry = this.entries.get(id(type, key));
    return entry ? !entry.deleted : (await this.source(type, key)).exists;
  }

  /** The definition's value, as the request has it so far */
  async read(type: EntityType, key: string): Promise<unknown> {
    const entry = this.entries.get(id(type, key));
    if (entry && !entry.deleted) return structuredClone(entry.value);
    const source = await this.source(type, key);
    if (entry?.deleted || !source.exists) throw notFound(type, key);
    // a file is parsed the first time its value is needed
    if (source.text !== undefined && source.value === undefined && source.error === undefined) {
      try {
        source.value = this.parser.parse(source.text, source.file);
        if (source.value === undefined || source.value === null) {
          throw new Error("The file holds no value.");
        }
      } catch (error) {
        source.value = undefined;
        source.error = error instanceof Error ? error.message : String(error);
      }
    }
    if (source.error !== undefined) {
      throw new InstructionError(
        "read_failed",
        `${describe(type, key, true)} could not be read: ${source.error}`,
        { [type]: key, file: this.relative(source.file), details: { hash: source.hash } },
      );
    }
    return structuredClone(source.value);
  }

  /** The definition's hash, as the request has it so far */
  async hash(type: EntityType, key: string): Promise<string | undefined> {
    const entry = this.entries.get(id(type, key));
    if (entry) return entry.deleted ? undefined : entry.hash;
    return (await this.source(type, key)).hash;
  }

  /** The definition's file, relative to the project */
  async file(type: EntityType, key: string): Promise<string | undefined> {
    const entry = this.entries.get(id(type, key));
    if (entry && !entry.deleted) return this.relative(entry.file);
    const source = await this.source(type, key);
    return source.exists ? this.relative(source.file) : undefined;
  }

  relative(file: string | undefined): string | undefined {
    if (!file) return undefined;
    return path.relative(this.deps.rootDirectoryPath, file).split(path.sep).join("/");
  }

  /** The instruction that last changed a definition, if any did */
  touchedBy(type: EntityType, key: string): number | undefined {
    return this.entries.get(id(type, key))?.instruction;
  }

  isTouched(type: EntityType, key: string): boolean {
    return this.entries.has(id(type, key));
  }

  hasChanges(): boolean {
    return this.entries.size > 0;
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
    await this.checkNewKey(type, key);
    if (
      (type === "test" || type === "scenario") &&
      isScenarioSpec(value) !== (type === "scenario")
    ) {
      throw new InstructionError(
        "invalid_value",
        type === "scenario"
          ? `A scenario has root "checks" and no "feature", "segment", "variable" or "schema". Write a spec about one definition as a test.`
          : `This value has root "checks", so it is a scenario. Write it as { "scenario": "${key}" }.`,
        { [type]: key },
      );
    }
    const other = type === "test" ? "scenario" : type === "scenario" ? "test" : undefined;
    if (other && (await this.exists(other, key))) {
      throw new InstructionError(
        "already_exists",
        `${describe(other, key, true)} already uses this key, and tests and scenarios share their keys.`,
        { [type]: key },
      );
    }

    const source = await this.source(type, key);
    const entry: Entry = { deleted: false, merged: true, instruction };
    if (!this.fileBacked) {
      entry.value = structuredClone(value);
      entry.hash = hashText(JSON.stringify(value));
    } else {
      const file = source.file || this.deps.datasource.getEntitySourcePath(type, key);
      if (!file) {
        throw new InstructionError(
          "not_supported",
          `This datasource has no file for ${describe(type, key)}.`,
        );
      }
      // a definition merges into its own file, and a new one into the file it came from
      const from = source.exists
        ? source
        : template && (await this.source(template.type, template.key));
      try {
        const rendered = renderFile(
          type,
          value,
          file,
          from?.exists ? from.text : undefined,
          this.config,
        );
        Object.assign(entry, {
          value: this.parser.parse(rendered.text, file),
          text: rendered.text,
          merged: rendered.merged,
          hash: hashText(rendered.text),
          file,
        });
      } catch (error) {
        throw new InstructionError(
          "invalid_value",
          `${describe(type, key, true)} cannot be written: ${error instanceof Error ? error.message : String(error)}`,
          { [type]: key },
        );
      }
    }
    this.entries.set(id(type, key), { ...entry, type, key });
  }

  async delete(type: EntityType, key: string, instruction: number) {
    await this.source(type, key);
    this.entries.set(id(type, key), { type, key, deleted: true, merged: true, instruction });
  }

  /** Records that `to` was renamed from `from`, so the change reads as one rename */
  renamed(type: EntityType, from: string, to: string) {
    const origin = this.renames.get(id(type, from))?.from ?? from;
    this.renames.delete(id(type, from));
    this.renames.set(id(type, to), { type, from: origin });
  }

  /** Every definition the request changes, against what is on disk */
  async changes(): Promise<StagedChange[]> {
    const changes = new Map<string, StagedChange>();
    for (const [at, entry] of this.entries) {
      const { type, key, instruction, merged } = entry;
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
        file: write.file,
        text: earlier?.text ?? write.text,
        hash: earlier?.hash ?? write.hash,
      });
    };
    for (const change of changes) {
      if (change.previousPath && change.previousPath !== change.path) {
        add({ file: change.previousPath, text: null, hash: change.previousHash });
      }
      if (change.path) {
        add({
          file: change.path,
          text: change.text!,
          hash: change.change === "update" ? change.previousHash : undefined,
        });
      }
    }
    return [...writes.values()];
  }

  /** A unified diff, naming each side by its file, or for definitions without one, its key */
  private diff(
    type: EntityType,
    key: string,
    before: { file?: string; text?: string; value?: unknown } | undefined,
    after: { file?: string; text?: string; value?: unknown } | undefined,
    previousKey = key,
  ) {
    const name = (side: { file?: string }, sideKey: string) =>
      this.relative(side.file) ?? `${type}/${sideKey}`;
    const text = (side: { text?: string; value?: unknown } | undefined) =>
      side === undefined ? "" : (side.text ?? `${JSON.stringify(side.value, null, 2)}\n`);
    return unifiedDiff(
      before ? `a/${name(before, previousKey)}` : "/dev/null",
      after ? `b/${name(after, key)}` : "/dev/null",
      text(before),
      text(after),
    );
  }

  /** The project as the request leaves it, for lint and evaluation. It never writes. */
  get datasource(): Datasource {
    if (this.staged) return this.staged;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const stage = this;
    const base = this.deps.datasource;
    const refuse = (what: string): never => {
      throw new InstructionError("not_supported", `Previews never write ${what}.`);
    };

    class StagedAdapter extends Adapter {
      listSets() {
        return base.listSets();
      }
      listEntities(type: EntityType) {
        return stage.keys(type);
      }
      entityExists(type: EntityType, key: string) {
        return stage.exists(type, key);
      }
      readEntity<T>(type: EntityType, key: string) {
        return stage.read(type, key) as Promise<T>;
      }
      writeEntity<T>(): Promise<T> {
        return refuse("definitions");
      }
      deleteEntity(): Promise<void> {
        return refuse("definitions");
      }
      getEntityPath(type: EntityType, key: string) {
        return base.getEntitySourcePath(type, key) ?? key;
      }
      getTestSourcePath(key: string) {
        return base.getTestSourcePath(key);
      }
      getScenarioSourcePath(key: string) {
        return base.getScenarioSourcePath(key);
      }
      async readState(environment: string | false) {
        return structuredClone(await base.readState(environment));
      }
      writeState(): Promise<void> {
        return refuse("allocation state");
      }
      listDatafiles() {
        return base.listDatafiles();
      }
      readDatafile(options: DatafileOptions) {
        return base.readDatafile(options);
      }
      writeDatafile(): Promise<void> {
        return refuse("datafiles");
      }
      readRevision() {
        return base.readRevision();
      }
      writeRevision(): Promise<void> {
        return refuse("revisions");
      }
      listHistoryEntries(type?: EntityType, key?: string) {
        return base.listHistoryEntries(type, key);
      }
      readCommit(commit: string, type?: EntityType, key?: string) {
        return base.readCommit(commit, type, key);
      }
    }
    class StagedDatasource extends Datasource {
      getSet() {
        return base.getSet();
      }
      forSet(set: string) {
        return base.forSet(set);
      }
    }
    this.staged = new StagedDatasource(
      { ...this.config, adapter: StagedAdapter },
      base.getRootDirectoryPath(),
    );
    return this.staged;
  }
}
