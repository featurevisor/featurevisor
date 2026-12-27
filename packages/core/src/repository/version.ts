import * as path from "node:path";

import type { RepositoryResponse } from "@featurevisor/catalog";

import type { ProjectConfig } from "../config";
import type { Git } from "./git";
import { refuse } from "./outcome";
import { createIdentify } from "./read";

/** What a definition's file said as of a commit, for going back to that */
export async function readVersion(
  git: Git,
  rootDirectoryPath: string,
  config: ProjectConfig,
  { commit, file }: { commit: string; file: string },
): Promise<RepositoryResponse> {
  const target = path.join(rootDirectoryPath, ...file.split("/"));
  if (!/^[0-9a-f]{7,64}$/.test(commit) || !createIdentify(config)(target)) {
    return refuse("Ask for the file of a definition as of a commit, by its hash.");
  }
  // As it would be checked out, and from where the project is in the repository
  const answer = await git(["cat-file", "--filters", `${commit}:./${file}`]);
  if (!answer.ok) return refuse(`${file} is not there as of that commit.`);
  return { version: answer.output.toString("utf8") };
}
