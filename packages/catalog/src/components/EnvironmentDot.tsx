import type { EntitySummary } from "../types";
import { HoverTooltip } from "./ui";

type StatusSummary = Pick<EntitySummary, "environmentStatus" | "environmentStatusEnvironment">;

/**
 * What a feature's dot says, for its tooltip, its label and the dependency map's titles alike:
 * where users can get the feature, counting the features it depends on. What holds it back is
 * left to the feature's own page, where its Usage tab draws each dependency with its dot.
 */
export function describeEnvironmentStatus(summary: StatusSummary | undefined): string | undefined {
  const status = summary?.environmentStatus;
  if (!status) return undefined;

  const environment = summary.environmentStatusEnvironment;
  const production = environment || "production";
  return status === "enabled"
    ? "Enabled"
    : status === "production"
      ? `Enabled in ${production}`
      : status === "other"
        ? `Enabled outside ${production} only`
        : environment
          ? "Disabled everywhere"
          : "Disabled";
}

const SIZES = {
  md: "h-3 w-3",
  sm: "h-2 w-2",
};

/**
 * The status dot beside a feature: green when users can get it in production, or anywhere
 * without environments, amber when only other environments let them, and grey when no
 * environment does. Lists, related rows and the dependency map all draw this one.
 */
export function EnvironmentDot(props: {
  summary?: StatusSummary;
  /** 12 px in lists, 8 px in related rows and the dependency map */
  size?: keyof typeof SIZES;
  /** Its own tooltip. The map has none, since its node's title already says it. */
  tooltip?: boolean;
  /**
   * A halo pulses round a green dot, the one sign of a live feature. The map leaves it still,
   * since a diagram of many pulsing boxes pulls the eye from the lines it traces.
   */
  pulse?: boolean;
  /** On a dark fill, such as the map's middle box, where grey would vanish in the dark theme */
  inverse?: boolean;
  /** The font size and line height of the key beside it, `text-sm leading-5` unless told */
  line?: string;
  className?: string;
}) {
  const status = props.summary?.environmentStatus;
  const label = describeEnvironmentStatus(props.summary);
  if (!status || !label) return null;

  const live = status === "production" || status === "enabled";
  const color = live
    ? "bg-green-500"
    : status === "other"
      ? "bg-amber-500"
      : props.inverse
        ? "bg-white/45"
        : // Quietest of the three, yet still a status rather than an empty slot, in either theme
          "bg-slate-400";
  const size = SIZES[props.size || "md"];
  // Keys are mostly lowercase, and the eye reads a lowercase word at the middle of its x-height,
  // below the middle of its line. So the dot sits on an invisible line set like the key beside
  // it, and `vertical-align: middle` puts its centre at that line's baseline plus half its
  // x-height, in whatever font the system gives. Set side by side and centred on one axis, as
  // every place draws it, the dot's line and the key's share a baseline.
  const dot = (
    <span className={`block whitespace-nowrap ${props.line || "text-sm leading-5"}`}>
      {"\u200b"}
      <span className={`relative inline-block align-middle ${size}`}>
        {live && props.pulse !== false && (
          <span className="absolute inset-0 animate-ping rounded-full bg-green-400 opacity-75 motion-reduce:hidden" />
        )}
        <span className={`absolute inset-0 rounded-full ${color}`} />
      </span>
    </span>
  );

  if (props.tooltip === false) {
    return (
      <span
        role="img"
        aria-label={label}
        className={`relative inline-flex shrink-0 ${props.className || ""}`}
      >
        {dot}
      </span>
    );
  }

  return (
    <HoverTooltip
      label={label}
      role="img"
      align="start"
      className={`shrink-0 ${props.className || ""}`}
    >
      {dot}
    </HoverTooltip>
  );
}
