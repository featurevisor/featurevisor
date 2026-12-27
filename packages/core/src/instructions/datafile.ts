import type { DatafileContent, InstructionOp, InstructionResult } from "@featurevisor/types";

import { buildRuntimeDatafiles } from "../builder/buildRuntimeDatafiles";
import { suggestKey } from "../linter/suggestKey";
import { getFeaturevisorVersion } from "../utils/featurevisorVersion";
import { InstructionError, messageOf, sentence } from "./errors";
import type { Named, OperationContext } from "./operations";
import { ENTITY_TYPES } from "./request";
import type { Stage } from "./stage";
import { clone } from "./values";

/** Building the staged project, for an application to load or for an evaluation to read */

/** What a datafile is built from, which leaves out what only tests and reports read */
const BUILT = ENTITY_TYPES.filter((type) => !["test", "scenario", "query"].includes(type));

/** The environment to build for, or false in a project without any */
function environmentOf(
  stage: Stage,
  op: InstructionOp,
  environment: string | undefined,
): string | false {
  const environments = stage.config.environments || [];
  const invalid = (message: string) => new InstructionError("invalid_request", message);
  if (!environments.length) {
    if (environment === undefined) return false;
    throw invalid(`This project has no environments, so "${op}" takes none.`);
  }
  if (environment === undefined) {
    throw invalid(
      `This project has environments, so "${op}" needs one of ${environments.map((name) => `"${name}"`).join(", ")}.`,
    );
  }
  if (!environments.includes(environment)) {
    throw invalid(
      `Unknown environment "${environment}".${suggestKey(environment, environments) || ` The environments are ${environments.join(", ")}.`}`,
    );
  }
  return environment;
}

/**
 * The datafile the staged project gives, for one Target or whole, as `build` would write it. Users are bucketed by the
 * project's saved allocation state, which building here reads and never writes.
 */
export async function buildStaged(
  stage: Stage,
  op: InstructionOp,
  given: { environment?: string; target?: string },
): Promise<DatafileContent> {
  const { target } = given;
  const environment = environmentOf(stage, op, given.environment);
  if (target !== undefined) await stage.expect("target", target);
  const selection = { environment, target };
  return stage
    .remember(`datafile ${JSON.stringify(selection)}`, BUILT, async () => {
      const built = await buildRuntimeDatafiles(stage.dependencies, {
        ...selection,
        revision: "",
        revisionFromHash: true,
        includeSchemas: ["*"],
        featurevisorVersion: getFeaturevisorVersion(),
      });
      return built[0].datafile;
    })
    .catch((error) => {
      throw new InstructionError(
        "build_failed",
        `The project could not be built: ${sentence(messageOf(error))} Lint it to see why.`,
      );
    });
}

export async function datafile(
  { environment, target }: Named<"datafile">,
  { stage }: OperationContext,
): Promise<InstructionResult<"datafile">> {
  return { datafile: clone(await buildStaged(stage, "datafile", { environment, target })) };
}
