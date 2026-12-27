// Writes the release being published into Core's table of constructs, for `engines` on
// targets. A pull request marks a construct's `since` as "next", since Lerna only chooses the
// version from the conventional commits when releasing. Lerna runs this as the root `version`
// script, after bumping every package and before the release commit, so that commit carries
// the number. The publish job built Core before Lerna ran, so Core is built again here, and
// npm receives the stamped table.
//
// It also writes the schemas package's version into the range `@featurevisor/schemas-react`
// takes it with as a peer, since Lerna leaves peer ranges alone and the React package reads
// what only the release published with it, or a later one, exports for it.
//
// `--check` fails when the table, as written or as built, still has "next". The publish
// script runs it first.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const CONSTRUCTS_PATH = "packages/core/src/engines/constructs.ts";
const SCHEMAS_REACT_PATH = "packages/schemas-react/package.json";
const BUILT_PATH = "packages/core/lib/engines/constructs.js";

// A construct's `since: "next"` in the table, and not the same words in a comment.
const UNSTAMPED = /(\bsince:\s*)"next"(?=\s*[,}])/;

/** The release a construct ships in: major.minor, or the full version for a patch. */
export function releaseOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`Cannot stamp constructs with version "${version}"`);
  return match[3] === "0" ? `${match[1]}.${match[2]}` : `${match[1]}.${match[2]}.${match[3]}`;
}

/** Replaces every construct's `since: "next"` in the table's source with the release. */
export function stampSince(source, version) {
  return source.replace(new RegExp(UNSTAMPED, "g"), `$1"${releaseOf(version)}"`);
}

export function hasUnstamped(source) {
  return UNSTAMPED.test(source);
}

/** Takes `@featurevisor/schemas` as a peer from the given version, in a manifest's text. */
export function stampSchemasPeer(manifest, version) {
  const json = JSON.parse(manifest);
  json.peerDependencies["@featurevisor/schemas"] = `^${version}`;
  return JSON.stringify(json, null, 2) + "\n";
}

/** The constructs Core's built table, the one npm receives, still marks as unreleased. */
export function unstampedBuiltConstructs(root) {
  const built = fileURLToPath(new URL(BUILT_PATH, root));
  if (!existsSync(built)) throw new Error(`${BUILT_PATH} is missing. Build Core first.`);
  const { ENGINE_CONSTRUCTS, NEXT_RELEASE } = createRequire(import.meta.url)(built);
  return Object.keys(ENGINE_CONSTRUCTS).filter(
    (id) => ENGINE_CONSTRUCTS[id].since === NEXT_RELEASE,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = new URL("../", import.meta.url);
  const table = new URL(CONSTRUCTS_PATH, root);
  const source = readFileSync(table, "utf8");
  if (process.argv.includes("--check")) {
    const unstamped = unstampedBuiltConstructs(root);
    if (hasUnstamped(source) || unstamped.length) {
      console.error(
        `Core's constructs still say "next"${unstamped.length ? ` (${unstamped.join(", ")})` : ""}. Release with \`lerna version\`, whose root version script stamps and builds them.`,
      );
      process.exit(1);
    }
    console.log("Every construct names its release.");
  } else {
    const { version } = JSON.parse(
      readFileSync(new URL("packages/core/package.json", root), "utf8"),
    );
    const stamped = stampSince(source, version);
    if (stamped !== source) {
      writeFileSync(table, stamped);
      execFileSync("git", ["add", CONSTRUCTS_PATH], { cwd: root, stdio: "inherit" });
      execFileSync("npm", ["run", "build"], {
        cwd: new URL("packages/core/", root),
        stdio: "inherit",
      });
      console.log(`Stamped constructs with ${releaseOf(version)} and built Core.`);
    }

    const schemas = JSON.parse(
      readFileSync(new URL("packages/schemas/package.json", root), "utf8"),
    );
    const manifest = new URL(SCHEMAS_REACT_PATH, root);
    const before = readFileSync(manifest, "utf8");
    const after = stampSchemasPeer(before, schemas.version);
    if (after !== before) {
      writeFileSync(manifest, after);
      execFileSync("git", ["add", SCHEMAS_REACT_PATH], { cwd: root, stdio: "inherit" });
      console.log(`Stamped the schemas React package's range with ^${schemas.version}.`);
    }
  }
}
