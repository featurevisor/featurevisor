import type { Instruction, InstructionsRequest, InstructionsResponse } from "@featurevisor/types";

import { applyPatch } from "../../../core/src/instructions/patch";
import { definitionOf, type Definition } from "./client";
import { createDrafts, type DraftStorage } from "./drafts";
import type { Value } from "./values";

const checkout: Definition = { kind: "feature", key: "checkout" };
const spec: Definition = { kind: "test", key: "features.checkout" };

const everyone = (percentage: number) => ({ key: "everyone", conditions: "*", percentage });

/** A project in memory, which answers as the server does. Its files are written as JSON. */
function createProject(files: Record<string, Value>) {
  const sources = new Map(
    Object.entries(files).map(([id, value]) => [id, JSON.stringify(value)] as const),
  );
  const requests: InstructionsRequest[] = [];
  const project = {
    requests,
    /** What lint has against a value */
    lint: (() => undefined) as (id: string, value: Value) => string | undefined,
    test: (): string[] => [],
    /** Runs before a request is answered, as what happens elsewhere meanwhile */
    meanwhile: undefined as (() => void) | undefined,
    write: (id: string, value: Value) => sources.set(id, JSON.stringify(value)),
    remove: (id: string) => sources.delete(id),
    read: (id: string) => JSON.parse(sources.get(id)!) as Value,
    /** What was asked for to be written, without what is only looked at */
    getWritten: () => requests.filter(({ dryRun }) => !dryRun).flatMap(getWrites),
    async execute(request: InstructionsRequest): Promise<InstructionsResponse> {
      requests.push(request);
      const { meanwhile } = project;
      project.meanwhile = undefined;
      meanwhile?.();
      await Promise.resolve();
      const stage = new Map(sources);
      const errors: InstructionsResponse["errors"] = [];
      const results: unknown[] = [];
      for (const each of request.instructions) {
        const { op, patch, source, ifMatch } = each as unknown as Record<string, never>;
        const { kind, key } = definitionOf(each as never)!;
        const id = `${kind}:${key}`;
        if (op === "test") {
          results.push({ failures: project.test().map((message) => ({ message, [kind]: key })) });
          continue;
        }
        const now = stage.get(id);
        if (now === undefined) {
          errors.push({ code: "not_found", message: "Not found", [kind]: key });
          break;
        }
        if (ifMatch && ifMatch !== now) {
          errors.push({ code: "conflict", message: "It changed", [kind]: key });
          break;
        }
        if (op === "update") {
          try {
            stage.set(id, JSON.stringify(applyPatch(JSON.parse(now), patch)));
          } catch (error) {
            const message = (error as Error).message;
            errors.push({ code: "patch_failed", message, [kind]: key });
            break;
          }
        }
        if (op === "replace") stage.set(id, source);
        const value = JSON.parse(stage.get(id)!) as Value;
        const problem = op === "read" ? undefined : project.lint(id, value);
        if (problem) errors.push({ code: "invalid", message: problem, [kind]: key });
        const file = `${kind}s/${key}.json`;
        results.push(
          op === "read" ? { value, source: stage.get(id), hash: stage.get(id), file } : {},
        );
      }
      const ok = errors.length === 0;
      if (ok && !request.dryRun) stage.forEach((source, id) => sources.set(id, source));
      return { ok, results, errors, changes: [], warnings: [] } as unknown as InstructionsResponse;
    },
  };
  return project;
}

const getWrites = ({ instructions }: InstructionsRequest) =>
  instructions.filter(({ op }) => op !== "read" && op !== "test");

function createStorage() {
  const items = new Map<string, string>();
  const storage: DraftStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  return { storage, items };
}

/** Everything that is asked for is answered, and what waits for a while has waited */
const settle = () => jest.advanceTimersByTimeAsync(300);

async function open(
  files: Record<string, Value> = { "feature:checkout": { rules: [everyone(10)] } },
) {
  const project = createProject(files);
  const { storage, items } = createStorage();
  const drafts = createDrafts({ execute: project.execute, storage });
  const [kind, key] = Object.keys(files)[0].split(":");
  drafts.watch({ kind, key } as Definition);
  await settle();
  project.requests.length = 0;
  return { project, drafts, storage, items };
}

