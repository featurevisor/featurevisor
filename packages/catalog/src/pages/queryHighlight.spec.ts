import { parseFql } from "../query/fql";

import { markErrors } from "../components/codeEditor";
import { highlight } from "./queryHighlight";

const project = {
  environments: ["staging", "production"],
  features: { checkout: [] },
  attributes: ["country"],
};

/** The marked text, with each error's text in brackets and an empty mark as `[]` */
function marked(source: string) {
  const { errors } = parseFql(source, project);
  return markErrors(highlight(source), errors)
    .map((segment) => (segment.error ? `[${segment.text}]` : segment.text))
    .join("")
    .replace(/\]\[/g, "");
}

describe("highlight", () => {
  it("keeps every character, inside WHERE too, so the editor lines up with its text", () => {
    const source = [
      "FROM features",
      "# rollouts",
      "WHERE share > 0 AND NOT deprecated",
      "  and (owner = 'growth' or team exists)",
      "SELECT rollout(feature(key)) AS share, owner AS team, tags AS 'Its tags'",
      "PIVOT BY ENVIRONMENT",
    ].join("\n");
    expect(
      highlight(source)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(source);
    // Double quotes are not FQL, but keep their characters too
    const quoted = 'FROM features\nWHERE "Its tags" exists\nSELECT tags AS "Its tags"';
    expect(
      highlight(quoted)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(quoted);
  });
});

describe("markErrors", () => {
  it("marks what each error is about, however the text is coloured", () => {
    expect(marked("FROM features\nWHERE owner == 'growth'")).toBe(
      "FROM features\nWHERE owner [==] 'growth'",
    );
    expect(marked("SELECT feature('checkoutt')")).toBe("SELECT feature(['checkoutt'])");
    expect(marked("FROM features\nVARY country\nSELECT feature(key)")).toBe(
      "FROM features\n[VARY country]\nSELECT feature(key)",
    );
  });

  it("leaves an empty mark where something is missing", () => {
    expect(marked("FOR EACH country")).toBe("FOR EACH country[]");
  });

  it("leaves the segments alone without errors", () => {
    const segments = highlight("FROM features");
    expect(markErrors(segments, [])).toBe(segments);
  });
});
