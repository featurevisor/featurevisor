import type { EntityType } from "@featurevisor/types";

import { Adapter, type DatafileOptions } from "../datasource/adapter";
import { Datasource } from "../datasource/datasource";
import { InstructionError } from "./errors";
import type { Stage } from "./stage";
import { clone } from "./values";

/**
 * A datasource over a staged project, so lint, the builder and the test runner read it as if it
 * were on disk. Definitions come from the stage, and everything else, such as build state and
 * history, from the project itself. Anything that would write is refused.
 */
export function stagedDatasource(stage: Stage): Datasource {
  const { projectConfig, datasource: base } = stage.deps;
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
      return clone(await base.readState(environment));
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
  return new StagedDatasource(
    { ...projectConfig, adapter: StagedAdapter },
    base.getRootDirectoryPath(),
  );
}
