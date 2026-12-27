import * as React from "react";

import { RecentlyViewed } from "../components/recent";
import { useCatalog } from "../context/CatalogContext";
import { getRoute } from "./routes";
import type { Places } from "../editable";
import { useDrafted, useField, useIsWriting } from "./state";

const Dot = ({ isWrong, className = "" }: { isWrong: boolean; className?: string }) => (
  <span
    className={`h-1.5 w-1.5 shrink-0 rounded-full ${isWrong ? "bg-danger" : "bg-accent"} ${className}`}
  >
    <span className="sr-only">{isWrong ? "Has a problem" : "Has unsaved changes"}</span>
  </span>
);

/**
 * On the tab that leads to a part of the definition, once something in that part is unsaved. Until
 * it is saved the tab is as wide as it has been, or it would move those after it with every step
 * of a rollout that is dragged.
 */
export function UnsavedIn({ at }: Places["unsavedIn"]) {
  const { changed, problems } = useField(at);
  const isUnsaved = changed || problems.length > 0;
  const isWriting = useIsWriting();
  const isWrong = !isWriting && problems.length > 0;
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const widest = React.useRef(0);
  React.useLayoutEffect(() => {
    const tab = ref.current!.parentElement!;
    if (!isUnsaved) tab.style.minWidth = "";
    const { width } = tab.getBoundingClientRect();
    widest.current = isUnsaved ? Math.max(widest.current, width) : width;
    if (isUnsaved) tab.style.minWidth = `${widest.current}px`;
  });

  return (
    <span ref={ref} className="absolute -right-0.5 -top-0.5 flex">
      {isUnsaved && <Dot isWrong={isWrong} className="ring-2 ring-surface" />}
    </span>
  );
}

/** The definitions viewed last, among them all that are unsaved, so that none is lost from sight */
export function Recent({ setKey }: Places["recent"]) {
  const { manifest } = useCatalog();
  const drafted = useDrafted();
  const isWriting = useIsWriting();
  // Where each environment is a set of its own, one definition may have a draft in several
  const kept = new Map(
    drafted
      .filter(({ definition }) => !manifest.sets || definition.set === setKey)
      .map(({ definition: { kind, key }, lastCheck }) => {
        const { problems = [], elsewhere = [] } = lastCheck || {};
        const isWrong = !isWriting && problems.length + elsewhere.length > 0;
        const item = {
          kind: kind === "scenario" ? "test" : kind,
          key,
          to: getRoute(kind, key, setKey),
          mark: <Dot isWrong={isWrong} />,
        };
        return [`${kind}:${key}`, item] as const;
      }),
  );
  return <RecentlyViewed setKey={setKey} kept={[...kept.values()]} />;
}
