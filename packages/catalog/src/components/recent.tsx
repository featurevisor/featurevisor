import * as React from "react";
import { NavLink } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import { readRecentEntities, watchRecentEntities, type RecentEntity } from "../recentEntities";
import { useCatalogIndex } from "../useCatalogIndex";
import { KindIcon, type Kind } from "./icons";

/** How many of the definitions viewed last the sidebar keeps at hand */
const LIMIT = 5;

interface Item {
  kind: Kind;
  key: string;
  to: string;
  /** What tells it from the others, at the end of its line */
  mark?: React.ReactNode;
}

const idOf = ({ kind, key }: Item) => `${kind}:${key}`;

/**
 * The definitions this reader opened last, as a way back to what they are working on. What is to
 * be `kept` at hand is there however long ago that was, and in its place if it was not long.
 */
export function RecentlyViewed(props: { setKey?: string; kept?: Item[] }) {
  const { setKey, kept = [] } = props;
  const { index } = useCatalogIndex(setKey);
  const [recent, setRecent] = React.useState<RecentEntity[]>(readRecentEntities);

  React.useEffect(() => watchRecentEntities(() => setRecent(readRecentEntities())), []);

  const keptById = new Map(kept.map((item) => [idOf(item), item]));
  const viewed = recent
    .filter((item) => (item.set || undefined) === setKey)
    .filter((item) => index?.entities[item.type]?.some((entity) => entity.key === item.key))
    .map(({ type, key }): Item => {
      const item = { kind: type, key, to: getEntityRoute(type, key, setKey) };
      return keptById.get(idOf(item)) || item;
    })
    .filter((item, position) => position < LIMIT || kept.includes(item));
  const items = [...viewed, ...kept.filter((item) => !viewed.includes(item))];

  if (items.length === 0) return null;

  return (
    <section aria-label="Recently viewed" className="mt-6">
      <h2 className="caption mb-1.5 px-2">Recently viewed</h2>
      <ul className="space-y-px">
        {items.map((item) => (
          <li key={idOf(item)}>
            <NavLink
              to={item.to}
              data-tip={item.key}
              data-tip-side="right"
              data-tip-cut=""
              className={({ isActive }) =>
                `group flex h-7.5 items-center gap-2.5 rounded-md px-2 text-ui outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10 ${
                  isActive ? "text-text" : "text-muted hover:bg-raised/50 hover:text-text"
                }`
              }
            >
              <KindIcon
                kind={item.kind}
                className="h-4 w-4 text-faint transition-colors group-hover:text-muted"
              />
              <span className="min-w-0 flex-1 truncate">{item.key}</span>
              {item.mark}
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
