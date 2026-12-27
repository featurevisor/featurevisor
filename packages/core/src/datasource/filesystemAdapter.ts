import * as fs from "fs";
import { cpus, tmpdir } from "os";
import * as path from "path";
import { execFile, execFileSync, spawn } from "child_process";
import { setImmediate as nextTurn } from "timers/promises";
import { promisify } from "util";
import { gzipSync } from "zlib";

import type {
  ExistingState,
  EnvironmentKey,
  DatafileContent,
  EntityType,
  HistoryEntry,
  Commit,
  CommitHash,
} from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";

import { Adapter, DatafileFile, DatafileOptions } from "./adapter";
import { ProjectConfig } from "../config";
import { getCommit, getHistoryEntity } from "../utils/git";
import { isScenarioSpec, testSpecKeyFromStorageKey } from "./testSpecs";
import {
  describeTestKeyCollisions,
  testKeyFromRelativePath,
  TestKeyCollisionError,
} from "./testKeys";
import { readWhenChanged, type FileStamp } from "./fileReads";
import { getHistoryRanges } from "./historyRanges";
import { EntityParseError } from "./parseError";
import { measureSchemas } from "./schemaSizes";
import {
  AttributeNamespaceError,
  assertFlatAttributeKeys,
  isFlatAttributeKey,
} from "./attributeNamespaces";
import { BUILT_IN_PARSERS } from "../rewrite/lines";
import { CLI_COLOR_CYAN, CLI_COLOR_GREEN, colorize } from "../tester/cliFormat";

const execFileAsync = promisify(execFile);

/** A version of a test spec that a commit left behind or replaced */
interface HistoricalTestSpec {
  /** Git's id of what was in the file */
  blob: string;
  revision: string;
  relativePath: string;
}

/** Changed test specs that are yet to be told apart as tests or scenarios, by their placeholder. */
type PendingTests = Map<HistoryEntry["entities"][number], HistoricalTestSpec[]>;

/** How long reading many files may keep everything else waiting */
const BUSY_MS = 25;

/** A project with sets reads a log for each of them, and none should wait for a processor. */
const maxGitLogs = Math.max(4, cpus().length);
const waitingGitLogs: Array<() => void> = [];
let runningGitLogs = 0;

async function runGitLog<T>(read: () => Promise<T>): Promise<T> {
  if (runningGitLogs >= maxGitLogs)
    await new Promise<void>((resolve) => waitingGitLogs.push(resolve));
  else runningGitLogs++;
  try {
    return await read();
  } finally {
    // The turn passes on to the next one, if any waits
    const next = waitingGitLogs.shift();
    if (next) next();
    else runningGitLogs--;
  }
}

export function getExistingStateFilePath(
  projectConfig: ProjectConfig,
  environment: EnvironmentKey | false,
): string {
  const fileName = environment ? `existing-state-${environment}.json` : `existing-state.json`;

  return path.join(projectConfig.stateDirectoryPath, fileName);
}

export function getRevisionFilePath(projectConfig: ProjectConfig): string {
  return path.join(projectConfig.stateDirectoryPath, projectConfig.revisionFileName);
}

export function getAllEntityFilePathsRecursively(directoryPath, extension?: string) {
  let entities: string[] = [];

  if (!fs.existsSync(directoryPath)) {
    return entities;
  }

  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    const filePath = path.join(directoryPath, entry.name);
    // Emacs marks a file it has unsaved changes to with one beside it, or a link to nothing
    if (entry.name.startsWith(".#")) continue;
    // A symbolic link is what it leads to
    const kind = entry.isSymbolicLink() ? fs.statSync(filePath) : entry;

    if (kind.isDirectory()) {
      entities = entities.concat(getAllEntityFilePathsRecursively(filePath, extension));
    } else if (!extension || entry.name.endsWith(`.${extension}`)) {
      entities.push(filePath);
    }
  }

  return entities;
}

function getPathSegmentsFromKey(
  namespaceCharacter: string,
  key: string,
  entityType?: EntityType,
): string[] {
  const pathSegments = namespaceCharacter ? key.split(namespaceCharacter) : [key];

  if (
    (entityType === "test" || entityType === "scenario") &&
    pathSegments.length > 1 &&
    ["spec", "feature", "segment"].includes(pathSegments[pathSegments.length - 1])
  ) {
    const suffix = pathSegments[pathSegments.length - 1];
    pathSegments[pathSegments.length - 2] = `${pathSegments[pathSegments.length - 2]}.${suffix}`;
    pathSegments.pop();
  }

  return pathSegments;
}

/** A spec's file as it was last read, and its value or why it has none, once something asked */
interface TestSpecFile {
  content: string;
  result?: { value: unknown } | { error: unknown };
}

/**
 * What Git says where no directory up to the root is a repository, or none up to where another file
 * system begins, such as a volume of a container. Anything more than that is a failure.
 */
