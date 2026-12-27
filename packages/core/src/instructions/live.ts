import type {
  EntityReference,
  Instruction,
  InstructionResult,
  ProjectEvent,
} from "@featurevisor/types";
import { watchCatalogInputs } from "@featurevisor/catalog";

import type { ProjectConfig } from "../config";
import { getProjectConfigFiles, reloadProjectConfig } from "../config/reload";
import { Datasource } from "../datasource";
import { readWhenChanged, type FileStamp } from "../datasource/fileReads";
import { executeInstructions, type InstructionsDependencies } from "./execute";
import { hashText } from "./hash";

/**
 * A project kept ready for requests, as a server needs it: read and checked before the first one,
 * and again in the background whenever its files change, so requests find the work done.
 *
 * Watching only decides when that happens, never what a request sees. Every request looks at the
 * files itself, so an event that comes late, or never, costs time and nothing else.
 */

/** Editors and Git write several files, or one several times, before they are done */
const SETTLE_MS = 50;

/** What a Set, or a project without Sets, holds */
interface Contents {
  hash: string;
  /** Each definition's hash, by its reference as JSON */
  definitions: Map<string, string>;
}

const NOTHING: Contents = { hash: hashText(""), definitions: new Map() };

interface Loaded {
  project: InstructionsDependencies;
  /** The configuration's files, as they were when it was loaded */
  config: ({ file: string; hash: string } & FileStamp)[];
}

function stamp(file: string, before?: Loaded["config"][number]): Loaded["config"][number] {
  return readWhenChanged(file, before, (bytes) => ({ file, hash: hashText(bytes) }));
}

/** Whether the configuration's files hold what they did when it was loaded */
function isCurrent({ config }: Loaded): boolean {
  try {
    return config.every((before, index) => {
      config[index] = stamp(before.file, before);
      return config[index].hash === before.hash;
    });
  } catch {
    return false; // one of them is gone
  }
}

const event = (
  set: string | undefined,
  hash: string,
  changes: ProjectEvent["changes"],
): ProjectEvent => ({ ...(set !== undefined ? { set } : {}), hash, changes });

/** Runs one instruction as a request would, once the requests that wait have had their turn */
async function run(
  project: InstructionsDependencies,
  set: string | undefined,
  instruction: Instruction,
) {
  await new Promise((resolve) => setImmediate(resolve));
  return executeInstructions(project, { set, instructions: [instruction] });
}

/** Reads every definition whose file has changed, or nothing when they cannot be listed */
async function read(
  project: InstructionsDependencies,
  set: string | undefined,
): Promise<Contents | undefined> {
  const { results, ok } = await executeInstructions(project, {
    set,
    instructions: [{ op: "describe" }, { op: "list" }],
  });
  if (!ok) return undefined;
  const [described, listed] = results as [InstructionResult<"describe">, InstructionResult<"list">];
  return {
    hash: described.hash!,
    definitions: new Map(listed.items.map(({ hash, ...of }) => [JSON.stringify(of), hash])),
  };
}

/** Has what most requests need worked out: lint, and at first the builder and its code loaded too */
async function warm(project: InstructionsDependencies, set: string | undefined, first: boolean) {
  await run(project, set, { op: "lint" });
  if (!first) return;
  const { datasource } = project;
  const config = set === undefined ? project.projectConfig : datasource.forSet(set).getConfig();
  const [environment] = config.environments || [];
  await run(project, set, { op: "datafile", environment });
}

/** What became of each definition between two readings. A rename is a deletion and a creation. */
function changesBetween(before: Contents, after: Contents): ProjectEvent["changes"] {
  const changes: ProjectEvent["changes"] = [];
  for (const [id, hash] of after.definitions) {
    const previous = before.definitions.get(id);
    if (previous === hash) continue;
    const change = previous === undefined ? "create" : "update";
    changes.push({ ...(JSON.parse(id) as EntityReference), change, hash });
  }
  for (const id of before.definitions.keys()) {
    if (after.definitions.has(id)) continue;
    changes.push({ ...(JSON.parse(id) as EntityReference), change: "delete" });
  }
  return changes;
}

