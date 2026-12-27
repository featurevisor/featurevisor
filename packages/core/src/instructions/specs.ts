import type { InstructionIssue, InstructionResult } from "@featurevisor/types";

import { createTestReport, type ReportCase, type TestReport } from "../tester/report";
import { testProject, type TestProjectOptions } from "../tester/testProject";
import { InstructionError, messageOf, reference, sentence } from "./errors";
import type { Named, OperationContext } from "./operations";
import { keyedPointer } from "./pointer";
import { ENTITY_TYPES, entityOf } from "./request";
import type { Stage } from "./stage";
import { clone, exactly } from "./values";

/**
 * Running specs against the staged project, as `featurevisor test` runs them against the one on
 * disk, so a change and the specs that go with it can be tried before anything is written.
 */

/** The spec a case belongs to, which its id names as `[set, kind, key, assertion, combination]` */
function specOf({ id }: ReportCase): { type: "test" | "scenario"; key: string } {
  const [, kind, key] = JSON.parse(id);
  return { type: kind === "scenario" ? "scenario" : "test", key };
}

/** The expectations of a case that did not hold, each pointing at where the spec states it */
async function failures(stage: Stage, test: ReportCase): Promise<InstructionIssue[]> {
  const { description, environment, target, context, errors } = test;
  const { type, key } = specOf(test);
  const value = await stage.read(type, key);
  const file = await stage.file(type, key);
  return errors.map(
    (error) =>
      ({
        code: error.type === "spec" ? "invalid_test_spec" : "assertion_failed",
        message: `${description}: ${error.message}`,
        ...reference(type, key),
        ...(error.path?.length ? { path: keyedPointer(value, error.path) } : {}),
        ...(file ? { file } : {}),
        details: {
          case: description,
          ...(environment ? { environment } : {}),
          ...(target ? { target } : {}),
          // copied, since the report is remembered and the answer is the caller's
          ...clone({
            context,
            expected: error.expected,
            actual: error.actual,
            // what is wrong with a value that was expected to be valid
            ...(error.details?.issues ? { issues: error.details.issues } : {}),
          }),
        },
      }) as InstructionIssue,
  );
}

/** The kind and key `featurevisor test` selects a spec by, which is what the spec is about */
async function selection(
  stage: Stage,
  { type, key }: Named<"test">,
): Promise<Pick<TestProjectOptions, "entityType" | "keyPattern">> {
  if (type === undefined) return {};
  const about = type === "test" ? entityOf((await stage.read(type, key)) as object) : { type, key };
  return {
    entityType: about?.type as TestProjectOptions["entityType"],
    keyPattern: exactly(about?.key ?? ""),
  };
}

export async function test(
  instruction: Named<"test">,
  { stage }: OperationContext,
): Promise<InstructionResult<"test">> {
  const { type, key } = instruction;
  if (type) await stage.expect(type, key);

  const selected = await selection(stage, instruction);
  let report: TestReport;
  try {
    report = await stage.remember(`test ${JSON.stringify(selected)}`, ENTITY_TYPES, async () => {
      const report = createTestReport();
      const options = { ...selected, json: true, quiet: true, provenance: false, report };
      await testProject(stage.dependencies, options);
      return report;
    });
  } catch (error) {
    throw new InstructionError(
      "test_failed",
      `The specs could not run: ${sentence(messageOf(error))} Lint the project to see why.`,
    );
  }

  // specs are selected by what they are about, so one spec's own key may bring others along
  const cases = report.results
    .flatMap((spec) => spec.cases)
    .filter((each) => type !== "test" || specOf(each).key === key);
  const failed = cases.filter((each) => !each.passed);
  return {
    passed: failed.length === 0 && report.errors.length === 0,
    assertions: { passed: cases.length - failed.length, failed: failed.length },
    failures: [
      ...report.errors.map(({ message }) => ({ code: "test_failed", message })),
      ...(await Promise.all(failed.map((each) => failures(stage, each)))).flat(),
    ],
  };
}
