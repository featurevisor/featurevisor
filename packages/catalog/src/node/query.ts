import * as fs from "fs";
import * as path from "path";

import type { DatafileContent } from "@featurevisor/types";

import { getDeadlineClock } from "../metadata";
import { parseFql, projectOf, type FqlError } from "../query/fql";
import { toJson } from "../query/json";
import { toCsv } from "../query/csv";
import { toMarkdown } from "../query/markdown";
import { evaluates } from "../query/report";
import { EVALUATION_LIMIT, datafileEnvironments, runReport, type Result } from "../query/run";
import { summaryOf } from "../query/summary";
import { toText } from "../query/text";
import {
  buildCatalogQueryData,
  getCatalogQueryExecution,
  type CatalogPlugin,
  type CatalogQueryData,
  type CatalogRuntime,
} from "./index";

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

/**
 * The report's text and where it came from: an argument, `--file`, standard input, or with
 * `--key` a query kept in the project, which is read once the set's project is loaded
 */
async function readReport(
  argument: unknown,
  file: unknown,
  key: unknown,
  rootDirectoryPath: string,
  io: QueryIO,
): Promise<{ text: string; source?: string } | { key: string }> {
  const given = [argument, file, key].filter((value) => typeof value === "string").length;
  if (given > 1) {
    throw new QueryError(
      "Give the query one way: as an argument, with --file, or with --key.",
      "query_input",
    );
  }
  if (typeof key === "string") return { key };
  if (typeof file === "string") {
    const filePath = path.resolve(rootDirectoryPath, file);
    if (!fs.existsSync(filePath)) {
      throw new QueryError(`No query file at ${file}.`, "query_input", { file });
    }
    return { text: fs.readFileSync(filePath, "utf8"), source: file };
  }
  if (typeof argument === "string") return { text: argument };
  if (!io.stdin.isTTY) return { text: await readStream(io.stdin) };
  throw new QueryError(
    'Give a query as an argument, with --file, with --key, or on standard input, such as: featurevisor query "FROM features WHERE owner notExists"',
    "query_input",
  );
}

/** A parse error as a compiler prints one, with the line and carets under what it is about */
function formatParseError(error: FqlError, text: string, source: string | undefined) {
  const where = `${source ? `${source}:` : ""}${error.line}:${error.column}: ${error.message}`;
  const line = text.split(/\r?\n/)[error.line - 1];
  if (line === undefined) return where;
  // As far as the range goes on this line, and one caret where something is missing
  const width = Math.max(1, Math.min(error.end - error.start, line.length - error.column + 1));
  return `${where}\n  ${line}\n  ${" ".repeat(error.column - 1)}${"^".repeat(width)}`;
}

/** Errors from building a query's data, as the command reports its own */
function asQueryError(error: Error & { code?: string; details?: Record<string, unknown> }): never {
  throw new QueryError(error.message, error.code ?? "query_project", error.details);
}

/**
 * Whether a query may read the `targets` property, which needs every Target built in every
 * environment. Any mention counts, even inside text, since building them is only slower.
 */
function readsTargets(text: string) {
  return /\btargets\b/i.test(text);
}

/** A query kept in the set, by key, as its FQL and the name its errors give */
async function readSavedQuery(
  datasource: any,
  key: string,
): Promise<{ text: string; source: string }> {
  if (!(await datasource.queryExists(key))) {
    const known: string[] = await datasource.listQueries();
    throw new QueryError(
      `No query called ${key}.${known.length ? ` The project has ${known.join(", ")}.` : " The project keeps none."}`,
      "query_input",
      { key },
    );
  }
  const saved = await datasource.readQuery(key);
  return { text: typeof saved?.query === "string" ? saved.query : "", source: key };
}

/**
 * Runs a report against a set's project, as `featurevisor query`, test specs and the Catalog's
 * Query page read it: parsed against the project's names, then evaluated with the datafiles
 * it reads, built from the saved allocation state.
 */
