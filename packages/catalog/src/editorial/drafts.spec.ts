import type { Instruction, InstructionsRequest, InstructionsResponse } from "@featurevisor/types";

import { applyPatch } from "../../../core/src/instructions/patch";
import { definitionOf, type Definition } from "./client";
import { createDrafts, getText, toTyped, type Drafts, type DraftStorage } from "./drafts";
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
    lint: (() => undefined) as (
      id: string,
      value: Value,
      /** Another one, as it would be by then */
      get: (id: string) => Value,
    ) => string | undefined,
    test: (): string[] => [],
    /** What a change of the feature means for users */
    hints: [] as Array<{ code: string; message: string }>,
    /** Runs before a request is answered, as what happens elsewhere meanwhile */
    meanwhile: undefined as (() => void) | undefined,
    write: (id: string, value: Value) => sources.set(id, JSON.stringify(value)),
    writeText: (id: string, source: string) => sources.set(id, source),
    remove: (id: string) => sources.delete(id),
    read: (id: string) => JSON.parse(sources.get(id) ?? "null") as Value,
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
      const getStaged = (id: string) => JSON.parse(stage.get(id)!) as Value;
      for (const each of request.instructions) {
        const { op, patch, source, ifMatch, environment, to } = each as unknown as Record<
          string,
          never
        >;
        if (op === "datafile") {
          if (errors.length > 0) break;
          results.push({ datafile: { of: environment, rules: getStaged("feature:checkout") } });
          continue;
        }
        const { kind, key } = definitionOf(each as never)!;
        const id = `${kind}:${key}`;
        if (op === "rename") {
          // Whatever refers to it goes by the new name as well
          stage.forEach((source, at) =>
            stage.set(at, source.split(JSON.stringify(key)).join(JSON.stringify(to))),
          );
          results.push({});
          continue;
        }
        if (op === "test") {
          results.push({ failures: project.test().map((message) => ({ message, [kind]: key })) });
          continue;
        }
        if (op === "lint") {
          const said = project.lint(id, getStaged(id), getStaged);
          const about = { code: "invalid", message: said, [kind]: key };
          results.push({ valid: !said, errors: said ? [about] : [], warnings: [] });
          continue;
        }
        if (op === "create") stage.set(id, source);
        const now = stage.get(id);
        if (now === undefined) {
          errors.push({ code: "not_found", message: "Not found", [kind]: key });
          break;
        }
        if (ifMatch && ifMatch !== now) {
          errors.push({ code: "conflict", message: "It changed", [kind]: key });
          break;
        }
        const isReadable = op === "replace" || parses(now);
        if (op === "update" && !isReadable) {
          errors.push({ code: "read_failed", message: "It cannot be read", [kind]: key });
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
        const value = isReadable ? (JSON.parse(stage.get(id)!) as Value) : {};
        const problem = op === "read" ? undefined : project.lint(id, value, getStaged);
        if (problem) errors.push({ code: "invalid", message: problem, [kind]: key });
        const file = `${kind}s/${key}.json`;
        results.push(
          op === "read"
            ? {
                ...(isReadable && { value }),
                source: stage.get(id),
                hash: stage.get(id),
                file,
              }
            : {},
        );
      }
      const ok = errors.length === 0;
      if (ok && !request.dryRun) stage.forEach((source, id) => sources.set(id, source));
      const hints = project.hints;
      const changes = hints.length > 0 ? [{ feature: "checkout", hints, diff: "" }] : [];
      return { ok, results, errors, changes, warnings: [] } as unknown as InstructionsResponse;
    },
  };
  return project;
}

function parses(source: string) {
  try {
    return Boolean(JSON.parse(source));
  } catch {
    return false;
  }
}

const getWrites = ({ instructions }: InstructionsRequest) =>
  instructions.filter(({ op }) => op !== "read" && op !== "test");

function createStorage() {
  const items = new Map<string, string>();
  const storage: DraftStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    key: (index) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  };
  return { storage, items };
}

type Heard = Parameters<Drafts["hear"]>[0];

