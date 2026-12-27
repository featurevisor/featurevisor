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
  };
  let before = files;
  const committing = createCommitting(
    async (request) => {
      const { held, refusal } = repository;
      repository.held = undefined;
      const seen = repository.files;
      await held;
      if (!request) return { repository: { branch: "main", files: seen, others: [] } };
      repository.asked.push(request);
      const { commit } = request;
      if (!refusal) {
        const names = commit?.files.map(({ file }) => file) ?? [];
        [repository.files, before] = commit
          ? [repository.files.filter(({ file }) => !names.includes(file)), repository.files]
          : [before, repository.files];
      }
      return {
        ...(refusal ? { error: refusal } : commit && { committed: "0123456789abcdef" }),
        repository: { branch: "main", files: repository.files, others: [] },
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
    repository.refusal = undefined;
    expect(await committing.commit()).toBe(true);
    expect(committing.get().error).toBeUndefined();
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
});
