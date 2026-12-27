import { z } from "zod";

import type { ProjectConfig } from "../config";
import { getMetadataZodSchema, requiredMetadataChecks } from "./metadataSchema";

/** A query kept in the project: what it is for, and its FQL */
export function getQueryZodSchema(projectConfig: ProjectConfig) {
  const required = (issue: { input?: unknown }) =>
    issue.input === undefined ? "Required" : undefined;
  return z
    .object({
      key: z.string().optional(),
      description: z.string({ error: required }),
      metadata: getMetadataZodSchema(projectConfig).optional(),
      query: z
        .string({ error: required })
        .refine((value) => value.trim() !== "", "Write the query's FQL, such as FROM features"),
    })
    .strict()
    .check(...requiredMetadataChecks(projectConfig, "queries"));
}