/** Windows of one browser, each with drafts of its own, that hear of each other unless they sleep */
function openWindows(project: ReturnType<typeof createProject>, count: number) {
  const { storage, items } = createStorage();
  const windows = Array.from({ length: count }, () => {
    const own = { isAsleep: false, missed: [] as Heard[] } as {
      isAsleep: boolean;
      missed: Heard[];
      drafts: Drafts;
    };
    const tell = (key: string, change: () => void) => {
      const oldValue = storage.getItem(key);
      change();
      const event = { key, oldValue, newValue: storage.getItem(key) };
      if (event.oldValue === event.newValue) return;
      for (const other of windows.filter((each) => each !== own)) {
        if (other.isAsleep) other.missed.push(event);
        else other.drafts.hear(event);
      }
    };
    own.drafts = createDrafts({
      execute: project.execute,
      storage: {
        getItem: storage.getItem,
        key: storage.key,
        get length() {
          return storage.length;
        },
        setItem: (key, value) => tell(key, () => storage.setItem(key, value)),
        removeItem: (key) => tell(key, () => storage.removeItem(key)),
      },
    });
    return own;
  });
  /** Each hears of all that it missed, which a browser tells in the order that it was done */
  const wake = () => {
    for (const own of windows) {
      own.isAsleep = false;
      own.missed.splice(0).forEach((event) => own.drafts.hear(event));
    }
  };
  return { windows, storage, items, wake };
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
    drafts.undo([checkout]);
    expect(read()).toMatchObject({ description: "One" });
    drafts.undo([checkout]);
    expect(read()).toEqual({ rules: [everyone(20)] });
    drafts.undo([checkout]);
    expect(read()).toBeUndefined();
    drafts.redo([checkout]);
    drafts.redo([checkout]);
    expect(read()).toMatchObject({ description: "One", rules: [everyone(20)] });
  });

  test("is taken back with those that were changed along with it", async () => {
    const { drafts, project } = await open();
    project.write("test:features.checkout", { feature: "checkout", assertions: [{ at: 1 }] });
    drafts.watch(spec);
    await settle();
    drafts.change(checkout, setPercentage(20));
    drafts.changeAll([
      [checkout, setPercentage(30)],
      [spec, (value) => ({ ...value, assertions: [] })],
    ]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft?.value).toEqual({ rules: [everyone(20)] });
    expect(drafts.get(spec)!.draft).toBeUndefined();
    drafts.redo([checkout]);
    expect(drafts.get(checkout)!.draft?.value).toEqual({ rules: [everyone(30)] });
    expect(drafts.get(spec)!.draft?.value.assertions).toEqual([]);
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

    expect(project.requests).toHaveLength(2);
    // Whether that was so already, which is only asked once something is wrong
    expect(project.requests[1]).toEqual({ instructions: [{ op: "lint", feature: "checkout" }] });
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
    // Which its specs would only say again
    expect(check!.failures).toEqual([]);
    project.lint = () => undefined;
    drafts.change(checkout, setPercentage(30));
    await settle();
    expect(drafts.get(checkout)!.check!.failures).toHaveLength(1);
  });

  test("tells what was wrong with it already from what a change makes wrong", async () => {
    const { drafts, project } = await open();
    const getOld = () => drafts.get(checkout)!.check!.problems.map(({ isOld }) => isOld);
    project.lint = () => 'Unknown tag "shop"';
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(getOld()).toEqual([true]);
    // Saving is refused for it, and it is still told as what it is
    expect(await drafts.save([checkout])).toEqual([checkout]);
    expect(getOld()).toEqual([true]);
    const asked = project.requests.length;
    project.lint = (_id, value) => ((value.rules as unknown[]).length > 1 ? "Too many" : undefined);
    drafts.change(checkout, (value) => ({ ...value, rules: [everyone(1), everyone(2)] }));
    await settle();
    expect(getOld()).toEqual([undefined]);
    // A file is only asked about once for as long as it is the same
    expect(project.requests).toHaveLength(asked + 1);
  });

  test("tells what is wrong with it from what would be wrong with others", async () => {
    const { drafts, project } = await open();
    const { execute } = project;
    const issue = (about: object, path?: string) => ({ code: "x", message: "No", ...about, path });
    project.execute = async (request) => ({
      ...(await execute(request)),
      errors: [issue({ feature: "checkout" }, "/a"), issue({ feature: "other" }, "/a"), issue({})],
    });
    const other = createDrafts({ execute: (request) => project.execute(request) });
    other.watch(checkout);
    await settle();
    other.change(checkout, setPercentage(20));
    await settle();
    expect(other.get(checkout)!.check).toMatchObject({
      problems: [{ feature: "checkout" }, { message: "No", path: undefined }],
      elsewhere: [{ feature: "other" }],
    });
    expect(drafts.getDrafted()).toEqual([]);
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
    for (const takeBack of [() => drafts.getNotice()!.undo!(), () => drafts.undo([checkout])]) {
      drafts.cancel([checkout]);
      expect(drafts.getDrafted()).toEqual([]);
      takeBack();
      expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(20)] });
    }
  });

  test("keeps what was only just changed on the page when the file is typed into", async () => {
    const { drafts } = await open();
    const describeAs = (description: string) =>
      drafts.change(checkout, (value) => ({ ...value, description }));
    // Before it was looked at, and once more after that
    for (const [typed, text] of [
      [{ rules: [everyone(20)] }, "One"],
      [{ rules: [everyone(30)], description: "One" }, "Two"],
    ] as const) {
      describeAs(text);
      drafts.type(checkout, JSON.stringify(typed));
      await settle();
      const said = { ...typed, description: text };
      expect(drafts.get(checkout)!.draft!.value).toEqual(said);
      expect(JSON.parse(getText(drafts.get(checkout)!)!.source)).toEqual(said);
    }
    describeAs("Three");
    drafts.type(checkout, JSON.stringify({ rules: [everyone(10)] }));
    const { text, value } = drafts.get(checkout)!.draft!;
    expect(text).toBeUndefined();
    expect(value).toEqual({ rules: [everyone(10)], description: "Three" });
  });

  test("takes back one change at a time, whichever definition of a page it was made to", async () => {
    const { drafts } = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "test:features.checkout": { feature: "checkout", assertions: [{ at: 5 }] },
    });
    drafts.watch(spec);
    await settle();
    const setAt = (at: number) =>
      drafts.change(spec, (value) => ({ ...value, assertions: [{ at }] }));
    const read = () => [
      drafts.get(checkout)!.draft?.value.rules,
      drafts.get(spec)!.draft?.value.assertions,
    ];
    drafts.change(checkout, setPercentage(20));
    setAt(6);
    drafts.change(checkout, setPercentage(30));

    drafts.undo([checkout]);
    expect(read()).toEqual([[everyone(20)], [{ at: 6 }]]);
    drafts.undo([checkout]);
    expect(read()).toEqual([[everyone(20)], undefined]);
    drafts.undo([checkout]);
    expect(read()).toEqual([undefined, undefined]);
    drafts.undo([checkout]);
    // All the way, which starts with nothing unsaved
    for (let step = 0; step < 4; step++) drafts.redo([checkout]);
    expect(read()).toEqual([[everyone(30)], [{ at: 6 }]]);

    drafts.undo([checkout]);
    setAt(7);
    drafts.redo([checkout]);
    expect(read()).toEqual([[everyone(20)], [{ at: 7 }]]);
  });

  test("has what is changed on the page in the file that was typed, and the other way", async () => {
    const { drafts } = await open();
    const read = () => drafts.get(checkout)!.draft!;
    drafts.type(checkout, JSON.stringify({ rules: [everyone(20)] }));
    await settle();
    drafts.change(checkout, (value) => ({ ...value, description: "Page" }));
    await settle();
    expect(read().text!.source).toBe(
      JSON.stringify({ rules: [everyone(20)], description: "Page" }),
    );
    drafts.type(checkout, `${read().text!.source} `);
    await settle();
    expect(read().value).toEqual({ rules: [everyone(20)], description: "Page" });
  });

  test("is looked at once at a time, however long that takes", async () => {
    const project = createProject({ "feature:checkout": { rules: [everyone(10)] } });
    let isSlow = false;
    const drafts = createDrafts({
      storage: createStorage().storage,
      execute: async (request) => {
        if (isSlow) await new Promise((resolve) => setTimeout(resolve, 5000));
        return project.execute(request);
      },
    });
    drafts.watch(checkout);
    await settle();
    project.requests.length = 0;

    isSlow = true;
    project.lint = (_id, value) =>
      (value.rules as [Value])[0].percentage === 50 ? "Too much" : undefined;
    for (const percentage of [20, 30, 40, 50]) {
      drafts.change(checkout, setPercentage(percentage));
      await settle();
    }
    // The first of them, and then what it came to
    await jest.advanceTimersByTimeAsync(5000);
    expect(project.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(10000);
    expect(drafts.get(checkout)!.check!.problems).toHaveLength(1);
    const patches = project.requests.flatMap(getWrites).map((each) => (each as Value).patch);
    expect(patches).toEqual([20, 50].map((value) => [expect.objectContaining({ value })]));
  });
});

