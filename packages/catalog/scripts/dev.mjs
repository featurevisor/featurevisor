/* global process */
import fs from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(packageRoot, "../..");

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const arg = process.argv.slice(2).find((value) => value.startsWith(prefix));

  return arg ? arg.slice(prefix.length) : fallback;
}

const project = path.resolve(packageRoot, getArg("project", "../../examples/example-1"));
const port = getArg("port", "3000");
const testReport = getArg("test-report", undefined);
// A separate --out-dir lets several example projects be previewed side by side.
const publicDir = path.resolve(packageRoot, getArg("out-dir", ".catalog-dev"));
const ignoredProjectEntries = new Set([
  ".git",
  "node_modules",
  ".featurevisor",
  "datafiles",
  "catalog",
  "out",
]);

function getExportArgs() {
  return [
    path.join(repoRoot, "packages/cli/bin.js"),
    "catalog",
    "export",
    "--out-dir",
    publicDir,
    "--no-assets",
    ...(testReport ? [`--test-report=${path.resolve(process.cwd(), testReport)}`] : []),
  ];
}

function syncCatalogPackagePublicAssets() {
  const sourceDirectoryPath = path.join(packageRoot, "public");

  if (!fs.existsSync(sourceDirectoryPath)) {
    return;
  }

  fs.mkdirSync(publicDir, { recursive: true });

  for (const entryName of fs.readdirSync(sourceDirectoryPath)) {
    const sourcePath = path.join(sourceDirectoryPath, entryName);
    const destinationPath = path.join(publicDir, entryName);

    if (!fs.statSync(sourcePath).isFile()) {
      continue;
    }

    fs.copyFileSync(sourcePath, destinationPath);
  }
}

function shouldIgnoreProjectPath(targetPath) {
  const relativePath = path.relative(project, targetPath);

  if (!relativePath || relativePath.startsWith("..")) {
    return false;
  }

  return relativePath.split(path.sep).some((part) => ignoredProjectEntries.has(part));
}

function watchProjectTree(rootDirectoryPath, onChange) {
  function collectSnapshotEntries(directoryPath, snapshotEntries) {
    if (shouldIgnoreProjectPath(directoryPath)) {
      return;
    }

    let entries;

    try {
      entries = fs.readdirSync(directoryPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(directoryPath, entry.name);

      if (shouldIgnoreProjectPath(entryPath)) {
        continue;
      }

      if (entry.isDirectory()) {
        collectSnapshotEntries(entryPath, snapshotEntries);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      try {
        const stat = fs.statSync(entryPath);
        const relativePath = path.relative(rootDirectoryPath, entryPath);
        snapshotEntries.push(`${relativePath}:${stat.size}:${stat.mtimeMs}`);
      } catch {
        // Ignore transient filesystem races while editors save files.
      }
    }
  }

  function createSnapshot() {
    const snapshotEntries = [];
    collectSnapshotEntries(rootDirectoryPath, snapshotEntries);
    snapshotEntries.sort();
    return snapshotEntries.join("|");
  }

  let previousSnapshot = createSnapshot();
  const poller = setInterval(() => {
    const nextSnapshot = createSnapshot();

    if (nextSnapshot === previousSnapshot) {
      return;
    }

    previousSnapshot = nextSnapshot;
    onChange(rootDirectoryPath);
  }, 250);

  return () => clearInterval(poller);
}

const packages = ["@featurevisor/catalog", "@featurevisor/core", "@featurevisor/cli"];
for (const workspace of process.argv.slice(2).includes("--no-build") ? [] : packages) {
  const buildResult = spawnSync("npm", ["run", "build", "--workspace", workspace], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });

  if (buildResult.status !== 0) {
    process.exit(buildResult.status || 1);
  }
}

const openBrowser = !process.argv.slice(2).includes("--no-open");

function startVite(env) {
  return spawn(
    "npx",
    ["vite", "--host", "127.0.0.1", "--port", port, ...(openBrowser ? ["--open"] : [])],
    { cwd: packageRoot, stdio: "inherit", env: { ...process.env, ...env } },
  );
}

// The CLI's own server has the data and runs the instructions, and Vite has the app, so that both
// a change to the project and one to the app show in the open page.
if (process.argv.slice(2).includes("--editorial")) {
  const backendPort = String(Number(port) + 1000);
  const backend = spawn(
    "node",
    [
      path.join(repoRoot, "packages/cli/bin.js"),
      "catalog",
      "--editorial",
      `--port=${backendPort}`,
      ...(testReport ? [`--test-report=${path.resolve(process.cwd(), testReport)}`] : []),
    ],
    { cwd: project, stdio: "inherit", env: process.env },
  );
  const vite = startVite({ CATALOG_BACKEND: `http://127.0.0.1:${backendPort}` });
  const stop = (code) => {
    backend.kill();
    vite.kill();
    process.exit(code || 0);
  };
  backend.on("close", stop);
  vite.on("close", stop);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));
  await new Promise(() => {});
}

const exportResult = spawnSync("node", getExportArgs(), {
  cwd: project,
  stdio: "inherit",
  env: process.env,
});

if (exportResult.status !== 0) {
  process.exit(exportResult.status || 1);
}

syncCatalogPackagePublicAssets();

let exportInFlight = false;
let exportQueued = false;
let debounceTimer = null;

function runCatalogExport(reason) {
  if (exportInFlight) {
    exportQueued = true;
    return;
  }

  exportInFlight = true;
  console.log(`\n[catalog] Re-exporting because ${reason}`);

  const child = spawn("node", getExportArgs(), {
    cwd: project,
    stdio: "inherit",
    env: process.env,
  });

  child.on("close", (code) => {
    exportInFlight = false;

    if (code !== 0) {
      console.error(`[catalog] Export failed with exit code ${code || 1}`);
    } else {
      syncCatalogPackagePublicAssets();
    }

    if (exportQueued) {
      exportQueued = false;
      runCatalogExport("more project changes");
    }
  });
}

function scheduleCatalogExport(changedPath) {
  const relativePath = path.relative(project, changedPath) || ".";
  const reason = `project change in ${relativePath}`;

  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runCatalogExport(reason);
  }, 150);
}

const stopWatchingProject = watchProjectTree(project, scheduleCatalogExport);

const vite = startVite({ CATALOG_PUBLIC_DIR: publicDir });

vite.on("close", (code) => {
  stopWatchingProject();
  process.exit(code || 0);
});
