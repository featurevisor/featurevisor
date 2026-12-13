import path from "node:path";
import fs from "node:fs";
import type { CustomParser } from "@featurevisor/parsers";
import type { Schema, Target } from "@featurevisor/types";
import type { Plugin } from "../cli";
import { CONFIG_MODULE_NAME, getProjectConfigForSet, type ProjectConfig } from "../config";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { compareValues, type ValueChange } from "./compare";
import { withBuiltConditions, type ConditionsView } from "./conditions";
import {
  describeDefinitionChanges,
  describeInheritanceChanges,
  formatDetails,
  formatInheritanceChange,
  type DiffDetail,
  type InheritanceChange,
} from "./details";
import { diffStyle, textStyle, type DiffStyle } from "./style";
import { DiffGit, diffError, type DiffSelection, type GitFile } from "./git";
import { isScenarioSpec } from "../datasource/testSpecs";
import { getTargetSchemaKeys } from "../targeting";
import { describeEnvironmentsWidening } from "./schemaWidening";
import { resolveSchemaEnvironment, toDatafileSchema } from "../builder/schemas";
import { getEmbeddedSchemas, hasEmbed } from "../schemaNodes";

const entities = [
  "feature",
  "variable",
  "segment",
  "attribute",
  "schema",
  "target",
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
  kind: "added" | "removed" | "changed";
  changes: ValueChange[];
  details: DiffDetail[];
  /** What this change means for environments that inherit, when anything */
  inheritance?: InheritanceChange[];
}

export interface DefinitionDiff extends DiffSelection {
  warnings: string[];
  summary: { added: number; removed: number; changed: number };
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
) {
  try {
    // Annotations never decide whether a value passes.
    return toDatafileSchema(
      resolveSchemaEnvironment(schema as Schema, environment, config, schemas),
      { annotations: false },
    );
  } catch {
    return schema;
  }
}

