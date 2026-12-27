import type {
  EntityType,
  EvaluationDetails,
  Instruction,
  InstructionIssue,
  InstructionResult,
  InstructionsResponse,
} from "@featurevisor/types";

import { plural } from "./errors";
import { entityOf } from "./request";

/**
 * The terminal report of a response: each instruction and what it gave, each change as a diff,
 * then problems, and one closing line that says what happened and what to do next.
 */

const color = (code: number) => (text: string) =>
  process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`;
const bold = color(1);
const dim = color(2);
const red = color(31);
const green = color(32);
const yellow = color(33);
const cyan = color(36);

function named(value: object): string {
  const entity = entityOf(value);
  return entity ? `${dim(entity.type)} ${entity.key}` : "";
}

function indent(text: string, by = "    ") {
  return text
    .split("\n")
    .map((line) => (line ? `${by}${line}` : line))
    .join("\n");
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2);
}

function details(instruction: Instruction, result: InstructionResult): string[] {
  const data = result as unknown as Record<string, unknown>;
  switch (instruction.op) {
    case "describe": {
      const counts = Object.entries((data.counts as Record<EntityType, number>) || {})
        .filter(([, count]) => count > 0)
        .map(([type, count]) => `${count} ${count === 1 ? type : plural(type)}`);
      return [
        `${dim("hash")} ${data.hash ?? "none"}${data.set ? `  ${dim("set")} ${data.set}` : ""}`,
        ...(Array.isArray(data.environments)
          ? [`${dim("environments")} ${(data.environments as string[]).join(", ")}`]
          : []),
        ...(Array.isArray(data.sets)
          ? [`${dim("sets")} ${(data.sets as string[]).join(", ")}`]
          : []),
        ...(counts.length ? [counts.join(dim(" · "))] : []),
      ];
    }
    case "list": {
      const items = data.items as Record<string, unknown>[];
      if (!items.length) return [dim("nothing matched")];
      return items.map((item) =>
        "value" in item
          ? `${named(item)}  ${dim(String(item.hash))}\n${indent(json(item.value), "  ")}`
          : `${named(item)}  ${dim(String(item.hash))}`,
      );
    }
    case "read":
      return [
        `${dim("hash")} ${data.hash}${data.file ? `  ${dim(String(data.file))}` : ""}`,
        json(data.value),
      ];
    case "references": {
      const lines = (label: string, items: Record<string, unknown>[]) =>
        items.length
          ? [label, ...items.map((item) => `  ${named(item)}  ${dim(String(item.path))}`)]
          : [`${label} ${dim("nothing")}`];
      return [
        ...lines("uses", data.uses as Record<string, unknown>[]),
        ...lines("used by", data.usedBy as Record<string, unknown>[]),
      ];
    }
    case "lint": {
      const errors = data.errors as InstructionIssue[];
      const warnings = data.warnings as InstructionIssue[];
      return [
        data.valid
          ? green("valid")
          : red(`${errors.length} error${errors.length === 1 ? "" : "s"}`),
        ...errors.map((issue) => issueLine(issue, red)),
        ...warnings.map((issue) => issueLine(issue, yellow)),
      ];
    }
    case "evaluate": {
      if ("value" in data) return [json(data.value), because(data.evaluation as EvaluationDetails)];
      const why = data.evaluations as {
        flag: EvaluationDetails;
        variation: EvaluationDetails;
        variables: Record<string, EvaluationDetails>;
      };
      const variables = Object.entries(data.variables as Record<string, unknown>);
      return [
        `${dim("enabled")} ${data.enabled ? green("true") : red("false")}  ${because(why.flag)}`,
        `${dim("variation")} ${data.variation ?? dim("none")}  ${because(why.variation)}`,
        ...(variables.length ? [dim("variables")] : []),
        ...variables.map(
          ([name, value]) => `  ${name} ${JSON.stringify(value)}  ${because(why.variables[name])}`,
        ),
      ];
    }
    case "rename": {
      const updated = data.updated as Record<string, unknown>[];
      return updated.length
        ? [`${dim("updated")} ${updated.map((item) => named(item)).join(dim(", "))}`]
        : [];
    }
    default:
      return [];
  }
}

/** Why an evaluation gave its value, such as "rule 2 · bucket 41234" or "allocated · rule 2" */
function because(details: EvaluationDetails): string {
  const { reason, ruleKey, forceIndex, bucketValue } = details;
  const said =
    (reason === "rule" && ruleKey !== undefined) ||
    (reason === "forced" && forceIndex !== undefined);
  return dim(
    [
      said ? "" : reason.replace(/_/g, " "),
      ruleKey !== undefined ? `rule ${ruleKey}` : "",
      forceIndex !== undefined ? `force ${forceIndex}` : "",
      bucketValue !== undefined ? `bucket ${bucketValue}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );
}

