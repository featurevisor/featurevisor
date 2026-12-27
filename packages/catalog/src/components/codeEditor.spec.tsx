import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CodeEditor, type CodeSegment } from "./codeEditor";

const render = (value: string, highlight: (value: string) => CodeSegment[], props = {}) =>
  renderToStaticMarkup(
    <CodeEditor
      label="Source"
      value={value}
      highlight={highlight}
      onChange={() => {}}
      {...props}
    />,
  );
const numbersIn = (html: string) =>
  [...html.matchAll(/data-line="(\d+)" class="([^"]*)"/g)].map(([, line, className]) =>
    className.includes("text-danger") ? `${line}!` : line,
  );
/** What the copy below the text area says, without the markup and the line break at its end */
const textIn = (html: string) => /<pre[^>]*>(.*?)<\/pre>/s.exec(html)![1].replace(/<[^>]+>/g, "");

describe("the numbers of lines", () => {
  const value = "a:\n\n  - b\n";

  it("has one for every line, however the text is cut into colours", () => {
    const whole = render(value, (text) => [{ text, className: "text-text" }], { numbered: true });
    const apart = render(value, (text) => [...text].map((each) => ({ text: each })), {
      numbered: true,
    });
    for (const html of [whole, apart]) {
      expect(numbersIn(html)).toEqual(["1", "2", "3", "4"]);
      expect(textIn(html)).toBe(value + "\n");
    }
  });

  it("tells the line that something is wrong in", () => {
    const html = render(value, (text) => [{ text }], {
      numbered: true,
      errors: [{ start: 6, end: 9 }],
    });
    expect(numbersIn(html)).toEqual(["1", "2", "3!", "4"]);
  });

  it("has none unless they are asked for", () => {
    expect(numbersIn(render(value, (text) => [{ text }]))).toEqual([]);
  });
});