describe("saving", () => {
  test("saving says which tests fail from now on, checked before or not", async () => {
    const { drafts, project } = await open();
    const listFailing = () =>
      drafts.getNotice()?.failures?.map(({ issue: { message } }) => message) ?? [];
    project.test = () => ["No longer enabled"];
    drafts.change(checkout, setPercentage(20));
    await settle();
    await drafts.save([checkout]);
    expect(listFailing()).toEqual(["No longer enabled"]);
    // Saved before it was checked, they are run right after
    drafts.change(checkout, setPercentage(30));
    expect(await drafts.save([checkout])).toEqual([]);
    await settle();
    expect(listFailing()).toEqual(["No longer enabled"]);
    project.test = () => [];
    drafts.change(checkout, setPercentage(40));
    await drafts.save([checkout]);
    await settle();
    expect(drafts.getNotice()?.text).toBe("Saved features/checkout.json");
    expect(listFailing()).toEqual([]);
  });

  test("writes what changed, unless the file did since, and can be undone", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    expect(await drafts.save([checkout])).toEqual([]);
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

  test("leaves the change to be taken back, also once it is a while ago", async () => {
    const { drafts, project } = await open();
    expect(drafts.getSteps([checkout])).toEqual({ back: false, forth: false });
    drafts.change(checkout, setPercentage(20));
    await drafts.save([checkout]);
    drafts.setNotice(undefined);
    expect(drafts.getSteps([checkout])).toEqual({ back: true, forth: false });

    drafts.undo([checkout]);
    expect(drafts.getSteps([checkout])).toEqual({ back: false, forth: true });
    // It is a change of the file as it is now, which is still to be saved
    expect(drafts.getDrafted()).toHaveLength(1);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
  });

  test("keeps the draft and says why when it cannot be saved", async () => {
    const { drafts, project } = await open();
    project.lint = () => "Too much";
    drafts.change(checkout, setPercentage(200));
    expect(await drafts.save([checkout])).toEqual([checkout]);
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
    expect(await drafts.save([checkout])).toEqual([checkout]);
    expect(drafts.getNotice()).toMatchObject({ text: "Nobody there", tone: "danger" });
    expect(drafts.get(checkout)).toMatchObject({ saving: false, draft: expect.anything() });
  });

  test("tells what was saved and what was not, where each set is a request of its own", async () => {
    const { drafts, project } = await open();
    const other = { ...checkout, set: "live" };
    drafts.watch(other);
    await settle();
    for (const each of [checkout, other]) drafts.change(each, setPercentage(20));
    project.meanwhile = () => {
      project.meanwhile = () => {
        throw new Error("Nobody there");
      };
    };
    expect(await drafts.save([checkout, other])).toEqual([other]);
    expect(drafts.getNotice()).toMatchObject({
      text: "Saved features/checkout.json. Nobody there",
      tone: "danger",
      undo: expect.any(Function),
    });
    expect(drafts.getDrafted().map(({ definition }) => definition)).toEqual([other]);
  });

  test("goes on top of what someone else wrote just before", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("feature:checkout")).toEqual({
      description: "Theirs",
      rules: [everyone(20)],
    });
  });

  test("can be gone back from, which is a change of what is the file now", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    drafts.change(checkout, setPercentage(30));
    await drafts.save([checkout]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft).toMatchObject({
      base: { value: { rules: [everyone(30)] } },
      value: { rules: [everyone(20)] },
    });
    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
  });

  test("is no worse for a file that was read before it and is only here now", async () => {
    const { project } = await open();
    let answer: (() => void) | undefined;
    const drafts = createDrafts({
      execute: async (request) => {
        const response = await project.execute(request);
        if (!answer) await new Promise<void>((resolve) => (answer = resolve));
        return response;
      },
    });
    drafts.watch(checkout);
    await settle();
    drafts.watch(checkout);
    await settle();
    drafts.change(checkout, setPercentage(20));
    expect(await drafts.save([checkout])).toEqual([]);
    answer!();
    await settle();
    expect(drafts.get(checkout)!.file!.value).toEqual({ rules: [everyone(20)] });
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

  test("goes back to how it was where it was taken back while it was on its way", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.meanwhile = () => drafts.undo([checkout]);
    expect(await drafts.save([checkout])).toEqual([]);
    // The file has it by now, and that it should not is a change of its own
    expect(drafts.get(checkout)!.draft).toMatchObject({
      base: { value: { rules: [everyone(20)] } },
      value: { rules: [everyone(10)] },
    });
    await drafts.save([checkout]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(10)] });

    // As it does where only what is said about it was typed
    const [plain, spaced] = ['{"rules":[]}', '{ "rules":[] }'];
    project.writeText("feature:checkout", plain);
    drafts.refresh();
    await settle();
    drafts.type(checkout, spaced);
    project.meanwhile = () => drafts.type(checkout, plain);
    await drafts.save([checkout]);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(plain);

    // And so it does afterwards
    drafts.type(checkout, spaced);
    await drafts.save([checkout]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(plain);
  });

  test("is of how things were at the click, also where another one is being saved", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    const first = drafts.save([checkout]);
    drafts.change(checkout, setPercentage(30));
    const second = drafts.save([checkout]);
    drafts.change(checkout, setPercentage(40));
    await Promise.all([first, second]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(30)] });
    expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(40)] });
    // What came after the click is no part of what is taken back
    await drafts.getNotice()!.undo!();
    await settle();
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(40)] });
    // Before that there was what was saved, which is taken back
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft).toBeUndefined();
  });

  test("has nothing in it that was changed after it was asked for", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.meanwhile = () => {
      project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
      drafts.change(checkout, setPercentage(30));
    };
    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("feature:checkout")).toEqual({
      description: "Theirs",
      rules: [everyone(20)],
    });
    expect(drafts.get(checkout)!.draft!.value).toEqual({
      description: "Theirs",
      rules: [everyone(30)],
    });
    // Going back takes nothing of theirs along
    drafts.undo([checkout]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft!.value).toEqual({
      description: "Theirs",
      rules: [everyone(10)],
    });
  });

  test("leaves what was changed after it when it is taken back", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    await drafts.save([checkout]);
    const { undo } = drafts.getNotice()!;
    drafts.change(checkout, setPercentage(30));
    await undo!();
    await settle();
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(10)] });
    expect(drafts.get(checkout)).toMatchObject({
      conflicts: undefined,
      draft: { value: { rules: [everyone(30)] } },
    });
    drafts.undo([checkout]);
    expect(drafts.getDrafted()).toEqual([]);
    expect(drafts.getSteps([checkout])).toEqual({ back: false, forth: true });
  });

  test("is not read again halfway", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    const { execute } = project;
    let letGo = () => {};
    const slow = createDrafts({
      execute: async (request) => {
        const answer = await execute(request);
        if (!request.dryRun && getWrites(request).length > 0) {
          await new Promise<void>((resolve) => (letGo = resolve));
        }
        return answer;
      },
    });
    slow.watch(checkout);
    await settle();
    slow.change(checkout, setPercentage(20));
    const saving = slow.save([checkout]);
    await settle();
    slow.change(checkout, setPercentage(30));
    // The project says that it changed before whoever saved it is told
    slow.refresh();
    await settle();
    letGo();
    await saving;
    await settle();
    expect(slow.get(checkout)!.conflicts).toBeUndefined();
    expect(slow.get(checkout)!.draft).toMatchObject({
      base: { value: { rules: [everyone(20)] } },
      value: { rules: [everyone(30)] },
    });
  });

  test("saves nothing where one of them has to be looked at first, and says which", async () => {
    const { drafts, project } = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "feature:search": { rules: [everyone(10)] },
    });
    const search: Definition = { kind: "feature", key: "search" };
    drafts.watch(search);
    await settle();
    for (const each of [checkout, search]) drafts.change(each, setPercentage(20));
    project.write("feature:search", { rules: [everyone(50)] });
    drafts.refresh();
    await settle();
    expect(await drafts.save([checkout, search])).toEqual([search, checkout]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(10)] });
    expect(drafts.getNotice()).toMatchObject({
      text: expect.stringMatching(/^Nothing was saved, as search changed/),
      tone: "danger",
    });
  });

  test("says what of it was not saved, where each set is a request of its own", async () => {
    const { drafts, project } = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "feature:search": { rules: [everyone(10)] },
    });
    const search: Definition = { kind: "feature", key: "search", set: "live" };
    drafts.watch(search);
    await settle();
    project.lint = (id) => (id === "feature:search" ? "Too much" : undefined);
    for (const each of [checkout, search]) drafts.change(each, setPercentage(20));
    expect(await drafts.save([checkout, search])).toEqual([search]);
    expect(drafts.getNotice()!.text).toBe("Saved features/checkout.json. Not search in live");
    expect(drafts.get(search)!.lastCheck!.problems).toMatchObject([{ message: "Too much" }]);
  });

  test("is one after another", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    const first = drafts.save([checkout]);
    drafts.change(checkout, setPercentage(30));
    const written: unknown[] = [];
    project.meanwhile = () => written.push(project.read("feature:checkout"));
    const second = drafts.save([checkout]);
    expect(await Promise.all([first, second])).toEqual([[], []]);
    expect(written).toEqual([{ rules: [everyone(20)] }]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(30)] });
    expect(drafts.getDrafted()).toEqual([]);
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

