import { z } from "zod";

import type { ProjectConfig } from "../config";
import { refineWithMessage } from "./zodHelpers";
import { getMetadataZodSchema, requiredMetadataChecks } from "./metadataSchema";
import { parseEnginesFloor } from "../engines/constructs";
import { getFeaturevisorVersion } from "../utils/featurevisorVersion";

const targetTagSchema = (projectConfig: ProjectConfig) =>
  refineWithMessage(
    z.string(),
    (value) => projectConfig.tags.includes(value),
    (value) => `Unknown tag "${value}"`,
  );

export function getTargetZodSchema(projectConfig: ProjectConfig) {
  const tagSchema = targetTagSchema(projectConfig);
  const entityPatternSchema = z
    .string()
    .min(1)
    .refine((value) => value.trim() === value, "Entity patterns cannot have surrounding spaces")
    .refine((value) => !value.includes("**"), 'Use "*" for glob-like wildcard matching');
  const entityPatternsSchema = z.union([z.literal("*"), z.array(entityPatternSchema).min(1)]);

  return z
    .object({
      key: z.string().optional(),
      promotable: z.boolean().optional(),
      description: z.string({
        error: (issue) => (issue.input === undefined ? "Required" : undefined),
      }),
      metadata: getMetadataZodSchema(projectConfig).optional(),
      tag: tagSchema.optional(),
      tags: z
        .union([
          z.array(tagSchema).min(1),
          z.object({ or: z.array(tagSchema).min(1) }).strict(),
          z.object({ and: z.array(tagSchema).min(1) }).strict(),
        ])
        .optional(),
      includeFeatures: entityPatternsSchema.optional(),
      excludeFeatures: entityPatternsSchema.optional(),
      includeVariables: entityPatternsSchema.optional(),
      excludeVariables: entityPatternsSchema.optional(),
      includeSchemas: entityPatternsSchema.optional(),
      excludeSchemas: entityPatternsSchema.optional(),
      includeAnnotations: z.boolean().optional(),
      context: z.record(z.string(), z.unknown()).optional(),
      engines: z
        .object({
          featurevisor: z
            .string({
              error: () =>
                'engines.featurevisor is a release in quotes, such as ">=4.16", since YAML reads 4.16 as a number',
            })
            .superRefine((range, context) => {
              const parsed = parseEnginesFloor(range, getFeaturevisorVersion());
              if ("error" in parsed) context.addIssue({ code: "custom", message: parsed.error });
            }),
        })
        .strict()
        .optional(),
      schemaVersion: z
        .enum(["2", "4"], {
          error: () => 'schemaVersion must be the string "2" or "4", in quotes',
        })
        .optional(),
    })
    .strict()
    .check(...requiredMetadataChecks(projectConfig, "targets"))
    .refine((target) => !(target.tag && target.tags), {
      message: 'Only one of "tag" or "tags" can be defined',
      path: ["tags"],
    })
    .refine((target) => !(target.engines && target.schemaVersion === "2"), {
      message:
        'A target with schemaVersion "2" takes no engines, since its datafiles are for the v3 SDK and its conversion already refuses what that SDK cannot read.',
      path: ["engines"],
    });
}
