import * as React from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";

import { decodeRouteSegment, entityLabels, getBasePath, getEntityRoute } from "../entityTypes";
import { useCatalog } from "../context/CatalogContext";
import { useEditorialCommands } from "../editable";
import { joinWords } from "../environmentSets";
import { getRollout, getRolloutFeatures, orderEnvironments } from "../rolloutState";
import type { CatalogEntityType, CatalogIndex } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import {
  getSearchMatchLabel,
  prepareCatalogSearch,
  searchCatalog,
  type SearchResult,
} from "../searchModel";
import { readRecentEntities } from "../recentEntities";
import { Icon, KindIcon, type IconName, type Kind } from "./icons";
import { CATALOG_PAGES, getPageRoute, type CatalogPage } from "./pages";
import { describeRollout, RolloutValue, Ticks } from "./rollout";
import { getSearchKeys, isMac, whenIdle } from "../platform";
import { CloseButton, DIALOG_CLASS, Key, OVERLAY_CLASS, SEARCH_INPUT, getPlainLine } from "./ui";

function findDescription(index: CatalogIndex | undefined, type: CatalogEntityType, key: string) {
  return index?.entities[type]?.find((entity) => entity.key === key)?.description;
}

/** Something the palette can do, such as switching the theme */
export interface Command {
  label: string;
  icon: IconName | { kind: Kind } | React.ComponentType<{ className?: string }>;
  /** What others may look for it by */
  besides?: string;
  /** What it is about, for one that is about what is on the page */
  group?: string;
  /** For what is not to be done by whoever presses Enter a letter too soon */
  tone?: "danger";
  run: () => void;
  /** The shortcut that does the same */
  keys?: string[];
}

/** A row of the palette: a definition, a page or a command */
type Item = { group: string; id: string } & (
  | { kind: "definition"; result: SearchResult }
  | { kind: "page"; page: CatalogPage }
  | { kind: "command"; command: Command }
);

/** Recently viewed definitions shown before anything is typed, which leaves room for the pages */
const RECENT_LIMIT = 5;

/** Every word typed starts one in the name, so "dark" and "th da" both find "Theme: dark" */
function matchesName(name: string, query: string) {
  const words = name.toLowerCase().split(/[^a-z0-9]+/);
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => words.some((word) => word.startsWith(term)));
}

/** Whether a name was typed as it is said, which no definition can be called with a space in it */
function isSaid(name: string, query: string) {
  const typed = query.trim().toLowerCase();
  return typed.includes(" ") && name.toLowerCase().startsWith(typed);
}

function useCurrentSetKey() {
  const location = useLocation();
  const match = location.pathname.match(/^\/sets\/([^/]+)/);

  return match ? decodeRouteSegment(match[1]) : undefined;
}

/**
 * Finds any definition, opens any page and runs any command, from anywhere, with ⌘K, Ctrl+K or
 * "/". Before anything is typed it offers where a reader has just been and where they can go.
 */
