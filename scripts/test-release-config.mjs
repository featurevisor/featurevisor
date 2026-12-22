import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const lerna = JSON.parse(readFileSync(new URL("../lerna.json", import.meta.url), "utf8"));
assert.equal(lerna.command.version.changelogPreset, "conventionalcommits");

// Match what Lerna's version command loads: the preset beside Lerna, and the parser used by
// the git client of its conventional-recommended-bump, not a separately installed version.
const resolveFrom = (specifier, packageJson) =>
  findPackageJSON(specifier, pathToFileURL(packageJson));
const importPackage = (packageJson) => {
  const { exports } = JSON.parse(readFileSync(packageJson, "utf8"));
  const entry = typeof exports === "string" ? exports : exports.import || exports["."];
  return import(pathToFileURL(join(dirname(packageJson), entry)).href);
};
async function main() {
  const lernaPackage = findPackageJSON("lerna", import.meta.url);
  const presetModule = await importPackage(
    resolveFrom("conventional-changelog-conventionalcommits", lernaPackage),
  );
  const preset = await presetModule.default();
  const { CommitParser } = await importPackage(
    resolveFrom(
      "conventional-commits-parser",
      resolveFrom(
        "@conventional-changelog/git-client",
        resolveFrom("conventional-recommended-bump", lernaPackage),
      ),
    ),
  );
  const parser = new CommitParser(preset.parser);
  for (const [message, expected] of [
    ["fix: correct a condition", 2],
    ["feat: add a new operator", 1],
    ["refactor!: remove an obsolete API", 0],
    ["feat(sdk)!: change evaluation", 0],
    ["refactor: replace an API\n\nBREAKING CHANGE: use the new API", 0],
  ]) {
    const result = await preset.whatBump([parser.parse(message)]);
    assert.equal(result.level, expected, message);
  }
  console.log("Release preset recognises fixes, features, breaking headers and breaking footers.");

  // Lerna runs the root version script before the release commit, which stamps the release
  // into Core's table of constructs for engines on targets.
  const root = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(root.scripts.version, "node scripts/stamp-since.mjs");
  const { stampSince, hasUnstamped, releaseOf, stampSchemasPeer } =
    await import("./stamp-since.mjs");
  const table = readFileSync(
    new URL("../packages/core/src/engines/constructs.ts", import.meta.url),
    "utf8",
  );
  const stamped = stampSince(table, "4.16.0");
  assert.ok(!hasUnstamped(stamped), "every construct names its release once stamped");
  assert.ok(!stamped.includes('since: "4.16.0"'));
  assert.equal(releaseOf("4.16.0"), "4.16");
  assert.equal(releaseOf("4.16.2"), "4.16.2");
  assert.ok(hasUnstamped('{ since: "next" }'));
  assert.ok(hasUnstamped('{\n  since: "next",\n}'));
  // Only the table's entries change, never the same words in a comment.
  assert.equal(stampSince('// writes `since: "next"`', "4.16.0"), '// writes `since: "next"`');
  assert.equal(stampSince('{ since: "next", id }', "4.16.0"), '{ since: "4.16", id }');
  console.log("The release version script stamps constructs for engines.");

  // And the version of the schemas package its React package works with, and nothing else.
  const manifest = readFileSync(
    new URL("../packages/schemas-react/package.json", import.meta.url),
    "utf8",
  );
  const range = JSON.parse(manifest).peerDependencies["@featurevisor/schemas"];
  assert.equal(
    stampSchemasPeer(manifest, "4.99.1"),
    manifest.replace(`"@featurevisor/schemas": "${range}"`, '"@featurevisor/schemas": "^4.99.1"'),
  );
  console.log("The release version script stamps the schemas React package's peer range.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
