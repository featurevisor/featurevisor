import { readDiff } from "./diff";

test("a diff is read without the header that names its files", () => {
  const diff =
    "--- a/x.yml\n+++ b/x.yml\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n--- d\n\\ No newline\n";
  expect(readDiff(diff)).toEqual([[" a", "-b", "+c"], ["--- d"]]);
  expect(readDiff("")).toEqual([]);
});