describe("drafts in several windows", () => {
  const search: Definition = { kind: "feature", key: "search" };
  const files = {
    "feature:checkout": { rules: [everyone(10)] },
    "feature:search": { rules: [everyone(10)] },
  };
  const keysOf = ({ getDrafted }: Drafts) => getDrafted().map(({ definition }) => definition.key);

  async function openTwo() {
    const project = createProject(files);
    const opened = openWindows(project, 2);
    const [one, other] = opened.windows;
    for (const { drafts } of opened.windows) {
      drafts.watch(checkout);
      drafts.watch(search);
    }
    await settle();
    return { ...opened, project, one, other };
  }

  test("are each kept by themselves", async () => {
    const { project, storage, one, other } = await openTwo();
    [one.isAsleep, other.isAsleep] = [true, true];
    one.drafts.change(checkout, setPercentage(20));
    other.drafts.change(search, setPercentage(30));
    one.drafts.change(checkout, setPercentage(25));
    const next = createDrafts({ execute: project.execute, storage });
    expect(keysOf(next).sort()).toEqual(["checkout", "search"]);
    expect(next.get(checkout)!.draft!.value).toEqual({ rules: [everyone(25)] });
  });

  test("keep the way back where another window only read the file first", async () => {
    const { project, one, other } = await openTwo();
    one.drafts.change(checkout, setPercentage(20));
    one.drafts.change(checkout, setPercentage(25));
    await settle();
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
    other.drafts.refresh();
    await settle();
    const mine = { description: "Theirs", rules: [everyone(25)] };
    expect([one, other].map(({ drafts }) => drafts.get(checkout)!.draft!.value)).toEqual([
      mine,
      mine,
    ]);
    one.drafts.undo([checkout]);
    expect(one.drafts.get(checkout)!.draft!.value).toEqual({ ...mine, rules: [everyone(20)] });
  });

  test("follow each other, and keep what has nothing to do with it", async () => {
    const { one, other, items } = await openTwo();
    one.drafts.change(checkout, setPercentage(20));
    one.drafts.change(checkout, setPercentage(25));
    other.drafts.change(search, setPercentage(30));
    await settle();
    expect(keysOf(one.drafts).sort()).toEqual(["checkout", "search"]);
    expect(one.drafts.getSteps([checkout])).toEqual({ back: true, forth: false });
    expect(await other.drafts.save([search])).toEqual([]);
    expect(keysOf(one.drafts)).toEqual(["checkout"]);
    one.drafts.undo([checkout]);
    expect(other.drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(20)] });
    other.drafts.cancel([checkout]);
    expect(keysOf(one.drafts)).toEqual([]);
    expect(items.size).toBe(0);
  });

  test("are not over with one that another window has not seen", async () => {
    const { project, storage, one, other } = await openTwo();
    one.drafts.change(checkout, setPercentage(20));
    one.isAsleep = true;
    other.drafts.change(checkout, setPercentage(40));
    one.drafts.cancel([checkout]);
    const next = createDrafts({ execute: project.execute, storage });
    expect(next.get(checkout)!.draft!.value).toEqual({ rules: [everyone(40)] });
  });

  test("come to the same, however late each hears of the other", async () => {
    const { one, other, items, wake } = await openTwo();
    const show = () => [one, other].map(({ drafts }) => drafts.get(checkout)!.draft?.value.rules);
    const sleep = () => void ([one.isAsleep, other.isAsleep] = [true, true]);
    sleep();
    one.drafts.change(checkout, setPercentage(20));
    other.drafts.change(checkout, setPercentage(30));
    wake();
    expect(show()).toEqual([[everyone(30)], [everyone(30)]]);
    // The one that did not make it is the one to save it, which both know then
    sleep();
    expect(await one.drafts.save([checkout])).toEqual([]);
    wake();
    await settle();
    expect(show()).toEqual([undefined, undefined]);
    expect(items.size).toBe(0);

    // The last one that was written is the one there is, and it was left
    sleep();
    one.drafts.change(checkout, setPercentage(40));
    other.drafts.change(checkout, setPercentage(50));
    other.drafts.cancel([checkout]);
    wake();
    expect(show()).toEqual([undefined, undefined]);
    // One that is over by the time that anybody hears of it is on no page
    one.drafts.change(checkout, setPercentage(45));
    expect(show()).toEqual([[everyone(45)], [everyone(45)]]);
    sleep();
    one.drafts.change(checkout, setPercentage(60));
    one.drafts.cancel([checkout]);
    wake();
    expect(show()).toEqual([undefined, undefined]);
    expect(items.size).toBe(0);
  });

  test("have what another window made of one while it was saved", async () => {
    const { project, one, other } = await openTwo();
    one.drafts.change(checkout, setPercentage(20));
    project.meanwhile = () => other.drafts.change(checkout, setPercentage(30));
    expect(await one.drafts.save([checkout])).toEqual([]);
    [one, other].forEach(({ drafts }) => drafts.refresh());
    await settle();
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    for (const { drafts } of [one, other]) {
      expect(drafts.get(checkout)!.draft?.value).toEqual({ rules: [everyone(30)] });
    }
  });

  test("stay where what is kept is cleared, or is something else", async () => {
    const { project, storage, items, one } = await openTwo();
    one.drafts.change(checkout, setPercentage(20));
    const [[key, kept]] = items;
    items.clear();
    one.drafts.hear({ key: null, oldValue: null, newValue: null });
    expect(items.size).toBe(1);

    items.set(`${key}-cut`, kept.slice(0, 40));
    items.set(`${key}-later`, kept.replace('"version":1', '"version":2'));
    items.set("another", "[]");
    const next = createDrafts({ execute: project.execute, storage });
    expect(keysOf(next)).toEqual(["checkout"]);
    next.hear({ key, oldValue: kept, newValue: "{" });
    expect(keysOf(next)).toEqual(["checkout"]);
    expect(items.size).toBe(4);
  });
});

