export interface FeaturevisorCLIErrorOptions {
  code: string;
  details?: Record<string, unknown>;
  /** The status the CLI exits with, 1 unless a command gives its own */
  exitCode?: number;
}

export class FeaturevisorCLIError extends Error {
  code: string;
  details: Record<string, unknown>;
  exitCode?: number;

  constructor(message: string, options: FeaturevisorCLIErrorOptions) {
    super(message);
    this.name = "FeaturevisorCLIError";
    this.code = options.code;
    this.details = options.details || {};
    this.exitCode = options.exitCode;
  }
}

/**
 * A CLI error's code, details and exit status. Packages that cannot import Core, such as the
 * Catalog for `query`, throw errors of the same shape.
 */
function getCLIErrorFields(error: unknown): FeaturevisorCLIErrorOptions | undefined {
  if (error instanceof FeaturevisorCLIError) return error;
  if (!(error instanceof Error) || typeof (error as { code?: unknown }).code !== "string") {
    return undefined;
  }
  const { code, details, exitCode } = error as Error & Partial<FeaturevisorCLIErrorOptions>;
  return { code: code!, details, exitCode };
}

/** The status the CLI exits with after an error */
export function getFeaturevisorCLIErrorExitCode(error: unknown) {
  const exitCode = getCLIErrorFields(error)?.exitCode;
  return typeof exitCode === "number" ? exitCode : 1;
}

export function getFeaturevisorCLIErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  return undefined;
}

export function formatFeaturevisorCLIError(
  error: unknown,
  options: { json?: boolean; pretty?: boolean; verbose?: boolean } = {},
) {
  const message = getFeaturevisorCLIErrorMessage(error) || "An unexpected error occurred.";
  const cliError = getCLIErrorFields(error);

  if (options.json) {
    const payload = {
      error: {
        code: cliError?.code || "unexpected_error",
        message,
        details: cliError?.details || {},
      },
    };

    return options.pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  }

  if (options.verbose && error instanceof Error) {
    const cause = "cause" in error ? error.cause : undefined;
    return [error.stack || message, cause instanceof Error ? cause.stack : undefined]
      .filter(Boolean)
      .join("\nCaused by: ");
  }

  return message;
}