function issueLine(issue: InstructionIssue, paint: (text: string) => string) {
  const where = [named(issue), issue.path ? dim(issue.path) : ""].filter(Boolean).join(" ");
  return `${paint(issue.code)}  ${where ? `${where}  ` : ""}${issue.message}${issue.hint ? dim(` ${issue.hint}`) : ""}`;
}

function paintDiff(diff: string) {
  return diff
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---")) return dim(line);
      if (line.startsWith("@@")) return cyan(line);
      if (line.startsWith("+")) return green(line);
      if (line.startsWith("-")) return red(line);
      return dim(line);
    })
    .join("\n");
}

export function formatReport(instructions: Instruction[], response: InstructionsResponse): string {
  const out: string[] = [""];
  const failedAt = response.errors.find(
    (issue) => issue.instruction !== undefined && response.results.length <= issue.instruction,
  )?.instruction;

  instructions.forEach((instruction, index) => {
    const result = response.results[index];
    const subject = named(instruction);
    const target =
      "to" in instruction && typeof instruction.to === "string"
        ? ` ${dim("→")} ${instruction.to}`
        : "";
    const mark = result ? green("✓") : index === failedAt ? red("✗") : dim("·");
    const op = instruction.op.padEnd(10);
    out.push(
      `  ${mark} ${result || index === failedAt ? bold(op) : dim(op)} ${subject}${target}`.trimEnd(),
    );
    if (result) for (const line of details(instruction, result)) out.push(indent(line, "      "));
    if (index === failedAt) {
      for (const issue of response.errors.filter((item) => item.instruction === index)) {
        out.push(indent(issueLine(issue, red), "      "));
      }
    }
  });

  /** A titled section, one blank line below what came before */
  const section = (title: string) => {
    while (out[out.length - 1] === "") out.pop();
    out.push("", bold(`  ${title}`));
  };

  if (response.changes.length) {
    section("Changes");
    out.push("");
    for (const change of response.changes) {
      const verb = {
        create: green("create"),
        update: yellow("update"),
        delete: red("delete"),
        rename: cyan("rename"),
      }[change.change];
      out.push(
        `  ${verb}  ${change.previousFile ? `${change.previousFile} ${dim("→")} ` : ""}${change.file ?? named(change)}`,
      );
      out.push(
        change.diff.includes("\n@@") ? indent(paintDiff(change.diff)) : dim("    same content"),
        "",
      );
    }
  }

  const others = response.errors.filter(
    (issue) => issue.instruction === undefined || issue.instruction !== failedAt,
  );
  if (others.length) {
    section("Errors");
    for (const issue of others) out.push(indent(issueLine(issue, red)));
  }
  if (response.warnings.length) {
    section("Warnings");
    for (const issue of response.warnings) out.push(indent(issueLine(issue, yellow)));
  }

  while (out[out.length - 1] === "") out.pop();
  out.push("", `  ${summary(response)}`, "");
  return out.join("\n");
}

function summary(response: InstructionsResponse): string {
  const count = response.changes.length;
  const files = `${count} file${count === 1 ? "" : "s"}`;
  if (!response.ok) return red("Nothing was written. Fix the errors above, then run it again.");
  if (response.written) return green(`Written: ${files}.`);
  if (response.dryRun && count)
    return green(
      `Dry run: ${files} would be written. Run it without --dry-run to write ${count === 1 ? "it" : "them"}.`,
    );
  if (response.dryRun) return green("Dry run: nothing would change.");
  return green("Done. Nothing changed.");
}
