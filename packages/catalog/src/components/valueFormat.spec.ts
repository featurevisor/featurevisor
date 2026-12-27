import { formatFieldPath, readFieldPath } from "./valueFormat";

describe("a path in one piece", () => {
  test.each([
    [["address", "city"]],
    [["guests", 0, "name"]],
    [["labels", "a.b", "7"]],
    [['say "hi"', "x[0]"]],
    [[]],
  ])("reads back as the path %j", (path) => {
    expect(readFieldPath(formatFieldPath(path))).toEqual(path);
  });

  test("is read as it is typed", () => {
    expect(readFieldPath("guests.0.name")).toEqual(["guests", 0, "name"]);
    expect(readFieldPath("guests[0].")).toEqual(["guests", 0]);
  });
});
