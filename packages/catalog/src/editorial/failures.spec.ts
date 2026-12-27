import { listIssues, tellFailure, toExpected, toTold } from "./failures";

const issue = (of: string, path: string, message = "variation expectation did not match") => ({
  code: "assertion_failed",
  message: `${of}: ${message}`,
  path,
  details: { case: of },
});

test("a case is told by its description, or by its number and who it is about", () => {
  const title = (of: string) => tellFailure(issue(of, "/assertions/0/expectedVariation")).title;
  expect(title("Assertion #2: Germany: ships free")).toBe("Germany: ships free");
  expect(title("Assertion #1: at 20%")).toBe("Assertion 1, at 20%");
  expect(title("Assertion #4: #4")).toBe("Assertion 4");
  expect(title("Assertion #3")).toBe("Assertion 3");
  expect(title("Case 1 of 4: a guest")).toBe("Case 1 of 4: a guest");
});

test("what failed has the name that the page of its test has for it", () => {
  const name = (path: string) => tellFailure(issue("Assertion #1", path)).name;
  expect(name("/assertions/0/expectedToBeEnabled")).toBe("enabled");
  expect(name("/assertions/0/expectedVariables/greeting")).toBe("greeting");
  expect(name("/assertions/0/expectedEvaluations/flag/reason")).toBe("evaluations › flag › reason");
  expect(name("/assertions/0/children/1/expectedVariation")).toBe("case 2 › variation");
  expect(name("/checks/0")).toBe("check 1");
  expect(tellFailure(issue("Assertion #1", "/assertions/0/checks/2")).message).toBe(
    "variation expectation did not match",
  );
});

test("what is expected instead says as much as it did before", () => {
  const found = [
    { path: ["tip"], code: "maximum", message: "At most 100", params: { maximum: 100 } },
    { path: ["gift", "wrap"], code: "required", message: "Needed", params: {} },
  ];
  const expected = [{ path: ["gift", "wrap"], code: "required", message: "Needed!" }];
  expect(toExpected("expectedIssues", expected, found)).toEqual([
    { path: ["tip"], code: "maximum" },
    { path: ["gift", "wrap"], code: "required", message: "Needed" },
  ]);
  expect(toTold("expectedIssues", found)).toEqual(["tip maximum", "gift.wrap required"]);
  expect(
    toExpected("expectedConstraints", [{ path: ["total"], min: 1 }], [{ min: 5, max: 9 }]),
  ).toEqual([{ path: ["total"], min: 5 }]);
  // A field that is not there has nothing that could be expected of it
  expect(toExpected("expectedConstraints", [{ path: ["none"], min: 1 }], [{}])).toBeUndefined();
  expect(toTold("expectedConstraints", [{ path: ["total"], min: 5 }])).toEqual({
    total: { min: 5 },
  });
  expect(toTold("expectedExcluded", [["gift", "wrap"]])).toEqual(["gift.wrap"]);
  expect(toExpected("expectedVariation", "bold", null)).toBeNull();
});

test("what is wrong with a value is told by its field", () => {
  const issues = [{ path: ["tip"], code: "maximum", message: "At most 100" }, { code: "enum" }];
  expect(listIssues({ code: "assertion_failed", message: "", details: { issues } })).toEqual([
    "tip: At most 100",
    "enum",
  ]);
});
