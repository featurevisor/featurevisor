import * as React from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";

import { fetchIndex } from "../api";
import { getCatalogBasePath } from "../basePath";
import type { CatalogIndex, CatalogManifest, EntityPath } from "../types";
import {
  decodeRouteSegment,
  encodeRouteSegment,
  entityLabels,
  entityPaths,
  entityPathToType,
  getBasePath,
  getEntityRoute,
} from "../entityTypes";
import { useCatalog } from "../context/CatalogContext";
import { Editable, useEditorialCommands } from "../editable";
import { GlobalSearch, type Command } from "./search";
import { KeyboardShortcuts } from "./shortcuts";
import { ScrollRestoration } from "./scrollRestoration";
import { Icon, KindIcon, type IconName, type Kind } from "./icons";
import { MENU_ITEM_CLASS, Popover, SelectMenu, useMenu } from "./menu";
import { usePresence } from "./presence";
import { TooltipLayer } from "./tooltip";
import { getThemePreference, setThemePreference, type ThemePreference } from "../theme";
import { useCatalogIndex } from "../useCatalogIndex";
import { recallListSearch } from "../listMemory";
import { readRecentEntities, watchRecentEntities, type RecentEntity } from "../recentEntities";
import { formatDate, formatFullTimestamp, formatTime, formatTimeWithSeconds } from "../dates";
import { getDeadlineClock, getProjectDeadlines } from "../metadata";
import { getRolloutFeatures, hasRolloutsPage } from "../rolloutState";

const DOCUMENTATION_URL = "https://featurevisor.com/docs/";
const SIDEBAR_STORAGE_KEY = "featurevisor-catalog:sidebar";

function hasDeadlines(index: CatalogIndex) {
  return Object.values(index.entities).some((rows) =>
    rows.some((entity) => !entity.archived && entity.deadlines?.length),
  );
}

function isEntityPath(value: string): value is EntityPath {
  return entityPaths.indexOf(value as EntityPath) !== -1;
}

function hasEntity(index: CatalogIndex, entityPath: EntityPath, entityKey: string) {
  const type = entityPathToType[entityPath];
  const entities = index.entities[type] || [];

  return entities.some((entity) => entity.key === entityKey);
}

/** The pages of a set beside its lists, which switching to another set stays on */
const SET_PAGES = new Set(["rollouts", "deadlines", "query", "history"]);

export async function getSetSwitchPath(pathname: string, nextSetKey: string) {
  const encodedSetKey = encodeRouteSegment(nextSetKey);
  const listMatch = pathname.match(/^\/sets\/[^/]+\/([^/]+)$/);

  if (listMatch && (isEntityPath(listMatch[1]) || SET_PAGES.has(listMatch[1]))) {
    return `/sets/${encodedSetKey}/${listMatch[1]}`;
  }

  const detailMatch = pathname.match(/^\/sets\/[^/]+\/([^/]+)\/([^/]+)(\/.*)?$/);

  if (detailMatch && isEntityPath(detailMatch[1])) {
    const entityPath = detailMatch[1];
    // useLocation keeps the URL encoding, unlike useParams which also restores encoded slashes.
    const entityKey = decodeRouteSegment(detailMatch[2]).replace(/%2F/g, "/");
    const suffix = detailMatch[3] || "";

    try {
      const index = await fetchIndex(nextSetKey);

      if (hasEntity(index, entityPath, entityKey)) {
        return `/sets/${encodedSetKey}/${entityPath}/${encodeRouteSegment(entityKey)}${suffix}`;
      }

      return `/sets/${encodedSetKey}/${entityPath}`;
    } catch {
      return `/sets/${encodedSetKey}/${entityPath}`;
    }
  }

  // An overview leads to an overview, and so does the page about every set
  return `/sets/${encodedSetKey}`;
}

