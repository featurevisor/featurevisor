import { toName } from "./names";

describe("a name that is typed", () => {
  it("is one word, but for what tells an item in a path", () => {
    expect(toName("hero title")).toBe("hero-title");
    expect(toName("sections[title=For you].limit")).toBe("sections[title=For you].limit");
    expect(toName("sections[title=For you].the limit")).toBe("sections[title=For you].the-limit");
  });
});
