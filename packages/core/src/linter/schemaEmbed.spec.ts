import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "./lintProject";

const withEnvironments = {
  environments: ["dev", "staging", "production"],
  tags: ["web"],
};

function createProject(files: Record<string, string>, config: object = withEnvironments) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-embed-lint-"));
  const all: Record<string, string> = {
    "featurevisor.config.js": `module.exports = ${JSON.stringify(config)};`,
    "attributes/userId.yml": "description: User\ntype: string\n",
    "schemas/signUp/v1.yml": "type: object\nproperties:\n  name:\n    type: string\n",
    "schemas/signUp/v2.yml":
      "type: object\nproperties:\n  name:\n    type: string\n  country:\n    type: string\n",
    "targets/web.yml": "description: Web\ntag: web\n",
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

async function lint(files: Record<string, string>, config?: object) {
  const root = createProject(files, config);
  try {
    const projectConfig = getProjectConfig(root);
    const deps = {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options: {},
    };
    const result = await lintProject(deps as any, { json: true });
    return {
      errors: result.errors.map(({ key, message, path: at, code }) => ({
        key,
        at: at.join("."),
        message,
        ...(code && code !== "custom" ? { code } : {}),
      })),
      warnings: (result.warnings || []).map(({ key, code, message, path: at }) => ({
        key,
        code,
        at: at.join("."),
        message,
      })),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const embed = (entries: string) => `description: Sign up\ntags:\n  - web\nembed:\n${entries}`;

describe("lint for embed", () => {
  test("a schema that embeds a version in every environment passes", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp.v2\n  staging: signUp.v1\n  production: signUp.v1\n",
      ),
    });
    expect(result).toEqual({ errors: [], warnings: [] });
  });

  test("an environment inherits its entry", async () => {
    const result = await lint(
      { "schemas/signUp.yml": embed("  staging: signUp.v2\n  production: signUp.v1\n") },
      { ...withEnvironments, inheritEnvironments: { dev: { from: "staging" } } },
    );
    expect(result.errors).toEqual([]);
  });

  test("a project without environments, and a plain string, are rejected", async () => {
    const flat = await lint(
      { "schemas/signUp.yml": embed("  production: signUp.v1\n") },
      {
        tags: ["web"],
      },
    );
    expect(flat.errors).toEqual([
      expect.objectContaining({
        key: "signUp",
        at: "embed",
        message: expect.stringContaining("this project has no environments"),
      }),
    ]);
    const plain = await lint({
      "schemas/signUp.yml": "tags:\n  - web\nembed: signUp.v1\n",
    });
    expect(plain.errors).toEqual([
      expect.objectContaining({
        at: "embed",
        message: expect.stringContaining("reference it with `schema: signUp.v1`"),
      }),
    ]);
  });

  test("entries name configured environments and existing schemas, never the root or a schema that embeds", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp\n  staging: signUp.v3\n  production: other\n  qa: signUp.v1\n",
      ),
      "schemas/other.yml": embed(
        "  dev: signUp.v1\n  staging: signUp.v1\n  production: signUp.v1\n",
      ),
    });
    expect(result.errors.filter(({ key }) => key === "signUp")).toEqual([
      expect.objectContaining({ at: "embed.dev", message: "A schema cannot embed itself." }),
      expect.objectContaining({
        at: "embed.staging",
        message: 'Unknown schema "signUp.v3".',
        code: "unknown_schema",
      }),
      expect.objectContaining({
        at: "embed.production",
        message: expect.stringContaining('Schema "other" embeds schemas of its own'),
      }),
      expect.objectContaining({
        at: "embed.qa",
        message: 'Unknown environment "qa". Environments: dev, staging, production.',
      }),
    ]);
  });

  test("every environment ends with a schema", async () => {
    const result = await lint({ "schemas/signUp.yml": embed("  production: signUp.v1\n") });
    expect(result.errors.map(({ message }) => message)).toEqual([
      expect.stringContaining("No schema to embed in dev."),
      expect.stringContaining("No schema to embed in staging."),
    ]);
  });

  test("nothing beside embed holds rules", async () => {
    const result = await lint({
      "schemas/signUp.yml":
        embed("  dev: signUp.v1\n  staging: signUp.v1\n  production: signUp.v1\n") +
        "type: object\nproperties:\n  name:\n    type: string\n",
    });
    expect(result.errors.map(({ at }) => at)).toEqual(["type", "properties"]);
  });

  test("embed goes only at a file's root, and no mutation writes it", async () => {
    const nested = await lint({
      "schemas/form.yml":
        "type: object\nproperties:\n  inner:\n    type: string\n    embed:\n      dev: signUp.v1\n",
    });
    expect(nested.errors).toEqual([
      expect.objectContaining({
        at: "properties.inner.embed",
        message: "`embed` goes only at the root of a schema file.",
      }),
    ]);
    const written = await lint({
      "schemas/form.yml": `type: object
properties:
  inner:
    type: string
mutations:
  dev:
    - key: sneaky
      conditions: "*"
      mutate:
        embed:
          dev: signUp.v1
  staging: []
  production: []
`,
    });
    expect(written.errors).toEqual([
      expect.objectContaining({
        at: "mutations.dev.0.mutate.embed",
        message: expect.stringContaining("a mutation cannot write it"),
      }),
    ]);
  });

  test("a version that loops back to the root fails where it is embedded", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp.v3\n  staging: signUp.v1\n  production: signUp.v1\n",
      ),
      "schemas/signUp/v3.yml": "oneOf:\n  - schema: signUp\n  - type: string\n",
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        key: "signUp",
        at: "embed.dev",
        code: "schema_reference_loop",
        message: expect.stringContaining('It does in dev, where it embeds "signUp.v3".'),
      }),
    ]);
  });

  test("a version's patterns reach applications through the root a target delivers", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp.v3\n  staging: signUp.v1\n  production: signUp.v1\n",
      ),
      "schemas/signUp/v3.yml": 'type: string\npattern: "(a|b|ab)*"\n',
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        key: "signUp.v3",
        at: "pattern",
        code: "regex_backtracking",
        message: expect.stringContaining(
          'Target "web" delivers this schema as "signUp" in dev to applications',
        ),
      }),
    ]);
  });

  test("no variable uses a schema that embeds", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp.v1\n  staging: signUp.v1\n  production: signUp.v1\n",
      ),
      "variables/form.yml": "description: A form\nschema: signUp\ndefaultValue:\n  name: Ann\n",
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        key: "form",
        at: "schema",
        message: expect.stringContaining("This schema varies by environment"),
      }),
    ]);
  });

  test("a schema that references one that embeds reads the schema each environment embeds", async () => {
    const account = (read: string) =>
      [
        "type: object",
        "properties:",
        "  owner:",
        "    type: string",
        "  form:",
        "    schema: signUp",
        "issues:",
        "  - key: sameName",
        "    conditions:",
        "      - input: owner",
        "        operator: equals",
        "        valueFrom:",
        `          input: ${read}`,
        "    path: owner",
        "    message: Choose another owner",
        "",
      ].join("\n");
    const root = embed("  dev: signUp.v2\n  staging: signUp.v1\n  production: signUp.v1\n");

    // Every version has `name`.
    expect(
      await lint({ "schemas/signUp.yml": root, "schemas/account.yml": account("form.name") }),
    ).toEqual({ errors: [], warnings: [] });

    // Only dev's version has `country`.
    const result = await lint({
      "schemas/signUp.yml": root,
      "schemas/account.yml": account("form.country"),
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        key: "account",
        at: "issues.0.conditions.0.valueFrom.input",
        message: expect.stringMatching(
          /^`input\('form\.country'\)` names no field of this node.* Only in staging and production, where "signUp" embeds "signUp\.v1"\.$/,
        ),
      }),
    ]);
  });

  test("a version embedded where its lists by environment differ warns", async () => {
    const root = embed("  dev: signUp.v1\n  staging: signUp.v2\n  production: signUp.v2\n");
    const v2 = (mutations: string) =>
      `type: object\nproperties:\n  name:\n    type: string\nmutations:\n${mutations}`;
    const longer = (indent: string) =>
      [
        `${indent}- key: longer`,
        `${indent}  conditions: "*"`,
        `${indent}  mutate:`,
        `${indent}    properties.name.maxLength: 80`,
        "",
      ].join("\n");

    const differs = await lint({
      "schemas/signUp.yml": root,
      "schemas/signUp/v2.yml": v2(`  staging:\n${longer("    ")}  production: []\n`),
    });
    expect(differs.errors).toEqual([]);
    expect(differs.warnings).toEqual([
      {
        key: "signUp.v2",
        code: "schema_embed_varies",
        at: "mutations",
        message:
          '"signUp" embeds this schema in staging and production, and its `mutations` differ between them, so an environment pointed at it does not get what another one tried. Write one list for every environment, or embed a different version where they should differ.',
      },
    ]);

    // One list for every environment, or the same list in each, gives every environment the same rules.
    for (const mutations of [
      longer("  "),
      `  staging:\n${longer("    ")}  production:\n${longer("    ")}`,
    ])
      expect(
        await lint({ "schemas/signUp.yml": root, "schemas/signUp/v2.yml": v2(mutations) }),
      ).toEqual({ errors: [], warnings: [] });
  });

  test("a version embedded by environments that are not one unbroken run warns", async () => {
    const result = await lint({
      "schemas/signUp.yml": embed(
        "  dev: signUp.v2\n  staging: signUp.v1\n  production: signUp.v2\n",
      ),
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      {
        key: "signUp",
        code: "schema_embed_order",
        at: "embed.production",
        message:
          '"signUp.v2" is embedded in dev and production, but not in staging between them. Changes reach environments in the order the configuration lists them: dev, staging, production.',
      },
    ]);
  });
});
