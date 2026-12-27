import { unifiedDiff } from "./diff";

describe("unifiedDiff", () => {
  it("prints changed lines with context", () => {
    expect(unifiedDiff("a.yml", "a.yml", "a: 1\nb: 2\n", "a: 1\n\nb: 2\n")).toBe(
      "--- a.yml\n+++ a.yml\n@@ -1,2 +1,3 @@\n a: 1\n+\n b: 2\n",
    );
  });

  it("marks a last line without a newline, and one that gains it", () => {
    const mark = "\\ No newline at end of file\n";
    expect(unifiedDiff("f", "f", "a\nb", "c\nb")).toBe(
      `--- f\n+++ f\n@@ -1,2 +1,2 @@\n-a\n+c\n b\n${mark}`,
    );
    expect(unifiedDiff("f", "f", "a", "a\n")).toBe(
      `--- f\n+++ f\n@@ -1,1 +1,1 @@\n-a\n${mark}+a\n`,
    );
  });

  it("splits changes far apart into separate hunks", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
    const after = before.replace("line 1\n", "line one\n").replace("line 18\n", "line eighteen\n");
    const diff = unifiedDiff("f", "f", before, after);

    expect(diff.match(/^@@/gm)).toHaveLength(2);
    expect(diff).toContain("-line 1\n+line one\n");
    expect(diff).toContain("-line 18\n+line eighteen\n");
  });
});