const NO_REPOSITORY =
  /^fatal: not a git repository \(or any (of the parent directories\): \.git|parent up to mount point .+\)\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.)\s*$/;

export class FilesystemAdapter extends Adapter {
  private parser: CustomParser;
  private testSpecCache = new Map<string, TestSpecFile & FileStamp>();
  private scenarioPathIndex?: Map<string, string>;
  private testPathIndex?: Map<string, string>;

  constructor(
    private config: ProjectConfig,
    private rootDirectoryPath?: string,
  ) {
    super();

    this.parser = config.parser as CustomParser;
  }

  getEntityDirectoryPath(entityType: EntityType): string {
    if (entityType === "feature") {
      return this.config.featuresDirectoryPath;
    } else if (entityType === "segment") {
      return this.config.segmentsDirectoryPath;
    } else if (entityType === "schema") {
      return this.config.schemasDirectoryPath;
    } else if (entityType === "variable") {
      return this.config.variablesDirectoryPath;
    } else if (entityType === "target") {
      return this.config.targetsDirectoryPath;
    } else if (entityType === "test" || entityType === "scenario") {
      return this.config.testsDirectoryPath;
    } else if (entityType === "query") {
      return this.config.queriesDirectoryPath;
    }

    return this.config.attributesDirectoryPath;
  }

