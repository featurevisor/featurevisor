import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { testProject } from "../tester";
import { createTestReport } from "../tester/report";
import { lintProject } from "./lintProject";

const MESSAGE =
  "`<<` is a YAML merge key, and Featurevisor reads YAML 1.2, where it is a key named `<<` that merges nothing. Write out each key the value needs.";

describe("lint: YAML merge keys", () => {
  let root: string;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const deps = (options: Record<string, unknown> = {}) => {
    const projectConfig = getProjectConfig(root);
    return {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options,
    };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-merge-keys-"));
    write("featurevisor.config.js", "module.exports = { tags: ['web'] };\n");
    write("attributes/userId.yml", "description: User\ntype: string\n");
    write("attributes/country.yml", "description: Country\ntype: string\n");
    write("targets/web.yml", "description: Web\ntag: web\n");
    write(
      "schemas/hire.yml",
      [
        "description: A hire",
        "",
        "tags:",
        "  - web",
        "",
        "type: object",
        "",
        "properties:",
        "  name:",
        "    type: string",
        "",
        "  country:",
        "    type: string",
        "",
        "required:",
        "  - name",
        "  - country",
        "",
      ].join("\n"),
    );
    // A shared value through an anchor, merged into the next with `<<`.
    write(
      "tests/schemas/hire.spec.yml",
      [
        "schema: hire",
        "",
        "assertions:",
        "  - description: A Dutch hire",
        "    value: &dutch",
        "      name: Ada",
        "      country: nl",
        "    expectedToBeValid: true",
        "",
        "  - description: A German hire",
        "    value:",
        "      <<: *dutch",
        "      country: de",
        "    expectedToBeValid: true",
        "",
      ].join("\n"),
    );
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("refuses `<<` wherever a definition or a spec has it, rather than reading a key of that name", async () => {
    write(
      "features/banner.yml",
      [
        "description: Banner",
        "",
        "tags:",
        "  - web",
        "",
        "bucketBy: userId",
        "",
        "rules:",
        "  - &everyone",
        "    key: everyone",
        '    conditions: "*"',
        "    percentage: 100",
        "",
        "  - <<: *everyone",
        "    key: again",
        "",
      ].join("\n"),
    );

    const result = await lintProject(deps() as never, { json: true });

    expect(
      result.errors
        .filter(({ code }) => code === "yaml_merge_key")
        .map(({ filePath, path: at, message, code }) => [filePath, at.join("."), message, code]),
    ).toEqual([
      [expect.stringMatching(/features\/banner\.yml$/), "rules.1.<<", MESSAGE, "yaml_merge_key"],
      [
        expect.stringMatching(/tests\/schemas\/hire\.spec\.yml$/),
        "assertions.1.value.<<",
        MESSAGE,
        "yaml_merge_key",
      ],
    ]);
    // The rule's own object says nothing of an unknown key `<<`.
    expect(result.errors.map(({ message }) => message).join("\n")).not.toMatch(
      /Unknown key "<<"|Unrecognized key/,
    );
  });

  it("fails a spec with `<<` on its own, without running it", async () => {
    const options = { json: true, quiet: true, report: createTestReport() };

    expect(await testProject(deps(options) as never, options)).toBe(true);
    const spec = options.report.results.find(
      ({ source }) => source === "tests/schemas/hire.spec.yml",
    )!;
    expect(spec.passed).toBe(false);
    expect(spec.cases.map(({ errors }) => errors.map(({ message }) => message))).toEqual([
      [
        "tests/schemas/hire.spec.yml, assertions.0: Not run, since lint refuses this spec at assertions.1.value.<<",
      ],
      [`tests/schemas/hire.spec.yml, assertions.1.value.<<: ${MESSAGE}`],
    ]);
  });
});
