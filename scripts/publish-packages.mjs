// Publishes the packages whose versions npm does not have yet, for the Publish workflow after
// `lerna version`. `--dry-run` says what it would publish, and publishes nothing.
//
// Publishing every package in one go kept stopping part way: v4.12.0, with catalog, core and
// cli to publish, took four runs of the workflow, each publishing a single package. The cause
// was provenance, not npm: Lerna's signing gives each upload to Sigstore's log a few seconds,
// retries once it is slow, and the retry collides with the entry the first try stored
// (TLOG_CREATE_ENTRY_ERROR, 409). It strikes a package at random, however far apart packages
// go, and a fresh run, signing with a fresh key, gets past it. So this script:
//
// - publishes in dependency order, as many at once as Lerna runs, without a pause between
//   packages: a pause of two minutes made v4.14.0 and v4.15.0 take 25 minutes to publish where
//   the packages themselves took about two, and npm documents no limit it would keep under,
// - after a failure, waits half a minute and publishes again, which skips what npm already has
//   and signs provenance with a fresh key, rather than leave the whole job to be rerun,
// - before each attempt, puts back the package.json files a failed attempt left changed, since
//   Lerna will not start on a changed working tree,
// - stops at once when npm answers E404, its answer to a publish it does not authorise, such as
//   a package whose trusted publisher is missing, which no later attempt can change, and
// - once everything is published, waits until npm serves every new version.
import { execFileSync, spawn } from "node:child_process";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

const REGISTRY = "https://registry.npmjs.org";

function setting(name, fallback) {
  const value = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Runs of `lerna publish` before giving up */
const ATTEMPTS = Math.max(1, setting("PUBLISH_ATTEMPTS", 4));
/** The pause after a failed run, before the next */
const RETRY_WAIT_SECONDS = setting("PUBLISH_RETRY_WAIT_SECONDS", 30);
/**
 * A pause after each package before the next, none unless set. Kept for a registry that ever
 * asks for one: it publishes one package at a time, so it costs this many seconds a package.
 */
const PACE_SECONDS = setting("PUBLISH_PACE_SECONDS", 0);
/** How long to wait, once everything is published, for npm to serve it */
const SERVE_TIMEOUT_SECONDS = setting("PUBLISH_SERVE_TIMEOUT_SECONDS", 600);

const dryRun = process.argv.includes("--dry-run");

// Core's table of constructs names the release each first reads in, for engines on targets.
// The release commit stamps it, so a table still saying "next" was not released by Lerna.
execFileSync("node", ["scripts/stamp-since.mjs", "--check"], { stdio: "inherit" });

// Packages go in dependency order, a package's dependents only once it is published, and
// `from-package` skips versions npm already has. A version npm took but does not show yet is
// tried again, and Lerna counts npm's refusal to publish over it as published.
const lernaPublish = [
  "lerna",
  "publish",
  "from-package",
  "--no-private",
  "--yes",
  // Lerna's throttle publishes one package at a time, starting the next the given number of
  // seconds after the one before ends. Without --throttle it ignores the size and the delay.
  ...(PACE_SECONDS > 0
    ? ["--throttle", "--throttle-size=1", `--throttle-delay=${PACE_SECONDS}`]
    : []),
];

/**
 * Lerna rewrites the package.json of each package it publishes, and puts it back only when the
 * run ends without an error. `lerna version` has already committed the new versions, so a
 * changed package.json here is only what a failed attempt left behind.
 */
function restoreManifests() {
  const changed = execFileSync(
    "git",
    ["diff", "--name-only", "--", ":(glob)packages/*/package.json"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  if (changed.length === 0) return;

  execFileSync("git", ["checkout", "--", ...changed]);
  console.log(`Put back ${changed.join(", ")}, which the failed attempt left changed.`);
}

/** Runs `lerna publish`, showing its output as it comes and keeping it to read afterwards */
function runLernaPublish() {
  return new Promise((resolve) => {
    const child = spawn("npx", lernaPublish, { stdio: ["inherit", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      output += chunk;
    });
    child.on("close", (status) => resolve({ status, output }));
    child.on("error", (error) => resolve({ status: 1, output: String(error) }));
  });
}

/** The packages npm refused with E404, or an empty list when it refused none */
function refusedPackages(output) {
  if (!/ERR! E404/.test(output)) return [];

  const names = [...output.matchAll(/Package failed to publish: (\S+)/g)].map((match) => match[1]);
  return names.length > 0 ? names : ["a package"];
}

/** The public packages, in dependency order */
function publicPackages() {
  const output = execFileSync("npx", ["lerna", "ls", "--toposort", "--json", "--loglevel=silent"], {
    encoding: "utf8",
  });
  return JSON.parse(output).filter((pkg) => !pkg.private);
}

/** Whether npm serves this version, as an install would see it */
async function served(pkg) {
  try {
    const response = await fetch(`${REGISTRY}/${pkg.name.replace("/", "%2F")}/${pkg.version}`, {
      headers: { accept: "application/json" },
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function notServed(packages) {
  const results = await Promise.all(packages.map(served));
  return packages.filter((_, index) => !results[index]);
}

const named = (packages) => packages.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ");
const duration = (seconds) =>
  seconds < 90 ? `${seconds} seconds` : `${Math.round((seconds / 60) * 10) / 10} minutes`;

async function waitUntilServed(packages) {
  const deadline = Date.now() + SERVE_TIMEOUT_SECONDS * 1000;
  let waiting = await notServed(packages);
  while (waiting.length > 0 && Date.now() < deadline) {
    await delay(Math.min(5_000, deadline - Date.now()));
    waiting = await notServed(waiting);
  }
  return waiting;
}

async function main() {
  const packages = publicPackages();
  for (let attempt = 1; ; attempt++) {
    const missing = await notServed(packages);
    if (missing.length === 0) {
      console.log("npm has every package's version.");
      return;
    }
    console.log(`Publishing ${named(missing)}, attempt ${attempt} of ${ATTEMPTS}.`);
    if (dryRun) {
      console.log(`Would run: npx ${lernaPublish.join(" ")}`);
      return;
    }

    restoreManifests();
    const { status, output } = await runLernaPublish();
    if (status === 0) {
      const late = await waitUntilServed(missing);
      if (late.length > 0) {
        console.log(
          `::warning::npm does not serve ${named(late)} yet, ${duration(SERVE_TIMEOUT_SECONDS)} after publishing.`,
        );
      }
      return;
    }

    const refused = refusedPackages(output);
    if (refused.length > 0) {
      console.log(
        `::error::npm refused ${refused.join(", ")} with E404, which it answers when a publish is not authorised. Check the trusted publisher in each package's settings on npmjs.com: repository featurevisor/featurevisor, workflow publish.yml, no environment. Trying again cannot change that, so publishing stops here. Rerun the job once it is set.`,
      );
      process.exit(1);
    }

    if (attempt >= ATTEMPTS) {
      console.log(`::error::Publishing failed ${ATTEMPTS} times. Rerun the job to try again.`);
      process.exit(1);
    }
    console.log(
      `::warning::Publishing failed on attempt ${attempt} of ${ATTEMPTS}. Trying again in ${duration(RETRY_WAIT_SECONDS)}.`,
    );
    await delay(RETRY_WAIT_SECONDS * 1000);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
