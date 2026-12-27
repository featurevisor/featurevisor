import { readDiff } from "./diff";

test("a diff is read without the header that names its files", () => {
  const diff =
    "--- a/x.yml\n+++ b/x.yml\n@@ -1,2 +1,2 @@ /rules/production/@everyone\n a\n-b\n+c\n@@ -9 +9 @@\n--- d\n\\ No newline\n";
  expect(readDiff(diff)).toEqual([
    { place: "/rules/production/@everyone", lines: [" a", "-b", "+c"] },
    { place: "", lines: ["--- d"] },
  ]);
  expect(readDiff("")).toEqual([]);
});

test("what an empty line sets apart from a change is left out", () => {
  const diff = "@@ -1,7 +1,7 @@\n by: x\n \n one: 1\n-two: 2\n \n+two: 3\n three: 3\n \n four: 4\n";
  expect(readDiff(diff)[0].lines).toEqual([" one: 1", "-two: 2", " ", "+two: 3", " three: 3"]);
});