describe("something that is done at once", () => {
  const rename = { op: "rename", segment: "old", to: "new" } as Instruction;

  test("has what is unsaved go by the new names as well", async () => {
    const by = (segments: string) => ({ rules: [{ ...everyone(20), segments }] });
    for (const isReadFirst of [true, false]) {
      const { drafts, project } = await open({ "feature:checkout": by("*") });
      drafts.change(checkout, () => by("old"));
      const follow = await drafts.prepareRename([rename]);
      await project.execute({ instructions: [rename] } as InstructionsRequest);
      if (isReadFirst) {
        project.write("feature:checkout", { description: "Theirs", ...by("*") });
        drafts.refresh();
        await settle();
      }
      drafts.change(checkout, (value) => ({ ...value, tags: ["web"] }));
      follow();
      expect(drafts.get(checkout)!.draft!.value).toEqual({
        ...(isReadFirst && { description: "Theirs" }),
        ...by("new"),
        tags: ["web"],
      });
    }
  });

  test("says how many comments a file loses that is written whole", async () => {
    const project = createProject({ "feature:checkout": { rules: [everyone(10)] } });
    const about = { feature: "checkout", file: "features/checkout.toml" };
    const drafts = createDrafts({
      storage: createStorage().storage,
      async execute(request) {
        const response = await project.execute(request);
        const [last] = response.results.slice(-1) as Array<{ source?: string }>;
        if (request.dryRun) {
          const message = `${about.file} was written whole.`;
          return { ...response, warnings: [{ code: "file_rewritten", message, ...about }] };
        }
        last.source = `# Asked for\n# by Sam\n${last.source} # Until May`;
        return response;
      },
    });
    drafts.watch(checkout);
    await settle();
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(drafts.get(checkout)!.check).toMatchObject({
      lost: 3,
      hints: [expect.stringMatching(/^This file is written anew, which removes 3 comments/)],
    });
  });

  test("can be taken back for as long as nothing else is done at once", async () => {
    const { drafts } = await open();
    const undo = jest.fn();
    drafts.setNotice({ text: "Deleted checkout", isApart: true, undo });
    expect(drafts.getDone()).toMatchObject({ text: "Deleted checkout", isLast: true });
    drafts.setNotice(undefined);
    expect(drafts.getDone()!.isLast).toBe(true);
    drafts.change(checkout, setPercentage(20));
    expect(drafts.getDone()!.isLast).toBe(false);
    drafts.setNotice({ text: "Saved", undo: jest.fn() });
    void drafts.getDone()!.undo!();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(drafts.getDone()).toBeUndefined();
  });

  test("takes back what was made only as it was made", async () => {
    const { drafts } = await open();
    drafts.setNotice({ text: "Created checkout", isApart: true, isNew: true, undo: jest.fn() });
    drafts.setNotice(undefined);
    expect(drafts.getDone()).toMatchObject({ text: "Created checkout", isLast: true });
    drafts.change(checkout, setPercentage(20));
    expect(drafts.getDone()).toBeUndefined();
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

  const extra = (percentage: number) => ({ key: "extra", percentage });

  test("asks which it is to be where both changed the same, and keeps the rest of both", async () => {
    for (const isMine of [true, false]) {
      const { drafts, project } = await open({
        "feature:checkout": { description: "Page", rules: [everyone(10), extra(1)] },
      });
      drafts.change(checkout, (value) => ({ ...value, rules: [everyone(20), extra(5)] }));
      project.write("feature:checkout", { description: "Theirs", rules: [everyone(50), extra(1)] });
      drafts.refresh();
      await settle();
      expect(drafts.get(checkout)!.conflicts).toEqual([
        { path: ["rules", "everyone", "percentage"], mine: 20, theirs: 50 },
      ]);
      expect(await drafts.save([checkout])).toEqual([checkout]);

      drafts.resolve(checkout, isMine);
      expect(drafts.get(checkout)).toMatchObject({
        conflicts: undefined,
        draft: {
          value: { description: "Theirs", rules: [everyone(isMine ? 20 : 50), extra(5)] },
        },
      });
      expect(await drafts.save([checkout])).toEqual([]);
    }
  });

  test("can go back to what it was here after the file was used", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { rules: [everyone(50)] });
    drafts.refresh();
    await settle();
    drafts.resolve(checkout, false);
    expect(drafts.getDrafted()).toEqual([]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)).toMatchObject({
      conflicts: undefined,
      draft: { value: { rules: [everyone(20)] }, base: { value: { rules: [everyone(50)] } } },
    });
  });

  test("has nothing to ask once what it is about was changed to the same", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { rules: [everyone(50)] });
    drafts.refresh();
    await settle();
    expect(drafts.get(checkout)!.conflicts).toBeDefined();
    drafts.change(checkout, setPercentage(50));
    expect(drafts.get(checkout)).toMatchObject({ conflicts: undefined, draft: undefined });
  });

  test("is not written over by going back to before it", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    await drafts.save([checkout]);
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(50)] });
    drafts.refresh();
    await settle();
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.conflicts).toEqual([
      { path: ["rules", "everyone", "percentage"], mine: 10, theirs: 50 },
    ]);
    expect(await drafts.save([checkout])).toEqual([checkout]);
    drafts.redo([checkout]);
    expect(drafts.get(checkout)).toMatchObject({ conflicts: undefined, draft: undefined });

    // Also not once something else was saved since
    drafts.change(checkout, (value) => ({ ...value, description: "Mine" }));
    await drafts.save([checkout]);
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.conflicts).toBeUndefined();
    expect(drafts.get(checkout)!.draft!.value.description).toBe("Theirs");
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.conflicts).toMatchObject([{ mine: 10, theirs: 50 }]);
    void drafts.resolve(checkout, true);
    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("feature:checkout")).toMatchObject({ rules: [everyone(10)] });
  });

  test("takes what was typed into the file on top, line by line", async () => {
    const say = (description: string, percentage: number, tags = "[]") =>
      `{\n"description": "${description}",\n"bucketBy": "id",\n"tags": ${tags},\n"rules": [\n{ "key": "everyone", "percentage": ${percentage} }\n]\n}`;
    const { drafts, project } = await open();
    project.writeText("feature:checkout", say("Page", 10));
    drafts.refresh();
    await settle();
    drafts.type(checkout, say("Page", 20));
    await settle();
    project.writeText("feature:checkout", say("Theirs", 10));
    drafts.refresh();
    await settle();
    expect(drafts.get(checkout)).toMatchObject({
      conflicts: undefined,
      draft: { text: { source: say("Theirs", 20) }, value: { description: "Theirs" } },
    });

    // Where both changed the same lines it is asked, and the rest of both stays either way
    project.writeText("feature:checkout", say("Theirs", 50, '["web"]'));
    jest.advanceTimersByTime(2000);
    drafts.type(checkout, say("Mine", 20));
    drafts.refresh();
    await settle();
    const line = (percentage: number) => `{ "key": "everyone", "percentage": ${percentage} }`;
    expect(drafts.get(checkout)!.conflicts).toEqual([
      { path: [], line: 6, mine: line(20), theirs: line(50) },
    ]);
    void drafts.resolve(checkout, false);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(say("Mine", 50, '["web"]'));

    // Which is gone back from as any change is, to what was typed
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(say("Mine", 20, '["web"]'));
    drafts.undo([checkout]);
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(say("Theirs", 20, '["web"]'));
  });

  test("leaves a whole file that was typed to the reader", async () => {
    const theirs = { rules: [everyone(50)] };
    for (const isMine of [true, false]) {
      const { drafts, project } = await open();
      const typed = JSON.stringify({ rules: [everyone(20)] });
      drafts.type(checkout, typed);
      await settle();
      project.write("feature:checkout", theirs);
      drafts.refresh();
      await settle();
      expect(drafts.get(checkout)!.conflicts).toBeDefined();
      drafts.resolve(checkout, isMine);
      expect(drafts.get(checkout)!.conflicts).toBeUndefined();
      expect(drafts.get(checkout)!.draft?.text?.source).toBe(isMine ? typed : undefined);
      if (!isMine) continue;
      expect(await drafts.save([checkout])).toEqual([]);
      expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    }
  });

  test("changes the same one as before where items have no name", async () => {
    const cases = (...at: number[]) => at.map((each) => ({ at: each, context: { is: each } }));
    const { drafts, project } = await open({
      "test:features.checkout": { feature: "checkout", assertions: cases(1, 2) },
    });
    const [first, second] = cases(1, 2);
    const setAssertions = (assertions: unknown[]) =>
      drafts.change(spec, (value) => ({ ...value, assertions }));
    setAssertions([first, { ...second, at: 99 }]);
    project.write("test:features.checkout", { feature: "checkout", assertions: cases(0, 1, 2) });
    drafts.refresh();
    await settle();
    expect(drafts.get(spec)!.draft!.value.assertions).toEqual([
      ...cases(0, 1),
      { ...second, at: 99 },
    ]);
  });

  test("takes along what can be taken back", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    drafts.change(checkout, setPercentage(30));
    project.write("feature:checkout", { description: "Theirs", rules: [everyone(10)] });
    drafts.refresh();
    await settle();
    const read = () => drafts.get(checkout)!.draft?.value;
    drafts.undo([checkout]);
    expect(read()).toEqual({ description: "Theirs", rules: [everyone(20)] });
    drafts.undo([checkout]);
    expect(read()).toBeUndefined();
    drafts.redo([checkout]);
    expect(read()).toEqual({ description: "Theirs", rules: [everyone(20)] });
  });

  test("has nothing left to save once it says the same", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    project.write("feature:checkout", { rules: [everyone(20)] });
    drafts.refresh();
    await settle();
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("is not put back to what there was room to keep", async () => {
    const { drafts, storage, items } = await open();
    drafts.change(checkout, setPercentage(20));
    const { setItem } = storage;
    storage.setItem = () => {
      throw new Error("Full");
    };
    drafts.change(checkout, setPercentage(30));
    expect(drafts.isFragile()).toBe(true);
    // Another window kept something
    const [[key, before]] = items;
    drafts.hear({ key, oldValue: before, newValue: before });
    drafts.hear({ key, oldValue: before, newValue: null });
    expect(drafts.get(checkout)!.draft!.value).toEqual({ rules: [everyone(30)] });

    storage.setItem = setItem;
    drafts.change(checkout, setPercentage(40));
    expect(drafts.isFragile()).toBe(false);
  });

  test("asks what is to become of it once its file is gone", async () => {
    const { drafts, project, storage } = await open();
    drafts.change(checkout, setPercentage(20));
    project.remove("feature:checkout");
    drafts.refresh();
    await settle();
    // Whoever loads the page meanwhile is asked as well
    const next = createDrafts({ execute: project.execute, storage });
    next.watch(checkout);
    await settle();
    const conflicts = [{ path: [], mine: { rules: [everyone(20)] }, theirs: undefined }];
    for (const each of [drafts, next]) {
      expect(each.getDrafted()).toMatchObject([{ missing: true, conflicts }]);
      expect(await each.save([checkout])).toEqual([checkout]);
    }
    expect(project.read("feature:checkout")).toBeNull();

    // It is back, as when the branch it is on is
    project.write("feature:checkout", { description: "Again", rules: [everyone(10)] });
    for (const each of [drafts, next]) {
      each.refresh();
      await settle();
      expect(each.get(checkout)!.conflicts).toBeUndefined();
      expect(each.get(checkout)!.draft!.value).toEqual({
        description: "Again",
        rules: [everyone(20)],
      });
    }
  });

  test("writes a file that is gone again, or is gone with it", async () => {
    const { drafts, project } = await open();
    const lose = async () => {
      drafts.change(checkout, setPercentage(20));
      project.remove("feature:checkout");
      drafts.refresh();
      await settle();
    };
    await lose();
    // It can still be changed
    drafts.change(checkout, setPercentage(30));
    await drafts.resolve(checkout, true);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(30)] });
    expect(drafts.getDrafted()).toEqual([]);

    await lose();
    await drafts.resolve(checkout, false);
    expect(project.read("feature:checkout")).toBeNull();
    expect(drafts.getDrafted()).toEqual([]);
    // And is asked about again once that is taken back
    await drafts.getNotice()!.undo!();
    expect(drafts.get(checkout)).toMatchObject({
      missing: true,
      draft: { value: { rules: [everyone(20)] } },
      conflicts: [{ path: [] }],
    });
  });

  test("is not gone when it is only not to be read", async () => {
    const errors = [{ code: "read_failed", message: "Permission denied" }];
    const drafts = createDrafts({ execute: async () => ({ results: [], errors }) as never });
    drafts.watch(checkout);
    await settle();
    expect(drafts.get(checkout)?.missing).toBeUndefined();
  });

  test("keeps the way its lines end", async () => {
    const { drafts, project } = await open();
    const source = '{\r\n"rules": [],\r\n"a": 1\r\n}\r\n';
    project.writeText("feature:checkout", source);
    drafts.refresh();
    await settle();
    drafts.type(checkout, toTyped(source).replace("1", "2\n"));
    expect(drafts.get(checkout)!.draft!.text!.source).toBe(source.replace("1", "2\r\n"));
    drafts.type(checkout, toTyped(source));
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("stays as it is while the file cannot be read, and is saved once it can be", async () => {
    const { drafts, project, storage } = await open();
    drafts.change(checkout, setPercentage(20));
    const good = project.read("feature:checkout");
    project.writeText("feature:checkout", "rules: [");
    const next = createDrafts({ execute: project.execute, storage });
    for (const each of [drafts, next]) {
      each.refresh();
      await settle();
      const { file, draft, conflicts } = each.get(checkout)!;
      expect(file).toMatchObject({ source: "rules: [", value: good });
      expect(draft!.value).toEqual({ rules: [everyone(20)] });
      expect(conflicts).toBeUndefined();
    }
    expect(await drafts.save([checkout])).toEqual([checkout]);
    expect(drafts.get(checkout)!.check!.problems[0].message).toBe("It cannot be read");

    project.write("feature:checkout", { description: "Again", ...good });
    drafts.refresh();
    await settle();
    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("feature:checkout")).toEqual({
      description: "Again",
      rules: [everyone(20)],
    });
  });

  test("no longer asks which it is to be once the file is what it was", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    for (const [percentage, isAsked] of [
      [30, true],
      [10, false],
    ] as const) {
      project.write("feature:checkout", { rules: [everyone(percentage)] });
      drafts.refresh();
      await settle();
      expect(Boolean(drafts.get(checkout)!.conflicts)).toBe(isAsked);
    }
    expect(await drafts.save([checkout])).toEqual([]);
  });

  test("goes along when its definition is renamed, with what it can go back to", async () => {
    const { drafts, project } = await open();
    drafts.change(checkout, setPercentage(20));
    drafts.change(checkout, setPercentage(30));
    const payment = { ...checkout, key: "payment" };
    project.write("feature:payment", project.read("feature:checkout"));
    project.remove("feature:checkout");
    drafts.forget(checkout)(payment);
    await settle();
    expect(drafts.getDrafted().map(({ definition }) => definition.key)).toEqual(["payment"]);
    drafts.undo([payment]);
    expect(drafts.get(payment)!.draft!.value).toEqual({ rules: [everyone(20)] });
    expect(await drafts.save([payment])).toEqual([]);
    expect(project.read("feature:payment")).toEqual({ rules: [everyone(20)] });
  });
});

