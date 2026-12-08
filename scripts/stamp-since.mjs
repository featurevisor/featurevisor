// Writes the release being published into Core's table of constructs, for `engines` on
// targets. A pull request writes `since: "next"`, since Lerna only chooses the version from the
// conventional commits when releasing. Lerna runs this as the root `version` script, after
// bumping every package and before the release commit, so that commit carries the number.
//
// `--check` fails when the table still holds "next", which the publish script runs first.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

export const CONSTRUCTS_PATH = "packages/core/src/engines/constructs.ts";

/** The release a construct ships in: major.minor, or the full version for a patch. */
export function releaseOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`Cannot stamp constructs with version "${version}"`);
  return match[3] === "0" ? `${match[1]}.${match[2]}` : `${match[1]}.${match[2]}.${match[3]}`;
}

/** Replaces every `since: "next"` in the table's source with the release. */
export function stampSince(source, version) {
  return source.replace(/since: "next"/g, `since: "${releaseOf(version)}"`);
}

export function hasUnstamped(source) {
  return /since: "next"/.test(source);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = new URL("../", import.meta.url);
  const path = new URL(CONSTRUCTS_PATH, root);
  const source = readFileSync(path, "utf8");
  if (process.argv.includes("--check")) {
    if (hasUnstamped(source)) {
      console.error(
        `${CONSTRUCTS_PATH} still has since: "next". Release with \`lerna version\`, whose root version script stamps it.`,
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
      writeFileSync(path, stamped);
      execFileSync("git", ["add", CONSTRUCTS_PATH], { cwd: root, stdio: "inherit" });
      console.log(`Stamped constructs with ${releaseOf(version)}.`);
    }
  }
}
