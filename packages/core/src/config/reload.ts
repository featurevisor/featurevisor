import * as fs from "node:fs";
import * as path from "node:path";

import { CONFIG_MODULE_NAME, getProjectConfig, type ProjectConfig } from "./projectConfig";

/**
 * Loading a project's configuration again, for a process that outlives an edit to it. Node keeps
 * the first version of a module for as long as it runs.
 */

/** Whether a module is one of the project's own, and not of a package it uses */
function ownModules(rootDirectoryPath: string): (file: string) => boolean {
  const root = fs.realpathSync(rootDirectoryPath) + path.sep;
  return (file) =>
    file.startsWith(root) && !file.slice(root.length).split(path.sep).includes("node_modules");
}

/** The files a loaded configuration came from: its module, and those of the project it requires */
export function getProjectConfigFiles(rootDirectoryPath: string): string[] {
  const isOwn = ownModules(rootDirectoryPath);
  const files = new Set([require.resolve(path.join(rootDirectoryPath, CONFIG_MODULE_NAME))]);
  // a set gives what is added to it while it is read, so this reaches every module below
  for (const file of files) {
    for (const { filename } of require.cache[file]?.children ?? []) {
      if (isOwn(filename)) files.add(filename);
    }
  }
  return [...files];
}

/** Where Node found each module it was asked for, which it never looks up again */
const foundModules: Record<string, string> = require("node:module")._pathCache ?? {};

export function reloadProjectConfig(rootDirectoryPath: string): ProjectConfig {
  const isOwn = ownModules(rootDirectoryPath);
  for (const file of getProjectConfigFiles(rootDirectoryPath)) delete require.cache[file];
  // one may be elsewhere by now, as when helpers.js becomes helpers/index.js
  for (const [request, file] of Object.entries(foundModules)) {
    if (isOwn(file)) delete foundModules[request];
  }
  const before = new Set(Object.keys(require.cache));
  try {
    return getProjectConfig(rootDirectoryPath);
  } catch (error) {
    // Node forgets a module that fails to load, but not the ones it had required by then
    for (const file of Object.keys(require.cache)) {
      if (!before.has(file) && isOwn(file)) delete require.cache[file];
    }
    throw error;
  }
}
