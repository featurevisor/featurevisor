import * as React from "react";

// A key with its colon, a string, or a run of structure. Everything else is a plain value.
const TOKENS = /("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\],\s]+/g;

/** Longer JSON stays plain, as colouring it would cost more than it says */
const COLOURED_LENGTH = 20_000;

/**
 * JSON in shades of the text rather than colours: values stand out, keys recede and the
 * structure recedes further, so a reader finds what it holds before how it is written.
 */
export function JsonText(props: { value: unknown }) {
  const text = JSON.stringify(props.value, null, 2) ?? "";
  if (text.length > COLOURED_LENGTH) return <>{text}</>;

  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(TOKENS)) {
    if (match.index > end) parts.push(text.slice(end, match.index));
    const [token, string, colon] = match;
    end = match.index + token.length;
    if (string && !colon) {
      parts.push(string);
      continue;
    }
    if (string) {
      parts.push(
        <span key={parts.length} className="text-muted">
          {string}
        </span>,
      );
    }
    parts.push(
      <span key={parts.length} className="text-faint">
        {string ? colon : token}
      </span>,
    );
  }
  if (end < text.length) parts.push(text.slice(end));
  return <>{parts}</>;
}
