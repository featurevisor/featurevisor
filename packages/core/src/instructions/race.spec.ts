import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { executeInstructions } from "./execute";

/** Copies a directory, leaving out what `skip` names. Plain calls, never fs.cpSync, whose native filter callbacks have crashed Jest workers. */
function copyDirectory(from: string, to: string, skip: RegExp) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.test(entry.name)) continue;
    const source = path.join(from, entry.name);
    const destination = path.join(to, entry.name);
    if (entry.isDirectory()) copyDirectory(source, destination, skip);
    else if (entry.isFile()) fs.copyFileSync(source, destination);
  }
}

let meanwhile: (() => void) | undefined;

jest.mock("./validate", () => {
  const actual = jest.requireActual("./validate");
  return {
    ...actual,
    validate: (...args: unknown[]) => {
      meanwhile?.();
      return actual.validate(...args);
    },
  };
});

describe("a file changed while a request runs", () => {
  it("is never overwritten", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-race-"));
    copyDirectory(
      path.resolve(__dirname, "../../../../examples/example-yml"),
      root,
      /^(node_modules|datafiles)$/,
    );
    const file = fs
      .readdirSync(path.join(root, "features"))
      .map((name) => path.join(root, "features", name))
      .find((name) => name.endsWith(".yml"))!;
    const key = path.basename(file, ".yml");
    // someone saves the file after the request has read it, while it validates
    meanwhile = () => fs.writeFileSync(file, `${fs.readFileSync(file, "utf8")}# saved meanwhile\n`);
    try {
      const projectConfig = getProjectConfig(root);
      const response = await executeInstructions(
        { rootDirectoryPath: root, projectConfig, datasource: new Datasource(projectConfig, root) },
        [
          {
            op: "update",
            feature: key,
            patch: [{ op: "replace", path: "/description", value: "Mine" }],
          },
        ],
      );
      expect(response.ok).toBe(false);
      expect(response.written).toBe(false);
      expect(response.errors).toEqual([
        expect.objectContaining({ code: "conflict", file: `features/${key}.yml` }),
      ]);
      expect(fs.readFileSync(file, "utf8")).toContain("# saved meanwhile");
      expect(fs.readFileSync(file, "utf8")).not.toContain("Mine");
    } finally {
      meanwhile = undefined;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