export async function runQuery(
  runtime: QueryRuntime,
  data: CatalogQueryData,
  text: string,
  options: { source?: string; limit?: number } = {},
): Promise<{ result: Result; evaluated: string[] }> {
  if (!text.trim()) throw new QueryError("The query is empty.", "query_input");
  const limit = options.limit ?? EVALUATION_LIMIT;
  const environments: string[] = data.projectConfig.environments || [];
  const { report, errors } = parseFql(text, projectOf(data.index, environments));
  if (!report || errors.length) {
    throw new QueryError(
      [
        "The query does not parse.",
        ...errors.map((error) => formatParseError(error, text, options.source)),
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
      `The query needs ${result.tooMany} evaluations, more than the limit of ${limit}. Narrow it with WHERE, fewer values, columns or environments, or raise the limit with --max-evaluations=${result.tooMany}.`,
      "query_limit",
      { evaluations: result.tooMany, limit },
    );
  }
  return { result, evaluated };
}

/** Runs an FQL report against the project on disk, as the Catalog's Query page runs it */
export function createQueryPlugin(
  runtime: QueryRuntime,
  getIO: () => QueryIO = () => process,
): CatalogPlugin {
  return {
    command: "query [fql]",
    description: "Run an FQL query against the project, as the Catalog's Query page does",
    handler: async ({ rootDirectoryPath, projectConfig, datasource, parsed }) => {
      const io = getIO();
      if (parsed.json && parsed.format && parsed.format !== "text") {
        throw new QueryError(
          `--json and --format=${parsed.format} each name an output. Use one.`,
          "query_options",
        );
      }
      const limit = parsed.maxEvaluations ?? EVALUATION_LIMIT;
      if (!Number.isInteger(limit) || limit < 1) {
        throw new QueryError("--max-evaluations takes a whole number above zero.", "query_options");
      }

      const given = await readReport(parsed.fql, parsed.file, parsed.key, rootDirectoryPath, io);
      if ("text" in given && !given.text.trim()) {
        throw new QueryError("The query is empty.", "query_input");
      }
      // A saved query is read from its set first, so the data is built for what it reads
      const execution = await getCatalogQueryExecution(
        runtime,
        projectConfig,
        datasource,
        parsed.set,
      ).catch(asQueryError);
      const input = "key" in given ? await readSavedQuery(execution.datasource, given.key) : given;
      const data = await buildCatalogQueryData(
        runtime,
        rootDirectoryPath,
        projectConfig,
        datasource,
        parsed.set,
        { targets: readsTargets(input.text) },
      ).catch(asQueryError);
      const { result, evaluated } = await runQuery(runtime, data, input.text, {
        source: input.source,
        limit,
      });

      const output = parsed.json
        ? JSON.stringify(toJson(result, evaluated), null, parsed.pretty ? 2 : undefined)
        : parsed.format === "markdown"
          ? toMarkdown(result)
          : parsed.format === "csv"
            ? toCsv(result)
            : toText(result, { colour: Boolean(io.stdout.isTTY) && !io.env.NO_COLOR });
      io.stdout.write(output + "\n");

      if (parsed.exitCode && result.rows.length) {
        io.stderr.write(
          `${input.source ?? "The query"} returned ${summaryOf(result).shown}, and --exit-code expects none.\n`,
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
        command: "query --key=ownerless",
        description: "Run a query kept in the project's queries directory, by its key",
      },
      {
        command: "query --file=gaps.fql --exit-code",
        description: "Fail when a query in a file returns any rows",
      },
      {
        command: "query --file=gaps.fql --format=markdown",
        description: "Print a query's rows as a Markdown table, for a pull request comment",
      },
      {
        command: "query --file=gaps.fql --format=csv > gaps.csv",
        description: "Save a query's rows as CSV, for a spreadsheet",
      },
      {
        command: "query --file=gaps.fql --json",
        description: "Print a query's rows and why each cell reads as it does, for scripts",
      },
    ],
  };
}