/** How a schema change widens what each environment's datafile delivers. */
function describeDeliveredWidening(
  before: unknown,
  after: unknown,
  config: ProjectConfig,
  sides: { before: Record<string, Schema>; after: Record<string, Schema> },
) {
  return describeEnvironmentsWidening(config.environments, (environment) => [
    deliveredSchema(before, environment, config, sides.before),
    deliveredSchema(after, environment, config, sides.after),
  ]);
}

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
  const relative = (directory: string): string => {
    const value = path.relative(git.root, directory).split(path.sep).join("/");
    if (value === ".." || value.startsWith("../") || path.isAbsolute(value)) {
      diffError("All compared definition directories must be inside the Git working tree.");
    }
    return value;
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
        prefix: prefix(projectConfig[`${entity}sDirectoryPath`]),
      }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
  const roots = config.sets ? [] : directories(config);
  const setsPrefix = config.sets ? prefix(config.setsDirectoryPath) : "";
  const selection = git.select(options.from, options.to);
  const beforeFiles = git.files(selection.from);
  const afterFiles = git.files(selection.to);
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
  const before = git.contents(
    beforeFiles.filter((file) => identified.has(file.path)),
    selection.from,
  );
  const after = git.contents(
    afterFiles.filter((file) => identified.has(file.path)),
    selection.to,
  );
  const result: DefinitionDiff = {
    ...selection,
    warnings: [],
    summary: { added: 0, removed: 0, changed: 0 },
    changes: [],
    rewritten: [],
  };
  const view: ConditionsView = {
    options: { namespaceCharacter: config.namespaceCharacter, input: true },
    expressions: config.conditionExpressions === true,
  };
  const parse = (file: string, content: string | undefined, endpoint: string): unknown => {
    if (content === undefined) return undefined;
    if (file === configPath) return content;
    try {
      const value = parser.parse(content, path.join(git.root, file));
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        diffError("Expected a definition object.");
      }
      // A serializable snapshot also detects cyclic YAML aliases and normalizes YAML dates.
      return JSON.parse(JSON.stringify(value));
    } catch {
      diffError(
        `Cannot parse ${file} at ${endpoint}. Fix the definition or check the configured parser.`,
      );
    }
  };
  const widened: Array<{ key: string; set?: string; reasons: string[] }> = [];
  // Each set's schemas on both sides, as the builder reads them, for schemas that embed others.
  const schemaSides = new Map<
    string | undefined,
    { before: Record<string, Schema>; after: Record<string, Schema> }
  >();
  const schemasOn = (set: string | undefined) => {
    let sides = schemaSides.get(set);
    if (!sides) {
      sides = { before: {}, after: {} };
      for (const [file, entity] of identified) {
        if (entity.entity !== "schema" || entity.set !== set) continue;
        if (before.has(file))
          sides.before[entity.key] = withBuiltConditions(
            "schema",
            parse(file, before.get(file), selection.from.ref),
            view,
          ) as Schema;
        if (after.has(file))
          sides.after[entity.key] = withBuiltConditions(
            "schema",
            parse(file, after.get(file), selection.to.ref),
            view,
          ) as Schema;
      }
      schemaSides.set(set, sides);
    }
    return sides;
  };
  /** Schemas whose files changed, by set, to find the schemas that embed them. */
  const changedSchemas: Array<{ key: string; set?: string }> = [];
  for (const file of Array.from(identified.keys()).sort()) {
    if (before.get(file) === after.get(file)) continue;
    const previous = parse(file, before.get(file), selection.from.ref);
    const next = parse(file, after.get(file), selection.to.ref);
    const kind = !before.has(file) ? "added" : !after.has(file) ? "removed" : "changed";
    const changes: ValueChange[] =
      kind === "added"
        ? [{ path: "", kind, after: next }]
        : kind === "removed"
          ? [{ path: "", kind, before: previous }]
          : compareValues(previous, next);
    if (!changes.length) continue;
    const entity = { ...identified.get(file)! };
    if (
      kind === "changed" &&
      !compareValues(
        withBuiltConditions(entity.entity, previous, view),
        withBuiltConditions(entity.entity, next, view),
      ).length
    ) {
      result.rewritten.push(file);
      continue;
    }
    result.summary[kind]++;
    if (entity.entity === "test" && isScenarioSpec(next ?? previous)) {
      entity.entity = "scenario";
    }
    if (entity.entity === "schema") changedSchemas.push({ key: entity.key, set: entity.set });
    if (entity.entity === "schema" && kind === "changed") {
      const reasons = describeDeliveredWidening(
        withBuiltConditions("schema", previous, view),
        withBuiltConditions("schema", next, view),
        entity.set === undefined ? config : getProjectConfigForSet(config, entity.set),
        schemasOn(entity.set),
      );
      if (reasons.length) widened.push({ key: entity.key, set: entity.set, reasons });
    }
    const inheritance = describeInheritanceChanges(
      entity.entity,
      previous,
      next,
      config.inheritEnvironments,
    );
    result.changes.push({
      ...entity,
      file,
      kind,
      changes,
      details: describeDefinitionChanges(entity.entity, previous, next, view),
      ...(inheritance.length > 0 ? { inheritance } : {}),
    });
  }
  // A schema that embeds a changed schema changes with it, in the environments that embed it,
  // though its own file did not change.
  const changedKeys = new Set(changedSchemas.map(({ key, set }) => `${set ?? ""}\u0000${key}`));
  for (const set of new Set(changedSchemas.map((changed) => changed.set))) {
    const sides = schemasOn(set);
    for (const [key, root] of Object.entries(sides.after)) {
      if (changedKeys.has(`${set ?? ""}\u0000${key}`) || !hasEmbed(root)) continue;
      const embedsChanged = [root, sides.before[key]].some((side) =>
        getEmbeddedSchemas(side).some((embedded) =>
          changedKeys.has(`${set ?? ""}\u0000${embedded}`),
        ),
      );
      if (!embedsChanged) continue;
      const reasons = describeDeliveredWidening(
        sides.before[key] ?? root,
        root,
        set === undefined ? config : getProjectConfigForSet(config, set),
        sides,
      );
      if (reasons.length) widened.push({ key, set, reasons });
    }
  }
  // A delivered schema is a contract with the applications that load it. Values its old
  // version rejected now pass, which code compiled against its old types may not expect.
  if (widened.length) {
    const delivered = (set: string | undefined) => {
      const schemas: Record<string, Schema> = {};
      const targets: Array<Target & { key: string }> = [];
      for (const [file, entity] of identified) {
        if (entity.set !== set || !after.has(file)) continue;
        if (entity.entity === "schema") {
          schemas[entity.key] = parse(file, after.get(file), selection.to.ref) as Schema;
        } else if (entity.entity === "target") {
          targets.push({
            ...(parse(file, after.get(file), selection.to.ref) as Target),
            key: entity.key,
          });
        }
      }
      return { schemas, targets };
    };
    const deliveredBySet = new Map<string | undefined, ReturnType<typeof delivered>>();
    for (const { key, set, reasons } of widened) {
      if (!deliveredBySet.has(set)) deliveredBySet.set(set, delivered(set));
      const { schemas, targets } = deliveredBySet.get(set)!;
      const keys = Object.keys(schemas);
      const delivering = targets
        .filter((target) => getTargetSchemaKeys(target, keys, schemas).includes(key))
        .map((target) => `"${target.key}"`);
      if (!delivering.length) continue;
      result.warnings.push(
        `Schema "${key}"${set ? ` in set "${set}"` : ""} now accepts values it rejected before: ${reasons.join(", ")}. Target ${delivering.join(", ")} delivers it to applications, whose code may not expect them. Regenerate their types and release them before this change.`,
      );
    }
  }
  const currentConfig = git
    .contents([{ path: configPath }], { ref: "working-tree" })
    .get(configPath);
  if (
    before.get(configPath) !== after.get(configPath) ||
    before.get(configPath) !== currentConfig
  ) {
    result.warnings.push(
      "Compared or current project configuration differs. Definitions are compared using the current parser and directory layout; historical layouts may contain additional files. Review configuration and directory moves with git diff. Historical configuration is not executed.",
    );
  }
  return result;
}

