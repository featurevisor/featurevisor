import * as fs from "fs";
import * as path from "path";

import type { ParsedFeature, Schema } from "@featurevisor/types";

import { getCatalogDatafiles, getCatalogTargetMemberships } from "../catalog";
import { getProjectConfig } from "../config";
import { Datasource } from "../datasource";
import { BuildCache, type BuiltFeature } from "./buildCache";

const examples = path.resolve(__dirname, "../../../../examples");

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}

type Changes = Record<string, (definition: any) => any>;

/** Hands out the same object for as long as what it was read from says the same, as Catalog does */
function createReader(project: string) {
  const root = path.join(examples, project);
  const projectConfig = getProjectConfig(root);
  const known = new Map<string, unknown>();
  const read = (changes: Changes = {}) => {
    const once = new Map<string, Promise<unknown>>();
    return new Proxy(new Datasource(projectConfig, root), {
      get(datasource, property) {
        const method = Reflect.get(datasource, property, datasource);
        if (typeof method !== "function") return method;
        if (!String(property).startsWith("read")) return method.bind(datasource);
        const readOne = async (args: unknown[]) => {
          const value = await method.apply(datasource, args);
          const change = changes[`${String(property)} ${args[0]}`];
          const changed = change ? change(structuredClone(value)) : value;
          if (property === "readState") return changed;
          const id = JSON.stringify([property, args, changed]);
          if (!known.has(id)) known.set(id, freeze(changed));
          return known.get(id);
        };
        return (...args: unknown[]) => {
          if (property === "readState") return readOne(args);
          const id = JSON.stringify([property, args]);
          if (!once.has(id)) once.set(id, readOne(args));
          return once.get(id);
        };
      },
    });
  };
  return { projectConfig, read };
}

describe("core: build cache", () => {
  const definition = { key: "a" } as unknown as ParsedFeature;
  const built = () =>
    ({
      feature: { key: "a", traffic: [] },
      state: { traffic: [] },
      segmentKeys: new Set(),
      attributeKeys: new Set(),
    }) as unknown as BuiltFeature;

  it("builds a feature again only when something it is made of is another one", () => {
    const cache = new BuildCache();
    const build = jest.fn(built);
    const schemas: Record<string, Schema> = { one: { type: "string" } };
    const get = (
      environment: string | false,
      from: ParsedFeature,
      state: any,
      known: Record<string, Schema>,
    ) => {
      build.mockClear();
      cache.getFeatures(environment, known).get(from, state, build);
      return build.mock.calls.length;
    };
    expect(get("production", definition, undefined, schemas)).toBe(1);
    expect(get("production", definition, undefined, schemas)).toBe(0);
    // Listed again, with the same definitions
    expect(get("production", definition, undefined, { ...schemas })).toBe(0);
    expect(get("staging", definition, undefined, schemas)).toBe(1);
    expect(get(false, definition, undefined, schemas)).toBe(1);
    expect(get("production", definition, { traffic: [] }, schemas)).toBe(1);
    expect(get("production", definition, { traffic: [] }, schemas)).toBe(0);
    expect(get("production", { ...definition }, { traffic: [] }, schemas)).toBe(1);
    expect(get("production", definition, { traffic: [] }, { one: { type: "integer" } })).toBe(1);
    expect(get("staging", definition, undefined, { one: { type: "integer" } })).toBe(1);
    expect(get("staging", definition, undefined, {})).toBe(1);
  });

  it("gives every datafile a feature and a state of its own to finish", () => {
    const features = new BuildCache().getFeatures("production", {});
    const first = features.get(definition, undefined, built);
    delete first.feature.key;
    first.feature.hash = "first";
    first.state.hash = "first";
    const second = features.get(definition, undefined, built);
    expect(second.feature).toEqual({ key: "a", traffic: [] });
    expect(second.state).toEqual({ traffic: [] });
  });

  it.each([
    "example-1",
    "example-composition",
    "example-expressions",
    "example-inherit-environments",
  ])(
    "builds %s as it would be without one, time after time and after every kind of edit",
    async (project) => {
      const { projectConfig, read } = createReader(project);
      const build = async (config: typeof projectConfig, changes?: Changes) => {
        const datasource = read(changes);
        return {
          targets: await getCatalogTargetMemberships(config, datasource),
          datafiles: await getCatalogDatafiles(config, datasource),
        };
      };
      // What is kept belongs to a configuration, so a copy of it starts with nothing
      const expectSame = async (changes?: Changes) => {
        const fresh = await build({ ...projectConfig }, changes);
        const kept = await build(projectConfig, changes);
        expect(JSON.stringify(kept)).toBe(JSON.stringify(fresh));
        return JSON.stringify(kept);
      };
      const authored = read();
      const [feature] = await authored.listFeatures();
      const segments = await authored.listSegments();
      const before = await expectSame();
      expect(await expectSame()).toBe(before);

      const edits: Changes[] = [
        { [`readFeature ${feature}`]: (value) => ({ ...value, bucketBy: "somethingElse" }) },
        // Only hashes tell of these, in every feature that reads them
        ...(segments.length
          ? [
              Object.fromEntries(
                segments.map((key) => [
                  `readSegment ${key}`,
                  (value: any) => ({
                    ...value,
                    conditions: [{ attribute: "edited", operator: "exists" }],
                  }),
                ]),
              ),
            ]
          : []),
      ];
      for (const edit of edits) {
        const after = await expectSame(edit);
        expect(after).not.toBe(before);
        expect(await expectSame()).toBe(before);
      }
    },
    30000,
  );

  it("follows the saved allocation of each environment", async () => {
    const { projectConfig, read } = createReader("example-1");
    const environment = (projectConfig.environments as string[])[0];
    const states = fs
      .readdirSync(projectConfig.stateDirectoryPath)
      .filter((name) => name.startsWith("existing-state"));
    expect(states.length).toBeGreaterThan(0);
    const build = (config: typeof projectConfig, changes?: Changes) =>
      getCatalogDatafiles(config, read(changes));
    const before = JSON.stringify(await build(projectConfig));
    const forget: Changes = { [`readState ${environment}`]: () => ({ features: {} }) };
    const after = JSON.stringify(await build(projectConfig, forget));
    expect(after).toBe(JSON.stringify(await build({ ...projectConfig }, forget)));
    expect(JSON.stringify(await build(projectConfig))).toBe(before);
  });
});
