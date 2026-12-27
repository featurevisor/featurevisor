import { nameSubject, toName } from "./names";

describe("a name that is typed", () => {
  it("is one word, but for what tells an item in a path", () => {
    expect(toName("hero title")).toBe("hero-title");
    expect(toName("sections[title=For you].limit")).toBe("sections[title=For you].limit");
    expect(toName("sections[title=For you].the limit")).toBe("sections[title=For you].the-limit");
  });
});

it.each([
  ["*", "everyone"],
  ["segment:markets.benelux", "benelux"],
  ["attribute:customer.plan", "plan"],
  ["country == 'fr'", "fr"],
  ['customer.plan == "pro"', "pro"],
  ["country == 'fr' and platform == 'ios'", "country"],
  ["not loggedIn", "loggedIn"],
  ["cartTotal > 100", "cartTotal"],
])("calls a rule for %s %s", (subject, name) => {
  expect(nameSubject(subject)).toBe(name);
});
