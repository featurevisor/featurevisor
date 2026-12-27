import type { Instruction } from "@featurevisor/types";

import { archive, remove, rename, tryRename } from "./whole";

const mockRun = jest.fn();
const mockNotice = jest.fn();
const mockFollow = jest.fn();
jest.mock("./state", () => ({
  drafts: {
    run: (...args: unknown[]) => mockRun(...args),
    setNotice: (...args: unknown[]) => mockNotice(...args),
    prepareRename: async () => mockFollow,
  },
}));

type Request = { set?: string; dryRun?: boolean };
type Asked = Instruction & Record<string, string>;
const mockWarnings = jest.fn((): unknown[] => []);

const files = [
  { kind: "feature", key: "checkout", set: "dev" },
  { kind: "feature", key: "checkout", set: "production" },
] as const;

/** Answers as the server does, and refuses what `refuse` picks */
function answer(refuse: (set: string | undefined, dryRun?: boolean) => boolean = () => false) {
  const written: Array<{ set?: string; instructions: Asked[] }> = [];
  mockRun.mockReset();
  mockRun.mockImplementation(async (instructions: Asked[], { set, dryRun }: Request) => {
    const ok = !refuse(set, dryRun);
    const isRead = ["read", "list"].includes(instructions[0].op);
    if (ok && !dryRun && !isRead) written.push({ set, instructions });
    return {
      ok,
      errors: ok ? [] : [{ message: `Not in ${set}` }],
      warnings: isRead ? [] : mockWarnings(),
      changes: isRead ? [] : instructions,
      results: instructions.map(({ op, feature, test, keys }) =>
        op === "list"
          ? // Only one of the sets has the second spec
            {
              items: (keys as unknown as string[])
                .slice(0, set === "dev" ? 2 : 1)
                .map((key) => ({ test: key })),
            }
          : { source: `source of ${feature ?? test} in ${set}` },
      ),
    };
  });
  return written;
}

const opsOf = (written: Array<{ set?: string; instructions: Asked[] }>) =>
  written.map(({ set, instructions }) => `${set}: ${instructions.map(({ op }) => op).join(", ")}`);

describe("what is left to look at", () => {
  afterEach(() => mockWarnings.mockReset().mockReturnValue([]));

  test("a rename says what may still mean the old key, three by name and the rest counted", async () => {
    answer();
    mockWarnings.mockReturnValue([
      { code: "matrix_reference", test: "checkout" },
      { code: "pattern_reference", target: "web" },
      { code: "rename_rebuckets", feature: "one-page" },
    ]);
    expect((await tryRename([...files], "one-page")).left).toBe(
      "the matrix of checkout and a pattern of web",
    );
    mockWarnings.mockReturnValue(
      ["a", "b", "c", "d", "e"].map((target) => ({ code: "pattern_reference", target })),
    );
    expect((await rename([...files], "one-page")).left).toBe(
      "a pattern of a, a pattern of b, a pattern of c and 2 more",
    );
  });

  test("a deletion says what still names it, and otherwise nothing is said", async () => {
    answer();
    expect((await remove([...files], [])).left).toBeUndefined();
    mockWarnings.mockReturnValue([{ code: "dangling_reference", target: "web" }]);
    expect((await remove([...files], [])).left).toBe("the target web");
  });
});

describe("in every set", () => {
  test("a rename is tried everywhere before the first is written", async () => {
    const written = answer((set) => set === "production");
    const { ok, errors } = await rename([...files], "one-page");
    expect(ok).toBe(false);
    expect(errors[0].message).toBe("Not in production");
    expect(written).toEqual([]);
  });

  test("a rename is taken back by another", async () => {
    const written = answer();
    const { ok, undo } = await rename([...files], "one-page");
    expect(ok).toBe(true);
    expect(await undo()).toBe(true);
    expect(written.map(({ set, instructions: [{ feature, to }] }) => [set, feature, to])).toEqual([
      ["dev", "checkout", "one-page"],
      ["production", "checkout", "one-page"],
      ["dev", "one-page", "checkout"],
      ["production", "one-page", "checkout"],
    ]);
  });

  test("a definition goes with the specs that set has, and comes back as it was", async () => {
    const written = answer();
    const { ok, undo } = await remove([...files], ["checkout", "checkout-2"]);
    expect(ok).toBe(true);
    expect(opsOf(written)).toEqual(["dev: delete, delete, delete", "production: delete, delete"]);

    written.length = 0;
    await undo!();
    expect(opsOf(written)).toEqual(["dev: create, create, create", "production: create, create"]);
    expect(written[1].instructions[0]).toMatchObject({
      feature: "checkout",
      source: "source of checkout in production",
    });
  });

  test("one that is archived goes without its specs, which come back with it", async () => {
    const written = answer();
    const { ok, undo } = await archive([...files], ["checkout", "checkout-2"]);
    expect(ok).toBe(true);
    expect(opsOf(written)).toEqual(["dev: update, delete, delete", "production: update, delete"]);
    expect(written[0].instructions[0].patch).toEqual([
      { op: "add", path: "/archived", value: true },
    ]);

    written.length = 0;
    await undo!();
    expect(opsOf(written)).toEqual(["dev: update, create, create", "production: update, create"]);
    expect(written[1].instructions[0].patch).toEqual([{ op: "remove", path: "/archived" }]);
    expect(written[1].instructions[1]).toMatchObject({
      test: "checkout",
      source: "source of checkout in production",
    });
  });

  test("what cannot be taken back by now is told, and nothing is", async () => {
    answer();
    const renamed = await rename([...files], "one-page");
    const removed = await remove([...files], []);

    const written = answer((set) => set === "production");
    for (const { undo } of [renamed, removed]) {
      mockNotice.mockReset();
      expect(await undo!()).toBe(false);
      expect(mockNotice).toHaveBeenCalledWith({ text: "Not in production", tone: "danger" });
    }
    expect(written).toEqual([]);
  });

  test("a definition that is still used stays where it is", async () => {
    const written = answer((set, dryRun) => set === "production" && Boolean(dryRun));
    const { ok, undo } = await remove([...files], []);
    expect(ok).toBe(false);
    expect(undo).toBeUndefined();
    expect(written).toEqual([]);
  });
});
