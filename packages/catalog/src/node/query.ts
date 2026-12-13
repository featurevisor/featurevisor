import * as fs from "fs";
import * as path from "path";

import type { DatafileContent } from "@featurevisor/types";

import { getDeadlineClock } from "../metadata";
import { parseFql, projectOf, type FqlError } from "../query/fql";
import { toJson } from "../query/json";
import { toMarkdown } from "../query/markdown";
import { evaluates } from "../query/report";
import { EVALUATION_LIMIT, datafileEnvironments, runReport } from "../query/run";
import { summaryOf } from "../query/summary";
import { BETA_NOTE, toText } from "../query/text";
import { buildCatalogQueryData, type CatalogPlugin, type CatalogRuntime } from "./index";

/** Where the command reads and writes, so tests can give their own */
export interface QueryIO {
  stdin: { isTTY?: boolean } & AsyncIterable<string | Buffer>;
  stdout: { isTTY?: boolean; write(text: string): unknown };
  stderr: { write(text: string): unknown };
  env: Record<string, string | undefined>;
}

/** The runtime `query` needs, which builds the datafiles a report reads */
export type QueryRuntime = CatalogRuntime & Required<Pick<CatalogRuntime, "getCatalogDatafiles">>;

/**
 * A report that does not run, in the shape Core's CLI prints any error in, as text or with
 * `--json`. It exits with 2, so a check in CI tells it from a report returning rows, which exits 1.
 */
class QueryError extends Error {
  readonly exitCode = 2;

  constructor(
    message: string,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function readStream(stream: AsyncIterable<string | Buffer>) {
  let text = "";
  for await (const chunk of stream) text += typeof chunk === "string" ? chunk : chunk.toString();
  return text;
}

/** The report's text and where it came from, from an argument, `--file` or standard input */
async function readReport(
  argument: unknown,
  file: unknown,
  rootDirectoryPath: string,
  io: QueryIO,
): Promise<{ text: string; source?: string }> {
  if (typeof argument === "string" && typeof file === "string") {
    throw new QueryError("Give the report as an argument or with --file, not both.", "query_input");
  }
  if (typeof file === "string") {
    const filePath = path.resolve(rootDirectoryPath, file);
    if (!fs.existsSync(filePath)) {
      throw new QueryError(`No report file at ${file}.`, "query_input", { file });
    }
    return { text: fs.readFileSync(filePath, "utf8"), source: file };
  }
  if (typeof argument === "string") return { text: argument };
  if (!io.stdin.isTTY) return { text: await readStream(io.stdin) };
  throw new QueryError(
    'Give a report as an argument, with --file, or on standard input, such as: featurevisor query "FROM features WHERE owner notExists"',
    "query_input",
  );
}

/** A parse error as a compiler prints one, with the line and a caret under the column */
function formatParseError(error: FqlError, text: string, source: string | undefined) {
  const where = `${source ? `${source}:` : ""}${error.line}:${error.column}: ${error.message}`;
  const line = text.split(/\r?\n/)[error.line - 1];
  if (line === undefined) return where;
  return `${where}\n  ${line}\n  ${" ".repeat(error.column - 1)}^`;
}

/** Runs an FQL report against the project on disk, as the Catalog's Query page runs it */
export function createQueryPlugin(
  runtime: QueryRuntime,
  getIO: () => QueryIO = () => process,
): CatalogPlugin {
  return {
    command: "query [report]",
    description: `Run an FQL report against the project, as the Catalog's Query page does (${BETA_NOTE})`,
    handler: async ({ rootDirectoryPath, projectConfig, datasource, parsed }) => {
      const io = getIO();
      if (parsed.json && parsed.format === "markdown") {
        throw new QueryError(
          "--json and --format=markdown each name an output. Use one.",
          "query_options",
        );
      }
      const limit = parsed.maxEvaluations ?? EVALUATION_LIMIT;
      if (!Number.isInteger(limit) || limit < 1) {
        throw new QueryError("--max-evaluations takes a whole number above zero.", "query_options");
      }

      const input = await readReport(parsed.report, parsed.file, rootDirectoryPath, io);
      if (!input.text.trim()) throw new QueryError("The report is empty.", "query_input");

      const data = await buildCatalogQueryData(
        runtime,
        rootDirectoryPath,
        projectConfig,
        datasource,
        parsed.set,
      ).catch((error: Error & { code?: string; details?: Record<string, unknown> }) => {
        throw new QueryError(error.message, error.code ?? "query_project", error.details);
      });

      const environments: string[] = projectConfig.environments || [];
      const { report, errors } = parseFql(input.text, projectOf(data.index, environments));
      if (!report || errors.length) {
        throw new QueryError(
          [
            "The report does not parse.",
            ...errors.map((error) => formatParseError(error, input.text, input.source)),
          ].join("\n"),
          "query_parse",
          { errors },
        );
      }

      // Only the datafiles the report reads, as the page loads them
      const hasEnvironments = environments.length > 0;
      const evaluated = evaluates(report) ? datafileEnvironments(report, hasEnvironments) : [];
      const datafiles = evaluated.length
        ? new Map(
            (await runtime.getCatalogDatafiles(data.projectConfig, data.datasource, evaluated)).map(
              ({ environment, datafile }) => [environment, datafile as DatafileContent],
            ),
          )
        : undefined;

      const result = runReport({
        report,
        index: data.index,
        datafiles,
        hasEnvironments,
        clock: getDeadlineClock(),
        limit,
      });
      if (result.tooMany) {
        throw new QueryError(
          `The report needs ${result.tooMany} evaluations, more than the limit of ${limit}. Narrow it with WHERE, fewer values, columns or environments, or raise the limit with --max-evaluations=${result.tooMany}.`,
          "query_limit",
          { evaluations: result.tooMany, limit },
        );
      }

      io.stdout.write(
        (parsed.json
          ? JSON.stringify(toJson(result, evaluated), null, parsed.pretty ? 2 : undefined)
          : parsed.format === "markdown"
            ? toMarkdown(result)
            : toText(result, { colour: Boolean(io.stdout.isTTY) && !io.env.NO_COLOR })) + "\n",
      );

      if (parsed.exitCode && result.rows.length) {
        io.stderr.write(
          `${input.source ?? "The report"} returned ${summaryOf(result).shown}, and --exit-code expects none.\n`,
        );
        return 1;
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
