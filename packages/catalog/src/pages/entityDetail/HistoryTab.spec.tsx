import { hasSeveralAuthors } from "./HistoryTab";
import type { CatalogIndex } from "../../types";

jest.mock("react-markdown", () => () => null);

const by = (key: string, author?: string) => ({
  key,
  ...(author ? { lastModified: { commit: "a", author, timestamp: "2026-12-16T09:32:00Z" } } : {}),
});

describe("hasSeveralAuthors", () => {
  it.each([
    [
      "one person's project",
      [by("a", "Alex Kim"), by("b", "Alex Kim")],
      [by("c", "Alex Kim")],
      false,
    ],
    ["a team, by one definition of any type", [by("a", "Alex Kim")], [by("c", "Sam Rivera")], true],
    ["definitions without a commit yet", [by("a"), by("b", "Alex Kim")], [by("c")], false],
    ["a project outside Git", [by("a")], [by("c")], false],
  ])("reads %s", (_name, feature, segment, several) => {
    expect(hasSeveralAuthors({ entities: { feature, segment } } as unknown as CatalogIndex)).toBe(
      several,
    );
  });

  it("waits for the index", () => {
    expect(hasSeveralAuthors(null)).toBe(false);
  });
});
