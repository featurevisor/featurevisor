import * as React from "react";
import { createPortal } from "react-dom";

import { getLastKey } from "../platform";
import { Key } from "./ui";

/** How long a pointer rests before the first tooltip, so that crossing a page opens none */
const FIRST_DELAY = 450;

/** Once one was open, its neighbours open at once, for as long as the reader keeps reading them */
const NEIGHBOUR_WINDOW = 300;

/** Wider than this, a tooltip belongs where the pointer is rather than in the middle */
const WIDE_ANCHOR = 200;

const GAP = 6;
const MARGIN = 8;

interface Shown {
  anchor: HTMLElement;
  text: string;
  keys: string[];
  /** Where the pointer was, when it was a pointer that asked */
  x?: number;
  instant: boolean;
}

/** Text that ends in an ellipsis, here or in the part of it that is cut */
function isCut(anchor: HTMLElement) {
  return [anchor, ...anchor.querySelectorAll<HTMLElement>(".truncate")].some(
    (element) =>
      element.scrollWidth > element.clientWidth ||
      // Where it may take a few lines, it is cut at the last of them
      (element.className.includes("line-clamp") && element.scrollHeight > element.clientHeight),
  );
}

/** Text that wraps leaves its box as wide as it may be, so the box is made as wide as its lines */
function fitToLines(tooltip: HTMLElement, text: HTMLElement) {
  const lines = document.createRange();
  lines.selectNodeContents(text);
  // Measured on screen, where it may be growing, and set in the page's own pixels
  const scale = tooltip.getBoundingClientRect().width / tooltip.offsetWidth || 1;
  const width = Math.ceil(lines.getBoundingClientRect().width / scale);
  if (width < text.offsetWidth) text.style.width = `${width}px`;
}

/** Where the tooltip goes, always whole and inside the window */
export function placeTooltip(
  anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">,
  size: { width: number; height: number },
  /** What it stays inside, which starts at `left` when the sidebar takes the rest */
  view: { left?: number; width: number; height: number },
  options: { side?: string; align?: string; x?: number } = {},
) {
  const clamp = (value: number, length: number, limit: number, start = 0) =>
    Math.max(start + MARGIN, Math.min(value, limit - length - MARGIN));

  if (options.side === "right") {
    return {
      left: anchor.right + GAP,
      top: clamp(anchor.top + (anchor.height - size.height) / 2, size.height, view.height),
      origin: "left",
    };
  }

  const above = anchor.top - GAP - size.height;
  const below = anchor.bottom + GAP;
  const fitsAbove = above >= MARGIN;
  const fitsBelow = below + size.height <= view.height - MARGIN;
  const isBelow = options.side === "bottom" ? fitsBelow || !fitsAbove : !fitsAbove && fitsBelow;
  const middle =
    anchor.width > WIDE_ANCHOR && options.x !== undefined
      ? options.x
      : anchor.left + anchor.width / 2;
  return {
    left: clamp(
      options.align === "start" ? anchor.left - MARGIN : middle - size.width / 2,
      size.width,
      view.width,
      view.left,
    ),
    top: isBelow ? below : above,
    origin: isBelow ? "top" : "bottom",
  };
}

/**
 * The one tooltip of the Catalog, for whatever carries `data-tip`:
 *
 *   data-tip         what it says
 *   data-tip-keys    a shortcut that does the same, its keys apart by spaces
 *   data-tip-side    "bottom" in the top bar, "right" beside the sidebar, above otherwise
 *   data-tip-align   "start" for a small mark whose words read on along its row
 *   data-tip-cut     only while the text it names is cut short, since it says nothing new before
 *
 * One listener serves a list of thousands. The first tooltip waits and grows from what it is
 * about, and the next ones are there at once. A `data-mark`, which shows nothing but its shape,
 * never waits. Keyboard focus opens it as well, and then describes the element with it.
 */
