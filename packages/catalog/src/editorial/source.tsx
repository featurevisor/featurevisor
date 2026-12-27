import * as React from "react";

import { CodeEditor, type CodeSegment } from "../components/codeEditor";
import { TOKEN_CLASSES } from "../components/trees";
import { Problems } from "./parts";
import { drafts, useCurrentFile } from "./state";
import { highlightJson } from "./valueInputs";

const SCALAR = /^(true|false|null|~|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/i;
const YAML_LINE =
  /^(\s*(?:- +)*)(?:((?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{}][^#]*?))(:)(?=\s|$))?(.*)$/;

function splitComment(text: string): [string, string] {
  // A hash starts a comment only after a space, and never inside quotes
  let quote = "";
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quote) {
      if (character === quote) quote = "";
    } else if (/["']/.test(character) && /^$|[\s[{,:]/.test(text[index - 1] ?? "")) {
      // Within a word it is an apostrophe
      quote = character;
    } else if (character === "#" && (index === 0 || /\s/.test(text[index - 1]))) {
      return [text.slice(0, index), text.slice(index)];
    }
  }
  return [text, ""];
}

/** Keys, values and comments apart, line by line, which is all that reading a file takes */
export function highlightYaml(source: string): CodeSegment[] {
  return source.split("\n").flatMap((line, index) => {
    const start: CodeSegment[] = index > 0 ? [{ text: "\n" }] : [];
    const [code, comment] = splitComment(line);
    const [, lead = "", key = "", colon = "", rest = ""] = YAML_LINE.exec(code) || [];
    const value = rest.trim();
    return [
      ...start,
      { text: lead, className: "text-faint" },
      { text: key, className: TOKEN_CLASSES.name },
      { text: colon, className: "text-faint" },
      {
        text: rest,
        className: SCALAR.test(value) ? TOKEN_CLASSES.constant : TOKEN_CLASSES.string,
      },
      { text: comment, className: "text-faint" },
    ].filter(({ text }) => text !== "");
  });
}

/** Where a line of the text starts and ends, as problems of files that cannot be read name one */
function getRange(source: string, line: number) {
  const lines = source.split("\n");
  const at = Math.min(Math.max(line, 1), lines.length) - 1;
  const start = lines.slice(0, at).reduce((sum, each) => sum + each.length + 1, 0);
  const indent = /^\s*/.exec(lines[at])![0].length;
  return { start: start + indent, end: start + lines[at].length };
}

/** A new line starts where the last one did, and Tab goes further in, until Escape gives it back */
function indent(event: React.KeyboardEvent) {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement) || event.nativeEvent.isComposing) return;
  if (event.key === "Escape") return field.blur();
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const before = field.value.slice(0, field.selectionStart);
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const text =
    event.key === "Tab"
      ? "  "
      : event.key === "Enter"
        ? `\n${/^\s*/.exec(line)![0]}${/:\s*$/.test(line) ? "  " : ""}`
        : undefined;
  if (text === undefined) return;
  event.preventDefault();
  // The one way to type for someone that their browser can still take back
  document.execCommand("insertText", false, text);
}

/**
 * The file itself, with what is unsaved in it. Whatever is changed elsewhere on the page shows
 * here as it will be written, and whatever is typed here shows there once it can be read.
 */
export function SourceControl() {
  const { definition, entry } = useCurrentFile();
  const { file, draft, lastCheck } = entry || {};
  if (!file) return null;

  const source = draft?.text?.source ?? (draft ? (lastCheck?.source ?? file.source) : file.source);
  const problems = draft ? lastCheck?.problems || [] : [];
  const errors = problems.flatMap(({ line }) => (line ? [getRange(source, line)] : []));

  return (
    <div className="max-w-4xl" onKeyDown={indent}>
      <p className="mb-2 font-mono text-xs text-muted">{file.path}</p>
      <CodeEditor
        label={`Source of ${definition.key}`}
        value={source}
        highlight={file.path?.endsWith(".json") ? highlightJson : highlightYaml}
        errors={errors}
        className="card transition-shadow focus-within:ring-1 focus-within:ring-accent"
        textClassName="px-5 py-4 text-xs leading-6"
        onChange={(text) => drafts.type(definition, text)}
      />
      <Problems field={{ problems }} />
    </div>
  );
}
