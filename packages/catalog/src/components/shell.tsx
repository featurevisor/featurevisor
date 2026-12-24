import * as React from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";

import { fetchIndex } from "../api";
import { getCatalogBasePath } from "../basePath";
import type { CatalogIndex, EntityPath } from "../types";
import {
  decodeRouteSegment,
  encodeRouteSegment,
  entityLabels,
  entityPaths,
  entityPathToType,
  getBasePath,
  getEntityRoute,
  sortSetKeys,
} from "../entityTypes";
import { useCatalog } from "../context/CatalogContext";
import { GlobalSearch } from "./search";
import { KeyboardShortcuts } from "./shortcuts";
import { ScrollRestoration } from "./scrollRestoration";
import { Icon, KindIcon, type IconName, type Kind } from "./icons";
import { getThemePreference, setThemePreference, type ThemePreference } from "../theme";
import { useCatalogIndex } from "../useCatalogIndex";
import { recallListSearch } from "../listMemory";
import { readRecentEntities, watchRecentEntities, type RecentEntity } from "../recentEntities";
import { formatDate, formatFullTimestamp, formatTime, formatTimeWithSeconds } from "../dates";
import { getDeadlineClock, getProjectDeadlines } from "../metadata";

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

export async function getSetSwitchPath(pathname: string, nextSetKey: string) {
  const encodedSetKey = encodeRouteSegment(nextSetKey);
  const listMatch = pathname.match(/^\/sets\/[^/]+\/([^/]+)$/);

  if (listMatch && isEntityPath(listMatch[1])) {
    return `/sets/${encodedSetKey}/${listMatch[1]}`;
  }

  if (pathname.match(/^\/sets\/[^/]+\/history$/)) {
    return `/sets/${encodedSetKey}/history`;
  }

  if (pathname.match(/^\/sets\/[^/]+\/deadlines$/)) {
    return `/sets/${encodedSetKey}/deadlines`;
  }

  if (pathname.match(/^\/sets\/[^/]+\/query$/)) {
    return `/sets/${encodedSetKey}/query`;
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

  return `/sets/${encodedSetKey}/features`;
}

function RepositoryIcon(props: { provider?: string; className?: string }) {
  const iconClassName = [
    "h-5 w-5 shrink-0 transition-colors",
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
  const { index } = useCatalogIndex(setKey);
  const basePath = getBasePath(setKey);

  return [
    [{ to: basePath || "/", kind: "overview", label: "Overview", end: true }],
    entityPaths.map((entityPath) => {
      const type = entityPathToType[entityPath];

      return {
        // Return to the list with the search and filters it was last left with.
        to: `${basePath}/${entityPath}${recallListSearch(setKey, entityPath)}`,
        kind: type,
        label: entityLabels[type].plural,
        count: index?.counts[type],
        end: false,
      };
    }),
    [
      // Only projects that plan deadlines get the page, counting those still open
      ...(index && hasDeadlines(index)
        ? [
            {
              to: `${basePath}/deadlines`,
              kind: "deadlines" as const,
              label: "Deadlines",
              end: false,
              count: getProjectDeadlines(index, getDeadlineClock()).filter(
                (item) => item.status !== "done",
              ).length,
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
    "group flex h-9 items-center rounded-full text-[13.5px] font-medium transition-colors",
    FOCUS_RING,
    collapsed ? "w-10 justify-center" : "gap-3 px-3",
    isActive ? "bg-chrome text-text" : "text-muted hover:bg-chrome/60 hover:text-text",
    // Sections with nothing in them stay reachable but recede.
    empty && !isActive ? "opacity-45 hover:opacity-100" : "",
  ].join(" ");
}

function SidebarNav(props: { setKey?: string; collapsed: boolean }) {
  const groups = useNavGroups(props.setKey);

  return (
    <nav aria-label="Catalog sections" className="space-y-4">
      {groups.map((items, group) => (
        <div key={group} className="space-y-0.5">
          {items.map((item) => (
            <NavLink
              key={item.kind}
              to={item.to}
              end={item.end}
              title={props.collapsed ? item.label : undefined}
              className={({ isActive }) =>
                navItemClass(isActive, item.count === 0, props.collapsed)
              }
            >
              {({ isActive }) => (
                <>
                  <KindIcon
                    kind={item.kind}
                    hue={isActive}
                    className={`h-[18px] w-[18px] ${isActive ? "" : "text-faint group-hover:text-muted"}`}
                  />
                  <span className={props.collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>
                    {item.label}
                  </span>
                  {!props.collapsed && typeof item.count === "number" && (
                    <span className="text-xs tabular-nums text-faint">{item.count}</span>
                  )}
                  {!props.collapsed && item.badge && (
                    <span className="rounded-full bg-chrome px-1.5 py-0.5 text-[10px] font-semibold leading-3 text-muted ring-1 ring-inset ring-border">
                      {item.badge}
                    </span>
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
      <h2 className="mb-1 px-3 text-xs font-medium text-faint">Recently viewed</h2>
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li key={`${item.type}:${item.key}`}>
            <NavLink
              to={getEntityRoute(item.type, item.key, props.setKey)}
              title={`${entityLabels[item.type].singular} ${item.key}`}
              className={({ isActive }) =>
                `group flex h-8 items-center gap-3 rounded-full px-3 text-[13px] transition-colors ${FOCUS_RING} ${
                  isActive ? "text-text" : "text-muted hover:bg-chrome/60 hover:text-text"
                }`
              }
            >
              <span className="flex w-[18px] shrink-0 justify-center">
                <KindIcon kind={item.type} hue className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1 truncate">{item.key}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where to read more, and how fresh this Catalog is */
function SidebarFooter(props: { collapsed: boolean }) {
  const { manifest, live } = useCatalog();
  // Watch mode re-exports on every change, so name the refresh to the second.
  const exportedTime = (live ? formatTimeWithSeconds : formatTime)(manifest.generatedAt);

  if (props.collapsed) {
    return (
      <a
        href={DOCUMENTATION_URL}
        target="_blank"
        rel="noreferrer"
        title="Documentation on featurevisor.com"
        className={`flex h-10 w-10 items-center justify-center rounded-full text-muted transition-colors hover:bg-chrome/60 hover:text-text ${FOCUS_RING}`}
      >
        <Icon name="book" className="h-[18px] w-[18px]" />
        <span className="sr-only">Documentation on featurevisor.com (opens in a new tab)</span>
      </a>
    );
  }

  return (
    <footer>
      <a
        href={DOCUMENTATION_URL}
        target="_blank"
        rel="noreferrer"
        className={`group flex items-center gap-3 rounded-2xl bg-chrome/45 p-3 transition-colors hover:bg-chrome ${FOCUS_RING}`}
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-chrome text-muted transition-colors group-hover:text-accent">
          <Icon name="book" className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold leading-5 text-text">Documentation</span>
          <span className="block truncate text-xs leading-4 text-faint">featurevisor.com</span>
        </span>
        <Icon
          name="external"
          className="h-4 w-4 text-faint transition-transform group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-text"
        />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      <p className="mt-2.5 px-3 text-[11px] leading-4 text-faint">
        <time dateTime={manifest.generatedAt} title={formatFullTimestamp(manifest.generatedAt)}>
          {live ? "Refreshed" : "Generated"} on {formatDate(manifest.generatedAt)}
          {exportedTime && ` at ${exportedTime}`}
        </time>
      </p>
    </footer>
  );
}

function Logo(props: { collapsed?: boolean }) {
  return (
    <Link
      to="/"
      aria-label="Featurevisor Catalog home"
      className={`flex min-w-0 items-center gap-2.5 rounded-lg ${FOCUS_RING}`}
    >
      <img
        src={`${getCatalogBasePath()}favicon.png`}
        alt=""
        width={28}
        height={28}
        className="h-7 w-7 shrink-0 object-contain"
        decoding="async"
      />
      {!props.collapsed && (
        <img
          src={`${getCatalogBasePath()}logo-text.png`}
          alt=""
          // The wordmark is white, which the light theme turns to ink
          className="h-auto max-h-3 min-w-0 shrink object-contain object-left opacity-90 brightness-0 dark:brightness-100"
          decoding="async"
        />
      )}
    </Link>
  );
}

function SetSwitcher(props: { currentSetKey?: string }) {
  const { manifest } = useCatalog();
  const location = useLocation();
  const navigate = useNavigate();
  const setSelectId = React.useId();
  const setKeys = sortSetKeys(manifest.setKeys);
  const selectedSetKey = props.currentSetKey || setKeys[0] || "";

  if (!manifest.sets || manifest.setKeys.length === 0) {
    return null;
  }

  return (
    // The select covers the whole control, so a click anywhere on it opens the list
    <label
      htmlFor={setSelectId}
      className="relative mb-4 flex h-11 items-center gap-2.5 rounded-xl bg-chrome/60 px-3 transition-colors hover:bg-chrome focus-within:ring-2 focus-within:ring-accent"
    >
      <span className="text-xs text-faint">Set</span>
      <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-text">
        {selectedSetKey}
      </span>
      <Icon name="chevronDown" className="h-4 w-4 text-faint" />
      <select
        id={setSelectId}
        value={selectedSetKey}
        onChange={async (event) => {
          navigate(await getSetSwitchPath(location.pathname, event.target.value));
        }}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 [&>option]:bg-surface [&>option]:text-text"
        aria-label="Switch catalog set"
      >
        {setKeys.map((setKey) => (
          <option key={setKey} value={setKey}>
            {setKey}
          </option>
        ))}
      </select>
    </label>
  );
}

function SidebarContent(props: { setKey?: string; showNav: boolean; collapsed: boolean }) {
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-2 [scrollbar-width:thin]">
        {!props.collapsed && <SetSwitcher currentSetKey={props.setKey} />}
        {props.showNav && <SidebarNav setKey={props.setKey} collapsed={props.collapsed} />}
        {props.showNav && !props.collapsed && <RecentlyViewed setKey={props.setKey} />}
      </div>
      <div className={`px-3 pb-4 pt-2`}>
        <SidebarFooter collapsed={props.collapsed} />
      </div>
    </>
  );
}

/** The sidebar over the page, for screens too narrow to keep it beside the page */
function SidebarDrawer(props: { setKey?: string; showNav: boolean; onClose: () => void }) {
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const { onClose } = props;

  React.useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const { overflow } = document.documentElement.style;
    closeRef.current?.focus();
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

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
    if (document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0])?.focus();
    }
  }

  return (
    <div className="fixed inset-0 z-50 lg:hidden" onKeyDown={onKeyDown}>
      <div
        className="absolute inset-0 bg-black/35 dark:bg-black/55 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Catalog navigation"
        className="absolute inset-y-0 left-0 flex w-[17.5rem] max-w-[85vw] flex-col bg-background shadow-pop"
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 pl-5 pr-3">
          <Logo />
          <IconButton ref={closeRef} icon="close" label="Close navigation" onClick={onClose} />
        </div>
        <SidebarContent setKey={props.setKey} showNav={props.showNav} collapsed={false} />
        <div className="px-3 pb-4 sm:hidden">
          <ThemeSwitch wide />
        </div>
      </div>
    </div>
  );
}

const IconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }
>(function IconButton({ icon, label, className = "", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-chrome/70 hover:text-text ${FOCUS_RING} ${className}`}
      {...rest}
    >
      <Icon name={icon} className="h-[18px] w-[18px]" />
    </button>
  );
});

const THEMES: Array<{ value: ThemePreference; label: string; icon: IconName }> = [
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "system", label: "System", icon: "monitor" },
];

/** Dark, light or as the system says. The choice is remembered in this browser only. */
function ThemeSwitch(props: { wide?: boolean }) {
  const [preference, setPreference] = React.useState<ThemePreference>(() => getThemePreference());

  return (
    <div
      role="group"
      aria-label="Theme"
      className={`rounded-full bg-chrome/45 p-0.5 ${props.wide ? "flex" : "inline-flex"}`}
    >
      {THEMES.map((theme) => {
        const active = preference === theme.value;
        return (
          <button
            key={theme.value}
            type="button"
            aria-pressed={active}
            aria-label={`${theme.label} theme`}
            title={`${theme.label} theme`}
            onClick={() => {
              setThemePreference(theme.value);
              setPreference(theme.value);
            }}
            className={[
              "inline-flex h-8 cursor-pointer items-center justify-center rounded-full transition-colors",
              FOCUS_RING,
              props.wide ? "flex-1" : "w-8",
              active
                ? "bg-surface text-text shadow-soft dark:bg-slate-200"
                : "text-faint hover:text-text",
            ].join(" ")}
          >
            <Icon name={theme.icon} className="h-4 w-4" />
          </button>
        );
      })}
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
      title={name}
      className={`group inline-flex h-9 shrink-0 items-center gap-2 rounded-full px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-chrome/70 hover:text-text ${FOCUS_RING}`}
      aria-label={`Open ${links.provider}${name ? ` repository ${name}` : ""}`}
    >
      <RepositoryIcon provider={links.provider} className="fill-current" />
      {name && <span className="hidden max-w-52 truncate 2xl:inline">{name}</span>}
    </a>
  );
}

const PAGE_LABELS: Record<string, string> = {
  deadlines: "Deadlines",
  query: "Query",
  history: "History",
};

/** Where the page sits: its section, and the definition it is about, which stays named on scroll */
function Breadcrumbs(props: { setKey?: string }) {
  const location = useLocation();
  const basePath = getBasePath(props.setKey);
  const segments = location.pathname.split("/").filter(Boolean);
  const [section, key] = props.setKey ? segments.slice(2) : segments;
  const label = isEntityPath(section || "")
    ? entityLabels[entityPathToType[section as EntityPath]].plural
    : PAGE_LABELS[section || ""];

  if (!label) return <span className="truncate text-[13.5px] font-medium text-text">Overview</span>;

  // useLocation keeps the URL encoding, unlike useParams which also restores encoded slashes.
  const entityKey = key && decodeRouteSegment(key).replace(/%2F/g, "/");
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
        <li className={entityKey ? "hidden shrink-0 sm:block" : "min-w-0 truncate"}>
          {entityKey ? (
            <Link
              to={`${basePath}/${section}`}
              className={`rounded font-medium text-faint transition-colors hover:text-text ${FOCUS_RING}`}
            >
              {label}
            </Link>
          ) : (
            <span className="font-medium text-text">{label}</span>
          )}
        </li>
        {entityKey && (
          <>
            <li aria-hidden="true" className="hidden text-faint sm:block">
              <Icon name="chevronRight" className="h-3.5 w-3.5" />
            </li>
            <li className="min-w-0 truncate font-medium text-text" title={entityKey}>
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
 * The top bar's lower corner, cut out of the canvas, so the panel keeps its rounded corner
 * while the page scrolls beneath it.
 */
function PanelCorner(props: { side: "left" | "right"; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute top-full h-5 w-5 ${props.side === "left" ? "left-0" : "right-0"} ${props.className || ""}`}
      style={{
        background: `radial-gradient(circle at ${props.side === "left" ? "100%" : "0"} 100%, transparent 19.5px, var(--mv-color-background) 20px)`,
      }}
    />
  );
}

export function AppShell(props: { children: React.ReactNode }) {
  const { manifest } = useCatalog();
  const location = useLocation();
  const setKeyMatch = location.pathname.match(/^\/sets\/([^/]+)/);
  const setKey = setKeyMatch ? decodeRouteSegment(setKeyMatch[1]) : undefined;
  const showNav = !manifest.sets || Boolean(setKey);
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

  return (
    <div className="min-h-screen bg-background text-text">
      <a
        href="#main-content"
        onClick={(event) => {
          // Move focus directly: in hash router mode the fragment is the route itself.
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-header-active focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-header-text focus:shadow-pop"
      >
        Skip to content
      </a>
      <KeyboardShortcuts setKey={setKey} onToggleSidebar={toggleSidebar} />
      <ScrollRestoration />

      <aside
        className={`fixed inset-y-0 left-0 z-40 hidden flex-col bg-background lg:flex ${collapsed ? "w-16" : "w-[16.5rem]"}`}
      >
        <div
          className={`flex h-14 shrink-0 items-center ${collapsed ? "justify-center" : "pl-5 pr-4"}`}
        >
          <Logo collapsed={collapsed} />
        </div>
        <SidebarContent setKey={setKey} showNav={showNav} collapsed={collapsed} />
      </aside>
      {drawerOpen && <SidebarDrawer setKey={setKey} showNav={showNav} onClose={closeDrawer} />}

      <div className={collapsed ? "lg:pl-16" : "lg:pl-[16.5rem]"}>
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 bg-background pl-2 pr-3 sm:gap-3 lg:pl-1">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <IconButton
              icon="menu"
              label="Open navigation"
              className="lg:hidden"
              onClick={() => setDrawerOpen(true)}
            />
            <IconButton
              icon="sidebar"
              label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              className="max-lg:hidden"
              onClick={toggleSidebar}
            />
            <Breadcrumbs setKey={setKey} />
          </div>
          <GlobalSearch />
          <div className="flex min-w-0 items-center justify-end gap-1.5 sm:gap-2 md:flex-1">
            <RepositoryLink />
            <div className="hidden sm:block">
              <ThemeSwitch />
            </div>
          </div>
          <PanelCorner side="left" />
          <PanelCorner side="right" className="lg:hidden" />
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          // Clip rather than hide overflow, so the tab bar can stick to the viewport.
          className="min-h-[calc(100vh-3.5rem)] overflow-clip bg-surface pb-16 outline-none"
        >
          {props.children}
        </main>
      </div>
    </div>
  );
}
