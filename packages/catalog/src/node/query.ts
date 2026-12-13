import * as fs from "fs";
import * as path from "path";

import type { DatafileContent } from "@featurevisor/types";

import { getDeadlineClock } from "../metadata";
import { parseFql, type FqlError, type FqlProject } from "../query/fql";
import { toJson } from "../query/json";
import { toMarkdown } from "../query/markdown";
import { evaluates } from "../query/report";
import { EVALUATION_LIMIT, datafileEnvironments, runReport } from "../query/run";
import { summaryOf } from "../query/summary";
import { BETA_NOTE, toText } from "../query/text";
import { buildCatalogQueryData, type CatalogRuntime } from "./index";

/** A report that does not run: it does not parse, needs too many evaluations, or has no input */
export const QUERY_ERROR_EXIT_CODE = 2;

/** Rows returned with `--exit-code` */
export const QUERY_ROWS_EXIT_CODE = 1;

interface QueryParsedOptions {
  report?: string;
  file?: string;
  json?: boolean;
  pretty?: boolean;
  format?: string;
  exitCode?: boolean;
  maxEvaluations?: number;
  set?: string;
  [key: string]: unknown;
}

/** Where the command reads and writes, so tests can give their own */
export interface QueryIO {
  stdin: { isTTY?: boolean } & AsyncIterable<string | Buffer>;
  stdout: { isTTY?: boolean; write(text: string): unknown };
  stderr: { write(text: string): unknown };
  env: Record<string, string | undefined>;
}

const processIO = (): QueryIO => ({
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
});

interface QueryPluginHandlerOptions {
  rootDirectoryPath: string;
  projectConfig: any;
  datasource: any;
  parsed: QueryParsedOptions;
}

export interface QueryPlugin {
  command: string;
  description: string;
  handler: (options: QueryPluginHandlerOptions) => Promise<number>;
  examples: Array<{ command: string; description: string }>;
}

class QueryInputError extends Error {}

async function readStream(stream: AsyncIterable<string | Buffer>) {
  let text = "";
  for await (const chunk of stream) text += typeof chunk === "string" ? chunk : chunk.toString();
  return text;
}

/** The report's text and where it came from, from an argument, `--file` or standard input */
async function readReport(parsed: QueryParsedOptions, rootDirectoryPath: string, io: QueryIO) {
  const argument = typeof parsed.report === "string" ? parsed.report : undefined;
  const file = typeof parsed.file === "string" ? parsed.file : undefined;
  if (argument !== undefined && file !== undefined) {
    throw new QueryInputError("Give the report as an argument or with --file, not both.");
  }
  if (file !== undefined) {
    const filePath = path.resolve(rootDirectoryPath, file);
    if (!fs.existsSync(filePath)) throw new QueryInputError(`No report file at ${file}.`);
    return { text: fs.readFileSync(filePath, "utf8"), source: file };
  }
  if (argument !== undefined) return { text: argument, source: undefined };
  if (!io.stdin.isTTY) return { text: await readStream(io.stdin), source: undefined };
  throw new QueryInputError(
    'Give a report as an argument, with --file, or on standard input, such as: featurevisor query "FROM features WHERE owner notExists"',
  );
}

/** A parse error as a compiler prints one, with the line and a caret under the column */
function formatParseError(error: FqlError, text: string, source: string | undefined) {
  const line = text.split(/\r?\n/)[error.line - 1];
  // An error can point at the space before what it is about, so the caret moves onto the word
  let column = error.column;
  while (line !== undefined && column <= line.length && /\s/.test(line[column - 1])) column += 1;
  if (line === undefined || column > line.length) column = error.column;
  const where = `${source ? `${source}:` : ""}${error.line}:${column}`;
  if (line === undefined) return `${where}: ${error.message}`;
  const caret = " ".repeat(Math.max(0, column - 1)) + "^";
  return `${where}: ${error.message}\n  ${line}\n  ${caret}`;
}