function RepositoryIcon(props: { provider?: string; className?: string }) {
  const iconClassName = [
    "h-4 w-4 shrink-0 transition-colors",
    props.className || "fill-white/80",
  ].join(" ");

  if (props.provider === "github") {
    return (
      <svg aria-hidden="true" className={iconClassName} viewBox="0 0 16 16">
        <path d="M8 0C3.58 0 0 3.69 0 8.24c0 3.64 2.29 6.72 5.47 7.81.4.08.55-.18.55-.4 0-.2-.01-.86-.01-1.56-2.01.38-2.53-.5-2.69-.96-.09-.24-.48-.96-.82-1.15-.28-.16-.68-.55-.01-.56.63-.01 1.08.6 1.23.85.72 1.25 1.87.9 2.33.69.07-.54.28-.9.51-1.11-1.78-.21-3.64-.92-3.64-4.07 0-.9.31-1.64.82-2.22-.08-.21-.36-1.05.08-2.19 0 0 .67-.22 2.2.85A7.43 7.43 0 0 1 8 3.94c.68 0 1.36.09 2 .28 1.52-1.07 2.19-.85 2.19-.85.44 1.14.16 1.98.08 2.19.51.58.82 1.32.82 2.22 0 3.16-1.87 3.86-3.65 4.07.29.26.54.76.54 1.54 0 1.11-.01 2.01-.01 2.28 0 .22.15.48.55.4A8.13 8.13 0 0 0 16 8.24C16 3.69 12.42 0 8 0Z" />
      </svg>
    );
  }

  if (props.provider === "gitlab") {
    return (
      <svg aria-hidden="true" className={iconClassName} viewBox="0 0 24 24">
        <path d="m22.75 9.77-.03-.08-2.17-6.69a.57.57 0 0 0-.55-.39.58.58 0 0 0-.52.35l-1.47 4.48H5.99L4.52 2.96A.58.58 0 0 0 4 2.61a.57.57 0 0 0-.55.39L1.28 9.69l-.03.08a1.54 1.54 0 0 0 .51 1.73l.01.01 10.22 7.43 10.24-7.44.01-.01a1.54 1.54 0 0 0 .51-1.72Z" />
      </svg>
    );
  }

  if (props.provider === "bitbucket") {
    return (
      <svg aria-hidden="true" className={iconClassName} viewBox="0 0 24 24">
        <path d="M2.19 3.25a.77.77 0 0 0-.76.89l2.7 16.42a1.02 1.02 0 0 0 1 .86H18.9a1.02 1.02 0 0 0 1-.82l2.69-16.46a.77.77 0 0 0-.76-.89H2.19Zm13.36 10.71H9.46l-1.1-5.83h8.25l-1.06 5.83Z" />
      </svg>
    );
  }

  return null;
}

function isKnownRepositoryProvider(provider?: string) {
  return provider === "github" || provider === "gitlab" || provider === "bitbucket";
}

interface NavItem {
  to: string;
  kind: Kind;
  label: string;
  end: boolean;
  count?: number;
  /** A word beside the label, such as Beta for a page still settling */
  badge?: string;
}

/** The sidebar's links in their groups: the project, its definitions, and what reads across them */
function useNavGroups(setKey?: string): NavItem[][] {
  const { sets, counts, projectConfig } = useCatalog().manifest;
  const isAllSets = sets && !setKey;
  const { index } = useCatalogIndex(setKey, !isAllSets);
  // From the manifest as far as it goes, so nothing moves or appears once the index is here
  const known = counts[setKey || "root"] || index?.counts;
  const mapsRollouts = index
    ? !getRolloutFeatures(index).isTable
    : hasRolloutsPage(known?.feature || 0);
  const plansDeadlines = index ? hasDeadlines(index) : !!projectConfig.deadlineTypes;
  const basePath = getBasePath(setKey);

  if (isAllSets) {
    return [
      [{ to: "/", kind: "overview", label: "Overview", end: true }],
      [{ to: "/history", kind: "history", label: "History", end: false }],
    ];
  }

  return [
    [{ to: basePath || "/", kind: "overview", label: "Overview", end: true }],
    entityPaths.map((entityPath) => {
      const type = entityPathToType[entityPath];

      return {
        // Return to the list with the search and filters it was last left with.
        to: `${basePath}/${entityPath}${recallListSearch(setKey, entityPath)}`,
        kind: type,
        label: entityLabels[type].plural,
        count: known?.[type],
        end: false,
      };
    }),
    [
      // The overview of a small project says all that this page would
      ...(mapsRollouts
        ? [
            {
              to: `${basePath}/rollouts`,
              kind: "rollouts" as const,
              label: "Rollouts",
              end: false,
            },
          ]
        : []),
      // Only projects that plan deadlines get the page, counting those still open
      ...(plansDeadlines
        ? [
            {
              to: `${basePath}/deadlines`,
              kind: "deadlines" as const,
              label: "Deadlines",
              end: false,
              count: index
                ? getProjectDeadlines(index, getDeadlineClock()).filter(
                    (item) => item.status !== "done",
                  ).length
                : undefined,
            },
          ]
        : []),
      // Query is in beta, which the sidebar says beside it
      { to: `${basePath}/query`, kind: "query", label: "Query", end: false, badge: "Beta" },
      { to: `${basePath}/history`, kind: "history", label: "History", end: false },
    ],
  ];
}

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-accent";

