import { getNext, getPlace } from "./keptPlace";

describe("getPlace", () => {
  it("is the button that a field closed into", () => {
    expect(getPlace(["key", "field", "type"], "field", ["key", "Rename", "type"])).toBe("Rename");
  });

  it("is what follows where nothing took its place, such as the next row", () => {
    expect(getPlace(["a", "remove a", "b", "remove b"], "remove a", ["b", "remove b"])).toBe("b");
  });

  it("is what comes before it at the end", () => {
    expect(getPlace(["a", "remove a", "b", "remove b"], "remove b", ["a", "remove a"])).toBe(
      "remove a",
    );
  });

  it("goes by what is still there where all around it is another", () => {
    expect(getPlace(["tab", "one", "two", "end"], "two", ["tab", "edit", "end"])).toBe("edit");
    expect(getPlace(["one", "two"], "two", ["edit"])).toBe("edit");
  });

  it("is nothing on a page without any", () => {
    expect(getPlace(["one"], "one", [])).toBeUndefined();
  });
});

describe("getNext", () => {
  const before = ["menu of all", "find", "a", "menu a", "b", "menu b", "c", "menu c", "add"];
  const without = (...gone: string[]) => before.filter((item) => !gone.includes(item));

  it("goes on to the same of the next, not to the first of what that has", () => {
    const now = without("a", "menu a");
    expect(getNext(before, "menu a", now, ["menu b", "menu c"])).toBe("menu b");
  });

  it("goes back to the same of the one before it at the end", () => {
    const now = without("c", "menu c");
    expect(getNext(before, "menu c", now, ["menu a", "menu b"])).toBe("menu b");
  });

  it("is none where only something else is left that is called alike", () => {
    const now = ["menu of all", "find", "add"];
    expect(getNext(["menu of all", "find", "a", "menu a", "add"], "menu a", now, [now[0]])).toBe(
      undefined,
    );
    expect(getNext(before, "menu a", now, [])).toBeUndefined();
  });
});