describe("what is not about a draft", () => {
  test("tells that nobody answers as it tells anything else", async () => {
    const execute = () => Promise.reject(new Error("Nobody there"));
    const drafts = createDrafts({ execute });
    const instruction = { op: "delete", feature: "checkout" } as Instruction;
    expect(await drafts.run([instruction], { isTold: true })).toMatchObject({
      ok: false,
      errors: [{ message: "Nobody there" }],
    });
    expect(drafts.getNotice()).toBeUndefined();
    await drafts.run([instruction]);
    expect(drafts.getNotice()).toMatchObject({ text: "Nobody there", tone: "danger" });
  });
});

describe("a draft that is only right with another one", () => {
  const beta: Definition = { kind: "attribute", key: "beta" };
  const plan: Definition = { kind: "attribute", key: "plan" };
  const beBoolean = (value: Value) => ({ ...value, type: "boolean" });

  async function openBoth() {
    const opened = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "attribute:beta": { type: "string" },
      "attribute:plan": { type: "string" },
    });
    const { project, drafts } = opened;
    drafts.watch(beta);
    drafts.watch(plan);
    await settle();
    // Above ten it goes by the type of an attribute
    project.lint = (id, value, get) =>
      id === "feature:checkout" &&
      (value.rules as Array<{ percentage: number }>)[0].percentage > 10 &&
      get("attribute:beta").type !== "boolean"
        ? "It is no boolean"
        : value.type === "broken"
          ? "There is no such type"
          : undefined;
    return opened;
  }

  test("says which, and is saved along with it", async () => {
    const { project, drafts } = await openBoth();
    drafts.change(plan, beBoolean);
    drafts.change(beta, beBoolean);
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(drafts.get(checkout)!.check).toMatchObject({
      problems: [],
      needs: [{ definition: beta }],
    });
    expect(drafts.getNeeded([checkout])).toEqual([beta]);
    expect(drafts.getNeeded([checkout, beta])).toEqual([]);

    expect(await drafts.save([checkout])).toEqual([]);
    expect(project.read("attribute:beta")).toEqual({ type: "boolean" });
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    // Which it has nothing to do with
    expect(drafts.getDrafted().map(({ definition }) => definition)).toEqual([plan]);
  });

  test("takes along all that it needs, and nothing else", async () => {
    const { project, drafts } = await openBoth();
    const others = ["age", "city", "tier"].map((key): Definition => ({ kind: "attribute", key }));
    for (const each of others) {
      project.write(`attribute:${each.key}`, { type: "string" });
      drafts.watch(each);
    }
    await settle();
    project.lint = (id, value, get) =>
      id === "feature:checkout" &&
      (value.rules as Array<{ percentage: number }>)[0].percentage > 10 &&
      ["beta", "city"].some((key) => get(`attribute:${key}`).type !== "boolean")
        ? "It is no boolean"
        : undefined;
    for (const each of [beta, plan, ...others]) drafts.change(each, beBoolean);
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(drafts.getNeeded([checkout])).toEqual([beta, others[1]]);

    // Which is looked at again where it may be another one by now, for how it was at the click
    drafts.change(checkout, setPercentage(5));
    const saving = drafts.save([checkout]);
    await Promise.resolve();
    drafts.change(checkout, setPercentage(7));
    expect(await saving).toEqual([]);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(5)] });
    expect(project.read("attribute:beta")).toEqual({ type: "string" });
    expect(drafts.getDrafted()).toHaveLength(6);
  });

  test("takes them along as somebody saw them, however long it waits for another", async () => {
    const { project, drafts } = await openBoth();
    drafts.change(beta, beBoolean);
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(drafts.getNeeded([checkout])).toEqual([beta]);
    drafts.change(plan, beBoolean);
    const [first, second] = [drafts.save([plan]), drafts.save([checkout])];
    drafts.change(beta, (value) => ({ ...value, description: "Not seen by anybody" }));
    await Promise.all([first, second]);
    expect(project.read("attribute:beta")).toEqual({ type: "boolean" });
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
    // What came after it is still there to be saved
    expect(drafts.getDrafted().map(({ definition }) => definition)).toEqual([beta]);
    expect(drafts.get(beta)!.draft!.value).toEqual({
      type: "boolean",
      description: "Not seen by anybody",
    });
  });

  test("does without one that was left or saved while it waits", async () => {
    const { project, drafts } = await openBoth();
    drafts.change(beta, beBoolean);
    drafts.change(checkout, setPercentage(20));
    await settle();
    drafts.change(plan, beBoolean);
    let saves = [drafts.save([plan]), drafts.save([checkout])];
    drafts.cancel([beta]);
    // It is refused without it, rather than bringing back what somebody left
    expect(await Promise.all(saves)).toEqual([[], [checkout]]);
    expect(project.read("attribute:beta")).toEqual({ type: "string" });

    drafts.change(beta, beBoolean);
    await settle();
    project.requests.length = 0;
    saves = [drafts.save([beta]), drafts.save([checkout])];
    expect(await Promise.all(saves)).toEqual([[], []]);
    expect(project.getWritten()).toHaveLength(2);
    expect(project.read("feature:checkout")).toEqual({ rules: [everyone(20)] });
  });

  test("is not saved with one more than was seen, but says which", async () => {
    const { project, drafts } = await openBoth();
    drafts.change(plan, beBoolean);
    drafts.change(beta, beBoolean);
    drafts.change(checkout, setPercentage(20));
    await settle();
    // By now it takes another one as well, of which nobody was told
    project.lint = (id, _, get) =>
      id === "feature:checkout" &&
      ["beta", "plan"].some((key) => get(`attribute:${key}`).type !== "boolean")
        ? "It is no boolean"
        : undefined;
    drafts.change(checkout, setPercentage(30));
    project.requests.length = 0;
    expect(await drafts.save([checkout])).toEqual([plan, checkout]);
    expect(project.getWritten()).toEqual([]);
    expect(drafts.getNotice()?.text).toBe(
      "Nothing was saved yet, as it takes plan as well. Save again for all of it.",
    );
    expect(drafts.getNeeded([checkout])).toEqual([beta, plan]);
    expect(await drafts.save([checkout])).toEqual([]);
    expect(drafts.getDrafted()).toEqual([]);
  });

  test("is wrong for as long as the other one is not there, and once it is gone", async () => {
    const { drafts } = await openBoth();
    const getProblems = () => drafts.get(checkout)!.check!.problems.map(({ message }) => message);
    drafts.change(checkout, setPercentage(20));
    await settle();
    expect(getProblems()).toEqual(["It is no boolean"]);
    drafts.change(beta, beBoolean);
    await settle();
    expect(getProblems()).toEqual([]);
    drafts.cancel([beta]);
    await settle();
    expect(getProblems()).toEqual(["It is no boolean"]);
  });

  test("is not looked at any further where the others make no difference", async () => {
    const { project, drafts } = await openBoth();
    drafts.change(plan, (value) => ({ ...value, type: "broken" }));
    drafts.change(checkout, setPercentage(20));
    await settle();
    project.requests.length = 0;
    drafts.change(checkout, setPercentage(30));
    await settle();
    // Once by itself, once with the other one, and the other one likewise as it is wrong too
    expect(project.requests).toHaveLength(4);
    expect(drafts.get(checkout)!.check!.needs).toBeUndefined();
    // What is wrong elsewhere is told with the one it is wrong with
    expect(await drafts.save([checkout, plan])).toEqual([checkout, plan]);
    expect(drafts.get(plan)!.lastCheck!.problems[0].message).toBe("There is no such type");
  });
});

