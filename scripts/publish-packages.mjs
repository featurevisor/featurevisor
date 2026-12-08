// Publishes the packages whose versions npm does not have yet, for the Publish workflow after
// `lerna version`. `--dry-run` says what it would publish, and publishes nothing.
//
// Publishing every package in one go keeps stopping part way. The cause is provenance, not
// npm: Lerna gives each upload to Sigstore's log five seconds, retries once it is slower, and
// the retry collides with the entry the first try stored (TLOG_CREATE_ENTRY_ERROR, 409). It
// strikes packages at random, 9 of 21 signings over three minutes for v4.16.0, and a package
// that fails holds back every package depending on it, so on a slow day no single run gets
// through them all. Lerna hands npm settings on as text, which npm's fetch refuses as a
// timeout, so the five seconds cannot be raised from here. So this script:
//
// - publishes in dependency order, as many at once as Lerna runs, without a pause between
//   packages,
// - after a failure, waits half a minute and publishes again, which skips what npm already has
//   and signs provenance with a fresh key. It keeps going while attempts publish something,
//   and gives up only once eight in a row publish nothing, so a failure that repeats, such as
//   a broken package, takes about seven minutes to give up on,
// - gives each attempt an empty npm cache. Lerna would otherwise read the versions npm listed
//   before the first attempt, which npm lets it keep for five minutes, and sign again what an
//   earlier attempt published, each signing one more chance of the same failure,
// - before each attempt, puts back the package.json files a failed attempt left changed, since
//   Lerna will not start on a changed working tree,
// - stops at once when npm answers E404, its answer to a publish it does not authorise, such as
//   a package whose trusted publisher is missing, which no later attempt can change, and
// - once everything is published, waits until npm serves every new version.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

const REGISTRY = "https://registry.npmjs.org";

function setting(name, fallback) {
  const value = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Attempts in a row that publish nothing before giving up */
const IDLE_ATTEMPTS = Math.max(1, setting("PUBLISH_IDLE_ATTEMPTS", 8));
/** The pause after a failed attempt, before the next */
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

/**
 * Runs `lerna publish` with an empty npm cache, showing its output as it comes and keeping it to
 * read afterwards
 */
function runLernaPublish() {
  const cache = mkdtempSync(join(tmpdir(), "lerna-publish-cache-"));
  return new Promise((resolve) => {
    const child = spawn("npx", lernaPublish, {
      stdio: ["inherit", "pipe", "pipe"],
      env: { ...process.env, npm_config_cache: cache },
    });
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
  }).finally(() => rmSync(cache, { recursive: true, force: true }));
}

/** The packages Lerna published, as name@version */
function publishedPackages(output) {
  return [...output.matchAll(/success published (\S+) (\S+)/g)].map(
    (match) => `${match[1]}@${match[2]}`,
  );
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
  let idle = 0;
  for (let attempt = 1; ; attempt++) {
    const missing = await notServed(packages);
    if (missing.length === 0) {
      console.log("npm has every package's version.");
      return;
    }
    console.log(`Publishing ${named(missing)}, attempt ${attempt}.`);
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

    const published = publishedPackages(output);
    idle = published.length > 0 ? 0 : idle + 1;
    if (idle >= IDLE_ATTEMPTS) {
      console.log(
        `::error::Publishing failed, the last ${IDLE_ATTEMPTS} attempts publishing nothing. Rerun the job to try again.`,
      );
      process.exit(1);
    }
    console.log(
      published.length > 0
        ? `::warning::Attempt ${attempt} published ${published.join(", ")}, then failed. Trying again in ${duration(RETRY_WAIT_SECONDS)}.`
        : `::warning::Attempt ${attempt} published nothing, ${idle} in a row of the ${IDLE_ATTEMPTS} allowed. Trying again in ${duration(RETRY_WAIT_SECONDS)}.`,
    );
    await delay(RETRY_WAIT_SECONDS * 1000);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