const setPercentage = (percentage: number) => (value: Value) => ({
  ...value,
  rules: [everyone(percentage)],
});

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("a draft", () => {
  test("is what differs from the file, so that changing it back leaves none", async () => {
    const { drafts } = await open();
    drafts.change(checkout, setPercentage(20));
    expect(drafts.getDrafted()).toHaveLength(1);
    drafts.change(checkout, setPercentage(10));
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("cannot be begun before its file is here", async () => {
    const { drafts } = await open();
    drafts.change({ kind: "feature", key: "other" }, setPercentage(20));
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("goes back and forth a step at a time, with typing as one", async () => {
    const { drafts } = await open();
    const describeAs = (description: string) =>
      drafts.change(checkout, (value) => ({ ...value, description }), "description");
    drafts.change(checkout, setPercentage(20));
    for (const text of ["O", "On", "One"]) describeAs(text);
    await jest.advanceTimersByTimeAsync(2000);
    describeAs("One page");

    const read = () => drafts.get(checkout)!.draft?.value;
    drafts.undo(checkout);
    expect(read()).toMatchObject({ description: "One" });
    drafts.undo(checkout);
    expect(read()).toEqual({ rules: [everyone(20)] });
    drafts.undo(checkout);
    expect(read()).toBeUndefined();
    drafts.redo(checkout);
    drafts.redo(checkout);
    expect(read()).toMatchObject({ description: "One", rules: [everyone(20)] });
  });

  test("is looked at once it rests, together with the tests it has", async () => {
    const { drafts, project } = await open();
    project.lint = (_id, value) =>
      (value.rules as Array<{ percentage: number }>)[0].percentage > 100 ? "Too much" : undefined;
    project.test = () => ["Expected it to be enabled"];
    drafts.change(checkout, setPercentage(20));
    drafts.change(checkout, setPercentage(200));
    expect(project.requests).toEqual([]);
    await settle();

    expect(project.requests).toHaveLength(1);
    expect(project.requests[0]).toMatchObject({
      dryRun: true,
      instructions: [
        {
          op: "update",
          feature: "checkout",
          patch: [{ op: "replace", path: "/rules/@everyone/percentage", value: 200 }],
        },
        { op: "read", feature: "checkout" },
        { op: "test", feature: "checkout" },
      ],
    });
    const { check } = drafts.get(checkout)!;
    expect(check!.problems.map(({ message }) => message)).toEqual(["Too much"]);
    expect(check!.failures).toHaveLength(1);
  });

  test("is still there after the page was loaded again", async () => {
    const { drafts, project, storage, items } = await open();
    drafts.change(checkout, setPercentage(20));
    const next = createDrafts({ execute: project.execute, storage });
    expect(next.get(checkout)?.draft?.value).toEqual({ rules: [everyone(20)] });
    await settle();
    expect(next.get(checkout)?.file).toBeDefined();
    next.cancel([checkout]);
    expect(items.size).toBe(0);
  });

  test("is left, and can be taken back up", async () => {
    const { drafts } = await open();
    drafts.change(checkout, setPercentage(20));
    drafts.cancel([checkout]);
    expect(drafts.getDrafted()).toEqual([]);
    drafts.getNotice()!.undo!();
    expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(20)] });
  });
});

describe("saving", () => {
  test("writes what changed, unless the file did since, and can be undone", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    expect(await drafts.save([checkout])).toBe(true);
    expect(project.getWritten()).toEqual([
      {
        op: "update",
        feature: "checkout",
        patch: [{ op: "replace", path: "/rules/@everyone/percentage", value: 20 }],
        ifMatch: JSON.stringify({ rules: [everyone(10)] }),
      },
    ]);
    expect(drafts.getDrafted()).toEqual([]);
    expect(drafts.getNotice()!.text).toBe("Saved features/checkout.json");

    await drafts.getNotice()!.undo!();
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(10)] });
  });

  test("keeps the draft and says why when it cannot be saved", async () => {
    const { drafts, project } = await open();
    project.lint = () => "Too much";
    drafts.change(checkout, setPercentage(200));
    expect(await drafts.save([checkout])).toBe(false);
    const entry = drafts.get(checkout)!;
    expect(entry.draft).toBeDefined();
    expect(entry.saving).toBe(false);
    expect(entry.lastCheck!.problems[0].message).toBe("Too much");
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(10)] });
  });

  test("keeps the draft when nobody answers", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.meanwhile = () => {
      throw new Error("Nobody there");
    };
    expect(await drafts.save([checkout])).toBe(false);
    expect(drafts.getNotice()).toMatchObject({ text: "Nobody there", tone: "danger" });
    expect(drafts.get(checkout)).toMatchObject({ saving: false, draft: expect.anything() });
  });

  test("goes on top of what someone else wrote just before", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
    expect(await drafts.save([checkout])).toBe(true);
    expect(project.read("feature:checkout")).toEqual({
      description: "Theirs",
      rules: [everyone(20)],
    });
  });

  test("leaves what was changed while it was on its way", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.meanwhile = () => drafts.change(checkout, setPercentage(30));
    await drafts.save([checkout]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    expect(drafts.get(checkout)!.draft).toMatchObject({
      base: { value: { rules: [everyone(20)] } },
      value: { rules: [everyone(30)] },
    });
  });

  test("leaves what was typed into the file while it was on its way", async () => {
    const { drafts, project } = await open();
    drafts.type(checkout, JSON.stringify({ rules: [everyone(20)] }));
    const later = JSON.stringify({ rules: [everyone(200)] });
    project.meanwhile = () => drafts.type(checkout, later);
    await drafts.save([checkout]);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(later);
    await settle();
    expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(200)] });
  });
});

