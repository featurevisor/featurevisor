import * as React from "react";

import { formatPercentage, Ticks, TICKS } from "../components/rollout";
import { useOptionalCatalog } from "../context/CatalogContext";
import { useShownSummary } from "../pages/entityDetail/summary";
import { ChangeMark } from "./marks";
import { NumberText, Problems, type Action } from "./parts";
import { getSwitchAction } from "./settings";
import { useChange, useField, useReached, useRead, useShown } from "./state";
import type { Path } from "./values";

/** A tick stands for this many percent, which is what dragging goes by */
const STEP = 100 / TICKS;
/** What a percentage is written with at most, as users are placed in one of 100,000 buckets */
const DECIMALS = 3;

/** A percentage as typed, or undefined when it is none */
export function parsePercentage(typed: string): number | undefined {
  const text = typed.trim().replace(/%$/, "").replace(",", ".");
  if (!/^\d*\.?\d+$|^\d+\.$/.test(text)) return undefined;
  const number = Number(text);
  return number <= 100 ? Number(number.toFixed(DECIMALS)) : undefined;
}

/** A number of percent that can be typed over */
export function PercentageInput(props: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  return (
    <NumberText
      {...props}
      parse={parsePercentage}
      takes="From 0 to 100"
      onStep={(value, step) => clamp(value + step)}
      suffix="%"
    />
  );
}

const clamp = (value: number) => Math.max(0, Math.min(100, value));

/**
 * The value a drag comes to: whole ticks, or whole percents while Alt is held. What it was before
 * is one to stop at too, wherever between them it is.
 */
export function snap(share: number, exact: boolean, was?: number) {
  const step = exact ? 1 : STEP;
  const value = share * 100;
  const nearest = clamp(Math.round(value / step) * step);
  return was !== undefined && Math.abs(value - was) <= Math.abs(value - nearest) ? was : nearest;
}

/** Ticks that can be dragged, or moved with the arrow keys. A digit goes to the number beside them. */
function TickSlider(props: {
  label: string;
  value: number;
  /** What the file has, once that is something else */
  was?: number;
  size: "sm" | "md";
  onChange: (value: number) => void;
}) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const { value, was, onChange } = props;

  function onDrag(event: React.PointerEvent) {
    const box = ref.current!.getBoundingClientRect();
    onChange(snap((event.clientX - box.left) / box.width, event.altKey, was));
  }

  return (
    <span
      role="slider"
      tabIndex={0}
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={formatPercentage(value)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        // A finger may only be here to scroll the page, which shows once it moves or is lifted
        if (event.pointerType !== "touch") onDrag(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onDrag(event);
      }}
      onPointerUp={(event) => {
        if (event.pointerType === "touch") onDrag(event);
      }}
      onKeyDown={(event) => {
        if (/^\d$/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
          // Focused before the key is typed, the number takes it, all of it being selected
          event.currentTarget.parentElement?.querySelector("textarea")?.focus();
          return;
        }
        const size = event.shiftKey ? 10 : 1;
        const next = {
          ArrowRight: value + size,
          ArrowUp: value + size,
          ArrowLeft: value - size,
          ArrowDown: value - size,
          PageUp: value + 10,
          PageDown: value - 10,
          Home: 0,
          End: 100,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onChange(clamp(next));
      }}
      className="group/slider relative -mx-1.5 flex h-6 shrink-0 cursor-ew-resize touch-pan-y items-center rounded px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <span ref={ref} className="relative">
        <Ticks everyone={value} size={props.size} />
        {was !== undefined && (
          <span
            aria-hidden="true"
            style={{ left: `${was}%` }}
            className="absolute -inset-y-0.5 -ml-px w-0.5 rounded-full bg-muted"
          />
        )}
        <span
          aria-hidden="true"
          style={{ left: `${value}%` }}
          className="absolute -inset-y-1 -ml-[1.5px] w-[3px] rounded-full bg-text opacity-0 shadow-soft transition-opacity group-hover/slider:opacity-100 group-focus-visible/slider:opacity-100 group-active/slider:opacity-100 pointer-coarse:opacity-100"
        />
      </span>
    </span>
  );
}

/** What switches the feature on the page off, or back on, in an environment or as a whole */
export function useSwitch() {
  const { detail, setKey } = useShown();
  const { environments = [], inheritEnvironments: inherit = {} } =
    useOptionalCatalog()?.manifest.projectConfig || {};
  const rollouts = useShownSummary(detail, setKey)?.rollouts;
  const read = useRead();
  const change = useChange();
  const { force } = detail.entity as { force?: object };

  return (environment?: string): Action | undefined => {
    if (detail.type !== "feature") return undefined;
    const at = environment ? ["force", environment] : ["force"];
    const [, highest = 0] = rollouts?.[environment ? environments.indexOf(environment) : 0] || [];
    return getSwitchAction(read(at), {
      isOn: highest > 0,
      where: environment,
      along: environments.filter(
        (each) => environment && inherit[each]?.from === environment && !(each in (force || {})),
      ),
      inherits: Boolean(environment && inherit[environment]),
      write: (next) => change(at, next),
    });
  };
}

/** A rule's share of the users it matches */
export function PercentageControl(props: { at: Path; size?: "sm" | "md"; name?: string }) {
  const { size = "md" } = props;
  const field = useField<number>(props.at);
  const value = field.value ?? 0;
  const label = props.name ? `Rollout of ${props.name}` : "Rollout";
  const change = (next: number) => field.set(next, "rollout");
  // By finger the ticks have it, as typing takes half of the screen
  const ref = useReached<HTMLDivElement>(props.at, () =>
    window.matchMedia("(pointer: coarse)").matches ? "[role=slider]" : "textarea",
  );

  return (
    <div ref={ref} className="relative">
      <ChangeMark
        field={field}
        was={field.original === undefined ? undefined : formatPercentage(field.original)}
      />
      <div className={`flex h-6 items-center ${size === "md" ? "gap-2.5" : "gap-2"}`}>
        <TickSlider
          label={label}
          value={value}
          was={field.changed ? field.original : undefined}
          size={size}
          onChange={change}
        />
        <PercentageInput
          label={`${label}, in percent`}
          value={value}
          onChange={change}
          className={`${value ? "text-text" : "text-faint"} ${
            size === "md" ? "text-ui font-medium" : "relative top-px min-w-11 text-xs"
          }`}
        />
      </div>
      <Problems field={field} />
    </div>
  );
}
