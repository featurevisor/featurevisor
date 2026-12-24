import * as React from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";

import { decodeRouteSegment, entityLabels, getEntityRoute } from "../entityTypes";
import type { CatalogEntityType, CatalogIndex } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import {
  getSearchMatchLabel,
  prepareCatalogSearch,
  searchCatalog,
  type SearchResult,
} from "../searchModel";
import { readRecentEntities } from "../recentEntities";
import { Icon, KindIcon } from "./icons";

function findDescription(index: CatalogIndex | undefined, type: CatalogEntityType, key: string) {
  return index?.entities[type]?.find((entity) => entity.key === key)?.description;
}

function useCurrentSetKey() {
  const location = useLocation();
  const match = location.pathname.match(/^\/sets\/([^/]+)/);

  return match ? decodeRouteSegment(match[1]) : undefined;
}

/** Search every entity type from anywhere, opened with ⌘K, Ctrl+K or "/". */
export function GlobalSearch() {
  const setKey = useCurrentSetKey();
  const navigate = useNavigate();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listRef = React.useRef<HTMLUListElement | null>(null);
  // Focus returns where it was when the dialog closes without opening a result.
  const returnFocusRef = React.useRef<HTMLElement | null>(null);

  // The document listener is registered once, so it reaches the latest handlers through refs.
  const openRef = React.useRef(openSearch);
  const toggleRef = React.useRef(() => (open ? close() : openSearch()));
  openRef.current = openSearch;
  toggleRef.current = () => (open ? close() : openSearch());

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        toggleRef.current();
      } else if (event.key === "/" && !typing) {
        event.preventDefault();
        openRef.current();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const { index } = useCatalogIndex(setKey, open);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open, setKey]);

  // Tokenizing every summary takes a moment on large projects. Do it while the reader
  // is still reaching for the keyboard, not on the first keystroke.
  React.useEffect(() => {
    if (!open || !index) return;
    const idle =
      window.requestIdleCallback || ((callback: () => void) => window.setTimeout(callback, 1));
    const cancel = window.cancelIdleCallback || window.clearTimeout;
    const handle = idle(() => prepareCatalogSearch(index));
    return () => cancel(handle);
  }, [open, index]);

  // Remember focus before the input takes it, so closing can hand it back.
  function openSearch() {
    if (open) return;
    const focused = document.activeElement;
    returnFocusRef.current =
      focused instanceof HTMLElement && focused !== document.body ? focused : null;
    setOpen(true);
  }

  function close() {
    setOpen(false);
    returnFocusRef.current?.focus();
  }

  // The input follows every keystroke, and results catch up at a lower priority.
  const searchQuery = React.useDeferredValue(query);
  const searching = searchQuery.trim().length > 0;
  const recent = React.useMemo<SearchResult[]>(
    () =>
      open && !searching
        ? readRecentEntities()
            .filter((item) => (item.set || undefined) === setKey)
            .filter((item) => !index || index.entities[item.type]?.some((e) => e.key === item.key))
            .map((item) => ({
              type: item.type,
              key: item.key,
              description: findDescription(index, item.type, item.key),
              score: 0,
            }))
        : [],
    [open, searching, index, setKey],
  );
  const results = React.useMemo(
    () => (searching ? (index ? searchCatalog(index, searchQuery) : []) : recent),
    [searching, index, searchQuery, recent],
  );

  React.useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function choose(result: SearchResult | undefined) {
    if (!result) return;
    setOpen(false);
    navigate(getEntityRoute(result.type, result.key, setKey));
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, results.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === "Escape") {
      close();
    } else if (event.key === "Tab") {
      // The input is the only control in this modal dialog.
      event.preventDefault();
    }
  }

  const trigger = (
    <button
      type="button"
      onClick={openSearch}
      className="group inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent md:mr-1 md:w-52 md:justify-start md:border md:border-border md:bg-surface md:pl-2.5 md:pr-1.5 md:hover:border-edge md:hover:bg-surface"
      aria-label="Search the catalog"
    >
      <Icon name="search" className="h-4 w-4 md:h-3.5 md:w-3.5 md:text-faint" />
      <span className="hidden min-w-0 flex-1 truncate text-left text-[13px] text-faint group-hover:text-muted md:inline">
        Search…
      </span>
      <kbd className="hidden rounded border border-border px-1 text-[11px] leading-[18px] text-faint md:inline">
        ⌘K
      </kbd>
    </button>
  );

  return (
    <>
      {trigger}
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/40 px-4 pt-[14vh] dark:bg-black/60"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Search the catalog"
              className="w-full max-w-xl overflow-hidden rounded-xl bg-elevated shadow-pop"
            >
              <div className="flex items-center gap-3 border-b border-border px-4">
                <Icon name="search" className="h-4 w-4 text-faint" />
                <input
                  ref={inputRef}
                  autoFocus
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setActive(0);
                  }}
                  onKeyDown={onInputKeyDown}
                  placeholder="Search features, variables, segments, tests..."
                  className="h-12 w-full bg-transparent text-[15px] text-text outline-none placeholder:text-faint"
                  role="combobox"
                  aria-label="Search the catalog"
                  aria-autocomplete="list"
                  aria-expanded={results.length > 0}
                  aria-controls="catalog-search-results"
                  aria-activedescendant={
                    results[active] ? `catalog-search-option-${active}` : undefined
                  }
                />
              </div>
              <p role="status" className="sr-only">
                {searching
                  ? results.length
                    ? `${results.length} result${results.length === 1 ? "" : "s"}`
                    : "No matches"
                  : results.length
                    ? `${results.length} recently viewed`
                    : ""}
              </p>
              {!searching && results.length > 0 && (
                <p className="caption px-4 pt-3">Recently viewed</p>
              )}
              {searching && results.length === 0 && (
                <p className="px-5 py-10 text-center text-sm text-muted">No matches</p>
              )}
              {results.length > 0 && (
                <ul
                  id="catalog-search-results"
                  ref={listRef}
                  role="listbox"
                  aria-label={searching ? "Search results" : "Recently viewed"}
                  className="max-h-[52vh] overflow-y-auto p-2"
                >
                  {results.map((result, resultIndex) => (
                    <li
                      key={`${result.type}:${result.key}`}
                      id={`catalog-search-option-${resultIndex}`}
                      data-index={resultIndex}
                      role="option"
                      aria-selected={resultIndex === active}
                      onMouseEnter={() => setActive(resultIndex)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        choose(result);
                      }}
                      className={[
                        "flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2",
                        resultIndex === active ? "bg-raised" : "",
                      ].join(" ")}
                    >
                      <KindIcon
                        kind={result.type}
                        className={`h-4 w-4 ${resultIndex === active ? "text-accent" : "text-faint"}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[13px] leading-5 text-text">
                          {result.key}
                        </span>
                        {result.match ? (
                          <span className="block truncate text-xs text-muted">
                            <span className="text-faint">
                              {getSearchMatchLabel(result.match.kind)}:
                            </span>{" "}
                            {result.match.value}
                          </span>
                        ) : (
                          result.description && (
                            <span className="block truncate text-xs text-muted">
                              {result.description}
                            </span>
                          )
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-faint">
                        {entityLabels[result.type].singular}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-5 border-t border-border px-4 py-2 text-xs text-faint">
                <span>↑↓ to move</span>
                <span>Enter to open</span>
                <span>Esc to close</span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
