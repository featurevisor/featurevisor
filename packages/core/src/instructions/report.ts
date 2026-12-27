import type {
  EvaluationDetails,
  Instruction,
  InstructionIssue,
  InstructionOp,
  InstructionResult,
  InstructionsResponse,
  ReferenceLocation,
  RenameInstruction,
} from "@featurevisor/types";

import {
  CLI_COLOR_CYAN,
  CLI_COLOR_DIM,
  CLI_COLOR_GREEN,
  CLI_COLOR_RED,
  CLI_COLOR_YELLOW,
  colorize,
} from "../tester/cliFormat";
import { count } from "./errors";
import { entityOf } from "./request";
import { isObject } from "./values";

/**
 * The terminal report of a response: each instruction and what it gave, each change as a diff,
 * then problems, and one closing line that says what happened and what to do next.
 */

const color = (code: number) => (text: string) =>
  process.env.NO_COLOR ? text : colorize(text, code);
const bold = color(1);
const dim = color(CLI_COLOR_DIM);
const red = color(CLI_COLOR_RED);
const green = color(CLI_COLOR_GREEN);
const yellow = color(CLI_COLOR_YELLOW);
const cyan = color(CLI_COLOR_CYAN);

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

/** `label value` for each value there is, on one line */
function facts(values: Record<string, string | undefined>): string {
  return Object.entries(values)
    .filter(([, value]) => value)
    .map(([label, value]) => `${dim(label)} ${value}`)
    .join("  ");
}

/** What each operation found, for those whose result says more than that they succeeded */
const DETAILS: { [Op in InstructionOp]?: (result: InstructionResult<Op>) => string[] } = {
  describe({ hash, set, sets, config, counts }) {
    const present = Object.entries(counts ?? {}).filter(([, number]) => number > 0);
    return [
      facts({ hash: hash ?? "none", set }),
      facts({ environments: (config.environments || []).join(", ") }),
      facts({ sets: (sets || []).join(", ") }),
      present.map(([type, number]) => count(number, type)).join(dim(" · ")),
    ].filter(Boolean);
  },

  list({ items }) {
    if (!items.length) return [dim("nothing matched")];
    return items.flatMap((item) => {
      const found = item.value ?? item.values;
      const { uses, usedBy } = item;
      const counts = facts({
        uses: uses && String(uses.length),
        "used by": usedBy && String(usedBy.length),
      });
      return [
        `${named(item)}  ${dim(item.hash)}${counts ? `  ${counts}` : ""}`,
        ...(found === undefined ? [] : [indent(json(found), "  ")]),
      ];
    });
  },

  read: ({ hash, file, value, source }) => [
    `${facts({ hash })}${file ? `  ${dim(file)}` : ""}`,
    source ?? json(value),
  ],

  references({ uses, usedBy }) {
    const lines = (label: string, places: ReferenceLocation[]) =>
      places.length
        ? [label, ...places.map((place) => `  ${named(place)}  ${dim(place.path)}`)]
        : [`${label} ${dim("nothing")}`];
    return [...lines("uses", uses), ...lines("used by", usedBy)];
  },

  lint: ({ valid, errors, warnings }) => [
    valid ? green("valid") : red(count(errors.length, "error")),
    ...errors.map((issue) => issueLine(issue, red)),
    ...warnings.map((issue) => issueLine(issue, yellow)),
  ],

  test: ({ passed, assertions, failures }) => [
    `${green(`${assertions.passed} passed`)}${passed ? "" : `  ${red(`${assertions.failed} failed`)}`}`,
    ...failures.map((issue) => issueLine(issue, red)),
  ],

  evaluate(result) {
    if ("variable" in result) return [json(result.value), because(result.evaluation)];
    const { enabled, variation, variables, evaluations: why } = result;
    const names = Object.keys(variables);
    return [
      `${dim("enabled")} ${enabled ? green("true") : red("false")}  ${because(why.flag)}`,
      `${dim("variation")} ${variation ?? dim("none")}  ${because(why.variation)}`,
      ...(names.length ? [dim("variables")] : []),
      ...names.map(
        (name) => `  ${name} ${JSON.stringify(variables[name])}  ${because(why.variables[name])}`,
      ),
    ];
  },

  datafile({ datafile }) {
    const size = (entries: object | undefined) => String(Object.keys(entries ?? {}).length);
    const { revision, features, segments, variables } = datafile;
    return [
      facts({
        revision,
        features: size(features),
        "global variables": size(variables),
        segments: size(segments),
        bytes: String(Buffer.byteLength(JSON.stringify(datafile))),
      }),
    ];
  },

  rename: ({ updated }) =>
    updated.length ? [`${dim("updated")} ${updated.map(named).join(dim(", "))}`] : [],
};

function details(op: InstructionOp, result: InstructionResult): string[] {
  const lines = DETAILS[op] as ((result: InstructionResult) => string[]) | undefined;
  return lines?.(result) ?? [];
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
      if (line.startsWith("@@")) return cyan(line);
      if (line.startsWith("+")) return green(line);
      if (line.startsWith("-")) return red(line);
      return dim(line);
    })
    .join("\n");
}

export function formatReport(instructions: Instruction[], response: InstructionsResponse): string {
  const out: string[] = [""];
  const others = new Set(response.errors);

  instructions.forEach((given, index) => {
    const result = response.results[index];
    // why an instruction gave no result is said below it, and what is wrong with changes at the end
    const errors = result ? [] : response.errors.filter((issue) => issue.instruction === index);
    // one in a request that was refused may be anything
    const instruction = (isObject(given) ? given : {}) as Partial<RenameInstruction>;
    const op = (typeof instruction.op === "string" ? instruction.op : "?").padEnd(10);
    const target = typeof instruction.to === "string" ? ` ${dim("→")} ${instruction.to}` : "";
    const [mark, paint] = result
      ? [green("✓"), bold]
      : errors.length
        ? [red("✗"), bold]
        : [dim("·"), dim];
    out.push(`  ${mark} ${paint(op)} ${named(instruction)}${target}`.trimEnd());
    if (result) for (const line of details(given.op, result)) out.push(indent(line, "      "));
    for (const issue of errors) {
      out.push(indent(issueLine(issue, red), "      "));
      others.delete(issue);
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
      // the line above names the files, so the diff's own header would only say it again
      const hunks = change.diff.indexOf("\n@@") + 1;
      out.push(
        `  ${verb}  ${change.previousFile ? `${change.previousFile} ${dim("→")} ` : ""}${change.file ?? named(change)}`,
        ...(change.hints ?? []).map(({ message }) => `    ${yellow(message)}`),
      );
      out.push(
        hunks > 0 ? indent(paintDiff(change.diff.slice(hunks))) : dim("    same content"),
        "",
      );
    }
  }

  if (others.size) {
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
  const changed = response.changes.length;
  const files = count(changed, "file");
  if (!response.ok && response.written) return red("Written in part. See the errors above.");
  if (!response.ok) return red("Nothing was written. Fix the errors above, then run it again.");
  if (response.written) return green(`Written: ${files}.`);
  if (response.dryRun && changed)
    return green(
      `Dry run: ${files} would be written. Run it without --dry-run to write ${changed === 1 ? "it" : "them"}.`,
    );
  if (response.dryRun) return green("Dry run: nothing would change.");
  return green("Done. Nothing changed.");
}
