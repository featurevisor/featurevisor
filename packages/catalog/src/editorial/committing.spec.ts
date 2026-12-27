import type { RepositoryRequest, RepositoryResponse, UncommittedFile } from "../repository";
import { createCommitting } from "./committing";
import type { Notice } from "./drafts";

const edited = (key: string, hash = "1"): UncommittedFile => ({
  file: `features/${key}.yml`,
  change: "update",
  definition: { kind: "feature", key },
  hash,
  diff: "",
  hints: [],
});

/** A repository in memory, that commits whatever it is asked to unless it is told to refuse */
function createRepository(...files: UncommittedFile[]) {
  const said: Array<Notice | undefined> = [];
  const repository = {
    files,
    refusal: undefined as RepositoryResponse["error"],
    asked: [] as RepositoryRequest[],
    said,
    /** Holds back the next answer until it is let go of */
    held: undefined as Promise<void> | undefined,
    branch: "main" as string | undefined,
    unpushed: 0,
    unpulled: 0,
  };
  const describeState = (seen = repository.files) => ({
    ...(repository.branch && { branch: repository.branch }),
    remote: {
      name: "origin",
      isPushed: true,
      unpushed: repository.unpushed,
      unpulled: repository.unpulled,
      messages: Array.from({ length: repository.unpushed }, () => "Something"),
    },
    files: seen,
    others: [],
  });
  let before = files;
  const committing = createCommitting(
    async (request) => {
      const { held, refusal } = repository;
      repository.held = undefined;
      const seen = repository.files;
      await held;
      if (!request) return { repository: describeState(seen) };
      repository.asked.push(request);
      const { commit, discard, branch, push, pull } = request;
      const pulled = repository.unpulled;
      if (branch && !refusal) repository.branch = branch.name;
      if (push && !refusal) repository.unpushed = 0;
      if (pull && !refusal) repository.unpulled = 0;
      if (!refusal && !branch && !push && !pull) {
        const names = (commit?.files ?? (discard ? [discard] : [])).map(({ file }) => file);
        [repository.files, before] = names.length
          ? [repository.files.filter(({ file }) => !names.includes(file)), repository.files]
          : [before, repository.files];
      }
      return {
        ...(refusal
          ? { error: refusal }
          : {
              ...(commit && { committed: "0123456789abcdef", undo: "0123456789abcdef" }),
              ...(discard && { undo: "discarded" }),
              ...(pull && { pulled, ...(pulled && { undo: "pulled" }) }),
            }),
        repository: describeState(),
      };
    },
    (notice) => said.push(notice),
  );
  return { repository, committing };
}

const listChosen = ({ getChosen }: ReturnType<typeof createCommitting>) =>
  getChosen().map(({ definition }) => definition!.key);

