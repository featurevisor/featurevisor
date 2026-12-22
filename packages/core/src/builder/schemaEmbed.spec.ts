import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { Schema } from "@featurevisor/types";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { getTargetSchemaKeys } from "../targeting";
import { buildDatafile } from "./buildDatafile";
import { generateTypeScriptCodeForProject } from "../generate-code/typescript";
import { getEmbeddedSchemaKey, resolveSchemaEnvironment, variesByEnvironment } from "./schemas";

const config = { inheritEnvironments: { dev: { from: "staging" } } };

const written: Record<string, Schema> = {
  signUp: {
    description: "The sign up form",
    tags: ["web"],
    embed: { staging: "signUp.v2", production: "signUp.v1" },
  },
  "signUp.v1": {
    description: "First version",
    tags: ["v1"],
    type: "object",
    properties: { displayName: { type: "string", maxLength: 40 } },
  },
  "signUp.v2": {
    description: "Second version",
    type: "object",
    properties: {
      displayName: { type: "string", maxLength: 60 },
      address: { schema: "address" },
    },
    mutations: {
      staging: [
        {
          key: "longer",
          conditions: "*",
          mutate: { "properties.displayName.maxLength": 80 },
        },
      ],
      production: [],
    },
  },
  address: { type: "object", properties: { city: { type: "string" } } },
};

describe("resolving embed", () => {
  test("an environment takes its own entry, or the one it inherits", () => {
    expect(getEmbeddedSchemaKey(written.signUp, "production", config)).toEqual({
      key: "signUp.v1",
    });
    expect(getEmbeddedSchemaKey(written.signUp, "dev", config)).toEqual({
      key: "signUp.v2",
      inheritedFrom: "staging",
    });
    expect(getEmbeddedSchemaKey(written.signUp, "qa", config)).toEqual({});
  });

  test("the root becomes the schema it embeds, as that environment has it, under its own fields", () => {
    expect(resolveSchemaEnvironment(written.signUp, "production", config, written)).toEqual({
      description: "The sign up form",
      tags: ["web"],
      type: "object",
      properties: { displayName: { type: "string", maxLength: 40 } },
    });
    // The version's mutations for the environment come with it, and its own tags never do.
    expect(resolveSchemaEnvironment(written.signUp, "dev", config, written)).toEqual({
      description: "The sign up form",
      tags: ["web"],
      type: "object",
      properties: {
        displayName: { type: "string", maxLength: 60 },
        address: { schema: "address" },
      },
      mutations: written["signUp.v2"].mutations!["staging" as never],
    });
  });

  test("a schema it cannot resolve throws, for lint to report", () => {
    expect(() => resolveSchemaEnvironment(written.signUp, false, config, written)).toThrow();
    expect(() => resolveSchemaEnvironment(written.signUp, "production", config, {})).toThrow();
    const chained = { ...written, "signUp.v1": { embed: { production: "address" } } };
    expect(() =>
      resolveSchemaEnvironment(written.signUp, "production", config, chained as never),
    ).toThrow();
  });

  test("a schema that embeds varies by environment, whatever it names", () => {
    expect(variesByEnvironment(written.signUp)).toBe(true);
    expect(variesByEnvironment(written["signUp.v1"])).toBe(false);
    expect(variesByEnvironment(written["signUp.v2"])).toBe(true);
  });

  test("targets as written deliver what the schemas a root embeds reference, not those schemas", () => {
    expect(getTargetSchemaKeys({ tag: "web" }, Object.keys(written), written)).toEqual([
      "signUp",
      "address",
    ]);
    // A version's own tags still deliver it under its own key.
    expect(getTargetSchemaKeys({ tag: "v1" }, Object.keys(written), written)).toEqual([
      "signUp.v1",
    ]);
  });
});