  async listSets(): Promise<string[]> {
    if (!this.config.sets || !fs.existsSync(this.config.setsDirectoryPath)) {
      return [];
    }

    const entries = await fs.promises.readdir(this.config.setsDirectoryPath, {
      withFileTypes: true,
    });

    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  getEntityPath(entityType: EntityType, entityKey: string): string {
    if (entityType === "scenario") return this.getScenarioSourcePath(entityKey);
    if (entityType === "test") return this.getTestSourcePath(entityKey);
    const basePath = this.getEntityDirectoryPath(entityType);
    if (entityType === "attribute") {
      assertFlatAttributeKeys(
        [entityKey],
        basePath,
        this.config.namespaceCharacter,
        this.parser.extension,
      );
    }
    const pathSegments = getPathSegmentsFromKey(
      this.config.namespaceCharacter,
      entityKey,
      entityType,
    );
    return path.join(basePath, ...pathSegments) + `.${this.parser.extension}`;
  }

  /**
   * Reads every spec that is not known yet, as telling tests and scenarios apart needs all of
   * them, a few at a time so that others, such as Git's history, go on meanwhile.
   */
  private async readTestSpecFiles() {
    let since = performance.now();
    const { testsDirectoryPath } = this.config;
    for (const filePath of getAllEntityFilePathsRecursively(
      testsDirectoryPath,
      this.parser.extension,
    )) {
      if (this.testSpecCache.has(filePath)) continue;
      this.isScenarioFile(filePath);
      if (performance.now() - since < BUSY_MS) continue;
      await nextTurn();
      since = performance.now();
    }
  }

  /** Public test identities omit a terminal .spec, while source files keep their names. */
  private scenarioPaths(refresh = false): Map<string, string> {
    if (this.scenarioPathIndex && !refresh) return this.scenarioPathIndex;
    this.scenarioPathIndex = undefined;
    this.testPathIndex = undefined;
    const directory = this.config.testsDirectoryPath;
    const paths = new Map<string, string>();
    const testPaths = new Map<string, string>();
    const filePaths = getAllEntityFilePathsRecursively(directory, this.parser.extension);
    const existingPaths = new Set(filePaths);
    for (const cachedPath of this.testSpecCache.keys()) {
      if (!existingPaths.has(cachedPath)) this.testSpecCache.delete(cachedPath);
    }
    // tests and scenarios share one key space, and every collision is reported at once
    const relativePaths = filePaths.map((filePath) => path.relative(directory, filePath));
    const collisions = describeTestKeyCollisions(
      directory,
      relativePaths,
      this.parser.extension,
      this.config.namespaceCharacter,
    );
    if (collisions.length > 0) throw new TestKeyCollisionError(collisions);
    filePaths.forEach((filePath, index) => {
      // An unreadable spec remains in the entity test collection for diagnostics.
      const scenario = this.isScenarioFile(filePath);
      const key = testKeyFromRelativePath(
        relativePaths[index],
        this.parser.extension,
        this.config.namespaceCharacter,
      );
      (scenario ? paths : testPaths).set(key, filePath);
    });
    this.testPathIndex = testPaths;
    this.scenarioPathIndex = paths;
    return paths;
  }

  getTestSourcePath(key: string): string {
    const parts = this.config.namespaceCharacter
      ? key.split(this.config.namespaceCharacter)
      : [key];
    const direct =
      path.join(this.config.testsDirectoryPath, ...parts) + `.${this.parser.extension}`;
    const withSpec = path.join(
      this.config.testsDirectoryPath,
      ...parts.slice(0, -1),
      `${parts[parts.length - 1]}.spec.${this.parser.extension}`,
    );
    const known = this.scenarioPaths().get(key);
    let existing = this.testPathIndex?.get(key);
    const stillEntity =
      existing !== undefined && fs.existsSync(existing) && !this.isScenarioFile(existing);
    // A file that is a scenario, as it was, says nothing new. Listing all of them again for each
    // key that is asked about takes seconds in a project with hundreds.
    const isNew = (filePath: string) =>
      filePath !== existing &&
      fs.existsSync(filePath) &&
      !(filePath === known && this.isScenarioFile(filePath));
    if ((existing && !stillEntity) || isNew(direct) || isNew(withSpec)) {
      this.scenarioPaths(true);
      existing = this.testPathIndex?.get(key);
    }
    return existing || withSpec;
  }

  getScenarioSourcePath(key: string): string {
    const parts = this.config.namespaceCharacter
      ? key.split(this.config.namespaceCharacter)
      : [key];
    const direct =
      path.join(this.config.testsDirectoryPath, ...parts) + `.${this.parser.extension}`;
    const withSpec = path.join(
      this.config.testsDirectoryPath,
      ...parts.slice(0, -1),
      `${parts[parts.length - 1]}.spec.${this.parser.extension}`,
    );
    const isScenarioPath = (filePath: string) =>
      fs.existsSync(filePath) && this.isScenarioFile(filePath);
    let existing = this.scenarioPaths().get(key);
    if (existing && !isScenarioPath(existing)) existing = this.scenarioPaths(true).get(key);
    // Nor does a file that is a test, as it was
    const known = this.testPathIndex?.get(key);
    const isNew = (filePath: string) =>
      filePath !== existing &&
      (isScenarioPath(filePath) || (!existing && filePath !== known && fs.existsSync(filePath)));
    if (isNew(direct) || isNew(withSpec)) {
      existing = this.scenarioPaths(true).get(key);
    }
    return existing || withSpec;
  }

  async listEntities(entityType: EntityType): Promise<string[]> {
    if (entityType === "test" || entityType === "scenario") await this.readTestSpecFiles();
    if (entityType === "scenario") return Array.from(this.scenarioPaths(true).keys());
    if (entityType === "test") {
      this.scenarioPaths(true);
      return Array.from(this.testPathIndex!.keys());
    }
    const directoryPath = this.getEntityDirectoryPath(entityType);
    const filePaths = getAllEntityFilePathsRecursively(directoryPath, this.parser.extension);
    if (entityType === "attribute") {
      const keyForPath = (filePath: string) =>
        path
          .relative(directoryPath, filePath)
          .slice(0, -(this.parser.extension.length + 1))
          .split(path.sep)
          .join(this.config.namespaceCharacter);
      const isNested = (filePath: string) =>
        path.dirname(path.relative(directoryPath, filePath)) !== ".";
      const invalidFiles = filePaths.filter(
        (filePath) =>
          isNested(filePath) ||
          !isFlatAttributeKey(keyForPath(filePath), this.config.namespaceCharacter),
      );
      if (invalidFiles.length) {
        const invalidPaths = new Set(invalidFiles);
        throw new AttributeNamespaceError(
          invalidFiles.map((filePath) => ({ key: keyForPath(filePath), filePath })),
          filePaths.filter((filePath) => !invalidPaths.has(filePath)).map(keyForPath),
        );
      }
    }
    return filePaths
      .map((filePath) => path.relative(directoryPath, filePath))
      .map((filePath) => filePath.slice(0, -(this.parser.extension.length + 1)))
      .map((filePath) => filePath.split(path.sep).join(this.config.namespaceCharacter));
  }

  /**
   * Path, size, modification time and inode. An editor's atomic save changes the inode even
   * when size and time match. Only built in parsers qualify: a custom parser may read other
   * files, so its output is not tied to this file alone.
   */
  async getEntityFingerprint(entityType: EntityType, entityKey: string) {
    if (!BUILT_IN_PARSERS.has(this.parser)) return undefined;
    try {
      const filePath = this.getEntityPath(entityType, entityKey);
      const stat = await fs.promises.stat(filePath);
      return `${filePath}\0${stat.size}:${stat.mtimeMs}:${stat.ino}`;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether a spec's file holds a scenario, which `checks` at its root tells. Built in formats write
   * a key as it is unless a backslash escapes part of it, so a file without the word is not parsed.
   */
  private isScenarioFile(filePath: string): boolean {
    try {
      const { content } = this.testSpecFile(filePath);
      const written = !BUILT_IN_PARSERS.has(this.parser) || /checks|\\/.test(content);
      return written && isScenarioSpec(this.readTestSpecFile(filePath, false));
    } catch {
      return false;
    }
  }

  /** A spec's file, which watch mode asks for repeatedly, parsed again only when its text differs */
  private testSpecFile(filePath: string): TestSpecFile {
    const before = this.testSpecCache.get(filePath);
    const file = readWhenChanged<TestSpecFile>(filePath, before, (bytes) => {
      const content = bytes.toString("utf8");
      return { content, result: before?.content === content ? before.result : undefined };
    });
    this.testSpecCache.set(filePath, file);
    return file;
  }

  private readTestSpecFile<T>(filePath: string, clone = true): T {
    const file = this.testSpecFile(filePath);
    if (!file.result) {
      try {
        file.result = { value: this.parseEntityContent(file.content, filePath) };
      } catch (error) {
        file.result = { error };
      }
    }
    if ("error" in file.result) throw file.result.error;
    // Consumers can expand or normalize a spec without mutating the cached authoring value.
    return (clone ? structuredClone(file.result.value) : file.result.value) as T;
  }

  async entityExists(entityType: EntityType, entityKey: string): Promise<boolean> {
    const entityPath = this.getEntityPath(entityType, entityKey);

    return fs.existsSync(entityPath);
  }

  async readEntity<T>(entityType: EntityType, entityKey: string): Promise<T> {
    const filePath = this.getEntityPath(entityType, entityKey);
    if (entityType === "test" || entityType === "scenario") {
      return this.readTestSpecFile<T>(filePath);
    }
    const entityContent = fs.readFileSync(filePath, "utf8");

    return this.parseEntityContent<T>(entityContent, filePath);
  }

  private parseEntityContent<T>(content: string, filePath: string): T {
    try {
      return this.parser.parse<T>(content, filePath);
    } catch (error) {
      throw new EntityParseError(filePath, error, this.rootDirectoryPath);
    }
  }

  async writeEntity<T>(entityType: EntityType, entityKey: string, entity: T): Promise<T> {
    const filePath = this.getEntityPath(entityType, entityKey);
    if (entityType === "scenario" || entityType === "test") {
      this.scenarioPaths(true);
      const oppositePath =
        entityType === "scenario"
          ? this.testPathIndex?.get(entityKey)
          : this.scenarioPathIndex?.get(entityKey);
      if (oppositePath && oppositePath !== filePath) {
        throw new Error(
          `Test identity collision for "${entityKey}": another spec already uses this key.`,
        );
      }
    }

    if (!fs.existsSync(path.dirname(filePath))) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }

    fs.writeFileSync(filePath, this.parser.stringify(entity, filePath));
    this.testSpecCache.delete(filePath);
    if (entityType === "test" || entityType === "scenario") {
      this.scenarioPathIndex = undefined;
      this.testPathIndex = undefined;
    }

    return entity;
  }

  async deleteEntity(entityType: EntityType, entityKey: string): Promise<void> {
    const filePath = this.getEntityPath(entityType, entityKey);

    if (!fs.existsSync(filePath)) {
      return;
    }

    fs.unlinkSync(filePath);
    this.testSpecCache.delete(filePath);
    if (entityType === "test" || entityType === "scenario") {
      this.scenarioPathIndex = undefined;
      this.testPathIndex = undefined;
    }
  }

  /**
   * State
   */
  async readState(environment: EnvironmentKey): Promise<ExistingState> {
    const filePath = getExistingStateFilePath(this.config, environment);

    if (!fs.existsSync(filePath)) {
      return {
        features: {},
      };
    }

    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  async writeState(environment: EnvironmentKey, existingState: ExistingState) {
    const filePath = getExistingStateFilePath(this.config, environment);

    if (!fs.existsSync(this.config.stateDirectoryPath)) {
      fs.mkdirSync(this.config.stateDirectoryPath, { recursive: true });
    }
    fs.writeFileSync(
      filePath,
      this.config.prettyState
        ? JSON.stringify(existingState, null, 2)
        : JSON.stringify(existingState),
    );
  }

  /**
   * Revision
   */
  async readRevision(): Promise<string> {
    const filePath = getRevisionFilePath(this.config);

    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8");
    }

    return "0";
  }

  async writeRevision(revision: string, datafilesDir?: string): Promise<void> {
    const filePath = getRevisionFilePath(this.config);
    const outputDirectory = datafilesDir || this.config.datafilesDirectoryPath;
    fs.mkdirSync(outputDirectory, { recursive: true });

    // write to state directory
    if (!fs.existsSync(this.config.stateDirectoryPath)) {
      fs.mkdirSync(this.config.stateDirectoryPath, { recursive: true });
    }

    fs.writeFileSync(filePath, revision);

    // write to datafiles directory, as part of the build process
    fs.writeFileSync(path.join(outputDirectory, this.config.revisionFileName), revision);
  }

  /**
   * Datafile
   */
  async listDatafiles(): Promise<DatafileFile[]> {
    const directoryPath = this.config.datafilesDirectoryPath;

    return getAllEntityFilePathsRecursively(directoryPath)
      .filter((filePath) => path.basename(filePath) !== this.config.revisionFileName)
      .filter((filePath) => !path.basename(filePath).startsWith("."))
      .map((filePath) => {
        const content = fs.readFileSync(filePath);

        const size = content.length;
        const gzipSize = gzipSync(content).length;
        const schemas = measureSchemas(content.toString("utf8"), { size, gzipSize });

        return {
          path: path.relative(directoryPath, filePath).split(path.sep).join("/"),
          size,
          gzipSize,
          ...(schemas ? { schemas } : {}),
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  getDatafilePath(options: DatafileOptions): string {
    const pattern = this.config.datafileNamePattern || "featurevisor-%s.json";

    if (!options.target) {
      throw new Error("Datafile target is required.");
    }

    const targetPathSegments = options.target.split(this.config.namespaceCharacter);
    const targetFileKey = targetPathSegments.pop() || options.target;
    const fileName = pattern.replace("%s", targetFileKey);
    const targetDirectory = targetPathSegments.length > 0 ? path.join(...targetPathSegments) : "";

    const dir = options.datafilesDir || this.config.datafilesDirectoryPath;

    if (options.environment) {
      return path.join(dir, options.environment, targetDirectory, fileName);
    }

    return path.join(dir, targetDirectory, fileName);
  }

  async readDatafile(options: DatafileOptions): Promise<DatafileContent> {
    const filePath = this.getDatafilePath(options);
    const content = fs.readFileSync(filePath, "utf8");
    const datafileContent = JSON.parse(content);

    return datafileContent;
  }

  async writeDatafile(datafileContent: DatafileContent, options: DatafileOptions): Promise<void> {
    const dir = options.datafilesDir || this.config.datafilesDirectoryPath;

    const outputFilePath = this.getDatafilePath(options);
    fs.mkdirSync(path.dirname(outputFilePath), { recursive: true });

    fs.writeFileSync(
      outputFilePath,
      this.config.prettyDatafile
        ? JSON.stringify(datafileContent, null, 2)
        : JSON.stringify(datafileContent),
    );

    const root = path.resolve(dir, "..");

    const shortPath = outputFilePath.replace(root + path.sep, "");
    console.log(`    ${colorize("✔", CLI_COLOR_GREEN)} ${colorize(shortPath, CLI_COLOR_CYAN)}`);
  }

  /**
   * History
   */
  async getRawHistory(pathPatterns: string[]): Promise<string> {
    const rootDirectoryPath = this.rootDirectoryPath;

    return new Promise(function (resolve, reject) {
      const child = spawn(
        "git",
        [
          "-c",
          "core.quotepath=false",
          "log",
          "--no-show-signature",
          "--name-only",
          "--no-renames",
          "--pretty=format:%h|%an|%aI",
          "--relative",
          "--no-merges",
          "--",
          ...pathPatterns,
        ],
        { cwd: rootDirectoryPath },
      );
      let result = "";

      child.stdout.on("data", function (data) {
        result += data.toString();
      });

      child.stderr.on("data", function (data) {
        console.error(data.toString());
      });

      child.on("error", reject);

      child.on("close", function (code) {
        if (code === 0) {
          resolve(result);
        } else {
          reject(code);
        }
      });
    });
  }

  getPathPatterns(entityType?: EntityType, entityKey?: string): string[] {
    let pathPatterns: string[] = [];

    if (entityType && entityKey) {
      pathPatterns = [this.getEntityPath(entityType, entityKey)];
    } else if (entityType) {
      if (entityType === "attribute") {
        pathPatterns = [this.config.attributesDirectoryPath];
      } else if (entityType === "segment") {
        pathPatterns = [this.config.segmentsDirectoryPath];
      } else if (entityType === "feature") {
        pathPatterns = [this.config.featuresDirectoryPath];
      } else if (entityType === "schema") {
        pathPatterns = [this.config.schemasDirectoryPath];
      } else if (entityType === "variable") {
        pathPatterns = [this.config.variablesDirectoryPath];
      } else if (entityType === "target") {
        pathPatterns = [this.config.targetsDirectoryPath];
      } else if (entityType === "test" || entityType === "scenario") {
        pathPatterns = [this.config.testsDirectoryPath];
      } else if (entityType === "query") {
        pathPatterns = [this.config.queriesDirectoryPath];
      }
    } else {
      pathPatterns = [
        this.config.featuresDirectoryPath,
        this.config.attributesDirectoryPath,
        this.config.segmentsDirectoryPath,
        this.config.schemasDirectoryPath,
        this.config.variablesDirectoryPath,
        this.config.targetsDirectoryPath,
        this.config.testsDirectoryPath,
      ];
    }

    return pathPatterns.map((p) => p.replace((this.rootDirectoryPath as string) + path.sep, ""));
  }

  async listHistoryEntries(entityType?: EntityType, entityKey?: string): Promise<HistoryEntry[]> {
    const pathPatterns = this.getPathPatterns(entityType, entityKey);
    // The history of one entity is short, and may be asked for of many at once
    if (entityKey) return this.readHistory(pathPatterns, entityType);
    // Git writes all of it to files, as a pipe holds so little that Git would wait for this thread
    // whenever it is busy, which it is for long in a Catalog that reads definitions meanwhile
    let directory: string;
    try {
      directory = fs.mkdtempSync(path.join(tmpdir(), "featurevisor-history-"));
    } catch {
      // Slower, where temporary files cannot be written
      return this.readHistory(pathPatterns, entityType);
    }
    try {
      const rootDirectoryPath = this.rootDirectoryPath as string;
      const ranges = await getHistoryRanges(rootDirectoryPath, directory);
      return await this.readHistory(pathPatterns, entityType, ranges, directory);
    } finally {
      // One that is left behind is no reason to fail, nor to hide why reading did
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * History grows by exactly the new commits only while it is one line from `commit` to the last.
   * With a merge between them Git may follow another side and leave out commits it listed before.
   */
  async listHistoryEntriesSince(commit: string): Promise<HistoryEntry[] | undefined> {
    const range = `${commit}..HEAD`;
    const git = (args: string[]) =>
      execFileAsync("git", args, { cwd: this.rootDirectoryPath }).then(
        ({ stdout }) => stdout.trim(),
        () => undefined,
      );
    const [ancestor, merges] = await Promise.all([
      git(["merge-base", "--is-ancestor", commit, "HEAD"]),
      git(["rev-list", "--count", "--min-parents=2", range]),
    ]);
    if (ancestor === undefined || merges !== "0") return undefined;
    return this.readHistory(this.getPathPatterns(), undefined, [range]);
  }

  private async readHistory(
    pathPatterns: string[],
    entityType?: EntityType,
    /** Only these commits, newest first, rather than all that lead to the current one */
    ranges: Array<string | undefined> = [undefined],
    /** Where Git writes what it finds, rather than to a pipe */
    directory?: string,
  ): Promise<HistoryEntry[]> {
    const stop = new AbortController();
    try {
      const parts = await Promise.all(
        ranges.map((range, index) =>
          runGitLog(async () => {
            const { history, pendingTests } = await this.readHistoryRange(
              pathPatterns,
              entityType,
              range,
              stop.signal,
              directory && path.join(directory, `log-${index}`),
            );
            // Test specs are classified after the log ends, in one batch, rather than with two
            // `git show` processes per changed spec. Their entity slot is held by a placeholder.
            return this.resolveHistoricalTests(history, pendingTests, entityType);
          }),
        ),
      );
      return parts.flat();
    } catch (error) {
      stop.abort();
      throw error;
    }
  }

  private readHistoryRange(
    pathPatterns: string[],
    entityType: EntityType | undefined,
    range: string | undefined,
    signal: AbortSignal,
    outputPath?: string,
  ): Promise<{ history: HistoryEntry[]; pendingTests: PendingTests }> {
    const history: HistoryEntry[] = [];
    const pendingTests: PendingTests = new Map();
    let entry: HistoryEntry | undefined;
    let field = 0;
    let firstChange = false;
    /** The file ids of a change, whose path comes next */
    let blobs: { before: string; after: string } | undefined;
    const finishEntry = () => {
      if (entry && entry.entities.length > 0) history.push(entry);
      entry = undefined;
      field = 0;
    };
    const consume = (token: string) => {
      if (field === 0) {
        if (!token) return;
        entry = { commit: token, author: "", timestamp: "", subject: "", entities: [] };
        field++;
      } else if (field === 1) {
        entry!.author = token;
        field++;
      } else if (field === 2) {
        entry!.timestamp = token;
        field++;
      } else if (field === 3) {
        entry!.subject = token;
        field++;
        firstChange = true;
      } else if (!blobs) {
        // Git inserts one newline between the header and the first change.
        const change = firstChange && token.startsWith("\n") ? token.slice(1) : token;
        firstChange = false;
        if (!change) {
          finishEntry();
          return;
        }
        // :<mode before> <mode after> <file id before> <file id after> <status>
        const [, , before, after] = change.split(" ");
        blobs = { before, after };
      } else {
        const relativePath = token;
        const { before, after } = blobs;
        blobs = undefined;
        const entity = getHistoryEntity(
          relativePath,
          {
            rootDirectoryPath: this.rootDirectoryPath as string,
            projectConfig: this.config,
          },
          this.config.namespaceCharacter,
        );
        if (!entity) return;

        if (entity.type === "test") {
          const placeholder = { type: entity.type, key: testSpecKeyFromStorageKey(entity.key) };
          const { commit } = entry!;
          pendingTests.set(
            placeholder,
            [
              { blob: after, revision: commit, relativePath },
              { blob: before, revision: `${commit}^`, relativePath },
            ].filter(({ blob }) => !/^0+$/.test(blob)),
          );
          entry!.entities.push(placeholder);
          return;
        }
        if (!entityType || entity.type === entityType)
          entry!.entities.push({
            type: entity.type,
            key: testSpecKeyFromStorageKey(entity.key),
          });
      }
    };

    return new Promise((resolve, reject) => {
      const output = outputPath === undefined ? "pipe" : fs.openSync(outputPath, "w");
      const child = spawn(
        "git",
        [
          "log",
          // Which some have Git do by itself, and would be read as commits
          "--no-show-signature",
          // With the ids of files, which take Git no longer than their names alone
          "--raw",
          "--no-renames",
          "-z",
          "--encoding=UTF-8",
          "--pretty=format:%x00%h%x00%an%x00%aI%x00%s%x00",
          "--relative",
          "--no-merges",
          ...(range ? [range] : []),
          "--",
          ...pathPatterns,
        ],
        {
          cwd: this.rootDirectoryPath,
          env: { ...process.env, LC_ALL: "C" },
          signal,
          stdio: ["ignore", output, "pipe"],
        },
      );
      if (typeof output === "number") fs.closeSync(output);
      // Retain only the unfinished token, not the full log or a commit's file list.
      let fragments: string[] = [];
      let diagnostic = "";
      let failed = false;
      const fail = (error: unknown) => {
        if (failed) return;
        failed = true;
        child.kill();
        reject(error);
      };
      const take = (chunk: string) => {
        if (failed) return;
        try {
          let start = 0;
          let end: number;
          while ((end = chunk.indexOf("\0", start)) !== -1) {
            const part = chunk.slice(start, end);
            consume(fragments.length ? fragments.join("") + part : part);
            fragments = [];
            start = end + 1;
          }
          if (start < chunk.length) fragments.push(chunk.slice(start));
        } catch (error) {
          fail(error);
        }
      };
      child.stdout?.setEncoding("utf8").on("data", take).on("error", fail);
      child.stderr!.on("data", (data) => {
        diagnostic += data.toString();
        // Bound diagnostics too; oversized messages must never qualify as empty history.
        if (diagnostic.length > 8192) {
          console.error(diagnostic);
          diagnostic = "Git diagnostics exceeded the history limit";
        }
      });
      child.stderr!.on("error", fail);
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && fs.existsSync(this.rootDirectoryPath || ".")) {
          failed = true;
          resolve({ history: [], pendingTests });
        } else fail(error);
      });
      const finish = (code: number | null) => {
        if (failed) return;
        if (code !== 0) {
          if (
            code === 128 &&
            (NO_REPOSITORY.test(diagnostic) ||
              /^fatal: your current branch '[^'\n]+' does not have any commits yet\s*$/.test(
                diagnostic,
              ))
          ) {
            resolve({ history: [], pendingTests });
            return;
          }
          if (diagnostic) console.error(diagnostic);
          reject(code);
          return;
        }
        if (diagnostic) console.error(diagnostic);
        try {
          if (fragments.length) consume(fragments.join(""));
          finishEntry();
        } catch (error) {
          fail(error);
          return;
        }
        resolve({ history, pendingTests });
      };
      child.on("close", (code) => {
        if (failed || code !== 0 || outputPath === undefined) return finish(code);
        fs.createReadStream(outputPath, "utf8")
          .on("data", (chunk) => take(chunk as string))
          .on("error", fail)
          .on("end", () => finish(code));
      });
    });
  }

  /**
   * Replace test placeholders with "test" and/or "scenario" entities. Both kinds are included
   * when a spec changes ownership, and what a commit replaced covers deletions.
   */
  private async resolveHistoricalTests(
    history: HistoryEntry[],
    pending: PendingTests,
    entityType?: EntityType,
  ): Promise<HistoryEntry[]> {
    if (pending.size === 0) return history;

    const kinds = await this.classifyHistoricalTestSpecs([...pending.values()].flat());

    const resolved: HistoryEntry[] = [];
    for (const historyEntry of history) {
      historyEntry.entities = historyEntry.entities.flatMap((entity) => {
        const specs = pending.get(entity);
        if (!specs) return [entity];
        const types = new Set<EntityType>();
        for (const { blob, relativePath } of specs) {
          const kind = kinds.get(`${blob}:${relativePath}`);
          if (kind) types.add(kind);
        }
        if (types.size === 0) types.add("test");
        return [...types]
          .filter((type) => !entityType || type === entityType)
          .map((type) => ({ type, key: entity.key }));
      });
      if (historyEntry.entities.length > 0) resolved.push(historyEntry);
    }
    return resolved;
  }

  /** Classify a historical spec the same way as before: a parse failure still counts as a test. */
  private classifyHistoricalContent(content: string, relativePath: string): "test" | "scenario" {
    try {
      const value = this.parser.parse(
        content,
        path.join(this.rootDirectoryPath as string, relativePath),
      );
      return isScenarioSpec(value) ? "scenario" : "test";
    } catch {
      return "test";
    }
  }

  private classifyHistoricalTestSpecFallback(revision: string, relativePath: string) {
    try {
      const value = this.readHistoricalTestSpec(revision, relativePath);
      if (typeof value === "undefined") return undefined;
      return isScenarioSpec(value) ? "scenario" : "test";
    } catch {
      return "test";
    }
  }

  /**
   * Read many specs through one `git cat-file --batch` process, by the ids of their contents, so
   * each version at the same path is read and classified once. Answers arrive in request order.
   * Any request the batch cannot answer exactly falls back to an individual `git show`.
   */
  private async classifyHistoricalTestSpecs(
    requests: HistoricalTestSpec[],
  ): Promise<Map<string, "test" | "scenario" | undefined>> {
    const kinds = new Map<string, "test" | "scenario" | undefined>();
    const id = (request: HistoricalTestSpec) => `${request.blob}:${request.relativePath}`;
    const unique = [...new Map(requests.map((request) => [id(request), request])).values()];
    const fallback = (request: HistoricalTestSpec) =>
      kinds.set(
        id(request),
        this.classifyHistoricalTestSpecFallback(request.revision, request.relativePath),
      );

    if (unique.length > 0) {
      const answered = await new Promise<number>((resolve) => {
        let index = 0;
        let pendingBytes: Buffer[] = [];
        let pendingLength = 0;
        let header: { type: string; size: number } | undefined;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve(index);
        };
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn("git", ["cat-file", "--batch"], {
            cwd: this.rootDirectoryPath,
            stdio: ["pipe", "pipe", "ignore"],
          });
        } catch {
          finish();
          return;
        }
        // Without both pipes the batch cannot run. Every request falls back to `git show`.
        if (!child.stdin || !child.stdout) {
          finish();
          return;
        }
        const stdin = child.stdin;
        const take = (length: number) => {
          const joined = pendingBytes.length === 1 ? pendingBytes[0] : Buffer.concat(pendingBytes);
          pendingBytes = length < joined.length ? [joined.subarray(length)] : [];
          pendingLength = joined.length - length;
          return joined.subarray(0, length);
        };
        child.stdout.on("data", (chunk: Buffer) => {
          pendingBytes.push(chunk);
          pendingLength += chunk.length;
          while (index < unique.length) {
            if (!header) {
              const joined =
                pendingBytes.length === 1 ? pendingBytes[0] : Buffer.concat(pendingBytes);
              pendingBytes = [joined];
              const newline = joined.indexOf(10);
              if (newline === -1) return;
              const line = take(newline + 1)
                .subarray(0, newline)
                .toString("utf8");
              const match = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(line);
              if (!match) {
                const request = unique[index++];
                // Ids are as short as they can be, and an object fetched since may start the same
                if (line.endsWith(" ambiguous")) fallback(request);
                // Missing, and `git show` would fail for it too
                else kinds.set(id(request), undefined);
                continue;
              }
              header = { type: match[1], size: Number(match[2]) };
            }
            if (pendingLength < header.size + 1) return;
            const content = take(header.size + 1).subarray(0, header.size);
            const request = unique[index++];
            if (header.type !== "blob") {
              fallback(request);
            } else {
              kinds.set(
                id(request),
                this.classifyHistoricalContent(content.toString("utf8"), request.relativePath),
              );
            }
            header = undefined;
          }
        });
        child.on("error", finish);
        child.on("close", finish);
        stdin.on("error", finish);
        stdin.end(unique.map((request) => `${request.blob}\n`).join(""));
      });
      // Anything the batch did not answer, for example after a Git failure, is read individually.
      unique.slice(answered).forEach(fallback);
    }

    return kinds;
  }

  readHistoricalTestSpec(revision: string, relativePath: string): unknown {
    let content: string;
    try {
      content = execFileSync("git", ["show", `${revision}:./${relativePath}`], {
        cwd: this.rootDirectoryPath,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      return undefined;
    }
    return this.parser.parse(content, path.join(this.rootDirectoryPath as string, relativePath));
  }

  async readCommit(
    commitHash: CommitHash,
    entityType?: EntityType,
    entityKey?: string,
  ): Promise<Commit> {
    const pathPatterns = this.getPathPatterns(entityType, entityKey);
    const gitShowOutput = execFileSync(
      "git",
      [
        "-c",
        "core.quotepath=false",
        "show",
        "--no-show-signature",
        "--no-renames",
        "--relative",
        commitHash,
        "--",
        ...pathPatterns,
      ],
      { cwd: this.rootDirectoryPath, encoding: "utf8" },
    );
    const commit = getCommit(gitShowOutput, {
      rootDirectoryPath: this.rootDirectoryPath as string,
      projectConfig: this.config,
      readTestSpec: (revision, filePath) => this.readHistoricalTestSpec(revision, filePath),
    });

    if (entityType) {
      commit.entities = commit.entities.filter((entity) => entity.type === entityType);
    }

    return commit;
  }
}
