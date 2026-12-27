import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Definition } from "./client";
import { completeSource } from "./completeSource";
import { followGrammar } from "./grammar";
import { getFormat, readOutline } from "./outline";
import { createProject } from "./sourceProject.fixture";

const EXAMPLES = resolve(__dirname, "../../../../examples");
const KINDS: Record<string, Definition["kind"]> = {
  features: "feature",
  variables: "variable",
  segments: "segment",
  attributes: "attribute",
  schemas: "schema",
  targets: "target",
  tests: "test",
  queries: "query",
};
const DIRECTORY = new RegExp(`/(${Object.keys(KINDS).join("|")})/`);

const files = readdirSync(EXAMPLES, { recursive: true, encoding: "utf8" })
  .filter((path) => getFormat(path) && DIRECTORY.test(path))
  .filter((path) => !/node_modules|datafiles|\/(?:out|dist|src)\//.test(path));

/** What the projects give a meaning of their own, in their `featurevisor.config.js` */
const OWN_METADATA = ["ticket"];

test("every key of every example is offered by its first letters, and written as it is", () => {
  expect(files.length).toBeGreaterThan(300);
  const wrong = new Set<string>();
  let count = 0;
  for (const path of files) {
    const source = readFileSync(join(EXAMPLES, path), "utf8");
    const format = getFormat(path)!;
    const own = KINDS[DIRECTORY.exec(path)![1]];
    const { tokens, value } = readOutline(source, format);
    const isScenario = own === "test" && "checks" in (value as object);
    const project = createProject(isScenario ? "scenario" : own);

    for (const { type, start, end, part } of tokens) {
      if (type !== "key" || !part) continue;
      const name = String(part.path[part.path.length - 1]);
      const shape = followGrammar(project.grammar, value, part.path.slice(0, -1));
      // Names that the project gives are not in the small one that this asks
      const isGiven = !shape?.keys || shape.isNamed || (shape.others && !shape.keys()[name]);
      if (isGiven || name.length < 3 || OWN_METADATA.includes(name)) continue;
      const quote = source[start] === '"' ? 1 : 0;
      const caret = start + quote + 2;
      const typed = source.slice(0, caret) + source.slice(end - quote);
      const found = completeSource(typed, caret, format, project);
      const item = found?.items.find(({ label }) => label === name);
      count++;
      if (!item || typed.slice(0, found!.from) + item.insert + typed.slice(found!.to) !== source) {
        wrong.add(`${part.path.join("/")} in ${path}`);
      }
    }
  }
  expect([...wrong]).toEqual([]);
  expect(count).toBeGreaterThan(5000);
});