export class LiveProject {
  /** Settles once the project is warm, or could not be read, which every request then says itself */
  readonly ready: Promise<void>;
  private loaded?: Loaded;
  /** What the last refresh worked with, to tell when the configuration was loaded again since */
  private seen?: InstructionsDependencies;
  private known = new Map<string | undefined, Contents>();
  private refreshes: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private stopWatching?: () => void;
  private closed = false;

  constructor(
    private readonly rootDirectoryPath: string,
    /** The one Set to keep ready, instead of all of them */
    private readonly set: string | undefined,
    private readonly announce: (event: ProjectEvent) => void,
  ) {
    this.refreshes = this.ready = this.refresh();
  }

  /** What to run a request with. An edited configuration is loaded again, which throws when it cannot be. */
  project(): InstructionsDependencies {
    if (this.loaded && isCurrent(this.loaded)) return this.loaded.project;
    // whether it loads or not, whoever listens is told
    this.changed();
    return this.load();
  }

  private load(): InstructionsDependencies {
    const { rootDirectoryPath } = this;
    this.loaded = undefined;
    let started: number, projectConfig: ProjectConfig, config: Loaded["config"];
    let tries = 3;
    do {
      started = Date.now();
      projectConfig = reloadProjectConfig(rootDirectoryPath);
      config = getProjectConfigFiles(rootDirectoryPath).map((file) => stamp(file));
      // one saved while it was being loaded may have been read as it was before. A configuration
      // that writes a file it requires saves one every time.
    } while (
      --tries &&
      config.some((file) => file.mtimeMs >= started && file.mtimeMs < file.readAt + 1)
    );
    const datasource = new Datasource(projectConfig, rootDirectoryPath);
    const project = { rootDirectoryPath, projectConfig, datasource };
    this.loaded = { project, config };
    this.watch(
      projectConfig,
      config.map(({ file }) => file),
    );
    return project;
  }

  private watch(config: ProjectConfig, configFiles: string[]) {
    this.stopWatching?.();
    this.stopWatching = undefined;
    if (this.closed) return;
    const ignored = [
      ".git",
      "node_modules",
      config.stateDirectoryPath,
      config.datafilesDirectoryPath,
      config.catalogDirectoryPath,
    ];
    this.stopWatching = watchCatalogInputs(
      this.rootDirectoryPath,
      config,
      ignored,
      () => this.changed(),
      configFiles,
    );
  }

  /** Something may have changed, so the project is read again once it has settled */
  changed() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.refreshes = this.refreshes.then(() => this.refresh());
    }, SETTLE_MS);
  }

  /** What each Set holds now, for a client that starts to listen */
  current(): ProjectEvent[] {
    return [...this.known].map(([set, { hash }]) => ({
      ...event(set, hash, []),
      ...(!this.seen && { config: true as const }),
    }));
  }

  /** Stops watching. Requests are still answered, only no longer kept ready for. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.stopWatching?.();
    await this.refreshes;
  }

  /**
   * Reads what changed, checks the project again and tells what became of it. This never writes,
   * and does nothing when the project holds what it did, so a write is followed by one announcement
   * and nothing more, whoever made it and however many events it causes.
   */
  private async refresh(): Promise<void> {
    try {
      const project = this.loaded && isCurrent(this.loaded) ? this.loaded.project : this.load();
      const configured = this.seen !== project;
      const { projectConfig, datasource } = project;
      const all = projectConfig.sets ? await datasource.listSets() : [undefined];
      const sets = all.filter((set) => this.set === undefined || set === this.set);

      const tell = (set: string | undefined, before: Contents, after: Contents) =>
        this.announce({
          ...event(set, after.hash, changesBetween(before, after)),
          ...(configured && { config: true }),
        });

      for (const [set, before] of this.known) {
        if (sets.includes(set)) continue;
        this.known.delete(set);
        tell(set, before, NOTHING);
      }
      for (const set of sets) {
        const contents = await read(project, set);
        const before = this.known.get(set);
        if (this.closed) return;
        if (!contents || (contents.hash === before?.hash && !configured)) continue;
        await warm(project, set, configured);
        this.known.set(set, contents);
        tell(set, before ?? NOTHING, contents);
      }
      this.seen = project;
    } catch {
      // every request is answered with why, so whoever listens is told once to describe it again
      if (!this.seen) return;
      this.seen = undefined;
      for (const [set, { hash }] of this.known) {
        this.announce({ ...event(set, hash, []), config: true });
      }
    }
  }
}