describe("building datafiles with embed", () => {
  function createProject(files: Record<string, string>) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-embed-"));
    const all: Record<string, string> = {
      "featurevisor.config.js": `module.exports = ${JSON.stringify({
        environments: ["dev", "staging", "production"],
        inheritEnvironments: { dev: { from: "staging" } },
        tags: ["web"],
      })};`,
      "attributes/userId.yml": "description: User\ntype: string\n",
      ...files,
    };
    for (const [file, content] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    return root;
  }

  const files = {
    "schemas/signUp.yml": `description: The sign up form
tags:
  - web
embed:
  staging: signUp.v2
  production: signUp.v1
`,
    "schemas/signUp/v1.yml": `type: object
properties:
  displayName:
    type: string
    maxLength: 40
`,
    "schemas/signUp/v2.yml": `type: object
properties:
  displayName:
    type: string
    maxLength: 60
  address:
    schema: address
`,
    "schemas/address.yml": `type: object
properties:
  city:
    type: string
`,
    "schemas/legacy.yml": `tags:
  - web
schema: signUp.v1
mutations:
  dev:
    - key: next
      conditions: "*"
      mutate:
        schema: address
  staging: []
  production: []
`,
  };

  async function build(root: string, environment: string) {
    const projectConfig = getProjectConfig(root);
    return buildDatafile(
      projectConfig,
      new Datasource(projectConfig, root),
      { revision: "1", environment, tag: "web" },
      { features: {} },
    );
  }

  test("each environment's datafile holds the root as that environment resolves it, and only what it references", async () => {
    const root = createProject(files);
    try {
      const dev = await build(root, "dev");
      const production = await build(root, "production");
      expect(Object.keys(dev.schemas!).sort()).toEqual(["address", "legacy", "signUp"]);
      expect(dev.schemas!.signUp).toEqual({
        hash: expect.any(String),
        type: "object",
        properties: {
          displayName: { type: "string", maxLength: 60, blank: "absent" },
          address: { schema: "address" },
        },
      });
      // A reference a mutation that always applies replaces no longer brings its schema along.
      expect(dev.schemas!.legacy).toEqual({ hash: expect.any(String), schema: "address" });
      expect(Object.keys(production.schemas!).sort()).toEqual(["legacy", "signUp", "signUp.v1"]);
      expect(production.schemas!.signUp.properties).toEqual({
        displayName: { type: "string", maxLength: 40, blank: "absent" },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("code generation types a schema that embeds from the production environment's, or the one named", async () => {
    const root = createProject(files);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const projectConfig = getProjectConfig(root);
      const generate = async (environment?: string) => {
        const out = path.join(root, `generated-${environment || "default"}`);
        fs.mkdirSync(out, { recursive: true });
        await generateTypeScriptCodeForProject(
          {
            rootDirectoryPath: root,
            projectConfig,
            datasource: new Datasource(projectConfig, root),
            options: {},
          } as never,
          out,
          { environment },
        );
        return fs.readFileSync(path.join(out, "schemas.ts"), "utf8");
      };
      const production = await generate();
      expect(production).toMatch(/export type SignUpSchema = \{\s*displayName\?: string;?\s*\}/);
      expect(await generate("dev")).toMatch(
        /export type SignUpSchema = \{\s*displayName\?: string;?\s*address\?: AddressSchema;?\s*\}/,
      );
      // Each version keeps a type of its own.
      expect(production).toContain("export type SignUpV2Schema");
    } finally {
      log.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("folding the version into the root, and moving between equal versions, keep every hash", async () => {
    const root = createProject(files);
    const folded = createProject({
      ...files,
      "schemas/signUp.yml": `description: The sign up form
tags:
  - web
type: object
properties:
  displayName:
    type: string
    maxLength: 40
`,
      "schemas/signUp/v3.yml": files["schemas/signUp/v1.yml"],
    });
    const moved = createProject({
      ...files,
      "schemas/signUp.yml": files["schemas/signUp.yml"].replace(
        "production: signUp.v1",
        "production: signUp.v3",
      ),
      "schemas/signUp/v3.yml": files["schemas/signUp/v1.yml"],
    });
    try {
      const before = (await build(root, "production")).schemas!.signUp.hash;
      expect((await build(folded, "production")).schemas!.signUp.hash).toBe(before);
      expect((await build(moved, "production")).schemas!.signUp.hash).toBe(before);
      expect((await build(root, "staging")).schemas!.signUp.hash).not.toBe(before);
    } finally {
      for (const directory of [root, folded, moved])
        fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
