import { getPlace } from "./keptPlace";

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