export function TooltipLayer() {
  const [shown, setShown] = React.useState<Shown | null>(null);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const textRef = React.useRef<HTMLSpanElement | null>(null);
  const id = React.useId();

  React.useEffect(() => {
    let anchor: HTMLElement | null = null;
    let timer = 0;
    let visible = false;
    let closedAt = -NEIGHBOUR_WINDOW;
    let pointerX: number | undefined;
    // What it is about may go without a word, such as once it was deleted
    const observer = new MutationObserver(() => anchor?.isConnected || hide());

    function show(next: HTMLElement, instant: boolean, x?: number) {
      const text = next.dataset.tip;
      // What it opens is open, or being dragged, so what it does or is in full is on screen
      const isUsed = next.closest('[aria-haspopup][aria-expanded="true"], [data-sorting]');
      if (!text || !next.isConnected || isUsed) return;
      if (next.hasAttribute("data-tip-cut") && !isCut(next)) return;
      visible = true;
      observer.observe(document.body, { childList: true, subtree: true });
      setShown({ anchor: next, text, keys: next.dataset.tipKeys?.split(" ") || [], x, instant });
    }

    function hide() {
      window.clearTimeout(timer);
      if (!visible) return;
      visible = false;
      observer.disconnect();
      closedAt = performance.now();
      setShown(null);
    }

    function enter(next: HTMLElement | null) {
      if (next === anchor) return;
      hide();
      anchor = next;
      if (!next) return;
      if (next.hasAttribute("data-mark") || performance.now() - closedAt < NEIGHBOUR_WINDOW) {
        show(next, true, pointerX);
      } else {
        timer = window.setTimeout(() => show(next, false, pointerX), FIRST_DELAY);
      }
    }

    const findAnchor = (event: Event) =>
      (event.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;

    function onPointerOver(event: PointerEvent) {
      // A tap acts, and what it opens says the rest
      if (event.pointerType === "touch") return;
      pointerX = event.clientX;
      enter(findAnchor(event));
    }

    function onPointerMove(event: PointerEvent) {
      pointerX = event.clientX;
    }

    function onPointerLeave() {
      enter(null);
    }

    // Pressed, it has been understood, so it stays away until the pointer has left and come back
    function onPointerDown() {
      hide();
      closedAt = -NEIGHBOUR_WINDOW;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) hide();
    }

    function onFocusIn(event: FocusEvent) {
      const key = getLastKey();
      // Moved to with the keyboard, rather than handed back by a menu or a dialog that closed
      if (key !== "Tab" && !key?.startsWith("Arrow")) return;
      hide();
      anchor = findAnchor(event);
      if (anchor) show(anchor, true);
    }

    function onFocusOut() {
      if (getLastKey()) enter(null);
    }

    const passive = { passive: true, capture: true };
    document.addEventListener("pointerover", onPointerOver, passive);
    document.addEventListener("pointermove", onPointerMove, passive);
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("pointerdown", onPointerDown, passive);
    document.addEventListener("keydown", onKeyDown, passive);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    // It is fixed in place, while what it is about moves on
    document.addEventListener("scroll", hide, passive);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("pointerover", onPointerOver, passive);
      document.removeEventListener("pointermove", onPointerMove, passive);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("pointerdown", onPointerDown, passive);
      document.removeEventListener("keydown", onKeyDown, passive);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("scroll", hide, passive);
      window.removeEventListener("blur", hide);
    };
  }, []);

  React.useLayoutEffect(() => {
    const tooltip = ref.current;
    if (!shown || !tooltip) return;
    if (textRef.current) fitToLines(tooltip, textRef.current);
    const { anchor } = shown;
    const root = document.documentElement;
    const place = placeTooltip(
      anchor.getBoundingClientRect(),
      { width: tooltip.offsetWidth, height: tooltip.offsetHeight },
      {
        left: anchor.closest("main")?.getBoundingClientRect().left,
        width: root.clientWidth,
        height: root.clientHeight,
      },
      { side: anchor.dataset.tipSide, align: anchor.dataset.tipAlign, x: shown.x },
    );
    tooltip.style.left = `${Math.round(place.left)}px`;
    tooltip.style.top = `${Math.round(place.top)}px`;
    tooltip.style.transformOrigin = place.origin;

    // Said once: what is already its name needs no description
    if (anchor.getAttribute("aria-label") === shown.text || anchor.hasAttribute("aria-describedby"))
      return;
    anchor.setAttribute("aria-describedby", id);
    return () => anchor.removeAttribute("aria-describedby");
  }, [shown, id]);

  if (!shown) return null;

  return createPortal(
    <div
      ref={ref}
      // Another one for each, so that the animation belongs to the first alone
      key={`${shown.text}:${shown.instant}`}
      id={id}
      role="tooltip"
      className={`pointer-events-none fixed left-0 top-0 z-[70] flex w-max max-w-[min(22rem,calc(100vw-1rem))] items-center gap-2 rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-tip dark:bg-slate-200 ${shown.instant ? "" : "pop-in"}`}
    >
      <span
        ref={textRef}
        className="min-w-0 whitespace-pre-line text-pretty [overflow-wrap:anywhere]"
      >
        {shown.text}
      </span>
      {shown.keys.length > 0 && (
        <span className="-mr-0.5 flex shrink-0 gap-0.5">
          {shown.keys.map((key) => (
            <Key key={key} onDark>
              {key}
            </Key>
          ))}
        </span>
      )}
    </div>,
    document.body,
  );
}
