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

  let root: string;
  const run = (request: unknown) => {
    const projectConfig = { ...getProjectConfig(root), adapter: MemoryAdapter };
    const datasource = new Datasource(projectConfig, root);
    return executeInstructions({ rootDirectoryPath: root, projectConfig, datasource }, request);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-memory-"));
    fs.writeFileSync(
      path.join(root, "featurevisor.config.js"),
      "module.exports = { tags: ['all'] };",
    );
    writes.length = 0;
    store.clear();
    store.set("attribute:userId", { description: "User", type: "string" });
    store.set("segment:everyone", { description: "Everyone", conditions: "*" });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reads, previews and writes through the adapter, and says writes are not atomic", async () => {
    const response = await run([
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
    expect(response.changes[0].diff.split("\n").slice(0, 3)).toEqual([
      "diff --git a/segment/everyone b/segment/all",
      "rename from segment/everyone",
      "rename to segment/all",
    ]);
    // the new one is there before the old one goes, should the adapter fail in between
    expect(writes).toEqual(["write segment all", "delete segment everyone"]);
    expect(store.get("segment:all")).toEqual({ description: "All users", conditions: "*" });
  });

  it("has no source to read or write", async () => {
    for (const request of [
      { op: "read", segment: "everyone", source: true },
      { op: "create", segment: "all", source: 'conditions: "*"\n' },
    ]) {
      expect((await run(request)).errors).toMatchObject([
        { code: "not_supported", message: expect.stringContaining("Use its value.") },
      ]);
    }
  });

  it("passes over what the adapter cannot read, with its reason", async () => {
    const reading = jest.spyOn(MemoryAdapter.prototype, "readEntity");
    reading.mockRejectedValue(new Error("the store is down"));
    expect(await run({ op: "list", type: "segment", values: true })).toMatchObject({
      ok: true,
      results: [{ items: [] }],
      warnings: [
        {
          code: "read_failed",
          message: 'Segment "everyone" could not be read: the store is down',
          segment: "everyone",
        },
      ],
    });
    reading.mockRestore();
  });

  it("lists the specs that fail", async () => {
    const assertions = [{ context: { userId: "user-1" }, expectedToMatch: false }];
    store.set("test:everyone.spec", { segment: "everyone", assertions });
    const response = await run({ op: "test" });
    expect(response.errors).toEqual([]);
    expect(response.results).toMatchObject([
      {
        passed: false,
        failures: [
          {
            code: "assertion_failed",
            test: "everyone.spec",
            path: "/assertions/0/expectedToMatch",
          },
        ],
      },
    ]);
  });

  it("says what was written when the adapter fails part way", async () => {
    store.set("segment:nobody", { description: "Nobody", conditions: "*" });
    const patch = [{ op: "replace", path: "/description", value: "All users" }];
    const remove = jest.spyOn(MemoryAdapter.prototype, "deleteEntity");
    remove.mockRejectedValue(new Error("the store is down"));
    const update = { op: "update", segment: "everyone", patch };
    const response = await run([update, { op: "delete", segment: "nobody" }]);
    expect(response).toMatchObject({ ok: false, written: true });
    expect(response.errors).toMatchObject([
      { code: "write_failed", message: expect.stringContaining("Only some changes were written") },
    ]);
    expect(await run({ op: "delete", segment: "nobody" })).toMatchObject({
      ok: false,
      written: false,
    });
    remove.mockRestore();
    expect(await run({ op: "delete", segment: "nobody" })).toMatchObject({
      ok: true,
      written: true,
    });
    expect([...store.keys()]).toEqual(["attribute:userId", "segment:everyone"]);
  });
});
