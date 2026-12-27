import * as React from "react";
import { Icon } from "./icons";
import { Popover } from "./menu";
import { SEARCH_INPUT } from "./ui";

/** A filter a list offers, backed by one search qualifier token. */
export interface FilterChip {
  label: string;
  token: string;
  /** The kind of filter. Each kind gets a menu, and small kinds share one. */
  group: string;
  /** A heading inside the group's menu, where one group holds two kinds, as deadlines do */
  section?: string;
}

/** One menu in the filter row, and the headed sections it lists */
export interface FilterFacet {
  name: string;
  chips: FilterChip[];
  sections: Array<{ heading?: string; chips: FilterChip[] }>;
}

/** Groups too small for a menu of their own share Properties, so a list shows a few menus at most */
const SHARED_FACETS: Record<string, string> = {
  Format: "Type",
  Contains: "Properties",
  Status: "Properties",
  Usage: "Properties",
  Dependencies: "Properties",
};

/** The menus a list's filters make, in the order their first filter appears. */
export function getFilterFacets(chips: FilterChip[]): FilterFacet[] {
  const facets = new Map<string, { groups: Set<string>; sections: Map<string, FilterChip[]> }>();
  for (const chip of chips) {
    const name = SHARED_FACETS[chip.group] || chip.group;
    let facet = facets.get(name);
    if (!facet) facets.set(name, (facet = { groups: new Set(), sections: new Map() }));
    facet.groups.add(chip.group);
    const heading = chip.section || chip.group;
    const section = facet.sections.get(heading);
    if (section) section.push(chip);
    else facet.sections.set(heading, [chip]);
  }
  return [...facets].map(([name, facet]) => {
    const sections = [...facet.sections];
    return {
      // A shared menu holding one group is named after it, such as Usage on schemas
      name: facet.groups.size === 1 ? [...facet.groups][0] : name,
      chips: sections.flatMap(([, sectionChips]) => sectionChips),
      // Headings only help where a menu holds more than one kind of filter
      sections: sections.map(([heading, sectionChips]) => ({
        heading: sections.length > 1 ? heading : undefined,
        chips: sectionChips,
      })),
    };
  });
}

function getQueryTokens(query: string) {
  return query.trim().split(/\s+/).filter(Boolean);
}

/** Adds the token to the query, or takes it out when the query has it, in any case. */
export function toggleToken(query: string, token: string) {
  const tokens = getQueryTokens(query);
  const existingIndex = tokens.findIndex((item) => item.toLowerCase() === token.toLowerCase());

  return existingIndex >= 0
    ? tokens.filter((_, index) => index !== existingIndex).join(" ")
    : [...tokens, token].join(" ");
}

/** The query without any of these tokens, keeping everything else typed. */
export function removeTokens(query: string, tokens: string[]) {
  const removed = new Set(tokens.map((token) => token.toLowerCase()));
  return getQueryTokens(query)
    .filter((token) => !removed.has(token.toLowerCase()))
    .join(" ");
}

/** Options past this many get a search field in their menu, as tags and owners can */
const SEARCHABLE_OPTIONS = 8;

/**
 * The filter row under a list's search: a dashed button per menu, each listing its filters with
 * checkboxes and how many definitions each would find, and Reset once any is on.
 */