export function GlobalSearch(props: { commands: Command[] }) {
  const setKey = useCurrentSetKey();
  const { pathname } = useLocation();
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

  // Definitions are found within a set, where a project keeps sets apart
  const { sets } = useCatalog().manifest;
  const { index } = useCatalogIndex(setKey, open && (!sets || Boolean(setKey)));

  // Tokenizing every summary takes a moment on large projects. Do it while the reader
  // is still reaching for the keyboard, not on the first keystroke.
  React.useEffect(() => {
    if (!open || !index) return;
    return whenIdle(() => prepareCatalogSearch(index));
  }, [open, index]);

  // Remember focus before the input takes it, so closing can hand it back.
  function openSearch() {
    if (open) return;
    const focused = document.activeElement;
    returnFocusRef.current =
      focused instanceof HTMLElement && focused !== document.body ? focused : null;
    // Along with opening, as whoever types at once would add to what was looked for last
    setQuery("");
    setActive(0);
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
            // The one on screen needs no way to it
            .filter((item) => !pathname.startsWith(getEntityRoute(item.type, item.key, setKey)))
            .filter((item) => !index || index.entities[item.type]?.some((e) => e.key === item.key))
            .map((item) => ({
              type: item.type,
              key: item.key,
              description: findDescription(index, item.type, item.key),
              score: 0,
            }))
        : [],
    [open, searching, index, setKey, pathname],
  );
  const found = React.useMemo(
    () => (searching && index ? searchCatalog(index, searchQuery) : []),
    [searching, index, searchQuery],
  );
  const { commands } = props;
  const getEditorialCommands = useEditorialCommands();
  const items = React.useMemo<Item[]>(() => {
    if (!open) return [];
    const toItem = (command: Command) => {
      const { label, group = "Commands" } = command;
      return { group, id: `command:${group}:${label}`, kind: "command" as const, command };
    };
    const matches = (name: string) => !searching || matchesName(name, searchQuery);
    // Pages the project has nothing for stay out until they are asked for by name
    const pages = CATALOG_PAGES.filter(
      (page) =>
        matches(page.label) &&
        (searching || (index ? hasPage(index, page) : !OPTIONAL_PAGES.has(page.kind))),
    );
    const all = [...getEditorialCommands(setKey), ...commands].filter(({ label, besides = "" }) =>
      matches(`${label} ${besides}`),
    );
    const toPage = (page: (typeof pages)[number]) => ({
      group: "Pages",
      id: `page:${page.path}`,
      kind: "page" as const,
      page,
    });
    // What it is called is a better match than what some definition says somewhere
    const isNamed = found.some(({ key }) => matchesName(key, searchQuery));
    const isFirst = searching && found.length > 0 && !isNamed;
    const first = all.filter(
      ({ label, tone }) => tone !== "danger" && (isFirst || isSaid(label, searchQuery)),
    );
    const left = all.filter((command) => !first.includes(command));
    const items = [
      ...(isFirst ? pages.map(toPage) : []),
      ...first.map(toItem),
      ...(searching ? found : recent.slice(0, RECENT_LIMIT)).map((result) => ({
        group: searching ? "Definitions" : "Recently viewed",
        id: `${result.type}:${result.key}`,
        kind: "definition" as const,
        result,
      })),
      ...left.filter(({ group }) => group).map(toItem),
      ...(isFirst ? [] : pages.map(toPage)),
      ...left.filter(({ group }) => !group).map(toItem),
    ];
    if (items.length > 0 || !index) return items;
    return getEditorialCommands(setKey, searchQuery).map(toItem);
  }, [open, searching, searchQuery, found, recent, commands, index, setKey, getEditorialCommands]);

  React.useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  // Enter is about what was typed, and what is found for that may be a moment behind
  const entered = React.useRef(false);
  React.useEffect(() => {
    if (!entered.current || query !== searchQuery) return;
    entered.current = false;
    choose(items[active]);
  });

  function choose(item: Item | undefined) {
    if (!item) return;
    if (item.kind === "command") {
      close();
      item.command.run();
      return;
    }
    setOpen(false);
    navigate(
      item.kind === "page"
        ? getPageRoute(getBasePath(setKey), item.page)
        : getEntityRoute(item.result.type, item.result.key, setKey),
    );
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (query === searchQuery) choose(items[active]);
      else entered.current = true;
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
      className="group inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10 max-md:pointer-coarse:w-10 md:mr-1 md:w-52 md:justify-start md:border md:border-border md:bg-surface md:pl-2.5 md:pr-1.5 md:hover:border-edge md:hover:bg-surface"
      aria-label="Search the catalog"
      aria-keyshortcuts="Meta+K Control+K /"
    >
      <Icon name="search" className="h-4 w-4 md:h-3.5 md:w-3.5 md:text-faint" />
      <span className="hidden min-w-0 flex-1 truncate text-left text-ui text-faint transition-colors group-hover:text-muted md:inline">
        Search…
      </span>
      <kbd className="hidden rounded border border-border px-1 font-sans text-2xs leading-[18px] text-faint md:inline">
        {getSearchKeys().join(isMac() ? "" : " ")}
      </kbd>
    </button>
  );

  return (
    <>
      {trigger}
      {open &&
        createPortal(
          <div
            className={OVERLAY_CLASS}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Search the catalog"
              className={`${DIALOG_CLASS} max-w-xl`}
            >
              <div className="flex items-center gap-3 border-b border-border pl-4 pr-3">
                <Icon name="search" className="h-4 w-4 text-faint" />
                <input
                  {...SEARCH_INPUT}
                  ref={inputRef}
                  autoFocus
                  value={query}
                  onChange={(event) => {
                    entered.current = false;
                    setQuery(event.target.value);
                    setActive(0);
                  }}
                  onKeyDown={onInputKeyDown}
                  placeholder="Find anything…"
                  className="h-12 w-full min-w-0 bg-transparent text-base text-text outline-none placeholder:text-faint sm:text-lead"
                  role="combobox"
                  aria-label="Search the catalog"
                  aria-autocomplete="list"
                  aria-expanded={items.length > 0}
                  aria-controls="catalog-search-results"
                  aria-activedescendant={
                    items[active] ? `catalog-search-option-${active}` : undefined
                  }
                />
                <CloseButton tabIndex={-1} onClick={close} />
              </div>
              <p role="status" className="sr-only">
                {searching
                  ? items.length
                    ? `${items.length} result${items.length === 1 ? "" : "s"}`
                    : "No matches"
                  : ""}
              </p>
              {searching && items.length === 0 && (
                <p className="px-5 py-12 text-center text-ui text-muted">
                  Nothing matches <span className="text-text">“{searchQuery.trim()}”</span>
                </p>
              )}
              {items.length > 0 && (
                <ul
                  id="catalog-search-results"
                  ref={listRef}
                  role="listbox"
                  aria-label={searching ? "Search results" : "Suggestions"}
                  className="max-h-[min(60vh,30rem)] scroll-py-2 overflow-y-auto overscroll-contain p-2"
                >
                  {items.map((item, itemIndex) => (
                    <React.Fragment key={item.id}>
                      {items[itemIndex - 1]?.group !== item.group && (
                        <li
                          role="presentation"
                          className={`caption px-2.5 pb-1.5 ${itemIndex === 0 ? "pt-1.5" : "pt-4"}`}
                        >
                          {item.group}
                        </li>
                      )}
                      <li
                        id={`catalog-search-option-${itemIndex}`}
                        data-index={itemIndex}
                        role="option"
                        aria-selected={itemIndex === active}
                        // Moving, not entering: the list also scrolls beneath a still pointer
                        onMouseMove={() => setActive(itemIndex)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          choose(item);
                        }}
                        className={`flex min-h-8 cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 text-ui leading-5 pointer-coarse:min-h-11 ${
                          itemIndex === active ? "bg-raised" : ""
                        }`}
                      >
                        <PaletteRow
                          item={item}
                          active={itemIndex === active}
                          index={index}
                          repeats={iconOf(items[itemIndex - 1]) === iconOf(item)}
                        />
                      </li>
                    </React.Fragment>
                  ))}
                </ul>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Pages that the sidebar only has for a project with something to show there */
const OPTIONAL_PAGES = new Set<Kind>(["rollouts", "deadlines"]);

function hasPage(index: CatalogIndex, page: CatalogPage) {
  if (page.kind === "rollouts") return !getRolloutFeatures(index).isTable;
  return page.kind !== "deadlines" || hasDeadlines(index);
}

function hasDeadlines(index: CatalogIndex) {
  return Object.values(index.entities).some((entities) =>
    entities.some((entity) => entity.deadlines?.length && !entity.archived),
  );
}

/** Of what is done with one definition, which has the same icon a row after another */
const iconOf = (item?: Item) =>
  item?.kind === "command" && typeof item.command.icon === "object"
    ? `${item.group}:${item.command.icon.kind}`
    : item?.id;

function PaletteRow(props: {
  item: Item;
  active: boolean;
  index?: CatalogIndex | null;
  /** Its icon is that of the row before, and says nothing again */
  repeats?: boolean;
}) {
  const { item } = props;
  const icon = item.kind === "command" ? item.command.icon : undefined;
  const OwnIcon = typeof icon === "function" ? icon : undefined;
  const iconProps = {
    className: `h-4 w-4 ${props.active ? "text-muted" : "text-faint"}`,
    light: props.active ? ("on" as const) : undefined,
  };

  if (item.kind !== "definition") {
    const keys = item.kind === "page" ? ["g", item.page.key] : item.command.keys;
    return (
      <>
        {props.repeats ? (
          <span className="w-4 shrink-0" />
        ) : item.kind === "page" ? (
          <KindIcon kind={item.page.kind} {...iconProps} />
        ) : OwnIcon ? (
          <OwnIcon className={iconProps.className} />
        ) : typeof icon === "string" ? (
          <Icon name={icon} {...iconProps} />
        ) : (
          <KindIcon kind={(icon as { kind: Kind }).kind} {...iconProps} />
        )}
        <span className="min-w-0 flex-1 truncate text-text">
          {item.kind === "page" ? item.page.label : item.command.label}
        </span>
        {keys && (
          <span aria-hidden="true" className="hidden gap-1 sm:flex">
            {keys.map((key) => (
              <Key key={key}>{key}</Key>
            ))}
          </span>
        )}
      </>
    );
  }

  const { result } = item;
  return (
    <>
      <KindIcon kind={result.type} {...iconProps} />
      <span className="min-w-0 flex-1">
        <span translate="no" className="block truncate font-mono text-text">
          {result.key}
        </span>
        {result.match ? (
          <span className="block truncate text-xs leading-4 text-muted">
            <span className="text-faint">
              {getSearchMatchLabel(result.match.kind)}
              {result.match.environments && ` in ${joinWords(result.match.environments)}`}:
            </span>{" "}
            {result.match.value}
          </span>
        ) : (
          result.description && (
            <span className="block truncate text-xs leading-4 text-muted">
              {getPlainLine(result.description)}
            </span>
          )
        )}
      </span>
      {result.type === "feature" && <FeatureRollout index={props.index} featureKey={result.key} />}
      <span className="w-16 shrink-0 text-right text-xs text-faint">
        {entityLabels[result.type].singular}
      </span>
    </>
  );
}

/** How far a feature is rolled out where rollouts end, which is what most look it up for */
function FeatureRollout(props: { index?: CatalogIndex | null; featureKey: string }) {
  const { environments } = useCatalog().manifest.projectConfig;
  const feature = props.index?.entities.feature?.find((entity) => entity.key === props.featureKey);
  if (!feature?.rollouts) return null;
  const production = orderEnvironments(environments).pop();
  const rollout = getRollout(feature, environments, production);
  return (
    <span className="hidden w-32 shrink-0 items-center gap-2 sm:flex">
      <Ticks everyone={rollout[0]} highest={rollout[1]} />
      <RolloutValue rollout={rollout} className="pt-px text-xs" />
      <span className="sr-only">{describeRollout(rollout, production)}</span>
    </span>
  );
}