describe("a file that changes while there is a draft of it", () => {
  test("takes the draft on top", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
    drafts.refresh();
    await settle();
    expect(drafts.get(checkout)!.draft!.value).toEqual({
      description: "Theirs",
      rules: [everyone(20)],
    });
  });

  test("leaves it to the reader when they do not fit, or a whole file was typed", async () => {
    for (const change of [
      (drafts: Awaited<ReturnType<typeof open>>["drafts"]) =>
        drafts.change(checkout, setPercentage(20)),
      (drafts: Awaited<ReturnType<typeof open>>["drafts"]) =>
        drafts.type(checkout, JSON.stringify({ rules: [everyone(20)] })),
    ]) {
      const { drafts, project } = await open();
      change(drafts);
      await settle();
      project.write("feature:checkout", { rules: [] });
      drafts.refresh();
      await settle();
      expect(drafts.get(checkout)!.conflict).toBe(true);
      expect(await drafts.save([checkout])).toBe(false);

      drafts.resolve(checkout, false);
      expect(drafts.get(checkout)).toMatchObject({ conflict: false, draft: undefined });
    }
  });

  test("has nothing left to save once it says the same", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { rules: [everyone(20)] });
    drafts.refresh();
    await settle();
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("takes it along when it goes, and brings it back", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.remove("feature:checkout");
    drafts.refresh();
    await settle();
    expect(drafts.getDrafted()).toEqual([]);
    expect(drafts.get(checkout)!.missing).toBe(true);

    project.write("feature:checkout", { description: "Again", rules: [everyone(10)] });
    drafts.refresh();
    await settle();
    expect(drafts.get(checkout)!.draft!.value).toEqual({
      description: "Again",
      rules: [everyone(20)],
    });
  });
});

describe("a definition and its specs", () => {
  test("are looked at as one, and told apart", async () => {
    const { drafts, project } = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "test:features.checkout": { feature: "checkout", assertions: [{ at: 5 }] },
    });
    drafts.watch(spec);
    await settle();
    project.lint = (id) => `Wrong in ${id}`;
    drafts.change(checkout, setPercentage(20));
    drafts.change(spec, (value) => ({ ...value, assertions: [{ at: 15 }] }));
    expect(drafts.getGroup(spec)).toEqual([checkout, spec]);
    project.requests.length = 0;
    await settle();

    expect(project.requests).toHaveLength(1);
    expect(getWrites(project.requests[0])).toHaveLength(2);
    expect(project.requests[0].instructions.filter(({ op }) => op === "test")).toEqual([
      { op: "test", feature: "checkout" },
    ] as Instruction[]);
    const getProblems = (definition: Definition) =>
      drafts.get(definition)!.check!.problems.map(({ message }) => message);
    expect(getProblems(checkout)).toEqual(["Wrong in feature:checkout"]);
    expect(getProblems(spec)).toEqual(["Wrong in test:features.checkout"]);
  });
});
