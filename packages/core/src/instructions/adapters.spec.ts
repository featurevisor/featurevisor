import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { EntityType } from "@featurevisor/types";

import { getProjectConfig } from "../config/projectConfig";
import { Adapter } from "../datasource/adapter";
import { Datasource } from "../datasource";
import { executeInstructions } from "./execute";

describe("instructions with a datasource adapter that keeps no files", () => {
  const store = new Map<string, unknown>();
  const writes: string[] = [];

  class MemoryAdapter extends Adapter {
    async listSets() {
      return [];
    }
    async listEntities(type: EntityType) {
      return [...store.keys()]
        .filter((id) => id.startsWith(`${type}:`))
        .map((id) => id.slice(type.length + 1));
    }
    async entityExists(type: EntityType, key: string) {
      return store.has(`${type}:${key}`);
    }
    async readEntity<T>(type: EntityType, key: string) {
      return structuredClone(store.get(`${type}:${key}`)) as T;
    }
    async writeEntity<T>(type: EntityType, key: string, value: T) {
      writes.push(`write ${type} ${key}`);
      store.set(`${type}:${key}`, structuredClone(value));
      return value;
    }
    async deleteEntity(type: EntityType, key: string) {
      writes.push(`delete ${type} ${key}`);
      store.delete(`${type}:${key}`);
    }
    async readState() {
      return { features: {} };
    }
    async writeState() {}
    async readDatafile(): Promise<never> {
      throw new Error("No datafiles");
    }
    async writeDatafile() {}
    async readRevision() {
      return "0";
    }
    async writeRevision() {}
    async listHistoryEntries() {
      return [];
    }
    async readCommit(): Promise<never> {
      throw new Error("No history");
    }
  }

  it("reads, previews and writes through the adapter, and says writes are not atomic", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-memory-"));
    fs.writeFileSync(
      path.join(root, "featurevisor.config.js"),
      "module.exports = { tags: ['all'] };",
    );
    try {
      store.set("attribute:userId", { description: "User", type: "string" });
      store.set("segment:everyone", { description: "Everyone", conditions: "*" });
      const projectConfig = { ...getProjectConfig(root), adapter: MemoryAdapter };
      const deps = () => ({
        rootDirectoryPath: root,
        projectConfig,
        datasource: new Datasource(projectConfig, root),
      });

      const response = await executeInstructions(deps(), [
        { op: "describe" },
        {
          op: "update",
          segment: "everyone",
          patch: [{ op: "replace", path: "/description", value: "All users" }],
        },
        { op: "rename", segment: "everyone", to: "all" },
        { op: "read", segment: "all" },
      ]);
      expect(response.errors).toEqual([]);
      expect(response.results[0]).toMatchObject({
        atomic: false,
        counts: { segment: 1, attribute: 1 },
      });
      expect(response.results[3]).toMatchObject({
        segment: "all",
        value: { description: "All users" },
      });
      expect(response.results[3]).not.toHaveProperty("file");
      expect(response.changes).toEqual([
        expect.objectContaining({ segment: "all", change: "rename", from: "everyone" }),
      ]);
      expect(response.changes[0].diff).toContain('+  "description": "All users",');
      // without files, each side of a diff is named by its key
      expect(response.changes[0].diff.split("\n").slice(0, 2)).toEqual([
        "--- a/segment/everyone",
        "+++ b/segment/all",
      ]);
      expect(writes).toEqual(["delete segment everyone", "write segment all"]);
      expect(store.get("segment:all")).toEqual({ description: "All users", conditions: "*" });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
