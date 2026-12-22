import path from "node:path";
import fs from "node:fs";
import type { CustomParser } from "@featurevisor/parsers";
import type { Schema, Target } from "@featurevisor/types";
import type { Plugin } from "../cli";
import { CONFIG_MODULE_NAME, getProjectConfigForSet, type ProjectConfig } from "../config";
import { DEFAULT_SCHEMA_INPUT, type SchemaInputConfig } from "../config/projectConfig";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { compareValues, type ValueChange } from "./compare";
import { withBuiltConditions } from "./conditions";
import {
  withMeaning,
  describeDefinition,
  describeDefinitionChanges,
  describeInheritanceChanges,
  formatDefinition,
  formatDetails,
  formatInheritanceChange,
  lineDiff,
  type DiffDetail,
  type DiffView,
  type InheritanceChange,
} from "./details";
import { describeHints, describeRenameHints, type DiffHint } from "./hints";
import { diffStyle, textStyle, type DiffStyle } from "./style";
import { DiffGit, diffError, type DiffSelection, type GitFile } from "./git";
import { formatFeaturevisorCLIError } from "../error";
import { isScenarioSpec } from "../datasource/testSpecs";
import { getTargetSchemaKeys } from "../targeting";
import { readsChanged, weighReadWidening, type ReadSide } from "./readWidening";
import { changesTypes } from "./schemaTypes";
import {
  describeByEnvironment,
  describeInputWidening,
  describeSchemaWidening,
  type Sides,
} from "./schemaWidening";
import { sidesOf } from "./wideningSides";
import { resolveSchemaEnvironment, toDatafileSchema } from "../builder/schemas";
import { getEmbeddedSchemas, hasEmbed, type SchemaNode } from "../schemaNodes";

const entities = [
  "feature",
  "variable",
  "segment",
  "attribute",
  "schema",
  "target",
  "query",
  "test",
  "scenario",
] as const;
type EntityType = (typeof entities)[number] | "config";

interface Entity {
  entity: EntityType;
  key: string;
  set?: string;
}

export interface EntityChange extends Entity {
  file: string;
  /** `error` when the file could not be parsed at one endpoint, which `error` explains */
  kind: "added" | "removed" | "changed" | "renamed" | "error";
  changes: ValueChange[];
  details: DiffDetail[];
  /** The key, file and set before a rename */
  previousKey?: string;
  previousFile?: string;
  previousSet?: string;
  /** The definition's description, which an added or removed definition's heading shows */
  description?: string;
  /** What a test spec tests */
  subject?: { entity: string; key: string };
  /** What a renamed test spec tested before, when it follows a renamed definition */
  previousSubject?: { entity: string; key: string };
  /** Changes that move users or leave the definition out of datafiles */
  hints?: DiffHint[];
  /** What this change means for environments that inherit, when anything */
  inheritance?: InheritanceChange[];
  error?: string;
}

/** A schema a target delivers that now accepts values it rejected before. */
export interface SchemaWidening {
  key: string;
  set?: string;
  /** What lets the values through, such as a higher `maxLength`. */
  reasons: string[];
  /** The targets that deliver it to applications. */
  targets: string[];
}

export interface DefinitionDiff extends DiffSelection {
  warnings: string[];
  /** Delivered schemas that widen, which `--fail-on=widening` fails on. */
  widened: SchemaWidening[];
  summary: { added: number; removed: number; changed: number; renamed: number; errors: number };
  changes: EntityChange[];
  /**
   * Files whose conditions are only written another way that evaluates the same, such as an
   * expression for the tree it builds, which change no definition
   */
  rewritten: string[];
}

export interface DiffOptions {
  from?: string;
  to?: string;
  set?: string;
}

/**
 * A schema as one environment's datafile delivers it, so mutations by
 * environment and under conditions are weighed as applications receive them,
 * or the schema as written when it cannot be built, which lint reports.
 */
function deliveredSchema(
  schema: unknown,
  environment: string | undefined,
  config: ProjectConfig,
  /** The schemas on the same side of the comparison, which a schema that embeds reads. */
  schemas: Record<string, Schema>,
  input = config.schemaInput,
) {
  try {
    // Annotations never decide whether a value passes.
    return toDatafileSchema(
      resolveSchemaEnvironment(schema as Schema, environment, config, schemas),
      { annotations: false, input, schemasByKey: schemas },
    );
  } catch {
    return schema;
  }
}

/** A side's schemas as one environment delivers them, each built once something asks for it. */
function deliveredSchemas(
  schemas: Record<string, Schema>,
  environment: string | undefined,
  config: ProjectConfig,
): Record<string, unknown> {
  const delivered: Record<string, unknown> = {};
  for (const key of Object.keys(schemas)) {
    let built: { schema: unknown } | undefined;
    Object.defineProperty(delivered, key, {
      enumerable: true,
      get: () =>
        (built ||= { schema: deliveredSchema(schemas[key], environment, config, schemas) }).schema,
    });
  }
  return delivered;
}

/**
 * How a change widens what each environment's datafile delivers of one schema,
 * and whether a change that widens one can change the types generated from it.
 */
