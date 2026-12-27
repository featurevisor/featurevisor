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
    /** What a hook makes of the files that are to be committed before it refuses them */
    rewrites: undefined as UncommittedFile[] | undefined,
    /** What was asked for, and apart from it on which branch and by which id */
    asked: [] as RepositoryRequest[],
    on: [] as RepositoryRequest["on"][],
    ids: [] as Array<string | undefined>,
    said,
    /** How often it was read */
    reads: 0,
    /** Holds back the next answer until it is let go of */
    held: undefined as Promise<void> | undefined,
    branch: "main" as string | undefined,
    unpushed: 0,
    unpulled: 0,
  };
  const describeState = (seen = repository.files) => ({
    ...(repository.branch && { branch: repository.branch }),
    head: "abc",
    remote: {
      name: "origin",
      from: "upstream",
      isPushed: true,
      unpushed: repository.unpushed,
      unpulled: repository.unpulled,
      messages: Array.from({ length: repository.unpushed }, () => "Something"),
    },
    files: seen,
    others: [],
    stagedApart: [],
  });
  let before = files;
  const committing = createCommitting(
    async (all) => {
      const { id, on, ...request } = all ?? {};
      const { held, refusal } = repository;
      repository.held = undefined;
      const seen = repository.files;
      if (!all) repository.reads++;
      await held;
      if (!all) return { repository: describeState(seen) };
      repository.asked.push(request);
      repository.ids.push(id);
      repository.on.push(on);
      const { commit, discard, branch, push, pull } = request;
      const rewritten = commit && refusal && repository.rewrites?.map(({ file }) => file);
      if (rewritten) repository.files = repository.rewrites!;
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
          ? { error: refusal, ...(rewritten && { rewritten }) }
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
    expect(repository.on).toEqual([{ branch: "main", head: "abc" }]);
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
    // It is another one than whoever began saw
    expect(await committing.commit()).toBe(false);
    committing.choose(["features/one.yml"], true);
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

  test("asks once at a time, and once more for all that came meanwhile", async () => {
    const { repository, committing } = createRepository(edited("one"));
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const all = [committing.refresh()];
    repository.files = [edited("one"), edited("two")];
    for (let more = 0; more < 5; more++) all.push(committing.refresh());
    letGo();
    await Promise.all(all);
    expect(repository.reads).toBe(2);
    expect(committing.get().state?.files).toHaveLength(2);
  });

  test("knows an answer to be old once something was done after it was asked for", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const early = committing.refresh();
    await committing.commit();
    letGo();
    await early;
    expect(committing.get().state?.files).toEqual([]);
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
    expect(repository.asked).toEqual([{ push: "origin" }]);
    expect(repository.said[0]).toEqual({ text: "Pushed 2 commits to origin" });
    expect(committing.get().state?.remote?.unpushed).toBe(0);
  });

  test("pulls what others pushed, and says so where there is nothing", async () => {
    const { repository, committing } = createRepository();
    repository.unpulled = 3;
    await committing.refresh();
    expect(await committing.pull()).toBe(true);
    expect(repository.said[0]?.text).toBe("Pulled 3 commits from upstream");
    await repository.said[0]?.undo?.();
    expect(await committing.pull()).toBe(true);
    expect(repository.said[1]).toEqual({ text: "Nothing new on upstream" });
    expect(repository.asked).toEqual([
      { pull: "upstream" },
      { undo: "pulled" },
      { pull: "upstream" },
    ]);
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
    // By what it is called, as something else may be asked for by then
    expect(repository.asked[0]).toEqual({ stop: repository.ids[1] });
    expect(repository.ids[1]).toBeDefined();
    expect(committing.get().busy).toBeUndefined();
    await committing.stop();
    expect(repository.asked).toHaveLength(2);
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

  test("takes nothing in that came or changed since it was begun, until it is chosen", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    // Until somebody begins, all there is goes in
    repository.files = [edited("one"), edited("two"), edited("three")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one", "two", "three"]);

    committing.type({ subject: "Some of it" });
    committing.choose(["features/three.yml"], false);
    repository.files = [edited("one", "2"), edited("two"), edited("three", "2"), edited("four")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["two"]);
    expect([...committing.get().arrived]).toEqual(["features/one.yml", "features/four.yml"]);
    committing.choose(["features/one.yml"], true);
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one", "two"]);

    // What is written from here is no news
    committing.expect(["features/one.yml", "features/five.yml"]);
    repository.files = [edited("one", "3"), edited("two"), edited("five")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one", "two", "five"]);
    expect(committing.get().arrived.size).toBe(0);

    // The next one begins with all there is again
    await committing.commit();
    repository.files = [edited("six")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["six"]);
  });

  test("keeps what a hook rewrote as it refused it, so that the next try takes it", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    committing.type({ subject: "One" });
    repository.refusal = { message: "Nothing was committed." };
    repository.rewrites = [edited("one", "formatted")];
    expect(await committing.commit()).toBe(false);
    expect(listChosen(committing)).toEqual(["one"]);
    repository.refusal = undefined;
    expect(await committing.commit()).toBe(true);
    expect(repository.asked[1].commit!.files[0].hash).toBe("formatted");
  });

  test("knows what was written from here, whatever was read before that", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    committing.type({ subject: "One" });
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const early = committing.refresh();
    repository.files = [edited("one", "2"), edited("two")];
    committing.expect(["features/one.yml", "features/two.yml"]);
    const late = committing.refresh();
    letGo();
    await Promise.all([early, late]);
    expect(listChosen(committing)).toEqual(["one", "two"]);

    // Also where it was found before the answer to writing it was here
    repository.files = [edited("one", "3"), edited("two")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["two"]);
    committing.expect(["features/one.yml"]);
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one", "two"]);
  });

  test("takes in again what is as it was seen, and starts anew once nothing is left", async () => {
    const { repository, committing } = createRepository(edited("one"), edited("two"));
    await committing.refresh();
    committing.begin();
    committing.choose(["features/two.yml"], false);
    repository.files = [edited("one", "2"), edited("two", "2")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual([]);
    repository.files = [edited("one"), edited("two")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["one"]);

    // Committed in a terminal, after which nobody has begun with anything
    repository.files = [];
    await committing.refresh();
    repository.files = [edited("three")];
    await committing.refresh();
    expect(listChosen(committing)).toEqual(["three"]);
  });

  test("looks again for what came while something was being done", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    let letGo = () => {};
    repository.held = new Promise((resolve) => (letGo = resolve));
    const pushing = committing.push();
    void committing.refresh();
    expect(repository.reads).toBe(1);
    letGo();
    await pushing;
    expect(repository.reads).toBe(2);
  });

  test("says that something else is checked out by now, and keeps what was typed", async () => {
    const { repository, committing } = createRepository(edited("one"));
    await committing.refresh();
    repository.branch = "other";
    await committing.refresh();
    expect(committing.get().error).toBeUndefined();
    committing.type({ subject: "One" });
    repository.branch = "third";
    await committing.refresh();
    expect(committing.get()).toMatchObject({
      subject: "One",
      error: { message: expect.stringMatching(/^third is checked out by now, and not other/) },
    });
    // Whoever switches here knows of it
    await committing.switchTo("main");
    expect(committing.get().error).toBeUndefined();
  });

  test("looks again where it was done and is not known how that left it", async () => {
    const files = [edited("one")];
    const answers: RepositoryResponse[] = [
      { repository: { branch: "main", files, others: [], stagedApart: [] } },
      { committed: "0123456789abcdef", undo: "it", note: "A hook changed one.yml on the way." },
      { error: { message: "Its configuration cannot be read" } },
    ];
    const said: Array<Notice | undefined> = [];
    const committing = createCommitting(
      async () => answers.shift()!,
      (notice) => said.push(notice),
    );
    await committing.refresh();
    expect(await committing.commit()).toBe(true);
    expect(said[0]?.text).toBe("Committed 1 file as 0123456. A hook changed one.yml on the way.");
    await Promise.resolve();
    expect(committing.get()).toMatchObject({ unread: "Its configuration cannot be read" });
  });

  test("tells a repository that cannot be read from none at all", async () => {
    const answers: RepositoryResponse[] = [
      { error: { message: "Unexpected end of input" } },
      { repository: { files: [], others: [], stagedApart: [] } },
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
