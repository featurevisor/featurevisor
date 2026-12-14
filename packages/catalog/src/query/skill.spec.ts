import fs from "node:fs";
import path from "node:path";

import { parseFql } from "./fql";

/** The Featurevisor skill teaches FQL to agents, so every query it shows must parse */
const skill = path.resolve(__dirname, "../../../../skills/featurevisor");
const read = (file: string) => fs.readFileSync(path.join(skill, file), "utf8");

/** FQL blocks, inline queries and `featurevisor query "…"` commands, in every file that has them */
const FILES = [
  "SKILL.md",
  "references/catalog-query.md",
  "references/querying.md",
  "references/cli.md",
];

const queries = FILES.flatMap((file) => {
  const text = read(file);
  return [
    ...[...text.matchAll(/```fql\n([\s\S]*?)```/g)].map((match) => match[1]),
    ...[...text.matchAll(/`(FROM [^`]+)`/g)].map((match) => match[1]),
    ...[...text.matchAll(/featurevisor query "([^"<]+)"/g)].map((match) => match[1]),
  ].map((query) => [file, query.trim()] as const);
});

describe("the skill's FQL", () => {
  it("has examples to check", () => {
    expect(queries.length).toBeGreaterThan(30);
  });

  // The attributes its examples read, so a lowercase environment, context or at, which would be
  // an attribute, fails rather than passing for one
  const attributes = ["country", "userId", "deviceId", "device", "plan", "city", "account"];

  it.each(queries)("%s: parses %s", (_, query) => {
    expect(parseFql(query, { environments: ["staging", "production"], attributes }).errors).toEqual(
      [],
    );
  });
});
