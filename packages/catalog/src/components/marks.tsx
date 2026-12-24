import * as React from "react";
import { createPortal } from "react-dom";

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Many small marks read as one picture, each saying what it is on hover and on focus. A mark is
 * a link with `data-mark` and its words in `data-tip`. One tooltip serves them all, and Tab stops
 * at one of them, from which the arrow keys reach the nearest in their direction.
 */
export function MarkField(props: {
  label: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = React.useState<{ text: string; left: number; top: number } | null>(null);

  // Marks are drawn without a tab stop, and the first gets one, until another takes it
  React.useEffect(() => {
    const marks = ref.current?.querySelectorAll<HTMLElement>("[data-mark]");
    if (!marks?.length || ref.current?.querySelector('[data-mark][tabindex="0"]')) return;
    marks[0].tabIndex = 0;
  });

  // The page scrolls beneath a tooltip that is fixed in place
  React.useEffect(() => {
    if (!tip) return;
    const hide = () => setTip(null);
    window.addEventListener("scroll", hide, { passive: true, capture: true });
    return () => window.removeEventListener("scroll", hide, { capture: true });
  }, [tip]);

  function show(event: React.SyntheticEvent) {
    const mark = (event.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (!mark) {
      setTip(null);
      return;
    }
    const rect = mark.getBoundingClientRect();
    setTip({ text: mark.dataset.tip!, left: rect.left + rect.width / 2, top: rect.top - 8 });
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const direction = ARROWS[event.key];
    const current = document.activeElement as HTMLElement | null;
    if (!direction || !current?.hasAttribute("data-mark")) return;
    event.preventDefault();
    const [x, y] = direction;
    const from = current.getBoundingClientRect();
    let nearest: HTMLElement | undefined;
    let shortest = Infinity;
    for (const mark of ref.current!.querySelectorAll<HTMLElement>("[data-mark]")) {
      const rect = mark.getBoundingClientRect();
      const dx = rect.left - from.left;
      const dy = rect.top - from.top;
      const ahead = dx * x + dy * y;
      if (ahead < 2) continue;
      // Straying from the line costs more than going further along it
      const distance = ahead + Math.abs(dx * y + dy * x) * 4;
      if (distance < shortest) {
        shortest = distance;
        nearest = mark;
      }
    }
    if (!nearest) return;
    current.tabIndex = -1;
    nearest.tabIndex = 0;
    nearest.focus();
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={props.label}
      className={props.className}
      style={props.style}
      onMouseOver={show}
      onMouseLeave={() => setTip(null)}
      onFocus={show}
      onBlur={() => setTip(null)}
      onKeyDown={onKeyDown}
    >
      {props.children}
      {tip &&
        createPortal(
          <span
            role="presentation"
            className="pointer-events-none fixed z-50 max-w-[90vw] -translate-x-1/2 -translate-y-full truncate rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-pop dark:bg-slate-200"
            style={{
              left: Math.min(Math.max(tip.left, 120), window.innerWidth - 120),
              top: tip.top,
            }}
          >
            {tip.text}
          </span>,
          document.body,
        )}
    </div>
  );
}

/** What every mark shares: a tab stop only through its field, and a ring that sits outside it */
export const MARK_CLASS =
  "relative block outline-none transition-shadow hover:shadow-[0_0_0_2px_var(--mv-color-surface),0_0_0_3px_var(--mv-color-text)] focus-visible:shadow-[0_0_0_2px_var(--mv-color-surface),0_0_0_4px_var(--mv-color-accent)] hover:z-10 focus-visible:z-10";