describe("what follows another definition", () => {
  const hero = { kind: "schema", key: "hero" } as Definition;
  const [banner, promo] = ["banner", "promo"].map(
    (key) => ({ kind: "variable", key }) as Definition,
  );
  const rename = (value: Value) => ({ ...value, name: "heading" });

  async function openThree() {
    const opened = await open({
      "schema:hero": { name: "title" },
      "variable:banner": { name: "title" },
      "variable:promo": { name: "title" },
      "attribute:plan": { type: "string" },
    });
    const { project, drafts } = opened;
    drafts.watch(hero);
    drafts.watch({ kind: "attribute", key: "plan" });
    await settle();
    // Here each is looked at in its turn, and the schema comes last
    project.lint = (id, value, get) =>
      id === "schema:hero" && get("variable:promo").name !== value.name
        ? "A variable has another name"
        : value.type === "broken"
          ? "There is no such type"
          : undefined;
    const drafted = () => drafts.getDrafted().map(({ definition }) => definition.key);
    return { ...opened, drafted };
  }

  test("is changed, taken back and brought back in one step with it", async () => {
    const { drafts, drafted } = await openThree();
    drafts.change(hero, rename);
    await drafts.follow(hero, [banner, promo], rename);
    expect(drafted()).toEqual(["hero", "banner", "promo"]);
    drafts.undo([hero]);
    expect(drafted()).toEqual([]);
    drafts.redo([hero]);
    expect(drafted()).toEqual(["hero", "banner", "promo"]);
    // From the page of one of them as well
    drafts.undo([promo]);
    expect(drafted()).toEqual([]);
  });

  test("is saved with it, whatever else is unsaved, and wrong", async () => {
    const { drafts, project, drafted } = await openThree();
    drafts.change({ kind: "attribute", key: "plan" }, (value) => ({ ...value, type: "broken" }));
    drafts.change(hero, rename);
    await drafts.follow(hero, [banner, promo], rename);
    await settle();
    expect(drafts.get(hero)!.check).toMatchObject({
      problems: [],
      needs: [{ definition: banner }, { definition: promo }],
    });
    expect(await drafts.save([hero])).toEqual([]);
    expect(project.read("variable:promo")).toEqual({ name: "heading" });
    expect(drafted()).toEqual(["plan"]);
  });

  test("is discarded with it, unless something else was changed in it", async () => {
    const { drafts, drafted } = await openThree();
    drafts.change(hero, rename);
    await drafts.follow(hero, [banner, promo], rename);
    drafts.change(promo, (value) => ({ ...value, note: "Mine" }));
    drafts.cancel([hero]);
    expect(drafted()).toEqual(["promo"]);
    await drafts.getNotice()!.undo!();
    expect(drafted().sort()).toEqual(["banner", "hero", "promo"]);
  });

  test("stays as it is where that was taken back before it was read", async () => {
    const { drafts, drafted } = await openThree();
    drafts.change(hero, rename);
    const following = drafts.follow(hero, [banner], rename);
    drafts.undo([hero]);
    await following;
    expect(drafted()).toEqual([]);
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

    // Once they are, and then what was wrong with each of them already
    expect(project.requests).toHaveLength(3);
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

describe("reading", () => {
  test("takes one request for all that is asked for at once, some of which may be gone", async () => {
    const { drafts, project } = await open({
      "feature:checkout": { rules: [everyone(10)] },
      "attribute:country": { type: "string" },
      "attribute:plan": { type: "string" },
    });
    const other = (kind: Definition["kind"], key: string): Definition => ({ kind, key });
    const [country, gone, plan] = ["country", "gone", "plan"].map((key) => other("attribute", key));
    for (const each of [country, gone, plan, country]) drafts.watch(each);
    await settle();
    expect(project.requests.map(({ instructions }) => instructions.length)).toEqual([3, 1]);
    expect(drafts.get(country)!.file).toBeDefined();
    expect(drafts.get(gone)!.missing).toBe(true);
    expect(drafts.get(plan)!.file).toBeDefined();
  });

  test("starts again when something changed before the first answer", async () => {
    const { project } = await open();
    const drafts = createDrafts({ execute: project.execute });
    project.meanwhile = () => drafts.refresh();
    const stop = drafts.watch(checkout);
    await settle();
    expect(drafts.get(checkout)!.file).toBeDefined();
    expect(project.requests).toHaveLength(2);
    stop();
  });
});

describe("the datafiles there would be", () => {
  test("have all that is unsaved in them, and nothing is written", async () => {
    const { project, drafts } = await open();
    drafts.change(checkout, setPercentage(50));
    await settle();
    expect(drafts.getBuilt(undefined).map(({ definition }) => definition)).toEqual([checkout]);
    const { datafiles: built } = await drafts.build(undefined, ["staging", "production"]);
    expect([...built!.keys()]).toEqual(["staging", "production"]);
    expect(built!.get("production")).toEqual({
      of: "production",
      rules: { rules: [everyone(50)] },
    });
    expect(project.getWritten()).toEqual([]);
  });

  test("are not there where there is a problem, or where nobody answers", async () => {
    const { project, drafts } = await open();
    drafts.change(checkout, setPercentage(500));
    project.lint = () => "Too much";
    expect(await drafts.build(undefined, [null])).toEqual({ wrong: checkout });
    project.meanwhile = () => {
      throw new Error("Gone");
    };
    expect(await drafts.build(undefined, [null])).toEqual({});
  });
});

test("what a change means is told, unless it is what the change is", async () => {
  const { project, drafts } = await open();
  project.hints = [
    { code: "rule_added_above", message: "It is above" },
    { code: "bucket_by_changed", message: "Everyone is bucketed again" },
  ];
  drafts.change(checkout, setPercentage(50));
  await settle();
  expect(drafts.get(checkout)!.lastCheck!.hints).toEqual(["Everyone is bucketed again"]);
});