function navItemClass(isActive: boolean, empty: boolean, collapsed: boolean) {
  return [
    "group flex h-7.5 items-center rounded-md text-ui transition-colors pointer-coarse:h-10",
    FOCUS_RING,
    collapsed ? "w-8 justify-center" : "gap-2.5 px-2",
    isActive ? "bg-raised font-medium text-text" : "text-muted hover:bg-raised/50 hover:text-text",
    // Sections with nothing in them stay reachable but recede.
    empty && !isActive ? "text-faint hover:text-text" : "",
  ].join(" ");
}

function SidebarNav(props: { setKey?: string; collapsed: boolean }) {
  const groups = useNavGroups(props.setKey);

  return (
    <nav aria-label="Catalog sections" className="space-y-5">
      {groups.map((items, group) => (
        <div key={group} className="space-y-px">
          {items.map((item) => (
            <NavLink
              key={item.kind}
              to={item.to}
              end={item.end}
              data-tip={props.collapsed ? item.label : undefined}
              data-tip-side="right"
              className={({ isActive }) =>
                navItemClass(isActive, item.count === 0, props.collapsed)
              }
            >
              {({ isActive }) => (
                <>
                  <KindIcon
                    kind={item.kind}
                    light={isActive ? "on" : undefined}
                    className={`h-4 w-4 ${isActive ? "text-muted" : "text-faint group-hover:text-muted"}`}
                  />
                  <span className={props.collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>
                    {item.label}
                  </span>
                  {!props.collapsed && Boolean(item.count) && (
                    <span className="text-xs font-normal tabular-nums text-faint">
                      {item.count}
                    </span>
                  )}
                  {!props.collapsed && item.badge && (
                    <span className="text-xs font-normal text-faint">{item.badge}</span>
                  )}
                </>
              )}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** How many of the definitions viewed last the sidebar keeps at hand */
const RECENT_LIMIT = 5;

/** The definitions this reader opened last, as a way back to what they are working on */
function RecentlyViewed(props: { setKey?: string }) {
  const { index } = useCatalogIndex(props.setKey);
  const [recent, setRecent] = React.useState<RecentEntity[]>(readRecentEntities);

  React.useEffect(() => watchRecentEntities(() => setRecent(readRecentEntities())), []);

  const items = recent
    .filter((item) => (item.set || undefined) === props.setKey)
    .filter((item) => index?.entities[item.type]?.some((entity) => entity.key === item.key))
    .slice(0, RECENT_LIMIT);

  if (items.length === 0) return null;

  return (
    <section aria-label="Recently viewed" className="mt-6">
      <h2 className="caption mb-1.5 px-2">Recently viewed</h2>
      <ul className="space-y-px">
        {items.map((item) => (
          <li key={`${item.type}:${item.key}`}>
            <NavLink
              to={getEntityRoute(item.type, item.key, props.setKey)}
              data-tip={item.key}
              data-tip-side="right"
              data-tip-cut=""
              className={({ isActive }) =>
                `group flex h-7.5 items-center gap-2.5 rounded-md px-2 text-ui transition-colors pointer-coarse:h-10 ${FOCUS_RING} ${
                  isActive ? "text-text" : "text-muted hover:bg-raised/50 hover:text-text"
                }`
              }
            >
              <KindIcon kind={item.type} className="h-4 w-4 text-faint group-hover:text-muted" />
              <span className="min-w-0 flex-1 truncate">{item.key}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What watch mode is doing, while it is not simply done */
function describeProgress({ dev }: CatalogManifest, stopped: boolean) {
  if (stopped) return "Watch mode has stopped";
  if (dev?.error) return "Could not read the project";
  if (dev?.pending?.includes("definitions")) return "Reading definitions…";
  if (dev?.pending?.includes("history")) return "Reading Git history…";
  if (dev?.pending?.length) return "Building datafiles…";
  return dev?.updating ? "Refreshing…" : undefined;
}

/** Where to read more, and how fresh this Catalog is */
function SidebarFooter(props: { collapsed: boolean }) {
  const { manifest, live, stopped } = useCatalog();
  const progress = describeProgress(manifest, stopped);
  // Watch mode re-exports on every change, so name the refresh to the second.
  const exportedTime = (live ? formatTimeWithSeconds : formatTime)(manifest.generatedAt);

  return (
    <footer>
      <a
        href={DOCUMENTATION_URL}
        target="_blank"
        rel="noreferrer"
        data-tip={props.collapsed ? "Documentation" : undefined}
        data-tip-side="right"
        className={navItemClass(false, false, props.collapsed)}
      >
        <Icon name="book" className="h-4 w-4 text-faint group-hover:text-muted" />
        <span className={props.collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>
          Documentation
          <span className="sr-only"> on featurevisor.com (opens in a new tab)</span>
        </span>
        {!props.collapsed && (
          <Icon name="external" className="h-3.5 w-3.5 text-faint group-hover:text-muted" />
        )}
      </a>
      {!props.collapsed && (
        <p className="mt-2 px-2 text-xs leading-4 text-faint" aria-live="polite">
          {progress ?? (
            <time
              dateTime={manifest.generatedAt}
              data-tip={formatFullTimestamp(manifest.generatedAt)}
              data-tip-align="start"
            >
              <span className="whitespace-nowrap">
                {live ? "Refreshed" : "Generated"} {formatDate(manifest.generatedAt)}
              </span>
              {exportedTime && <span className="whitespace-nowrap">, {exportedTime}</span>}
            </time>
          )}
        </p>
      )}
    </footer>
  );
}

function Logo(props: { collapsed?: boolean }) {
  return (
    <Link
      to="/"
      aria-label="Featurevisor Catalog home"
      className={`flex min-w-0 items-center gap-2 rounded-md pointer-coarse:h-10 ${FOCUS_RING}`}
    >
      <img
        src={`${getCatalogBasePath()}favicon.png`}
        alt=""
        width={26}
        height={26}
        className="h-[26px] w-[26px] shrink-0 object-contain"
        decoding="async"
      />
      {!props.collapsed && (
        <img
          src={`${getCatalogBasePath()}logo-text.png`}
          alt=""
          className="h-auto max-h-[11px] min-w-0 shrink object-contain object-left"
          decoding="async"
        />
      )}
    </Link>
  );
}

const ALL_SETS = "All sets";

/** Which of the project's sets the page is about, before where in it the page sits */
function SetSwitcher(props: { currentSetKey?: string }) {
  const { manifest } = useCatalog();
  const location = useLocation();
  const navigate = useNavigate();
  // In the exported order, which follows the project's promotion flows
  const { setKeys, counts } = manifest;
  const selectedSetKey = props.currentSetKey || "";

  if (!manifest.sets || setKeys.length === 0) {
    return null;
  }

  return (
    <>
      <SelectMenu
        label="Switch catalog set"
        icon="set"
        value={selectedSetKey}
        options={[
          { value: "", label: ALL_SETS },
          ...setKeys.map((setKey) => ({
            value: setKey,
            label: setKey,
            detail: counts[setKey] && (
              <span className="text-xs tabular-nums text-faint">
                {counts[setKey].feature ?? 0}
                <span className="sr-only"> features</span>
              </span>
            ),
          })),
        ]}
        onChange={async (setKey) =>
          navigate(setKey ? await getSetSwitchPath(location.pathname, setKey) : "/")
        }
        containerClassName="max-w-[60%] shrink-0 sm:max-w-64"
        className="px-2 font-medium text-text hover:bg-raised aria-expanded:bg-raised"
        menuClassName="min-w-56 max-w-[min(20rem,calc(100vw-1rem))]"
      />
      <BreadcrumbSlash className="ml-1 mr-2.5" />
    </>
  );
}

function SidebarContent(props: { setKey?: string; collapsed: boolean }) {
  const { sets } = useCatalog().manifest;
  // Definitions belong to a set, where a project keeps sets apart
  const showRecent = !props.collapsed && (!sets || Boolean(props.setKey));

  return (
    <>
      {/* It scrolls down only, which leaves a sideways swipe to the drawer around it */}
      <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto px-3 pb-6 pt-3 [scrollbar-width:thin]">
        <SidebarNav setKey={props.setKey} collapsed={props.collapsed} />
        {showRecent && <Editable kind="unsaved" setKey={props.setKey} />}
        {showRecent && <RecentlyViewed setKey={props.setKey} />}
      </div>
      <div className="border-t border-border p-3">
        <SidebarFooter collapsed={props.collapsed} />
      </div>
    </>
  );
}

/** As long as the drawer takes to slide out: see `drawer` in the stylesheet */
const DRAWER_LEAVE = 180;

/** A drawer follows the finger, and goes when it was thrown or pulled most of the way out */
function useSwipeAway(panelRef: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const drag = React.useRef<{
    /** The finger that started it, which another one does not take over */
    finger: number;
    x: number;
    at: number;
    moved: number;
    following: boolean;
  }>(null);

  function release(event: React.PointerEvent) {
    const current = drag.current;
    const panel = panelRef.current;
    if (current?.finger !== event.pointerId) return;
    drag.current = null;
    if (!current.following || !panel) return;
    delete panel.dataset.dragging;
    panel.style.transform = "";
    const speed = current.moved / Math.max(1, event.timeStamp - current.at);
    if (event.type === "pointerup" && (speed > 0.3 || current.moved > panel.offsetWidth * 0.4)) {
      onClose();
    }
  }

  return {
    onPointerDown(event: React.PointerEvent) {
      if (event.pointerType !== "touch" || drag.current) return;
      drag.current = {
        finger: event.pointerId,
        x: event.clientX,
        at: event.timeStamp,
        moved: 0,
        following: false,
      };
    },
    onPointerMove(event: React.PointerEvent) {
      const current = drag.current;
      const panel = panelRef.current;
      if (current?.finger !== event.pointerId || !panel) return;
      current.moved = Math.max(0, current.x - event.clientX);
      if (!current.following) {
        // Under this it is still a tap
        if (current.moved < 8) return;
        current.following = true;
        panel.setPointerCapture?.(event.pointerId);
        panel.dataset.dragging = "true";
      }
      panel.style.transform = `translateX(${-current.moved}px)`;
    },
    onPointerUp: release,
    onPointerCancel: release,
  };
}

/** The sidebar over the page, for screens too narrow to keep it beside the page */
function SidebarDrawer(props: { setKey?: string; open: boolean; onClose: () => void }) {
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const { open, onClose } = props;
  const { present } = usePresence(open, DRAWER_LEAVE);
  const swipe = useSwipeAway(panelRef, onClose);

  React.useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const { overflow } = document.documentElement.style;
    panelRef.current?.focus({ preventScroll: true });
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = overflow;
      opener?.focus?.();
    };
  }, [open]);

  if (!present) return null;

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    // Tab stays inside, as the page behind is covered
    const items = [
      ...(panelRef.current?.querySelectorAll<HTMLElement>("a[href], button, select") || []),
    ];
    const edge = event.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement === edge || (event.shiftKey && event.target === panelRef.current)) {
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0])?.focus();
    }
  }

  return (
    <div className="fixed inset-0 z-50 lg:hidden" inert={!open} onKeyDown={onKeyDown}>
      <div
        data-open={open}
        className="drawer-backdrop absolute inset-0 bg-black/50"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role={open ? "dialog" : "presentation"}
        aria-modal={open}
        aria-label="Catalog navigation"
        tabIndex={-1}
        data-theme="dark"
        data-open={open}
        className="drawer absolute inset-y-0 left-0 flex w-72 max-w-[85vw] touch-pan-y flex-col bg-background text-text shadow-pop outline-none"
        {...swipe}
      >
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 pl-[1.1875rem] pr-3">
          <Logo />
          <IconButton icon="close" label="Close navigation" onClick={onClose} />
        </div>
        <SidebarContent setKey={props.setKey} collapsed={false} />
      </div>
    </div>
  );
}

const ICON_BUTTON_CLASS = `pressable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-text pointer-coarse:h-10 pointer-coarse:w-10 ${FOCUS_RING}`;

const IconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: IconName;
    label: string;
    /** The key that does the same */
    shortcut?: string;
  }
>(function IconButton({ icon, label, shortcut, className = "", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-keyshortcuts={shortcut}
      data-tip={label}
      data-tip-keys={shortcut}
      data-tip-side="bottom"
      className={`${ICON_BUTTON_CLASS} cursor-pointer ${className}`}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
});

const THEMES: Array<{ value: ThemePreference; label: string; icon: IconName }> = [
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "system", label: "System", icon: "monitor" },
];

/** Dark, light or as the system says. The choice is remembered in this browser only. */
function ThemeMenu(props: {
  preference: ThemePreference;
  onChange: (preference: ThemePreference) => void;
}) {
  const { preference } = props;
  const menu = useMenu("Theme");
  const current = THEMES.find((theme) => theme.value === preference) || THEMES[0];

  return (
    <div ref={menu.containerRef} className="relative">
      <IconButton
        {...menu.buttonProps}
        icon={current.icon}
        label={`Theme: ${current.label.toLowerCase()}`}
        className="aria-expanded:bg-raised aria-expanded:text-text"
      />
      <Popover {...menu.menuProps} align="right" className="w-36 p-1">
        {menu.open &&
          THEMES.map((theme) => (
            <button
              key={theme.value}
              type="button"
              role="menuitemradio"
              aria-checked={preference === theme.value}
              tabIndex={-1}
              onClick={() => {
                props.onChange(theme.value);
                menu.close(true);
              }}
              className={`${MENU_ITEM_CLASS} aria-checked:text-text`}
            >
              <Icon name={theme.icon} className="h-4 w-4 text-faint" />
              <span className="flex-1">{theme.label}</span>
              {preference === theme.value && (
                <Icon name="check" className="h-3.5 w-3.5 text-accent" />
              )}
            </button>
          ))}
      </Popover>
    </div>
  );
}

/** `owner/name` from a repository's address, which tells one Catalog from another at a glance */
function getRepositoryName(url: string) {
  const [, path] = url.match(/^[a-z]+:\/\/[^/]+\/(.+?)(?:\.git)?\/?$/i) || [];
  return path;
}

function RepositoryLink() {
  const { manifest } = useCatalog();
  const links = manifest.links;

  if (!links?.repository || !isKnownRepositoryProvider(links.provider)) return null;

  const name = getRepositoryName(links.repository);
  return (
    <a
      href={links.repository}
      target="_blank"
      rel="noreferrer"
      data-tip={name ?? "Repository"}
      data-tip-side="bottom"
      className={ICON_BUTTON_CLASS}
      aria-label={`Open ${links.provider}${name ? ` repository ${name}` : ""}`}
    >
      <RepositoryIcon provider={links.provider} className="fill-current" />
    </a>
  );
}

const PAGE_LABELS: Record<string, string> = {
  rollouts: "Rollouts",
  deadlines: "Deadlines",
  query: "Query",
  history: "History",
};

/** Between where a page sits and what it is about, after the set and after the section alike */
function BreadcrumbSlash(props: { className?: string }) {
  return (
    <span aria-hidden="true" className={`shrink-0 text-ui text-faint ${props.className || ""}`}>
      /
    </span>
  );
}

/** Where the page sits: its section, and the definition it is about, which stays named on scroll */
function Breadcrumbs(props: { setKey?: string }) {
  const location = useLocation();
  const basePath = getBasePath(props.setKey);
  const segments = location.pathname.split("/").filter(Boolean);
  const [section, key] = props.setKey ? segments.slice(2) : segments;
  const label = isEntityPath(section || "")
    ? entityLabels[entityPathToType[section as EntityPath]].plural
    : PAGE_LABELS[section || ""];

  if (!label) {
    return <span className="block truncate text-ui font-medium text-text">Overview</span>;
  }

  // useLocation keeps the URL encoding, unlike useParams which also restores encoded slashes.
  const entityKey = key && decodeRouteSegment(key).replace(/%2F/g, "/");
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-2 text-ui">
        <li className={entityKey ? "hidden shrink-0 sm:block" : "min-w-0 truncate"}>
          {entityKey ? (
            <Link
              to={`${basePath}/${section}`}
              className={`rounded text-muted transition-colors hover:text-text ${FOCUS_RING}`}
            >
              {label}
            </Link>
          ) : (
            <span className="font-medium text-text">{label}</span>
          )}
        </li>
        {entityKey && (
          <>
            <li aria-hidden="true" className="hidden sm:block">
              <BreadcrumbSlash />
            </li>
            <li
              className="min-w-0 truncate font-medium text-text"
              data-tip={entityKey}
              data-tip-side="bottom"
              data-tip-cut=""
            >
              {entityKey}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}

function readCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "collapsed";
  } catch {
    return false;
  }
}

/**
 * The hairline around the page and its rounded corner. The corner belongs to the top bar and is
 * cut out of its colour, so the page scrolls beneath it.
 */
function PageEdge() {
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full h-2.5">
      <span
        className="absolute left-0 h-2.5 w-2.5 max-lg:hidden"
        style={{
          background:
            "radial-gradient(circle at 100% 100%, transparent 9px, var(--mv-color-border) 9.5px, var(--mv-color-border) 10px, var(--mv-color-background) 10.5px)",
        }}
      />
      <span className="absolute left-0 right-0 h-px bg-border lg:left-2.5" />
    </span>
  );
}

/**
 * Why the project could not be read: in place of a first Catalog, and beside the last one after
 * that, in a corner where it is seen from anywhere on the page and moves nothing
 */
function ProjectError(props: { children: React.ReactNode }) {
  const { dev } = useCatalog().manifest;
  if (!dev?.error) return props.children;
  const first = dev.pending?.includes("definitions");
  const explanation = (
    <div
      role="alert"
      className={`px-4 py-3 text-ui leading-5 text-text ${
        first
          ? "page-mx mt-7 rounded-lg bg-danger/8"
          : "project-error fixed bottom-4 right-4 z-50 w-120 max-w-[calc(100vw-2rem)] rounded-lg bg-elevated shadow-pop"
      }`}
    >
      <p className="font-medium">The project could not be read</p>
      <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-5 text-danger [overflow-wrap:anywhere]">
        {dev.error}
      </p>
      <p className="mt-1.5 text-muted">
        {first
          ? "The Catalog appears once this is fixed."
          : "The last Catalog stays until this is fixed."}
      </p>
    </div>
  );

  return first ? (
    explanation
  ) : (
    <>
      {props.children}
      {explanation}
    </>
  );
}

export function AppShell(props: { children: React.ReactNode }) {
  const { manifest } = useCatalog();
  const location = useLocation();
  const setKeyMatch = location.pathname.match(/^\/sets\/([^/]+)/);
  const setKey = setKeyMatch ? decodeRouteSegment(setKeyMatch[1]) : undefined;
  const [collapsed, setCollapsed] = React.useState(readCollapsed);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const closeDrawer = React.useCallback(() => setDrawerOpen(false), []);

  // Choosing a page in the drawer shows it
  React.useEffect(() => setDrawerOpen(false), [location.pathname]);

  function toggleSidebar() {
    setCollapsed(!collapsed);
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "open" : "collapsed");
    } catch {
      // Without storage the choice lasts for this page view.
    }
  }

  const [theme, setTheme] = React.useState<ThemePreference>(() => getThemePreference());
  const chooseTheme = React.useCallback((preference: ThemePreference) => {
    setThemePreference(preference);
    setTheme(preference);
  }, []);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const navigate = useNavigate();
  const editorialCommands = useEditorialCommands(setKey);
  // The palette lists these only while it is open, so they need no memo of their own
  const commands: Command[] = [
    ...editorialCommands,
    ...(manifest.sets && setKey && manifest.setKeys.length > 1
      ? [{ label: "Show all sets", icon: "arrowRight" as const, run: () => navigate("/") }]
      : []),
    ...manifest.setKeys
      .filter((key) => key !== setKey)
      .map((key) => ({
        label: `Switch to set ${key}`,
        icon: "arrowRight" as const,
        run: () => {
          getSetSwitchPath(location.pathname, key).then((path) => navigate(path));
        },
      })),
    ...THEMES.filter((item) => item.value !== theme).map((item) => ({
      label: `Theme: ${item.label.toLowerCase()}`,
      icon: item.icon,
      run: () => chooseTheme(item.value),
    })),
    {
      label: collapsed ? "Expand the sidebar" : "Collapse the sidebar",
      icon: "sidebar",
      keys: ["["],
      run: toggleSidebar,
    },
    {
      label: "Keyboard shortcuts",
      icon: "keyboard",
      keys: ["?"],
      run: () => setShortcutsOpen(true),
    },
    {
      label: "Documentation",
      icon: "book",
      run: () => window.open(DOCUMENTATION_URL, "_blank", "noreferrer"),
    },
  ];

  return (
    <div className="min-h-screen">
      <a
        href="#main-content"
        onClick={(event) => {
          // Move focus directly: in hash router mode the fragment is the route itself.
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-elevated focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-text focus:shadow-pop"
      >
        Skip to content
      </a>
      <KeyboardShortcuts
        setKey={setKey}
        onToggleSidebar={toggleSidebar}
        open={shortcutsOpen}
        setOpen={setShortcutsOpen}
      />
      <ScrollRestoration />

      {/* The sidebar and the top bar stay dark in the light theme, and only the page changes */}
      <aside
        data-theme="dark"
        className={`fixed inset-y-0 left-0 z-40 hidden flex-col bg-background text-text lg:flex ${collapsed ? "w-14" : "w-60"}`}
      >
        <div
          className={`flex h-13 shrink-0 items-center ${collapsed ? "justify-center" : "px-[1.1875rem]"}`}
        >
          <Logo collapsed={collapsed} />
        </div>
        <SidebarContent setKey={setKey} collapsed={collapsed} />
      </aside>
      <SidebarDrawer setKey={setKey} open={drawerOpen} onClose={closeDrawer} />
      <TooltipLayer />

      <div className={collapsed ? "lg:pl-14" : "lg:pl-60"}>
        <header
          data-theme="dark"
          className="sticky top-0 z-30 flex h-13 items-center gap-1 bg-background px-2 text-text sm:pr-3"
        >
          <IconButton
            icon="menu"
            label="Open navigation"
            className="lg:hidden"
            onClick={() => setDrawerOpen(true)}
          />
          <IconButton
            icon={collapsed ? "rail" : "sidebar"}
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            shortcut="["
            aria-expanded={!collapsed}
            className="max-lg:hidden"
            onClick={toggleSidebar}
          />
          <div className="ml-1 mr-2 flex min-w-0 flex-1 items-center">
            <SetSwitcher currentSetKey={setKey} />
            <Breadcrumbs setKey={setKey} />
          </div>
          <GlobalSearch commands={commands} />
          <ThemeMenu preference={theme} onChange={chooseTheme} />
          <RepositoryLink />
          <PageEdge />
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          // Clip rather than hide overflow, so the tab bar can stick to the viewport.
          className="min-h-[calc(100vh-3.25rem)] overflow-clip bg-surface pb-16 outline-none dark:lg:border-l dark:lg:border-border"
        >
          <ProjectError>{props.children}</ProjectError>
        </main>
      </div>
    </div>
  );
}