export function FilterMenus(props: {
  query: string;
  chips: FilterChip[];
  onChange: (query: string) => void;
  /** How many definitions a query finds, once that is known. Asked only while a menu is open. */
  countMatches?: (query: string) => number | undefined;
}) {
  const facets = React.useMemo(() => getFilterFacets(props.chips), [props.chips]);
  const [openFacet, setOpenFacet] = React.useState<string | null>(null);
  const tokens = React.useMemo(
    () => new Set(getQueryTokens(props.query.toLowerCase())),
    [props.query],
  );

  if (facets.length === 0) {
    return null;
  }

  const anyActive = props.chips.some((chip) => tokens.has(chip.token.toLowerCase()));

  return (
    // Its buttons wrap one by one with whatever follows them in the row
    <div role="group" aria-label="Filters" className="contents">
      {facets.map((facet) => (
        <FilterMenu
          key={facet.name}
          facet={facet}
          query={props.query}
          tokens={tokens}
          open={openFacet === facet.name}
          onOpenChange={(open) => setOpenFacet(open ? facet.name : null)}
          onChange={props.onChange}
          countMatches={props.countMatches}
        />
      ))}
      {anyActive && (
        <button
          type="button"
          onClick={() =>
            props.onChange(
              removeTokens(
                props.query,
                props.chips.map((chip) => chip.token),
              ),
            )
          }
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 text-ui text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          Reset
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function FilterMenu(props: {
  facet: FilterFacet;
  query: string;
  tokens: Set<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (query: string) => void;
  countMatches?: (query: string) => number | undefined;
}) {
  const { facet, open, onOpenChange } = props;
  const id = React.useId();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = React.useState("");
  const [alignEnd, setAlignEnd] = React.useState(false);
  const searchable = facet.chips.length > SEARCHABLE_OPTIONS;
  const isOn = (chip: FilterChip) => props.tokens.has(chip.token.toLowerCase());
  const selected = facet.chips.filter(isOn);

  const close = React.useCallback(
    (restoreFocus: boolean) => {
      onOpenChange(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    [onOpenChange],
  );

  // Opens below its button, and against the right edge when the left would run off screen
  React.useLayoutEffect(() => {
    if (!open) {
      setSearch("");
      return;
    }
    const panel = panelRef.current;
    const left = triggerRef.current?.getBoundingClientRect().left ?? 0;
    setAlignEnd(left + (panel?.offsetWidth ?? 0) > document.documentElement.clientWidth - 8);
    panel?.querySelector<HTMLElement>("input, [role=checkbox]")?.focus();
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) close(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        close(Boolean(containerRef.current?.contains(document.activeElement)));
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, close]);

  const { countMatches, query, tokens } = props;
  // What each filter would find beside the rest of the search, counted only while open
  const counts = React.useMemo(() => {
    if (!open || !countMatches) return undefined;
    return new Map(
      facet.chips.map((chip) => [
        chip.token,
        countMatches(tokens.has(chip.token.toLowerCase()) ? query : `${query} ${chip.token}`),
      ]),
    );
  }, [open, countMatches, query, tokens, facet]);

  const needle = search.trim().toLowerCase();
  const sections = facet.sections
    .map((section) => ({
      ...section,
      chips: needle
        ? section.chips.filter((chip) => chip.label.toLowerCase().includes(needle))
        : section.chips,
    }))
    .filter((section) => section.chips.length > 0);

  // Arrow keys move between the search field and the options, Home and End jump
  function onPanelKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...(panelRef.current?.querySelectorAll<HTMLElement>("input, [role=checkbox]") || []),
    ];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const move = (index: number) => {
      event.preventDefault();
      items[(index + items.length) % items.length]?.focus();
    };
    if (event.key === "ArrowDown") move(current + 1);
    else if (event.key === "ArrowUp") move(current - 1);
    else if (event.key === "Home" && current > 0) move(0);
    else if (event.key === "End" && current > 0) move(items.length - 1);
  }

  return (
    <div
      ref={containerRef}
      className="relative max-w-full"
      // Tabbing out of the menu closes it, as clicking elsewhere does. Focus can also leave for
      // nothing, as Safari does when a click lands on a button, so only a focused outside counts.
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (open && next && !containerRef.current?.contains(next)) close(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => onOpenChange(!open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            onOpenChange(true);
          }
        }}
        className={[
          "inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-ui outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent",
          selected.length > 0 || open ? "text-text" : "text-muted",
          open ? "bg-raised" : "",
        ].join(" ")}
      >
        <span className="shrink-0">{facet.name}</span>
        {selected.length > 0 && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-edge" />
            {selected.length > 2 ? (
              <SelectedBadge>{selected.length} selected</SelectedBadge>
            ) : (
              selected.map((chip) => <SelectedBadge key={chip.token}>{chip.label}</SelectedBadge>)
            )}
          </>
        )}
        <Icon name="chevronDown" className="-mr-0.5 h-3.5 w-3.5 text-faint" />
      </button>

      <Popover
        open={open}
        align={alignEnd ? "right" : "left"}
        ref={panelRef}
        id={id}
        role="dialog"
        aria-label={`${facet.name} filters`}
        onKeyDown={onPanelKeyDown}
        className="w-max min-w-60 max-w-[min(20rem,calc(100vw-2rem))]"
      >
        <>
          {searchable && (
            <div className="flex items-center gap-2 border-b border-border px-3 text-faint">
              <Icon name="search" className="h-3.5 w-3.5" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  // Enter takes the first option the search leaves
                  const first = sections[0]?.chips[0];
                  if (event.key === "Enter" && first) {
                    event.preventDefault();
                    props.onChange(toggleToken(props.query, first.token));
                  }
                }}
                placeholder={facet.name}
                aria-label={`Search ${facet.name.toLowerCase()}`}
                {...SEARCH_INPUT}
                className="h-9 w-full bg-transparent text-ui text-text outline-none placeholder:text-faint max-sm:text-base"
              />
            </div>
          )}
          <div className="max-h-80 overflow-y-auto p-1">
            {sections.length === 0 && (
              <p className="px-2 py-6 text-center text-ui text-muted">Nothing matches</p>
            )}
            {sections.map((section) => (
              <div key={section.heading || "options"} role="group" aria-label={section.heading}>
                {section.heading && <div className="caption px-2 pb-1 pt-2">{section.heading}</div>}
                {section.chips.map((chip) => {
                  const checked = isOn(chip);
                  const count = counts?.get(chip.token);
                  return (
                    <button
                      key={chip.token}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      data-option={chip.token}
                      onClick={() => props.onChange(toggleToken(props.query, chip.token))}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 text-left text-ui leading-5 text-text outline-none hover:bg-raised focus:bg-raised pointer-coarse:py-2.5"
                    >
                      <span
                        aria-hidden="true"
                        className={[
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                          checked
                            ? "border-accent bg-accent text-white dark:text-background"
                            : "border-edge",
                        ].join(" ")}
                      >
                        {checked && <Icon name="check" className="h-3 w-3" />}
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate ${count === 0 && !checked ? "text-faint" : ""}`}
                      >
                        {chip.label}
                      </span>
                      {count !== undefined && (
                        <span className="pl-3 text-xs tabular-nums text-faint">{count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          {selected.length > 0 && (
            <div className="border-t border-border p-1">
              <button
                type="button"
                onClick={() =>
                  props.onChange(
                    removeTokens(
                      props.query,
                      facet.chips.map((chip) => chip.token),
                    ),
                  )
                }
                className="w-full cursor-pointer rounded px-2 py-1.5 text-center text-ui leading-5 text-muted outline-none hover:bg-raised hover:text-text focus:bg-raised focus:text-text"
              >
                Clear filters
              </button>
            </div>
          )}
        </>
      </Popover>
    </div>
  );
}

function SelectedBadge(props: { children: React.ReactNode }) {
  return (
    <span className="max-w-[11rem] truncate rounded bg-accent-surface px-1.5 py-0.5 text-xs font-medium leading-4 text-primary">
      {props.children}
    </span>
  );
}
