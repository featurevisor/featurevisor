import * as React from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";

import { decodeRouteSegment } from "../../entityTypes";
import type { EntityDetail } from "../../types";
import { Icon } from "../../components/icons";
import { ConditionViewToggle, useConditionViews } from "../../components/trees";

export { slugifyFragment } from "../../components/variables";

export function RulePermalink(props: { targetId: string; label?: string }) {
  const location = useLocation();
  return (
    <Link
      to={{ pathname: location.pathname, search: location.search, hash: `#${props.targetId}` }}
      aria-label={props.label || "Link to this rule"}
      className="inline-flex rounded p-1 text-faint opacity-0 transition-[opacity,color] hover:text-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100"
    >
      <Icon name="link" className="h-3.5 w-3.5" />
    </Link>
  );
}

/**
 * The headings of a list whose rows share columns where there is room, with the one switch for
 * how all its conditions show. Narrower, the switch is all that stays, as rows label their parts.
 */
export function RuleColumns(props: { labels: string[]; className: string }) {
  const views = useConditionViews();

  return (
    <div
      className={`caption items-center gap-x-4 @4xl:gap-x-6 border-b border-border px-4 py-1.5 leading-6 @2xl:grid ${views ? "flex justify-end" : "hidden"} ${props.className}`}
    >
      {props.labels.map((label) => (
        <div key={label} className="hidden items-center justify-between gap-2 @2xl:flex">
          <span aria-hidden="true">{label}</span>
          {views && label === "Conditions" && <ConditionViewToggle />}
        </div>
      ))}
      {views && <ConditionViewToggle className="@2xl:hidden" />}
    </div>
  );
}

export function useScrollToHash(dependencies: React.DependencyList) {
  const { hash } = useLocation();
  React.useEffect(() => {
    if (typeof window === "undefined" || !hash) {
      return;
    }

    const targetId = decodeRouteSegment(hash.slice(1));

    if (!targetId) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const targetElement = document.getElementById(targetId);

      if (!targetElement) {
        return;
      }

      targetElement.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [hash, ...dependencies]);
}

export function useEntityDetail() {
  return useOutletContext<{ detail: EntityDetail; setKey?: string }>();
}

function formatScalar(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return <span className="text-muted">n/a</span>;
  }

  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }

  return String(value);
}

export function FormattedValue(props: { value: unknown }) {
  const value = props.value;

  if (value === undefined || value === null || value === "") {
    return <span className="text-muted">n/a</span>;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-muted">empty</span>;
    }

    return (
      <div className="flex flex-wrap gap-2">
        {value.map((item, index) => (
          <span key={index} className="rounded bg-raised px-1.5 py-0.5 text-xs leading-5">
            <FormattedValue value={item} />
          </span>
        ))}
      </div>
    );
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);

    if (entries.length === 0) {
      return <span className="text-muted">empty</span>;
    }

    return (
      <dl className="space-y-1">
        {entries.map(([key, item]) => (
          <div key={key} className="grid gap-x-4 sm:grid-cols-3">
            <dt className="font-mono text-xs leading-5 text-muted">{key}</dt>
            <dd className="min-w-0 sm:col-span-2">
              <FormattedValue value={item} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  return <span>{formatScalar(value)}</span>;
}

export function getEnvironmentMap(value: unknown): Array<[string | undefined, unknown]> {
  if (Array.isArray(value)) return [[undefined, value]];
  if (value && typeof value === "object") return Object.entries(value);
  return [];
}

export function asStringArray(value: unknown) {
  if (!value) {
    return undefined;
  }

  if (Array.isArray(value)) {
    const items = value.map(String).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }

  if (typeof value === "string") {
    return [value];
  }

  return undefined;
}

export function isEveryoneSelector(conditions: unknown) {
  return conditions === "*";
}

/** Entries in a list, or across every environment's list when the value is keyed by environment. */
export function countItems(value: unknown) {
  return getEnvironmentMap(value).reduce(
    (total, [, items]) => total + (Array.isArray(items) ? items.length : 0),
    0,
  );
}