describe("a commit that is being made", () => {
  test("has all there is, and says so by itself", async () => {
    const { repository, committing } = createRepository(edited("one"), edited("two"));
    expect(committing.get().isKnown).toBe(false);
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one", "two"]);
    expect(committing.getSubject()).toBe("Update features one and two");

    committing.choose(["features/one.yml"], false);
    expect(committing.getSubject()).toBe("Update feature two");
    expect(await committing.commit()).toBe(true);
    expect(repository.asked).toEqual([
      {
        commit: {
          message: "Update feature two",
          files: [{ file: "features/two.yml", hash: "1" }],
        },
      },
    ]);
    expect(repository.said[0]?.text).toBe("Committed 1 file as 0123456");
    // What was left out of it stays so
    expect(committing.get().state?.files).toHaveLength(1);
    expect(listChosen(committing)).toEqual([]);
  });

  test("goes with what was typed, which is there again once it is taken back", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    committing.type({ subject: " Start with one ", body: "It is the first\n" });
    await committing.commit();
    expect(repository.asked[0].commit?.message).toBe("Start with one\n\nIt is the first");
    expect(committing.get()).toMatchObject({ subject: undefined, body: "" });

    await repository.said[0]?.undo?.();
    expect(repository.asked[1]).toEqual({ undo: "0123456789abcdef" });
    expect(committing.get()).toMatchObject({
      subject: " Start with one ",
      body: "It is the first\n",
    });
    expect(listChosen(committing)).toEqual(["one"]);
  });

  test("keeps what was typed where it is refused, and says why", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    committing.type({ subject: "One" });
    repository.refusal = { message: "Nothing was committed.", output: "No ticket" };
    expect(await committing.commit()).toBe(false);
    expect(committing.get()).toMatchObject({ subject: "One", error: { output: "No ticket" } });
    expect(repository.said).toEqual([]);
    // It is told for as long as nothing changed
    await committing.refresh();
    expect(committing.get().error).toBeDefined();
    repository.files = [edited("one", "2")];
    await committing.refresh();
    expect(committing.get().error).toBeUndefined();
    repository.refusal = undefined;
    expect(await committing.commit()).toBe(true);
  });

  test("does nothing with nothing to say or to commit, or twice at once", async () => {
    const { repository, committing } = createRepository(edited("one"));
    expect(await committing.commit()).toBe(false);
    await committing.refresh();
    committing.type({ subject: "  " });
    expect(await committing.commit()).toBe(false);
    committing.type({ subject: undefined });
    const [first, second] = [committing.commit(), committing.commit()];
    expect([await first, await second]).toEqual([true, false]);
    expect(repository.asked).toHaveLength(1);
  });

  test("goes by the last answer, whichever comes last", async () => {
    const { repository, committing } = createRepository(edited("one"));
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const early = committing.refresh();
    repository.files = [edited("one"), edited("two")];
    await committing.refresh();
    letGo();
    await early;
    expect(committing.get().state?.files).toHaveLength(2);
  });

  test("goes on on another branch, and back", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    committing.type({ subject: "One" });
    expect(await committing.switchTo("main")).toBe(false);
    expect(await committing.switchTo("one", { isNew: true })).toBe(true);
    expect(committing.get()).toMatchObject({ state: { branch: "one" }, subject: "One" });
    expect(repository.said[0]?.text).toBe("Switched to the new branch one");
    await repository.said[0]?.undo?.();
    expect(await committing.switchTo("other")).toBe(true);
    await repository.said[1]?.undo?.();
    // One that is only on a remote is made here, and so it goes again
    await committing.switchTo("theirs", { remote: "origin" });
    await repository.said[2]?.undo?.();
    expect(repository.asked).toEqual([
      { branch: { name: "one", isNew: true } },
      { branch: { name: "main", remove: "one" } },
      { branch: { name: "other" } },
      { branch: { name: "main" } },
      { branch: { name: "theirs", remote: "origin" } },
      { branch: { name: "main", remove: "theirs" } },
    ]);

    // There is no way back to where there was none
    repository.branch = undefined;
    await committing.refresh();
    await committing.switchTo("main");
    expect(repository.said[3]).toEqual({ text: "Switched to main" });
  });

  test("says why it stays on a branch, or why it cannot go back to one", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    await committing.switchTo("other");
    repository.refusal = { message: "Still on other.", output: "It would be overwritten" };
    await repository.said[0]?.undo?.();
    expect(repository.said[1]).toEqual({ text: "Still on other.", tone: "danger" });
    expect(committing.get().error).toBeUndefined();
    expect(await committing.switchTo("main")).toBe(false);
    expect(committing.get().error).toEqual(repository.refusal);
  });

  test("pushes the branch that it is on", async () => {
    const { repository, committing } = createRepository();
    expect(await committing.push()).toBe(false);
    repository.unpushed = 2;
    await committing.refresh();
    expect(await committing.push()).toBe(true);
    expect(repository.asked).toEqual([{ push: "main" }]);
    expect(repository.said[0]).toEqual({ text: "Pushed 2 commits to origin" });
    expect(committing.get().state?.remote?.unpushed).toBe(0);
  });

  test("pulls what others pushed, and says so where there is nothing", async () => {
    const { repository, committing } = createRepository();
    repository.unpulled = 3;
    await committing.refresh();
    expect(await committing.pull()).toBe(true);
    expect(repository.said[0]?.text).toBe("Pulled 3 commits from origin");
    await repository.said[0]?.undo?.();
    expect(await committing.pull()).toBe(true);
    expect(repository.said[1]).toEqual({ text: "Nothing new on origin" });
    expect(repository.asked).toEqual([{ pull: "main" }, { undo: "pulled" }, { pull: "main" }]);
  });

  test("puts a file back, and takes that back", async () => {
    const { repository, committing } = createRepository(edited("one"), {
      ...edited("two"),
      change: "create",
    });
    await committing.refresh();
    const [one, two] = committing.get().state!.files;
    await committing.discard(one);
    expect(repository.said[0]?.text).toBe("Discarded what changed in one");
    expect(listChosen(committing)).toEqual(["two"]);
    await repository.said[0]?.undo?.();
    expect(repository.asked).toEqual([
      { discard: { file: "features/one.yml", hash: "1" } },
      { undo: "discarded" },
    ]);
    expect(listChosen(committing)).toEqual(["one", "two"]);
    await committing.discard(two);
    expect(repository.said[1]?.text).toBe("Discarded two, which was new");
  });

  test("asks for the end of what is being done, which answers by itself", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const asked = committing.commit();
    void committing.stop();
    expect(committing.get().busy).toBe("commit");
    letGo();
    await asked;
    expect(repository.asked[0]).toEqual({ stop: true });
    expect(committing.get().busy).toBeUndefined();
  });

  test("takes back what was done once whatever came after it is over", async () => {
    const { repository, committing } = createRepository(edited("one"));
    repository.unpushed = 1;
    await committing.refresh();
    await committing.commit();
    const [{ undo } = {} as Notice] = repository.said as Notice[];
    let letGo = () => undefined as void;
    repository.held = new Promise((resolve) => (letGo = resolve));
    const pushing = committing.push();
    const undone = undo!();
    expect(repository.asked).toHaveLength(1);
    letGo();
    await Promise.all([pushing, undone]);
    expect(repository.asked.map((request) => Object.keys(request)[0])).toEqual([
      "commit",
      "push",
      "undo",
    ]);
    expect(committing.get().state?.files).toHaveLength(1);
  });

  test("tells a repository that cannot be read from none at all", async () => {
    const answers: RepositoryResponse[] = [
      { error: { message: "Unexpected end of input" } },
      { repository: { files: [], others: [] } },
      { error: { message: "Unexpected end of input" } },
      {},
    ];
    const committing = createCommitting(
      async () => answers.shift()!,
      () => undefined,
    );
    await committing.refresh();
    expect(committing.get()).toMatchObject({ isKnown: true, unread: "Unexpected end of input" });
    await committing.refresh();
    expect(committing.get()).toMatchObject({ unread: undefined, state: { files: [] } });
    // What was known stays until there is something else to go by
    await committing.refresh();
    expect(committing.get().state).toBeDefined();
    await committing.refresh();
    expect(committing.get()).toMatchObject({ unread: undefined, state: undefined });
  });
});
