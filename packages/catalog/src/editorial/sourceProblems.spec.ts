import type { InstructionIssue } from "@featurevisor/types";

import { readOutline } from "./outline";
import { findProblems } from "./sourceProblems";

const source = `bucketBuy: userId
tags:
  - wub
rules:
  production:
    - key: everyone
      conditions: contry == 'nl'
      percentage: 250
`;
const find = (...problems: Array<Partial<InstructionIssue>>) => {
  const { placed, others } = findProblems(
    source,
    readOutline(source, "yml"),
    problems as InstructionIssue[],
  );
  return {
    placed: placed.map(({ start, end, line, fix }) => [line, source.slice(start, end), fix]),
    others: others.map(({ message }) => message),
  };
};

describe("where a problem is in a file", () => {
  it("goes by the names of items, and by lines where it has them", () => {
    expect(
      find(
        { path: "/rules/production/@everyone/percentage", message: "At most 100." },
        { path: "/tags/@wub", message: 'Unknown tag "wub". Did you mean "web"?' },
        {
          path: "/rules/production/0/conditions",
          line: 7,
          column: 19,
          message: 'Unknown attribute "contry". Did you mean "country"?',
        },
      ).placed,
    ).toEqual([
      [3, "wub", "web"],
      [7, "contry", "country"],
      [8, "250", undefined],
    ]);
  });

  it("finds a key that nobody knows, with what is likely meant", () => {
    const message = 'Unknown key "bucketBuy". Did you mean "bucketBy"?';
    expect(find({ message }).placed).toEqual([[1, "bucketBuy", "bucketBy"]]);
  });

  it("tells what is missing at what misses it, or by itself", () => {
    expect(
      find(
        { path: "/rules/production/@everyone/key/x", message: "Missing." },
        { path: "/description", message: "Missing required `description`." },
      ),
    ).toEqual({
      placed: [[6, "key", undefined]],
      others: ["Missing required `description`."],
    });
  });

  it("says the same thing once", () => {
    const problem = { path: "/tags/@wub", message: "Unknown tag." };
    expect(find(problem, problem).placed).toHaveLength(1);
  });
});
