import type { Instruction, InstructionIssue, InstructionsResponse } from "@featurevisor/types";

import { joinWords } from "../environmentSets";
import { definitionOf, refer, type Definition } from "./client";
import { drafts } from "./state";

/**
 * What is done with a definition as a whole, which is written at once rather than kept as a draft,
 * as others refer to it. Where each environment has a set of its own it has a file in each, and a
 * request is about one of them.
 */
interface Step {
  set?: string;
  instructions: Instruction[];
}

/** What may still name a definition that was renamed or deleted, by the warning that says so */
const LEFT: Record<string, ((about: Definition) => string) | undefined> = {
  matrix_reference: ({ key }) => `the matrix of ${key}`,
  pattern_reference: ({ key }) => `a pattern of ${key}`,
  dangling_reference: ({ kind, key }) => `the ${kind} ${key}`,
};
/** How many of those are named before the rest are counted */
const MOST_LEFT = 3;

interface Outcome {
  ok: boolean;
  errors: InstructionIssue[];
  /** How many files it wrote, or would */
  files: number;
  /** What still names it, in words, as nobody but its author can tell what that is to be instead */
  left?: string;
  responses: InstructionsResponse[];
}

/** Such as "the matrix of checkout and a pattern of web" */
function tellLeft(responses: InstructionsResponse[]): string | undefined {
  const places = responses.flatMap(({ warnings }) =>
    warnings.flatMap((issue) => LEFT[issue.code]?.(definitionOf(issue)!) ?? []),
  );
  const told = [...new Set(places)];
  const more = told.length > MOST_LEFT ? [`${told.length - MOST_LEFT} more`] : [];
  return joinWords([...told.slice(0, MOST_LEFT), ...more]) || undefined;
}

async function runEach(steps: Step[], dryRun: boolean): Promise<Outcome> {
  const responses: InstructionsResponse[] = [];
  for (const { set, instructions } of steps) {
    const response = await drafts.run(instructions, { set, dryRun, isTold: true });
    responses.push(response);
    if (!response.ok) break;
  }
  return {
    ok: responses.every(({ ok }) => ok),
    errors: responses.flatMap(({ errors }) => errors),
    files: responses.reduce((sum, { changes }) => sum + changes.length, 0),
    left: tellLeft(responses),
    responses,
  };
}

/** Every one of them is tried before the first is written, so that what is refused in one is in all */
async function runAll(steps: Step[]): Promise<Outcome> {
  const tried = await runEach(steps, true);
  return tried.ok ? runEach(steps, false) : tried;
}

/** Takes one of them back, or tells why it cannot be by now. What was moved with it stays then. */
async function takeBack(steps: Step[]): Promise<boolean> {
  const { ok, errors } = await runAll(steps);
  if (!ok) {
    drafts.setNotice({ text: errors[0]?.message || "It could not be undone", tone: "danger" });
  }
  return ok;
}

const renameTo = (files: Definition[], to: string): Step[] =>
  files.map((file) => ({
    set: file.set,
    instructions: [{ op: "rename", ...refer(file), to } as Instruction],
  }));

/** What a rename would write, without writing it */
export const tryRename = (files: Definition[], to: string) => runEach(renameTo(files, to), true);

/** Renames in files as well as in what is unsaved, with `run` for how that is told */
async function renameAll<Result>(
  steps: Step[],
  run: (steps: Step[]) => Promise<Result>,
  isDone: (result: Result) => boolean,
) {
  const follow = await Promise.all(
    steps.map(({ set, instructions }) => drafts.prepareRename(instructions, set)),
  );
  const result = await run(steps);
  if (isDone(result)) follow.forEach((each) => each());
  return result;
}

/** Renames a definition along with whatever refers to it, and says how to take that back */
export async function rename(files: Definition[], to: string) {
  const outcome = await renameAll(renameTo(files, to), runAll, ({ ok }) => ok);
  const renamed = files.map((file) => ({ ...file, key: to }));
  const undo = () => renameAll(renameTo(renamed, files[0].key), takeBack, (isBack) => isBack);
  return { ...outcome, undo };
}

/** Deletes a definition along with the specs it has, unless something else still refers to it */
export const remove = (files: Definition[], specs: string[]) =>
  runWithSpecs(files, specs, (file) => ({ op: "delete", ...refer(file) }) as Instruction);

/** Archives a definition, without the specs it has, as there is nothing left for them to test */
export const archive = (files: Definition[], specs: string[]) =>
  runWithSpecs(
    files,
    specs,
    (file) => patchArchived(file, "add"),
    (file) => patchArchived(file, "remove"),
  );

const patchArchived = (file: Definition, op: "add" | "remove") =>
  ({
    op: "update",
    ...refer(file),
    patch: [{ op, path: "/archived", ...(op === "add" && { value: true }) }],
  }) as Instruction;

/** Does something with a definition and deletes its specs. All that was deleted can come back. */
async function runWithSpecs(
  files: Definition[],
  specs: string[],
  act: (file: Definition) => Instruction,
  actBack?: (file: Definition) => Instruction,
) {
  const steps: Step[] = [];
  for (const file of files) {
    const { set } = file;
    // A set may lack some of the specs that another one has
    const [found] = specs.length
      ? (
          await drafts.run([{ op: "list", type: "test", keys: specs } as Instruction], {
            set,
            isTold: true,
          })
        ).results
      : [];
    const { items = [] } = (found || {}) as { items?: Array<{ test: string }> };
    const instructions = [
      act(file),
      ...items
        .filter(({ test }) => specs.includes(test))
        .map(({ test }) => ({ op: "delete", test }) as Instruction),
    ];
    steps.push({ set, instructions });
  }
  const tried = await runEach(steps, true);
  if (!tried.ok) return { ...tried, undo: undefined };

  // Named by its kind, such as `{ op: "delete", feature: "checkout" }`, beside what is done to it
  const read = (each: Instruction) => {
    const definition = Object.entries(each).filter(([name]) => name !== "op" && name !== "patch");
    return { ...Object.fromEntries(definition), op: "read", source: true } as Instruction;
  };
  const before = await runEach(
    steps.map(({ set, instructions }) => ({ set, instructions: instructions.map(read) })),
    false,
  );
  const outcome = await runEach(steps, false);
  const undo = () =>
    takeBack(
      steps.map(({ set, instructions }, index) => ({
        set,
        instructions: instructions.map((each, position) => {
          if (position === 0 && actBack) return actBack(files[index]);
          const { source } = before.responses[index].results[position] as { source?: string };
          return { ...each, op: "create", source } as unknown as Instruction;
        }),
      })),
    );
  return { ...outcome, undo };
}
