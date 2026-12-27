import { NavLink } from "react-router-dom";

import { KindIcon } from "../components/icons";
import { useCatalog } from "../context/CatalogContext";
import { getRoute } from "./routes";
import type { Places } from "../editable";
import { useDrafted, useField, useIsWriting } from "./state";

const Dot = ({ isWrong }: { isWrong: boolean }) => (
  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isWrong ? "bg-danger" : "bg-accent"}`}>
    <span className="sr-only">{isWrong ? "Has a problem" : "Has unsaved changes"}</span>
  </span>
);

/** On what leads to a part of the definition, once something in that part is unsaved */
export function UnsavedIn({ at }: Places["unsavedIn"]) {
  const { changed, problems } = useField(at);
  const isWrong = problems.length > 0;
  return (changed || isWrong) && <Dot isWrong={isWrong} />;
}

/** What was changed and not saved, so that leaving a page never loses it from sight */
export function Unsaved(props: { setKey?: string }) {
  const { manifest } = useCatalog();
  const drafted = useDrafted();
  const isWriting = useIsWriting();
  // Where each environment is a set of its own, one definition may have a draft in several
  const items = new Map(
    drafted
      .filter(({ definition }) => !manifest.sets || definition.set === props.setKey)
      .map(({ definition: { kind, key }, lastCheck }) => {
        const { problems = [], elsewhere = [] } = lastCheck || {};
        const isWrong = !isWriting && problems.length + elsewhere.length > 0;
        return [`${kind}:${key}`, { kind, key, isWrong }] as const;
      }),
  );
  if (items.size === 0) return null;

  return (
    <section aria-label="Unsaved" className="mt-6">
      <h2 className="caption mb-1.5 px-2">Unsaved</h2>
      <ul className="space-y-px">
        {[...items.values()].map(({ kind, key, isWrong }) => (
          <li key={`${kind}:${key}`}>
            <NavLink
              to={getRoute(kind, key, props.setKey)}
              data-tip={key}
              data-tip-side="right"
              data-tip-cut=""
              className={({ isActive }) =>
                `group flex h-7.5 items-center gap-2.5 rounded-md px-2 text-ui outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10 ${
                  isActive ? "text-text" : "text-muted hover:bg-raised/50 hover:text-text"
                }`
              }
            >
              <KindIcon
                kind={kind === "scenario" ? "test" : kind}
                className="h-4 w-4 text-faint group-hover:text-muted"
              />
              <span className="min-w-0 flex-1 truncate">{key}</span>
              <Dot isWrong={isWrong} />
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
