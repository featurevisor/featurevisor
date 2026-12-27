import type * as React from "react";

/** The text that was pressed, and how far into it */
export function getPressed({ clientX, clientY }: React.MouseEvent) {
  const caret = document.caretPositionFromPoint?.(clientX, clientY);
  const range = caret ? undefined : document.caretRangeFromPoint?.(clientX, clientY);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE) return undefined;
  return { node, text: node.textContent ?? "", offset: caret?.offset ?? range?.startOffset ?? 0 };
}

/** How far into all the text of an element something pressed is, which may be in several parts */
export function measureUpTo(element: Element, { node, offset }: { node: Node; offset: number }) {
  const before = document.createRange();
  before.setStart(element, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}