/** Runs an FQL report against the project on disk, as the Catalog's Query page runs it */
export function createQueryPlugin(
  runtime: CatalogRuntime,
  io: () => QueryIO = processIO,
): QueryPlugin {
  return {
    command: "query [report]",
    description: `Run an FQL report against the project, as the Catalog's Query page does (${BETA_NOTE})`,
    handler: async ({ rootDirectoryPath, projectConfig, datasource, parsed }) => {
      const { stdout, stderr, env } = io();
      const json = Boolean(parsed.json);
      const format = typeof parsed.format === "string" ? parsed.format : "text";
      const fail = (message: string, errors?: Array<FqlError & { text?: string }>) => {
        if (json) {
          stdout.write(
            JSON.stringify(
              { error: { message, ...(errors ? { errors } : {}) } },
              null,
              parsed.pretty ? 2 : undefined,
            ) + "\n",
          );
        } else {
          stderr.write(`${message}\n`);
        }
        return QUERY_ERROR_EXIT_CODE;
      };

      if (json && format !== "text") {
        return fail(`--json and --format=${format} each name an output. Use one.`);
      }
      if (format !== "text" && format !== "markdown") {
        return fail(`Unknown --format=${format}. Use text or markdown.`);
      }
      const limit = parsed.maxEvaluations ?? EVALUATION_LIMIT;
      if (!Number.isInteger(limit) || limit < 1) {
        return fail("--max-evaluations takes a whole number above zero.");
      }

      let input: { text: string; source: string | undefined };
      try {
        input = await readReport(parsed, rootDirectoryPath, io());
      } catch (error) {
        if (error instanceof QueryInputError) return fail(error.message);
        throw error;
      }
      if (!input.text.trim()) return fail("The report is empty.");

      let data: Awaited<ReturnType<typeof buildCatalogQueryData>>;
      try {
        data = await buildCatalogQueryData(
          runtime,
          rootDirectoryPath,
          projectConfig,
          datasource,
          typeof parsed.set === "string" ? parsed.set : undefined,
        );
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }

      // Names the report may read, as the page checks them
      const environments: string[] = Array.isArray(projectConfig.environments)
        ? projectConfig.environments
        : [];
      const { index } = data;
      const project: FqlProject = {
        environments,
        features: Object.fromEntries(
          (index.entities.feature || []).map((entity) => [entity.key, entity.variableKeys || []]),
        ),
        variables: (index.entities.variable || []).map((entity) => entity.key),
        attributes: (index.entities.attribute || []).map((entity) => entity.key),
      };
      const parsedReport = parseFql(input.text, project);
      if (!parsedReport.report || parsedReport.errors.length) {
        const errors = parsedReport.errors;
        if (json) return fail("The report does not parse.", errors);
        return fail(
          [
            "The report does not parse.",
            ...errors.map((error) => formatParseError(error, input.text, input.source)),
          ].join("\n"),
        );
      }
      const report = parsedReport.report;

      // Only the datafiles the report reads, as the page loads them
      const hasEnvironments = environments.length > 0;
      const evaluated = evaluates(report) ? datafileEnvironments(report, hasEnvironments) : [];
      let datafiles: Map<string | null, DatafileContent> | undefined;
      if (evaluated.length) {
        if (!runtime.getCatalogDatafiles) return fail("This CLI cannot build datafiles.");
        const built = await runtime.getCatalogDatafiles(
          data.projectConfig,
          data.datasource,
          evaluated,
        );
        datafiles = new Map(
          built.map(({ environment, datafile }) => [environment, datafile as DatafileContent]),
        );
      }

      const result = runReport({
        report,
        index,
        datafiles,
        hasEnvironments,
        clock: getDeadlineClock(),
        limit,
      });
      if (result.tooMany) {
        return fail(
          `The report needs ${result.tooMany} evaluations, more than the limit of ${limit}. Narrow it with WHERE, fewer values, columns or environments, or raise the limit with --max-evaluations=${result.tooMany}.`,
        );
      }

      if (json) {
        stdout.write(
          JSON.stringify(toJson(result, evaluated), null, parsed.pretty ? 2 : undefined) + "\n",
        );
      } else if (format === "markdown") {
        stdout.write(toMarkdown(result) + "\n");
      } else {
        const colour = Boolean(stdout.isTTY) && env.NO_COLOR === undefined;
        stdout.write(toText(result, { colour }) + "\n");
      }

      if (parsed.exitCode && result.rows.length) {
        stderr.write(
          `${input.source ?? "The report"} returned ${summaryOf(result).shown}, and --exit-code expects none.\n`,
        );
        return QUERY_ROWS_EXIT_CODE;
      }
      return 0;
    },
    examples: [
      {
        command: 'query "FROM features WHERE owner notExists SELECT key, description"',
        description: "List features without an owner",
      },
      {
        command: "query --file=reports/gaps.fql --exit-code",
        description: "Fail when a report kept in the project returns any rows",
      },
      {
        command: "query --file=reports/gaps.fql --format=markdown",
        description: "Print a report as a Markdown table, for a pull request comment",
      },
      {
        command: "query --file=reports/gaps.fql --json",
        description: "Print a report's rows and why each cell reads as it does, for scripts",
      },
    ],
  };
}
