/** What Tab stops at */
export const TAB_STOPS =
  ":is(a[href], button, input, textarea, select, [tabindex]):not([tabindex='-1'], :disabled)";

const listTabStops = (part: HTMLElement) =>
  [...part.querySelectorAll<HTMLElement>(TAB_STOPS)].filter((control) => control.checkVisibility());

type Press = Pick<KeyboardEvent, "key" | "shiftKey" | "defaultPrevented" | "preventDefault">;

/** Whether a press of Tab would leave a part of the page, which may have the focus itself */
export function isLeaving(event: Press, part: HTMLElement | null): part is HTMLElement {
  if (event.key !== "Tab" || event.defaultPrevented || !part) return false;
  const stops = listTabStops(part);
  const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
  const from = document.activeElement;
  return from === edge || (from === part && (event.shiftKey || !edge));
}

/** Tab goes around within what covers the rest of the page */
export function keepTabWithin(event: Press, part: HTMLElement | null) {
  if (!isLeaving(event, part)) return;
  event.preventDefault();
  const stops = listTabStops(part);
  (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
}