export function formatDefinitionDiff(
  result: DefinitionDiff,
  style: DiffStyle = textStyle(),
): string {
  const lines = [style.comparing(`Comparing ${result.from.ref} → ${result.to.ref}`)];
  for (const warning of result.warnings) lines.push(...style.warning(warning));
  if (result.rewritten.length) {
    const count = result.rewritten.length;
    lines.push(
      ...style.note(
        `Conditions written another way that evaluates the same, in ${count} ${count === 1 ? "file" : "files"}: ${result.rewritten.slice(0, 5).join(", ")}${count > 5 ? ` and ${count - 5} more` : ""}`,
      ),
    );
  }
  if (!result.changes.length) {
    lines.push(
      style.context(
        result.reason === "primary"
          ? "No changes on the primary branch."
          : "No definition changes.",
      ),
    );
    return lines.join("\n");
  }
  for (const entity of result.changes) {
    lines.push(
      "",
      style.heading(
        entity.kind,
        entity.entity,
        `${entity.key}${entity.set ? ` (set: ${entity.set})` : ""}`,
      ),
    );
    if (entity.entity === "config") {
      lines.push(style.context(`  ${entity.kind}: ${entity.file}`));
      continue;
    }
    lines.push(...formatDetails(entity.details, style));
    for (const change of entity.inheritance || []) {
      lines.push(style.inheritance("  ", formatInheritanceChange(change)));
    }
  }
  lines.push(
    "",
    style.context(
      `${result.summary.added} added, ${result.summary.changed} changed, ${result.summary.removed} removed`,
    ),
  );
  return lines.join("\n");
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
  ],
  handler: async ({ rootDirectoryPath, projectConfig, parsed }) => {
    if (parsed.format === "diff" && parsed.json) {
      diffError("--format=diff cannot be used with --json. Choose one output.");
    }
    const result = diffDefinitions(rootDirectoryPath, projectConfig, {
      from: parsed.from,
      to: parsed.to,
      set: parsed.set,
    });
    console.log(
      parsed.json
        ? JSON.stringify(result, null, parsed.pretty ? 2 : undefined)
        : formatDefinitionDiff(
            result,
            parsed.format === "diff"
              ? diffStyle
              : textStyle(!!process.stdout.isTTY && !process.env.NO_COLOR),
          ),
    );
  },
};