function describeDeliveredWidening(
  key: string,
  config: ProjectConfig,
  sidesIn: (environment: string | undefined) => Sides,
): { reasons: string[]; types: boolean } {
  let types = false;
  const reasons = describeByEnvironment(config.environments, (environment) => {
    const sides = sidesIn(environment);
    const now = sides.after[key];
    const was = sides.before[key] ?? now;
    const found = describeSchemaWidening(was, now, [], sides);
    if (found.length > 0 && changesTypes(was, now)) types = true;
    return found;
  });
  return { reasons, types };
}

/**
 * The `schemaInput` a configuration file writes as plain values, or undefined
 * where it is worked out in code, since a historical one is never executed.
 */
function writtenSchemaInput(text: string | undefined): SchemaInputConfig | undefined {
  const code = (text ?? "").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  if (!/\bschemaInput\b/.test(code)) return {};
  const written = /\bschemaInput["']?\s*:\s*\{([^{}]*)\}/.exec(code)?.[1];
  if (written === undefined) return undefined;
  const blank = /\bblank["']?\s*:\s*["'](absent|value)["']/.exec(written)?.[1];
  const trim = /\btrim["']?\s*:\s*(true|false)\b/.exec(written)?.[1];
  if ((!blank && /\bblank\b/.test(written)) || (!trim && /\btrim\b/.test(written)))
    return undefined;
  return {
    ...(blank ? { blank: blank as SchemaInputConfig["blank"] } : {}),
    ...(trim ? { trim: trim === "true" } : {}),
  };
}

/** An entity type's plural, as its directory and its test specs' directory name it */
const plural = (entity: string) => (entity === "query" ? "queries" : `${entity}s`);

/** A file that could not be parsed at one endpoint */
class UnparsableFile extends Error {}

/** The first line of a description, short enough for a heading, never cut inside a character */
function headline(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const line = description.trim().split("\n")[0];
  if (!line) return undefined;
  const characters = Array.from(line);
  return characters.length > 80 ? `${characters.slice(0, 79).join("")}…` : line;
}

/** Text with Windows line endings as Unix ones, as Git compares a file checked out with them */
const unixLines = (text: string | undefined) => text?.replace(/\r\n/g, "\n");

export function diffDefinitions(
  rootDirectoryPath: string,
  config: ProjectConfig,
  options: DiffOptions = {},
): DefinitionDiff {
  if (config.adapter !== FilesystemAdapter) {
    diffError("The diff command requires the filesystem datasource adapter.");
  }
  if (options.set !== undefined && !config.sets) {
    diffError("This project does not use sets.");
  }
  const git = new DiffGit(rootDirectoryPath);
  const parser = config.parser as CustomParser;
  // Paths from the repository's root, through the project's own path as Git resolves it, so a
  // project reached through a symbolic link is found in its repository.
  const relative = (directory: string): string => {
    const fromProject = path.relative(rootDirectoryPath, directory);
    const value = path.isAbsolute(fromProject)
      ? fromProject
      : path.posix
          .normalize(`${git.prefix}${fromProject.split(path.sep).join("/")}`)
          .replace(/\/$/, "");
    if (value === ".." || value.startsWith("../") || path.isAbsolute(value)) {
      diffError("All compared definition directories must be inside the Git working tree.");
    }
    return value === "." ? "" : value;
  };
  const configPath = relative(path.join(rootDirectoryPath, CONFIG_MODULE_NAME));
  const prefix = (directory: string) => {
    const value = relative(directory);
    return value ? value + "/" : "";
  };
  const directories = (projectConfig: ProjectConfig) =>
    entities
      .filter((entity) => entity !== "scenario")
      .map((entity) => ({
        entity,
        prefix: prefix(projectConfig[`${plural(entity)}DirectoryPath`]),
      }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
  const roots = config.sets ? [] : directories(config);
  const setsPrefix = config.sets ? prefix(config.setsDirectoryPath) : "";
  // The project's own files: its definition directories, or its sets, and its configuration
  const owned = [
    ...(config.sets
      ? [options.set !== undefined ? `${setsPrefix}${options.set}` : setsPrefix]
      : roots.map((root) => root.prefix)),
    configPath,
  ];
  const pathspecs = owned.some((value) => value === "")
    ? ["."]
    : Array.from(new Set(owned.map((value) => value.replace(/\/$/, ""))));
  // A file that is neither a definition nor the configuration, such as a backup left by a
  // merge tool, is not a change to compare. A symbolic link is, since the comparison reports it.
  const symbolicLink = (file: string) => {
    try {
      return fs.lstatSync(path.join(git.root, file)).isSymbolicLink();
    } catch {
      return false;
    }
  };
  const selection = git.select(
    options.from,
    options.to,
    pathspecs,
    (file) => file === configPath || file.endsWith(`.${parser.extension}`) || symbolicLink(file),
  );
  const beforeFiles = git.files(selection.from, pathspecs);
  const afterFiles = git.files(selection.to, pathspecs);
  const allFiles = [...beforeFiles, ...afterFiles];
  const sets = new Set<string>();
  if (config.sets) {
    for (const file of allFiles) {
      if (file.path.startsWith(setsPrefix)) {
        sets.add(file.path.slice(setsPrefix.length).split("/")[0]);
      }
    }
    if (options.set !== undefined && !sets.has(options.set)) {
      diffError(`Set ${JSON.stringify(options.set)} does not exist in either comparison endpoint.`);
    }
  }
  const setDirectories = Array.from(sets).flatMap((set) =>
    directories(getProjectConfigForSet(config, set)).map((directory) => ({ ...directory, set })),
  );
  function identify(file: GitFile): Entity | undefined {
    if (file.path === configPath) return { entity: "config", key: CONFIG_MODULE_NAME };
    const candidates = config.sets
      ? setDirectories
      : roots.map((root) => ({ ...root, set: undefined }));
    const relevant = candidates.filter(
      (directory) => options.set === undefined || options.set === directory.set,
    );
    if (
      relevant.some(
        (directory) =>
          file.path.startsWith(directory.prefix) || directory.prefix.startsWith(file.path + "/"),
      )
    ) {
      if (file.mode && file.mode !== "100644" && file.mode !== "100755") {
        diffError(`Cannot compare nonregular definition file: ${file.path}`);
      }
      if (!file.mode) {
        try {
          const stat = fs.lstatSync(path.join(git.root, file.path));
          if (stat.isSymbolicLink()) diffError(`Cannot compare symbolic link: ${file.path}`);
          if (stat.isDirectory()) diffError(`Cannot compare a nested Git repository: ${file.path}`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    if (!file.path.endsWith(`.${parser.extension}`)) return undefined;
    for (const directory of candidates) {
      if (!file.path.startsWith(directory.prefix)) continue;
      if (options.set !== undefined && options.set !== directory.set) continue;
      return {
        entity: directory.entity,
        key: file.path
          .slice(directory.prefix.length, -(parser.extension.length + 1))
          .split("/")
          .join(config.namespaceCharacter),
        ...(directory.set ? { set: directory.set } : {}),
      };
    }
    return undefined;
  }
  const identified = new Map<string, Entity>();
  for (const file of allFiles) {
    const entity = identify(file);
    if (entity) identified.set(file.path, entity);
  }

  // Each endpoint's files, read only when needed: the ones that changed, and the schemas and
  // targets a schema change is weighed against.
  const endpoint = (selected: DiffSelection["from"], files: GitFile[]) => ({
    selected,
    files: new Map(files.map((file) => [file.path, file])),
    contents: new Map<string, string>(),
    read: new Set<string>(),
  });
  type Endpoint = ReturnType<typeof endpoint>;
  const before = endpoint(selection.from, beforeFiles);
  const after = endpoint(selection.to, afterFiles);
  const load = (side: Endpoint, paths: string[]) => {
    const missing = paths.filter((file) => side.files.has(file) && !side.read.has(file));
    if (!missing.length) return;
    for (const file of missing) side.read.add(file);
    const contents = git.contents(
      missing.map((file) => side.files.get(file)!),
      side.selected,
    );
    for (const [file, content] of contents) side.contents.set(file, content);
  };
  const changedPaths = git.changed(
    selection.from,
    selection.to,
    beforeFiles,
    afterFiles,
    pathspecs,
  );
  const compared = Array.from(identified.keys())
    .filter((file) => changedPaths.has(file) || file === configPath)
    .sort();
  load(before, compared);
  load(after, compared);

  const result: DefinitionDiff = {
    ...selection,
    warnings: [],
    widened: [],
    summary: { added: 0, removed: 0, changed: 0, renamed: 0, errors: 0 },
    changes: [],
    rewritten: [],
  };
  const view: DiffView = {
    options: { namespaceCharacter: config.namespaceCharacter, input: true },
    expressions: config.conditionExpressions === true,
    stringify: (value) => parser.stringify(value),
  };
  const where = (side: DiffSelection["from"]) =>
    side.commit ? `at ${side.ref}` : "in the working tree";
  const parse = (file: string, content: string | undefined, at: string): unknown => {
    if (content === undefined) return undefined;
    if (file === configPath) return content;
    let value: unknown;
    try {
      value = parser.parse(content, path.join(git.root, file));
      // A serializable snapshot also detects cyclic YAML aliases and normalizes YAML dates.
      value = JSON.parse(JSON.stringify(value));
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new UnparsableFile(`Cannot parse ${file} ${at}: ${reason.replace(/:$/, "")}`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new UnparsableFile(`Cannot parse ${file} ${at}: it is not a definition object.`);
    }
    return value;
  };
  /** A file's value at one endpoint, or undefined when it is missing or does not parse */
  const valueOf = (side: Endpoint, file: string): unknown => {
    load(side, [file]);
    try {
      return parse(file, side.contents.get(file), where(side.selected));
    } catch (error) {
      if (error instanceof UnparsableFile) return undefined;
      throw error;
    }
  };
  const widened: Array<{ key: string; set?: string; reasons: string[]; types: boolean }> = [];
  /**
   * Adds why a schema widens, to what its own file's change already says, and
   * whether a reason can change the types generated from it.
   */
  const widens = (key: string, set: string | undefined, reasons: string[], types: boolean) => {
    if (!reasons.length) return;
    const known = widened.find((each) => each.key === key && each.set === set);
    if (known) {
      known.reasons.push(...reasons);
      known.types ||= types;
    } else widened.push({ key, set, reasons, types });
  };
  const configOf = (set: string | undefined) =>
    set === undefined ? config : getProjectConfigForSet(config, set);
  // Each set's schemas on both sides, as the builder reads them, for schemas that embed others.
  const schemaSides = new Map<
    string | undefined,
    { before: Record<string, Schema>; after: Record<string, Schema> }
  >();
  const schemasOn = (set: string | undefined) => {
    let sides = schemaSides.get(set);
    if (!sides) {
      sides = { before: {}, after: {} };
      const files = Array.from(identified)
        .filter(([, entity]) => entity.entity === "schema" && entity.set === set)
        .map(([file]) => file);
      load(before, files);
      load(after, files);
      for (const file of files) {
        const key = identified.get(file)!.key;
        const previous = valueOf(before, file);
        const next = valueOf(after, file);
        if (previous) sides.before[key] = withBuiltConditions("schema", previous, view) as Schema;
        if (next) sides.after[key] = withBuiltConditions("schema", next, view) as Schema;
      }
      schemaSides.set(set, sides);
    }
    return sides;
  };
  /** Schemas whose files changed, by set, to weigh them, and those that embed or refer to them. */
  const changedSchemas: Array<{ key: string; set?: string; kind: EntityChange["kind"] }> = [];
  /** The signatures of added and removed definitions' values, to find renames among them */
  const signatures = new Map<EntityChange, string>();
  /** Added and removed definitions' values as compared, for test specs that follow a rename */
  const meanings = new Map<EntityChange, unknown>();
  for (const file of compared) {
    // the configuration compares as text, whatever line endings its checkout has
    const text = (content: string | undefined) =>
      file === configPath ? unixLines(content) : content;
    const previousContent = text(before.contents.get(file));
    const nextContent = text(after.contents.get(file));
    if (previousContent === nextContent) continue;
    const entity = { ...identified.get(file)! };
    let previous: unknown;
    let next: unknown;
    try {
      previous = parse(file, previousContent, where(selection.from));
      next = parse(file, nextContent, where(selection.to));
    } catch (error) {
      if (!(error instanceof UnparsableFile)) throw error;
      result.summary.errors++;
      result.changes.push({
        ...entity,
        file,
        kind: "error",
        error: error.message,
        changes: [],
        details: [],
      });
      continue;
    }
    const kind =
      previousContent === undefined ? "added" : nextContent === undefined ? "removed" : "changed";
    const changes: ValueChange[] =
      kind === "added"
        ? [{ path: "", kind, after: next }]
        : kind === "removed"
          ? [{ path: "", kind, before: previous }]
          : compareValues(previous, next);
    if (!changes.length) continue;
    if (
      kind === "changed" &&
      !compareValues(
        withMeaning(entity.entity, previous, view),
        withMeaning(entity.entity, next, view),
      ).length
    ) {
      result.rewritten.push(file);
      continue;
    }
    if (entity.entity === "test" && isScenarioSpec(next ?? previous)) {
      entity.entity = "scenario";
    }
    if (entity.entity === "schema") changedSchemas.push({ key: entity.key, set: entity.set, kind });
    const change: EntityChange = { ...entity, file, kind, changes, details: [] };
    const subject = subjectOf(entity.entity, next ?? previous);
    if (subject) change.subject = subject;
    if (entity.entity === "config") {
      change.details = [
        {
          label: "",
          kind: "changed",
          lines: lineDiff(lines(previous), lines(next)),
        },
      ];
    } else if (kind === "changed") {
      change.details = describeDefinitionChanges(entity.entity, previous, next, view);
      const hints = describeHints(entity.entity, previous, next, config.defaultBucketBy);
      if (hints.length) change.hints = hints;
    } else {
      const value = (next ?? previous) as Record<string, unknown>;
      const description = headline(value.description);
      if (description) change.description = description;
      // A removed definition is named only. An added one is written out in words.
      if (kind === "added") change.details = describeDefinition(entity.entity, next, kind, view);
      const meaning = withMeaning(entity.entity, value, view);
      meanings.set(change, meaning);
      signatures.set(change, signature(entity.entity, meaning));
    }
    const inheritance = describeInheritanceChanges(
      entity.entity,
      previous,
      next,
      config.inheritEnvironments,
    );
    if (inheritance.length) change.inheritance = inheritance;
    result.changes.push(change);
  }
  result.changes = findRenames(result.changes, signatures, meanings);
  for (const change of result.changes) {
    if (change.kind !== "error") result.summary[change.kind]++;
  }
  const fileOf = new Map(
    Array.from(identified).map(([file, { entity, key, set }]) => [
      `${entity}\u0000${set ?? ""}\u0000${key}`,
      file,
    ]),
  );
  const readSide = (side: Endpoint, set: string | undefined): ReadSide => {
    const read = new Map<string, SchemaNode | undefined>();
    const find = (entity: "variable" | "feature") => (key: string) => {
      const id = `${entity}\u0000${set ?? ""}\u0000${key}`;
      if (!read.has(id)) {
        const file = fileOf.get(id);
        const value = file === undefined ? undefined : valueOf(side, file);
        read.set(id, value && (withBuiltConditions(entity, value, view) as SchemaNode));
      }
      return read.get(id);
    };
    return { variable: find("variable"), feature: find("feature") };
  };
  const sources = result.changes.filter(
    ({ entity, kind }) => kind === "changed" && (entity === "variable" || entity === "feature"),
  );
  for (const set of new Set([...changedSchemas, ...sources].map((changed) => changed.set))) {
    const schemas = schemasOn(set);
    const setConfig = configOf(set);
    const reads = { before: readSide(before, set), after: readSide(after, set) };
    const known = new Map<string | undefined, Sides>();
    const sidesIn = (environment: string | undefined) => {
      let sides = known.get(environment);
      if (!sides) {
        sides = sidesOf(
          deliveredSchemas(schemas.before, environment, setConfig),
          deliveredSchemas(schemas.after, environment, setConfig),
          (node) => readsChanged(node, reads, environment, setConfig),
        );
        known.set(environment, sides);
      }
      return sides;
    };
    const weigh = (key: string) => {
      const { reasons, types } = describeDeliveredWidening(key, setConfig, sidesIn);
      widens(key, set, reasons, types);
    };
    const changed = changedSchemas.filter((each) => each.set === set);
    const changedKeys = new Set(changed.map(({ key }) => key));
    for (const { key, kind } of changed) if (kind === "changed") weigh(key);
    for (const [key, root] of Object.entries(schemas.after)) {
      if (changedKeys.has(key)) continue;
      // A schema that embeds a changed schema changes with it, in the environments that embed it,
      // though its own file did not change.
      const embedsChanged =
        hasEmbed(root) &&
        [root, schemas.before[key]].some((side) =>
          getEmbeddedSchemas(side).some((embedded) => changedKeys.has(embedded)),
        );
      // A value that matched two branches can match one once what either refers to takes less.
      if (embedsChanged || JSON.stringify(root).includes('"oneOf"')) weigh(key);
    }
    // A schema whose limits are read from a variable changes with it too.
    if (!sources.some((change) => change.set === set)) continue;
    for (const key of Object.keys(schemas.after)) {
      if (!schemas.before[key]) continue;
      let types = false;
      const reasons = describeByEnvironment(setConfig.environments, (environment) => {
        const sides = sidesIn(environment);
        const weighed = weighReadWidening(
          [sides.before[key], sides.after[key]],
          reads,
          environment,
          setConfig,
        );
        if (weighed.some((each) => each.types)) types = true;
        return weighed.map(({ reason }) => reason);
      });
      widens(key, set, reasons, types);
    }
  }
  // So does every schema when the project reads what people enter in another way.
  const [wasInput, nowInput] = [before, after].map((side) =>
    writtenSchemaInput(side.contents.get(configPath)),
  );
  if (wasInput && nowInput) {
    const inputs = [wasInput, nowInput].map((input) => ({ ...DEFAULT_SCHEMA_INPUT, ...input }));
    const changed = compareValues(inputs[0], inputs[1]).length > 0;
    const sets = Array.from(identified.values(), ({ entity, set }) => ({ entity, set }));
    for (const set of changed
      ? new Set(sets.filter(({ entity }) => entity === "schema").map((each) => each.set))
      : []) {
      const schemas = schemasOn(set);
      const setConfig = configOf(set);
      for (const [key, root] of Object.entries(schemas.after)) {
        const reasons = describeByEnvironment(setConfig.environments, (environment) => {
          const [was, now] = inputs.map((input) =>
            deliveredSchema(root, environment, setConfig, schemas.after, input),
          );
          return describeInputWidening(was, now);
        });
        // How a field reads what people enter is in no type.
        widens(key, set, reasons, false);
      }
    }
  }
  // A delivered schema is a contract with the applications that load it. Values its old version
  // rejected may now pass, which code compiled against its old types may not expect. Some reasons
  // are changes nobody can weigh from the definitions, such as another pattern.
  if (widened.length) {
    const delivered = (set: string | undefined) => {
      const schemas: Record<string, Schema> = {};
      const targets: Array<Target & { key: string }> = [];
      const files = Array.from(identified).filter(
        ([, entity]) =>
          entity.set === set && (entity.entity === "schema" || entity.entity === "target"),
      );
      load(
        after,
        files.map(([file]) => file),
      );
      for (const [file, entity] of files) {
        const value = valueOf(after, file);
        if (!value) continue;
        if (entity.entity === "schema") schemas[entity.key] = value as Schema;
        else targets.push({ ...(value as Target), key: entity.key });
      }
      return { schemas, targets };
    };
    const deliveredBySet = new Map<string | undefined, ReturnType<typeof delivered>>();
    for (const { key, set, reasons, types } of widened) {
      if (!deliveredBySet.has(set)) deliveredBySet.set(set, delivered(set));
      const { schemas, targets } = deliveredBySet.get(set)!;
      const keys = Object.keys(schemas);
      const deliveringKeys = targets
        .filter((target) => getTargetSchemaKeys(target, keys, schemas).includes(key))
        .map((target) => target.key);
      const delivering = deliveringKeys.map((target) => `"${target}"`);
      if (!delivering.length) continue;
      result.widened.push({ key, ...(set ? { set } : {}), reasons, targets: deliveringKeys });
      // A limit, a pattern or an issue is in no generated type, so regenerating would change nothing.
      const advice = types
        ? "Regenerate their types and release them before this change."
        : "Their generated types stay the same, so check what the code does with such values before this change.";
      result.warnings.push(
        `Schema "${key}"${set ? ` in set "${set}"` : ""} may now accept values it rejected before: ${reasons.join(", ")}. ${delivering.length === 1 ? "Target" : "Targets"} ${listed(delivering)} ${delivering.length === 1 ? "delivers" : "deliver"} it to applications, whose code may not expect them. ${advice}`,
      );
    }
  }
  const currentConfig = git
    .contents([{ path: configPath }], { ref: "working-tree" })
    .get(configPath);
  const configs = [before.contents.get(configPath), after.contents.get(configPath)].map(unixLines);
  if (configs[0] !== configs[1] || configs[0] !== unixLines(currentConfig)) {
    result.warnings.push(
      "Compared or current project configuration differs. Definitions are compared using the current parser and directory layout; historical layouts may contain additional files. Review configuration and directory moves with git diff. Historical configuration is not executed.",
    );
  }
  return result;
}

const lines = (text: unknown) =>
  typeof text === "string" ? text.replace(/\n$/, "").split("\n") : [];

/** A value as text, the same for equal values whatever order their keys are written in */
function signature(entity: string, value: unknown): string {
  const sorted = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(sorted)
      : item !== null && typeof item === "object"
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, sorted((item as Record<string, unknown>)[key])]),
          )
        : item;
  return `${entity}\u0000${JSON.stringify(sorted(value))}`;
}

/**
 * A definition removed and another of its type added with the same value is one renamed, or
 * moved to another set. Only exact pairs count: a value matching several stays added and
 * removed. Definitions are grouped by their value's signature, so a directory of thousands
 * moved is matched in one pass.
 */
function findRenames(
  changes: EntityChange[],
  signatures: Map<EntityChange, string>,
  meanings: Map<EntityChange, unknown>,
): EntityChange[] {
  const byValue = new Map<string, { removed: EntityChange[]; added: EntityChange[] }>();
  for (const change of changes) {
    if (change.kind !== "added" && change.kind !== "removed") continue;
    const id = signatures.get(change)!;
    const sides = byValue.get(id) ?? { removed: [], added: [] };
    sides[change.kind].push(change);
    byValue.set(id, sides);
  }
  // each change a rename replaces, by the rename, or by nothing for the removed side
  const replaced = new Map<EntityChange, EntityChange | undefined>();
  for (const { removed, added } of byValue.values()) {
    if (removed.length !== 1 || added.length !== 1) continue;
    const [previous] = removed;
    const [next] = added;
    const renamed: EntityChange = {
      entity: next.entity,
      key: next.key,
      ...(next.set !== undefined ? { set: next.set } : {}),
      file: next.file,
      kind: "renamed",
      previousKey: previous.key,
      previousFile: previous.file,
      ...(previous.set !== undefined ? { previousSet: previous.set } : {}),
      changes: [],
      details: [],
    };
    const hints = previous.key !== next.key ? describeRenameHints(next.entity) : [];
    if (hints.length) renamed.hints = hints;
    replaced.set(next, renamed);
    replaced.set(previous, undefined);
  }
  // A test spec renamed with the definition it tests, and changed only to name it, follows
  // that rename: removed, it reads the same as the one added once its subject's key is the
  // new one.
  const renamedTo = new Map<string, string>();
  for (const [change, renamed] of replaced) {
    if (renamed && renamed.previousKey !== renamed.key && change.kind === "added") {
      renamedTo.set(
        `${renamed.entity}\u0000${renamed.set ?? ""}\u0000${renamed.previousKey}`,
        renamed.key,
      );
    }
  }
  if (renamedTo.size) {
    const unpaired = (kind: "added" | "removed") =>
      changes.filter(
        (change) => change.entity === "test" && change.kind === kind && !replaced.has(change),
      );
    const added = new Map<string, EntityChange[]>();
    for (const change of unpaired("added")) {
      const id = signatures.get(change)!;
      added.set(id, [...(added.get(id) ?? []), change]);
    }
    for (const previous of unpaired("removed")) {
      const subject = previous.subject;
      const key =
        subject &&
        renamedTo.get(`${subject.entity}\u0000${previous.set ?? ""}\u0000${subject.key}`);
      const value = meanings.get(previous);
      if (!subject || !key || !value || typeof value !== "object") continue;
      const followed = signature("test", { ...(value as object), [subject.entity]: key });
      const candidates = added.get(followed) ?? [];
      if (candidates.length !== 1) continue;
      const [next] = candidates;
      replaced.set(next, {
        entity: next.entity,
        key: next.key,
        ...(next.set !== undefined ? { set: next.set } : {}),
        file: next.file,
        kind: "renamed",
        previousKey: previous.key,
        previousFile: previous.file,
        ...(previous.set !== undefined ? { previousSet: previous.set } : {}),
        subject: { entity: subject.entity, key },
        previousSubject: subject,
        changes: [],
        details: [],
      });
      replaced.set(previous, undefined);
      added.delete(followed);
    }
  }
  return changes.flatMap((change) => {
    if (!replaced.has(change)) return [change];
    const renamed = replaced.get(change);
    return renamed ? [renamed] : [];
  });
}

/** Entity types as the report names them, in the order its closing line counts them */
const ENTITY_WORDS: Record<EntityType, [string, string]> = {
  feature: ["feature", "features"],
  variable: ["variable", "variables"],
  segment: ["segment", "segments"],
  attribute: ["attribute", "attributes"],
  schema: ["schema", "schemas"],
  target: ["target", "targets"],
  query: ["query", "queries"],
  test: ["test spec", "test specs"],
  scenario: ["scenario", "scenarios"],
  config: ["configuration", "configurations"],
};

const KIND_WORDS: Record<EntityChange["kind"], string> = {
  added: "added",
  changed: "changed",
  renamed: "renamed",
  removed: "removed",
  error: "could not be compared",
};

/** A list in words: a, b and c */
function listed(items: string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The closing line, counting by type and kind in words: "2 features changed and 1 removed.
 * 1 segment and 1 target changed."
 */
export function describeSummary(changes: EntityChange[]): string {
  const counts = new Map<EntityType, Map<EntityChange["kind"], number>>();
  for (const change of changes) {
    const byKind = counts.get(change.entity) ?? new Map();
    byKind.set(change.kind, (byKind.get(change.kind) ?? 0) + 1);
    counts.set(change.entity, byKind);
  }
  const count = (entity: EntityType, number: number) =>
    `${number} ${ENTITY_WORDS[entity][number === 1 ? 0 : 1]}`;
  const sentences: string[] = [];
  // Types changed in only one way share a sentence: 1 segment and 1 target changed.
  const single = new Map<EntityChange["kind"], string[]>();
  for (const entity of Object.keys(ENTITY_WORDS) as EntityType[]) {
    const byKind = counts.get(entity);
    if (!byKind) continue;
    const kinds = (Object.keys(KIND_WORDS) as Array<EntityChange["kind"]>).filter((kind) =>
      byKind.has(kind),
    );
    if (kinds.length === 1) {
      const [kind] = kinds;
      single.set(kind, [...(single.get(kind) ?? []), count(entity, byKind.get(kind)!)]);
      continue;
    }
    const [first, ...rest] = kinds;
    sentences.push(
      `${listed([
        `${count(entity, byKind.get(first)!)} ${KIND_WORDS[first]}`,
        ...rest.map((kind) => `${byKind.get(kind)} ${KIND_WORDS[kind]}`),
      ])}.`,
    );
  }
  for (const [kind, items] of single) sentences.push(`${listed(items)} ${KIND_WORDS[kind]}.`);
  return sentences.join(" ");
}

/** A commit as the header names it: its short hash */
const short = (commit?: string) => (commit ? ` (${commit.slice(0, 7)})` : "");

/** What was compared, in words */
export function describeSelection(result: DiffSelection): string {
  const name = (endpoint: DiffSelection["from"]) =>
    endpoint.commit ? `${endpoint.ref}${short(endpoint.commit)}` : "the working tree";
  switch (result.reason) {
    case "uncommitted":
      return `Uncommitted changes, compared with HEAD${short(result.from.commit)}`;
    case "branch": {
      const branch = result.branch ?? `HEAD${short(result.to.commit)}`;
      const primary = result.defaultBranch ?? result.from.ref;
      return result.mergeBase
        ? `Changes on ${branch} since it branched from ${primary}${short(result.mergeBase)}`
        : `Changes on ${branch}, compared with ${primary}${short(result.from.commit)}`;
    }
    case "upstream":
      return `Unpushed changes on ${result.branch}, compared with ${result.upstream}${short(result.from.commit)}`;
    case "primary":
      return `Nothing to compare on ${result.defaultBranch ?? "the primary branch"}. Pass --from to compare with an earlier commit.`;
    default:
      return `Changes from ${name(result.from)} to ${name(result.to)}`;
  }
}

/** What a test spec tests, from its value */
function subjectOf(entity: EntityType, value: unknown): EntityChange["subject"] {
  if (entity !== "test" || !value || typeof value !== "object") return undefined;
  for (const type of ["feature", "segment", "variable", "schema"]) {
    const key = (value as Record<string, unknown>)[type];
    if (typeof key === "string") return { entity: type, key };
  }
  return undefined;
}

/**
 * An entity as its heading names it: a test spec by what it tests, with its file's key when
 * that is not the usual one, and a scenario by its file without `scenarios` and `.spec`
 */
/** A test spec's key as its subject names it, such as features.checkout.spec */
const usualSpecKey = (
  { entity, key }: { entity: string; key: string },
  namespaceCharacter: string,
) => `${plural(entity)}${namespaceCharacter}${key}.spec`;

/**
 * A renamed test spec that followed the definition it tests, with both its files named after
 * that definition, so its heading names the definition, not its files
 */
function followsSubject(change: EntityChange, namespaceCharacter: string): boolean {
  return (
    change.kind === "renamed" &&
    !!change.previousSubject &&
    !!change.subject &&
    change.previousKey === usualSpecKey(change.previousSubject, namespaceCharacter) &&
    change.key === usualSpecKey(change.subject, namespaceCharacter)
  );
}

function entityName(change: EntityChange, namespaceCharacter: string): string {
  const set = (value?: string) => (value !== undefined ? ` (set ${value})` : "");
  const plain = (key: string) => {
    if (change.entity !== "scenario") return key;
    const withoutSpec = key.replace(/\.spec$/, "");
    const prefix = `scenarios${namespaceCharacter}`;
    return withoutSpec.startsWith(prefix) ? withoutSpec.slice(prefix.length) : withoutSpec;
  };
  if (followsSubject(change, namespaceCharacter)) {
    const { entity, key } = change.previousSubject!;
    return `for ${entity} ${key}${set(change.previousSet)}`;
  }
  if (change.kind === "renamed") return `${plain(change.previousKey!)}${set(change.previousSet)}`;
  const describedAs = change.description ? `: ${change.description}` : "";
  if (change.subject) {
    const { entity, key } = change.subject;
    const file =
      change.key === usualSpecKey(change.subject, namespaceCharacter) ? "" : `${change.key} `;
    return `${file}for ${entity} ${key}${set(change.set)}`;
  }
  return `${plain(change.key)}${set(change.set)}${describedAs}`;
}

export function formatDefinitionDiff(
  result: DefinitionDiff,
  style: DiffStyle = textStyle(),
  namespaceCharacter = ".",
): string {
  const output = [style.comparing(describeSelection(result))];
  if (result.aheadOfDefault) {
    const commits = result.aheadOfDefault === 1 ? "1 commit" : `${result.aheadOfDefault} commits`;
    output.push(
      ...style.note(
        `This branch also has ${commits} since ${result.defaultBranch}. Run featurevisor diff --from=${result.mergeBase ? result.mergeBase.slice(0, 7) : result.defaultBranch} to include them.`,
      ),
    );
  }
  for (const warning of result.warnings) output.push(...style.warning(warning));
  if (result.rewritten.length) {
    const count = result.rewritten.length;
    output.push(
      ...style.note(
        `Conditions written another way that evaluates the same, in ${count} ${count === 1 ? "file" : "files"}: ${result.rewritten.slice(0, 5).join(", ")}${count > 5 ? ` and ${count - 5} more` : ""}`,
      ),
    );
  }
  if (!result.changes.length) {
    if (result.reason !== "primary") {
      output.push(
        style.context(
          "No definition changes. Comments, formatting and key order are not compared.",
        ),
      );
    }
    return output.join("\n");
  }
  for (const change of result.changes) {
    const type = ENTITY_WORDS[change.entity][0];
    const name = entityName(change, namespaceCharacter);
    const renamedTo =
      change.kind === "renamed"
        ? `${followsSubject(change, namespaceCharacter) ? change.subject!.key : change.key}${change.set !== undefined ? ` (set ${change.set})` : ""}`
        : undefined;
    const kind = change.kind === "error" ? "broken" : change.kind;
    output.push("", style.heading(kind, type, name, renamedTo));
    if (change.error) output.push(style.error("  ", change.error));
    output.push(
      ...(change.kind === "added"
        ? formatDefinition(change.details, change.kind, style)
        : formatDetails(change.details, style)),
    );
    for (const hint of change.hints || []) output.push(style.hint("  ", hint.message));
    for (const inheritance of change.inheritance || []) {
      output.push(style.inheritance("  ", formatInheritanceChange(inheritance)));
    }
  }
  output.push("", style.context(describeSummary(result.changes)));
  return output.join("\n");
}

export const diffPlugin: Plugin = {
  command: "diff",
  description: "Compare authored definitions using Git history",
  examples: [
    {
      command: "diff",
      description: "Compare local changes, or the current branch with the primary branch",
    },
    { command: "diff --from=main --to=HEAD", description: "Compare two Git commit references" },
    {
      command: "diff --from=HEAD --to=working-tree --json",
      description: "Compare uncommitted definitions as JSON",
    },
    {
      command: "diff --from=main --to=HEAD --format=diff",
      description: "Compare for a diff code block, to colour lines in a comment",
    },
    {
      command: "diff --from=main --to=HEAD --fail-on=widening",
      description: "Exit with 1 when a schema a target delivers now accepts values it rejected",
    },
  ],
  handler: async ({ rootDirectoryPath, projectConfig, parsed }) => {
    // Errors exit with 2, as fmt's and query's do, which leaves 1 to mean changes were found.
    let result: DefinitionDiff;
    try {
      if (parsed.format === "diff" && parsed.json) {
        diffError("--format=diff cannot be used with --json. Choose one output.");
      }
      result = diffDefinitions(rootDirectoryPath, projectConfig, {
        from: parsed.from,
        to: parsed.to,
        set: parsed.set,
      });
    } catch (error) {
      console.error(
        formatFeaturevisorCLIError(error, { json: !!parsed.json, pretty: !!parsed.pretty }),
      );
      return 2;
    }
    if (parsed.json) {
      console.log(JSON.stringify(result, null, parsed.pretty ? 2 : undefined));
    } else {
      const style =
        parsed.format === "diff"
          ? diffStyle
          : textStyle(!!process.stdout.isTTY && !process.env.NO_COLOR);
      console.log(formatDefinitionDiff(result, style, projectConfig.namespaceCharacter));
    }
    // A definition that could not be compared fails the command, after the rest is reported.
    if (result.summary.errors > 0) return 2;
    // A gate in CI: a delivered schema that widens fails the step, for a required review to override.
    if (parsed.failOn === "widening" && result.widened.length > 0) return 1;
    return 0;
  },
};
