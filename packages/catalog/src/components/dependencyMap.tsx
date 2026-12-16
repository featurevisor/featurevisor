import * as React from "react";
import { Link, useLocation, useNavigate, useSearchParams, type To } from "react-router-dom";

import { fetchEntityDetail, peekEntityDetail, prefetchEntityDetail } from "../api";
import {
  getDependencyMap,
  getRevealedLimits,
  showsMoreThanAtFirst,
  type DependencyMap,
  type DependencyMapNode,
  type DependencyMapSide,
} from "../dependencyMap";
import { getEntityRoute, parseEntityPathname } from "../entityTypes";
import type { CatalogEntityType, EntityDetail, EntitySummary } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import { typeName, useSummaryLookup } from "./dependencies";
import { describeEnvironmentStatus, EnvironmentDot } from "./EnvironmentDot";
import {
  ExpandIcon,
  FULL_VIEW_VALUE,
  FullViewDialog,
  isMac,
  toSearch,
  useFocusOnClose,
  useFullView,
} from "./fullView";

/** Columns fit their longest key between these widths, and longer keys are cut with an ellipsis */
const MIN_NODE_WIDTH = 152;
const MAX_NODE_WIDTH = 248;
/** Roughly the width of one character of a key, at the size nodes show keys */
const KEY_CHARACTER_WIDTH = 7.6;
/** A feature's status dot and the gap after it, inside the box before its key */
const DOT_WIDTH = 14;
const NODE_HEIGHT = 44;
const CENTER_HEIGHT = 52;
const MORE_HEIGHT = 30;
/** Gaps widen with the tallest jump a line makes across them, so long lines stay gentle curves */
const MIN_COLUMN_GAP = 72;
const MAX_COLUMN_GAP = 168;
const ROW_GAP = 12;
const PADDING = 24;
/** Room above the columns for the two side labels */
const LABEL_HEIGHT = 26;
/** `?map=full` on an entity's Usage tab opens the full view */
export const FULL_VIEW_PARAM = "map";
/**
 * `?more=` keeps how much the reader asked to see, as a number of asks or `all`, so a link shows
 * the map as they left it. One value is for both sides, and two are for what it depends on and
 * what depends on it, as in `more=1,0`.
 */
const MORE_PARAM = "more";
/** Taller than this, and the map scrolls and drags inside its frame */
const VIEWPORT_HEIGHT = 440;
/** How much of the map the full view keeps in its frame however far it is moved */
const FULL_VIEW_EDGE = 48;

interface PlacedNode extends DependencyMapNode {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Its column holds a feature, so it leaves room for a status dot and keys start level */
  dotted?: boolean;
}

interface MapLayout {
  width: number;
  height: number;
  center: PlacedNode;
  nodes: PlacedNode[];
  positions: Map<string, PlacedNode>;
  /** Under a side's outermost column: showing what it leaves out, and going back */
  pills: Array<{
    side: Side;
    label: string;
    reveal: boolean;
    x: number;
    y: number;
    width: number;
    column: number;
  }>;
  labels: Array<{ text: string; x: number; width: number }>;
  /** Where lines meet each entity: its right side when one leaves it, its left when one arrives */
  ports: Array<{ id: string; x: number; y: number }>;
}

type Side = DependencyMapSide;

/** How many times the reader asked to see more on each side */
type Revealed = Record<Side, number>;
const NOTHING_REVEALED: Revealed = { dependencies: 0, dependents: 0 };

/** Reads `?more=`. Anything it cannot read counts as nothing asked for. */
export function parseRevealed(value: string | null): Revealed {
  const [dependencies = "", dependents = dependencies] = (value || "").split(",");
  const step = (text: string) => {
    if (text === "all") return Infinity;
    const asks = Number(text);
    return Number.isInteger(asks) && asks > 0 ? asks : 0;
  };
  return { dependencies: step(dependencies), dependents: step(dependents) };
}

/** Writes `?more=`, or nothing once the map is back to how it opens */
export function formatRevealed(revealed: Revealed) {
  const [dependencies, dependents] = [revealed.dependencies, revealed.dependents].map((step) =>
    step === Infinity ? "all" : String(step),
  );
  if (dependencies === "0" && dependents === "0") return undefined;
  return dependencies === dependents ? dependencies : `${dependencies},${dependents}`;
}

const EVERYTHING_REVEALED: Revealed = { dependencies: Infinity, dependents: Infinity };

interface MapColumn {
  nodes: DependencyMapNode[];
  /** Undefined for the entity's own column in the middle */
  side?: Side;
  /** Steps away from the middle, from 0 */
  index: number;
}

/** Columns from the far left to the far right, each centred on the tallest one */
function layoutMap(map: DependencyMap): MapLayout {
  const columns: MapColumn[] = [
    ...map.dependencies.map((nodes, index) => ({ nodes, side: "dependencies" as const, index })),
  ].reverse();
  columns.push({ nodes: [map.center], index: 0 });
  map.dependents.forEach((nodes, index) => columns.push({ nodes, side: "dependents", index }));

  // The outermost column on a side ends with a way to see what the map leaves out, and once
  // it shows more than at first, a way back
  const pillsOf = (column: MapColumn) => {
    if (column.side === undefined || column.index !== map[column.side].length - 1) return [];
    const count = map.more[column.side];
    return [
      ...(count > 0 ? [{ label: `Show ${count} more`, reveal: true }] : []),
      ...(showsMoreThanAtFirst(map[column.side]) ? [{ label: "Show fewer", reveal: false }] : []),
    ];
  };
  const columnHeight = (column: MapColumn) =>
    column.side === undefined
      ? CENTER_HEIGHT
      : column.nodes.length * NODE_HEIGHT +
        (column.nodes.length - 1) * ROW_GAP +
        pillsOf(column).length * (ROW_GAP + MORE_HEIGHT);
  const tallest = Math.max(...columns.map(columnHeight));
  const top = PADDING + LABEL_HEIGHT;
  const dotted = columns.map((column) => column.nodes.some((node) => node.type === "feature"));
  // A column holding a feature is the dot's room wider than it would be without one, at its
  // narrowest and widest too, so every key keeps the room it had before the dot
  const widths = columns.map((column, columnIndex) =>
    Math.round(
      Math.min(
        MAX_NODE_WIDTH,
        Math.max(
          MIN_NODE_WIDTH,
          Math.max(...column.nodes.map((node) => node.key.length)) * KEY_CHARACTER_WIDTH + 28,
        ),
      ) + (dotted[columnIndex] ? DOT_WIDTH : 0),
    ),
  );

  const nodes: PlacedNode[] = [];
  const pills: MapLayout["pills"] = [];
  let center: PlacedNode = { ...map.center, x: 0, y: 0, width: 0, height: CENTER_HEIGHT };
  const columnOf = new Map<string, number>();
  columns.forEach((column, columnIndex) => {
    const x = 0;
    const width = widths[columnIndex];
    column.nodes.forEach((node) => columnOf.set(node.id, columnIndex));
    let y = top + (tallest - columnHeight(column)) / 2;
    if (column.side === undefined) {
      center = {
        ...map.center,
        x,
        y,
        width,
        height: CENTER_HEIGHT,
        dotted: dotted[columnIndex],
      };
      return;
    }
    for (const node of column.nodes) {
      nodes.push({ ...node, x, y, width, height: NODE_HEIGHT, dotted: dotted[columnIndex] });
      y += NODE_HEIGHT + ROW_GAP;
    }
    for (const pill of pillsOf(column)) {
      pills.push({ ...pill, side: column.side, x, y, width, column: columnIndex });
      y += MORE_HEIGHT + ROW_GAP;
    }
  });

  // Each gap is as wide as the steepest line crossing it needs
  const gaps = widths.slice(1).map(() => MIN_COLUMN_GAP);
  const middle = (node: PlacedNode) => node.y + node.height / 2;
  const placed = new Map(nodes.map((node) => [node.id, node]));
  placed.set(center.id, center);
  for (const edge of map.edges) {
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    if (!from || !to) continue;
    const gap = Math.min(columnOf.get(edge.from)!, columnOf.get(edge.to)!);
    const rise = Math.abs(middle(from) - middle(to));
    gaps[gap] = Math.max(gaps[gap], Math.min(MAX_COLUMN_GAP, rise * 0.18));
  }
  const offsets = widths.map((_, index) =>
    widths.slice(0, index).reduce((sum, width, previous) => sum + width + gaps[previous], PADDING),
  );
  for (const node of [...nodes, center]) node.x = offsets[columnOf.get(node.id)!];
  for (const pill of pills) pill.x = offsets[pill.column];

  const leaves = new Set(map.edges.map((edge) => edge.from));
  const arrives = new Set(map.edges.map((edge) => edge.to));
  const ports = [...nodes, center].flatMap((node) => {
    const y = node.y + node.height / 2;
    return [
      ...(leaves.has(node.id) ? [{ id: node.id, x: node.x + node.width, y }] : []),
      ...(arrives.has(node.id) ? [{ id: node.id, x: node.x, y }] : []),
    ];
  });

  // Each column says how it relates, so a label stays in view wherever the map is dragged
  const labels: MapLayout["labels"] = columns.flatMap((column, columnIndex) =>
    column.side === undefined
      ? []
      : [
          {
            text:
              column.index > 0
                ? "Indirectly"
                : column.side === "dependencies"
                  ? "Depends on"
                  : "Used by",
            x: offsets[columnIndex],
            width: widths[columnIndex],
          },
        ],
  );

  return {
    width: offsets[offsets.length - 1] + widths[widths.length - 1] + PADDING,
    height: top + tallest + PADDING,
    center,
    nodes,
    positions: placed,
    pills,
    labels,
    ports,
  };
}

/** A smooth S from the right side of one node to the left side of the next */
function edgePath(from: PlacedNode, to: PlacedNode) {
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  const bend = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/** The lines and entities between one entity on the map and the one the page is about */
function getPathToCenter(map: DependencyMap, from: string) {
  // Each line's outer end leads one column closer to the centre
  const inwards = new Map<string, Array<{ edge: string; inner: string }>>();
  const dependencySide = new Set(map.dependencies.flat().map((node) => node.id));
  for (const edge of map.edges) {
    const outer = dependencySide.has(edge.from) ? edge.from : edge.to;
    const inner = outer === edge.from ? edge.to : edge.from;
    const list = inwards.get(outer) || [];
    list.push({ edge: `${edge.from}>${edge.to}`, inner });
    inwards.set(outer, list);
  }
  const edges = new Set<string>();
  const nodes = new Set<string>([from]);
  const queue = [from];
  for (let index = 0; index < queue.length; index++) {
    for (const step of inwards.get(queue[index]) || []) {
      edges.add(step.edge);
      if (!nodes.has(step.inner)) {
        nodes.add(step.inner);
        queue.push(step.inner);
      }
    }
  }
  return { edges, nodes };
}

/**
 * Lets a mouse drag the map around inside its frame, while touch keeps native scrolling. A drag
 * never ends in a click, so letting go over an entity does not open it.
 */
function useDragToPan(enabled: boolean) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const drag = React.useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = React.useRef(false);
  const [dragging, setDragging] = React.useState(false);

  const handlers = {
    onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
      if (!enabled || event.pointerType !== "mouse" || event.button !== 0 || !ref.current) return;
      drag.current = {
        x: event.clientX,
        y: event.clientY,
        left: ref.current.scrollLeft,
        top: ref.current.scrollTop,
        moved: false,
      };
    },
    onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
      const state = drag.current;
      const element = ref.current;
      if (!state || !element) return;
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (!state.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        state.moved = true;
        setDragging(true);
        // Keeps the drag going when the pointer leaves the frame. A pointer the browser no longer
        // tracks cannot be captured, and the drag still works without it.
        try {
          element.setPointerCapture(event.pointerId);
        } catch {}
      }
      if (state.moved) {
        element.scrollLeft = state.left - dx;
        element.scrollTop = state.top - dy;
      }
    },
    onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
      if (drag.current?.moved) {
        suppressClick.current = true;
        if (ref.current?.hasPointerCapture(event.pointerId)) {
          ref.current.releasePointerCapture(event.pointerId);
        }
      }
      drag.current = null;
      setDragging(false);
    },
    onPointerCancel() {
      drag.current = null;
      setDragging(false);
    },
    onClickCapture(event: React.MouseEvent<HTMLDivElement>) {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  return { ref, dragging, handlers };
}

/**
 * One entity's dependency map, undefined without an entity or when it has no dependencies and no
 * dependents, and ways to show more of it. What each side shows lives in the URL as `?more=`, so
 * a link shows the map as the reader left it, and moving to another entity starts afresh.
 */
export function useDependencyMap(detail: EntityDetail | null | undefined, setKey?: string) {
  const { index } = useCatalogIndex(setKey);
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const asked = searchParams.get(MORE_PARAM);
  const revealed = React.useMemo(() => parseRevealed(asked), [asked]);
  const map = React.useMemo(
    () =>
      detail
        ? getDependencyMap(detail, index, {
            dependencies: getRevealedLimits(revealed.dependencies),
            dependents: getRevealedLimits(revealed.dependents),
          })
        : undefined,
    [detail, index, revealed],
  );

  // Replaces the history entry, so Back leaves the page rather than retracing the map. The new
  // entry has no way back for the full view, so closing it keeps what the reader asked to see.
  const setRevealed = React.useCallback(
    (next: Revealed) => {
      const params = new URLSearchParams(location.search);
      const value = formatRevealed(next);
      if (value) params.set(MORE_PARAM, value);
      else params.delete(MORE_PARAM);
      navigate(
        {
          pathname: location.pathname,
          search: toSearch(params),
          hash: location.hash,
        },
        { replace: true },
      );
    },
    [location.hash, location.pathname, location.search, navigate],
  );

  return {
    map,
    /** A side's pills show more of it, or take it back to what it showed at first */
    reveal: (side: Side, more: boolean) =>
      setRevealed({ ...revealed, [side]: more ? revealed[side] + 1 : 0 }),
    /** The full view's control shows everything, or goes back to how the map opens */
    revealAll: (all: boolean) => setRevealed(all ? EVERYTHING_REVEALED : NOTHING_REVEALED),
  };
}

/**
 * What an entity depends on and what depends on it, drawn as a map: the entity in the middle,
 * its dependencies to the left and its dependents to the right, a column for each step away.
 * Hovering an entity traces its way to the middle. A map larger than its frame drags, and opens
 * in a full view that takes most of the window, `DependencyMapFullView`.
 */
export function DependencyMapView(props: {
  map: DependencyMap;
  setKey?: string;
  /** Shows more of a side, or goes back to what it showed at first */
  onReveal?: (side: Side, more: boolean) => void;
}) {
  const layout = React.useMemo(() => layoutMap(props.map), [props.map]);
  const expandRef = React.useRef<HTMLButtonElement | null>(null);
  const { expanded, open } = useFullView(FULL_VIEW_PARAM);
  useFocusOnClose(expanded, () => expandRef.current?.focus());

  return (
    <MapCanvas
      map={props.map}
      layout={layout}
      setKey={props.setKey}
      onReveal={props.onReveal}
      onExpand={open}
      expandRef={expandRef}
    />
  );
}

/** An entity's detail, from the cache at once when it is there, or once it loads */
function useEntityDetailOf(type?: CatalogEntityType, key?: string, setKey?: string) {
  const id = type && key ? `${setKey ?? ""}\u0000${type}:${key}` : undefined;
  const cached = React.useMemo(
    () => (type && key ? peekEntityDetail(type, key, setKey) : undefined),
    [type, key, setKey],
  );
  const [loaded, setLoaded] = React.useState<{
    id: string;
    detail?: EntityDetail;
    failed?: boolean;
  } | null>(null);

  React.useEffect(() => {
    if (!type || !key || !id || cached) return;
    let active = true;
    fetchEntityDetail(type, key, setKey).then(
      (detail) => active && setLoaded({ id, detail }),
      () => active && setLoaded({ id, failed: true }),
    );
    return () => {
      active = false;
    };
  }, [type, key, setKey, id, cached]);

  const mine = loaded?.id === id ? loaded : undefined;
  return { detail: cached ?? mine?.detail ?? null, failed: Boolean(mine?.failed) };
}

/**
 * The dependency map's full view, opened by `?map=full` on an entity's Usage tab. It sits beside
 * the entity's view rather than in it, so it stays open while the page behind it moves: clicking
 * an entity in it opens that entity's Usage tab underneath and its map here, and Back and Forward
 * retrace the way. While the next entity loads, the map before it stays.
 */
export function DependencyMapFullView(props: {
  type?: CatalogEntityType;
  entityKey?: string;
  setKey?: string;
}) {
  const { type, entityKey, setKey } = props;
  const location = useLocation();
  const { expanded: asked, close } = useFullView(FULL_VIEW_PARAM);
  const tab = parseEntityPathname(location.pathname)?.tab;
  const expanded = asked && tab?.length === 1 && tab[0] === "usage";
  const { detail, failed } = useEntityDetailOf(expanded ? type : undefined, entityKey, setKey);
  const { map, reveal, revealAll } = useDependencyMap(detail, setKey);

  // The last map shown, kept while the next one loads
  const [kept, setKept] = React.useState<DependencyMap | null>(null);
  if (map && kept !== map) setKept(map);
  if (!expanded && kept) setKept(null);
  const loading = expanded && !detail && !failed;
  const shownMap = map ?? (loading ? kept : null);
  const layout = React.useMemo(() => (shownMap ? layoutMap(shownMap) : undefined), [shownMap]);

  if (!expanded || !shownMap || !layout) return null;

  return (
    <FullViewDialog
      label={`Dependency map of ${shownMap.center.key}`}
      title="Dependency map"
      subtitle={
        <>
          {typeName(shownMap.center)}{" "}
          {/* Its own page, which closes the full view, as only the Usage tab opens it */}
          <Link
            to={getEntityRoute(shownMap.center.type, shownMap.center.key, setKey)}
            className="rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-primary"
          >
            {shownMap.center.key}
          </Link>
        </>
      }
      hint={`Drag to move, pinch or hold ${isMac() ? "⌘" : "Ctrl"} and scroll to zoom`}
      onClose={close}
    >
      <MapCanvas
        map={shownMap}
        layout={layout}
        setKey={setKey}
        onReveal={reveal}
        onRevealAll={revealAll}
        busy={!map}
        full
      />
    </FullViewDialog>
  );
}

/** Zoom levels the buttons and keys step through. A pinch can land between them. */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

function nextZoomStep(zoom: number, direction: 1 | -1) {
  return direction > 0
    ? (ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? MAX_ZOOM)
    : ([...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? MIN_ZOOM);
}

const zoomStepClass =
  "flex w-6 cursor-pointer items-center justify-center outline-none hover:bg-slate-100 hover:text-text focus-visible:bg-slate-100 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent [&>svg]:h-3 [&>svg]:w-3";

/** The map's own controls, smaller than the full view's close button so they sit quietly */
const cornerControlClass =
  "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-muted shadow-sm outline-none transition-colors hover:border-slate-400 hover:text-text focus-visible:ring-2 focus-visible:ring-primary [&>svg]:h-3 [&>svg]:w-3";

/** The map itself: its scrolling frame, what it draws, and its controls */
function MapCanvas(props: {
  map: DependencyMap;
  layout: MapLayout;
  setKey?: string;
  /** Shows more of a side, or goes back to what it showed at first */
  onReveal?: (side: Side, more: boolean) => void;
  /** Shows everything the map leaves out on both sides, or goes back to how it opened */
  onRevealAll?: (all: boolean) => void;
  /** Fills the full view, rather than sitting in the page. Its entities open their own maps. */
  full?: boolean;
  /** Still shows the map before while the next one loads */
  busy?: boolean;
  onExpand?: () => void;
  expandRef?: React.Ref<HTMLButtonElement>;
}) {
  const { map, layout, full } = props;
  const summaryOf = useSummaryLookup(props.setKey);
  // What the pointer or focus is on, forgotten when the map moves to another entity
  const [hover, setHover] = React.useState<{ center: string; id: string } | null>(null);
  const hovered = hover?.center === map.center.id ? hover.id : null;
  const setHovered = React.useCallback(
    (id: string | null) => setHover(id ? { center: map.center.id, id } : null),
    [map.center.id],
  );
  const [overflows, setOverflows] = React.useState(false);
  const { ref, dragging, handlers } = useDragToPan(overflows);
  const boxRef = React.useRef<HTMLDivElement | null>(null);

  // Zoom, in the full view only. The box around the map grows and shrinks with it, so scrolling
  // reaches every edge at any zoom, and the map inside is scaled to fill the box.
  const [zoom, setZoom] = React.useState(1);
  /** The zoom on the page, which a quick run of pinch events can be ahead of */
  const shownZoom = React.useRef(1);
  const targetZoom = React.useRef(1);
  /** The point of the map that stays put while zooming: under the pointer, or the middle */
  const anchor = React.useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(
    null,
  );

  const trace = React.useMemo(
    () => (hovered && hovered !== map.center.id ? getPathToCenter(map, hovered) : null),
    [map, hovered],
  );

  const measure = React.useCallback(() => {
    const element = ref.current;
    if (!element) return;
    setOverflows(
      element.scrollWidth > element.clientWidth + 1 ||
        element.scrollHeight > element.clientHeight + 1,
    );
  }, [ref]);

  // Where the map sat when last drawn, scrolled or zoomed, from the middle of its frame, and what
  // it showed
  const centerRef = React.useRef<HTMLDivElement | null>(null);
  const lastView = React.useRef<{ layout: MapLayout; x: number; y: number } | null>(null);
  const rememberView = React.useCallback(() => {
    const element = ref.current;
    const box = boxRef.current;
    if (!element || !box) return;
    const frame = element.getBoundingClientRect();
    const placed = box.getBoundingClientRect();
    lastView.current = {
      layout,
      x: placed.left - frame.left - frame.width / 2,
      y: placed.top - frame.top - frame.height / 2,
    };
  }, [layout, ref]);

  // Puts the entity the map is drawn around where the map before drew it, and says whether it
  // could. The same entity, as when a side shows more or the frame changes size, goes back
  // wherever the reader had moved it, as far from the frame's middle as it was. Another, as when
  // one is clicked in the full view or Back returns to one, goes there only if the reader could
  // see it, nudged as far as keeps all of it in view, since the middle of the map is wider and
  // taller than an entity in its column.
  const placeAsBefore = React.useCallback(() => {
    const element = ref.current;
    const node = centerRef.current;
    const before = lastView.current;
    const was = before?.layout.positions.get(map.center.id);
    if (!element || !node || !before || !was) return false;
    const moved = before.layout.center.id !== map.center.id;
    const scale = shownZoom.current;
    const frame = element.getBoundingClientRect();
    const x = frame.width / 2 + before.x + (was.x + was.width / 2) * scale;
    const y = frame.height / 2 + before.y + (was.y + was.height / 2) * scale;
    if (moved && (x < 0 || x > frame.width || y < 0 || y > frame.height)) return false;
    const box = node.getBoundingClientRect();
    const start = (middle: number, size: number, extent: number) =>
      moved ? Math.min(Math.max(middle - size / 2, 8), extent - 8 - size) : middle - size / 2;
    element.scrollBy(
      box.left - frame.left - start(x, box.width, frame.width),
      box.top - frame.top - start(y, box.height, frame.height),
    );
    return true;
  }, [map.center.id, ref]);

  // Another entity's map fades in around it, while the entity itself stays as it is. Focus, lost
  // with the clicked entity, goes to the new one in the middle, so the keyboard carries on there.
  const surroundingsRef = React.useRef<HTMLDivElement | null>(null);
  const arrive = React.useCallback(() => {
    const node = centerRef.current;
    const surroundings = surroundingsRef.current;
    if (full && node && (!document.activeElement || document.activeElement === document.body)) {
      node.focus({ preventScroll: true });
    }
    if (!surroundings || typeof surroundings.animate !== "function" || prefersReducedMotion()) {
      return;
    }
    surroundings.animate([{ opacity: 0.25 }, { opacity: 1 }], {
      duration: 220,
      easing: "ease-out",
    });
  }, [full]);

  // Puts the entity in the middle of the frame, as near as the map's edges allow, and a map
  // smaller than the frame in the middle of it. The full view can scroll past the map's edges, so
  // this works out the edges itself rather than leave them to the browser.
  const centerView = React.useCallback(
    (behavior: ScrollBehavior = "auto") => {
      const element = ref.current;
      const box = boxRef.current;
      if (!element || !box) return;
      const frame = element.getBoundingClientRect();
      const placed = box.getBoundingClientRect();
      const scale = shownZoom.current;
      const along = (size: number, extent: number, middle: number) =>
        extent <= size
          ? (size - extent) / 2
          : Math.min(0, Math.max(size - extent, size / 2 - middle));
      const left = along(
        element.clientWidth,
        placed.width,
        (layout.center.x + layout.center.width / 2) * scale,
      );
      const top = along(
        element.clientHeight,
        placed.height,
        (layout.center.y + layout.center.height / 2) * scale,
      );
      element.scrollBy({
        left: placed.left - (frame.left + element.clientLeft) - left,
        top: placed.top - (frame.top + element.clientTop) - top,
        behavior,
      });
    },
    [layout, ref],
  );

  const zoomTo = React.useCallback(
    (next: number, clientX?: number, clientY?: number) => {
      const element = ref.current;
      const box = boxRef.current;
      const zoomed = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      if (!element || !box || Math.abs(zoomed - targetZoom.current) < 0.001) return;
      if (!anchor.current) {
        const frame = element.getBoundingClientRect();
        const placed = box.getBoundingClientRect();
        const x = clientX ?? frame.left + element.clientLeft + element.clientWidth / 2;
        const y = clientY ?? frame.top + element.clientTop + element.clientHeight / 2;
        anchor.current = {
          x: (x - placed.left) / shownZoom.current,
          y: (y - placed.top) / shownZoom.current,
          clientX: x,
          clientY: y,
        };
      }
      targetZoom.current = zoomed;
      setZoom(zoomed);
    },
    [ref],
  );

  // Once the new zoom is on the page, scrolls so the anchored point is back where it was
  React.useLayoutEffect(() => {
    shownZoom.current = zoom;
    const element = ref.current;
    const box = boxRef.current;
    const point = anchor.current;
    anchor.current = null;
    if (element && box && point) {
      const placed = box.getBoundingClientRect();
      element.scrollLeft += placed.left + point.x * zoom - point.clientX;
      element.scrollTop += placed.top + point.y * zoom - point.clientY;
      // only after a zoom, since on opening the map has not been centred yet
      rememberView();
    }
    measure();
  }, [zoom, measure, rememberView, ref]);

  // Opens on the entity itself, and keeps it where the map before drew it whenever it can, so the
  // reader keeps their place and their eye stays on the entity. It also notices when the map
  // outgrows its frame, or the frame changes size.
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    measure();
    const moved = lastView.current !== null && lastView.current.layout.center.id !== map.center.id;
    if (!placeAsBefore()) centerView();
    rememberView();
    if (moved) arrive();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure();
      if (placeAsBefore()) rememberView();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [layout, map.center.id, arrive, centerView, measure, placeAsBefore, rememberView, ref]);

  // In the full view, a pinch or Ctrl or ⌘ with the wheel zooms around the pointer, and +, −
  // and 0 zoom around the middle. A plain wheel still scrolls.
  React.useEffect(() => {
    const element = ref.current;
    if (!full || !element) return;
    function onWheel(event: WheelEvent) {
      // A pinch on a trackpad arrives as a wheel with Ctrl held
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomTo(targetZoom.current * Math.exp(-delta * 0.002), event.clientX, event.clientY);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") zoomTo(nextZoomStep(targetZoom.current, 1));
      else if (event.key === "-" || event.key === "_") {
        zoomTo(nextZoomStep(targetZoom.current, -1));
      } else if (event.key === "0") zoomTo(1);
      else return;
      event.preventDefault();
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKeyDown);
    return () => {
      element.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [full, zoomTo, ref]);

  const percent = Math.round(zoom * 100);
  // For the full view's control showing or hiding everything at once
  const hidden = map.more.dependencies + map.more.dependents;
  const grown = showsMoreThanAtFirst(map.dependencies) || showsMoreThanAtFirst(map.dependents);
  const showExpand = !full && overflows && props.onExpand;
  // Inline, a click anywhere but an entity, a pill or a control opens the full view. A drag never
  // ends in a click, so moving the map around does not.
  const expandOnClick =
    !full && props.onExpand
      ? (event: React.MouseEvent<HTMLDivElement>) => {
          if (event.defaultPrevented || (event.target as Element).closest("a, button")) return;
          props.onExpand?.();
        }
      : undefined;

  // The map's own controls: in the full view, showing everything, zoom and Centre, and inline,
  // Centre and Full view once the map outgrows its frame
  const controls = (
    <>
      {props.onRevealAll && (hidden > 0 || grown) && (
        <button
          type="button"
          onClick={() => props.onRevealAll?.(hidden > 0)}
          aria-label={
            hidden > 0 ? `Show all ${hidden} hidden entities` : "Show the map as it opened"
          }
          title={hidden > 0 ? `Show everything (${hidden} more)` : "Show fewer"}
          className={cornerControlClass}
        >
          {hidden > 0 ? <UnfoldIcon /> : <FoldIcon />}
        </button>
      )}
      {full && (
        <div
          role="group"
          aria-label="Zoom"
          className="flex h-6 items-stretch overflow-hidden rounded-md border border-border bg-surface text-muted shadow-sm"
        >
          <button
            type="button"
            onClick={() => zoomTo(nextZoomStep(targetZoom.current, -1))}
            disabled={zoom <= MIN_ZOOM + 0.001}
            aria-label="Zoom out"
            title="Zoom out (−)"
            className={zoomStepClass}
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            onClick={() => zoomTo(1)}
            aria-label={`Zoom ${percent}%, reset to 100%`}
            title="Reset to 100% (0)"
            className="min-w-11 cursor-pointer border-x border-border px-1.5 text-[11px] font-medium tabular-nums outline-none hover:bg-slate-100 hover:text-text focus-visible:bg-slate-100"
          >
            {percent}%
          </button>
          <button
            type="button"
            onClick={() => zoomTo(nextZoomStep(targetZoom.current, 1))}
            disabled={zoom >= MAX_ZOOM - 0.001}
            aria-label="Zoom in"
            title="Zoom in (+)"
            className={zoomStepClass}
          >
            <PlusIcon />
          </button>
        </div>
      )}
      {overflows && (
        <button
          type="button"
          onClick={() => centerView("smooth")}
          aria-label={`Centre the map on ${map.center.key}`}
          title="Centre"
          className={cornerControlClass}
        >
          <CentreIcon />
        </button>
      )}
      {showExpand && (
        <button
          ref={props.expandRef}
          type="button"
          onClick={props.onExpand}
          aria-label="Open the map in a full view"
          title="Full view"
          className={cornerControlClass}
        >
          <ExpandIcon />
        </button>
      )}
    </>
  );

  return (
    <div className={full ? "h-full" : undefined}>
      <div className={`relative ${full ? "h-full" : ""}`}>
        <div
          ref={ref}
          {...handlers}
          onScroll={rememberView}
          onClick={expandOnClick}
          data-dependency-map={full ? "full" : ""}
          aria-busy={props.busy || undefined}
          style={{
            maxHeight: full ? undefined : VIEWPORT_HEIGHT,
            // Sizes the room around the full view's map to its frame
            containerType: full ? "size" : undefined,
            backgroundImage: "radial-gradient(var(--mv-color-border) 1px, transparent 1px)",
            backgroundSize: "16px 16px",
          }}
          className={[
            "overflow-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            full ? "h-full bg-elevated/40" : "rounded-xl border border-border bg-elevated/40",
            overflows
              ? dragging
                ? "cursor-grabbing select-none"
                : "cursor-grab"
              : expandOnClick
                ? "cursor-zoom-in"
                : "",
          ].join(" ")}
        >
          {/* Auto margins centre a map smaller than its frame, and never clip a larger one. The
              full view leaves room around its map, nearly a frame each way, so the map can sit
              anywhere in it, as when another entity's map keeps that entity where it was. A map
              still showing while the next loads dims, unless the next comes quickly. */}
          <div
            className={[
              // As wide as what it holds, so the room past the map's right edge scrolls too
              "flex min-h-full w-max min-w-full transition-opacity",
              props.busy ? "opacity-50 delay-150 duration-300" : "duration-150",
            ].join(" ")}
            style={
              full
                ? {
                    padding: `calc(100cqh - ${FULL_VIEW_EDGE}px) calc(100cqw - ${FULL_VIEW_EDGE}px)`,
                  }
                : undefined
            }
          >
            <div
              ref={boxRef}
              className="relative m-auto shrink-0"
              style={{ width: layout.width * zoom, height: layout.height * zoom }}
            >
              <div
                className="absolute left-0 top-0 origin-top-left"
                style={{
                  width: layout.width,
                  height: layout.height,
                  transform: zoom === 1 ? undefined : `scale(${zoom})`,
                }}
              >
                {/* Everything but the entity itself, which another entity's map fades in */}
                <div ref={surroundingsRef} className="absolute inset-0">
                  {layout.labels.map((label) => (
                    <div
                      key={label.x}
                      className="absolute text-center text-[10px] font-semibold uppercase tracking-wider text-faint"
                      style={{ left: label.x, top: PADDING - 4, width: label.width }}
                    >
                      {label.text}
                    </div>
                  ))}

                  <svg
                    aria-hidden="true"
                    width={layout.width}
                    height={layout.height}
                    className="pointer-events-none absolute inset-0"
                  >
                    {map.edges.map((edge) => {
                      const from = layout.positions.get(edge.from);
                      const to = layout.positions.get(edge.to);
                      if (!from || !to) return null;
                      const id = `${edge.from}>${edge.to}`;
                      const lit = trace?.edges.has(id);
                      return (
                        <path
                          key={id}
                          d={edgePath(from, to)}
                          fill="none"
                          strokeWidth={lit ? 2 : 1.5}
                          strokeLinecap="round"
                          className={[
                            "transition-[stroke,opacity] duration-200",
                            lit ? "stroke-slate-500" : "stroke-slate-300",
                            trace && !lit ? "opacity-30" : "",
                          ].join(" ")}
                        />
                      );
                    })}
                    {layout.ports.map((port) => (
                      <circle
                        key={`${port.id}@${port.x}`}
                        cx={port.x}
                        cy={port.y}
                        r={3}
                        className={[
                          "fill-surface stroke-slate-400 transition-opacity duration-200",
                          trace && !trace.nodes.has(port.id) ? "opacity-30" : "",
                        ].join(" ")}
                        strokeWidth={1.5}
                      />
                    ))}
                  </svg>

                  {layout.nodes.map((node) => (
                    <MapNode
                      key={node.id}
                      node={node}
                      to={
                        full
                          ? {
                              pathname: `${getEntityRoute(node.type, node.key, props.setKey)}/usage`,
                              search: `?${FULL_VIEW_PARAM}=${FULL_VIEW_VALUE}`,
                            }
                          : getEntityRoute(node.type, node.key, props.setKey)
                      }
                      summary={summaryOf(node)}
                      setKey={props.setKey}
                      dimmed={Boolean(trace && !trace.nodes.has(node.id))}
                      lit={hovered === node.id}
                      onHover={setHovered}
                    />
                  ))}
                  {layout.pills.map((pill) => (
                    <button
                      key={`${pill.side}:${pill.reveal}`}
                      type="button"
                      onClick={() => props.onReveal?.(pill.side, pill.reveal)}
                      className="absolute flex cursor-pointer items-center justify-center rounded-full border border-dashed border-slate-300 bg-surface text-xs font-medium text-muted outline-none hover:border-slate-400 hover:text-text focus-visible:ring-2 focus-visible:ring-primary"
                      style={{ left: pill.x, top: pill.y, width: pill.width, height: MORE_HEIGHT }}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>

                <div
                  ref={centerRef}
                  tabIndex={full ? -1 : undefined}
                  className="absolute flex items-center rounded-lg border border-header-active bg-header-active px-3 text-header-text shadow-md outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                  style={{
                    left: layout.center.x,
                    top: layout.center.y,
                    width: layout.center.width,
                    height: layout.center.height,
                  }}
                  title={nodeTitle(layout.center, summaryOf(layout.center), false)}
                >
                  <NodeContent
                    node={layout.center}
                    summary={summaryOf(layout.center)}
                    inverse
                    label={
                      <span className="block text-[10px] font-semibold uppercase tracking-wider opacity-70">
                        {typeName(layout.center)}
                      </span>
                    }
                    name={
                      <span className="block truncate text-sm font-semibold">
                        {layout.center.key}
                      </span>
                    }
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* In the full view they sit in its corner, outside what scrolls, so they stay put while
            the map moves */}
        {full && (
          <div className="absolute bottom-2 right-2 flex items-center gap-1">{controls}</div>
        )}
      </div>

      {/* Inline they sit under the frame, so entities never pass beneath them */}
      {!full && overflows && (
        <div className="mt-1.5 flex items-center justify-end gap-1">
          <span className="mr-1.5 text-[11px] text-faint">Drag to explore</span>
          {controls}
        </div>
      )}
    </div>
  );
}

function MapNode(props: {
  node: PlacedNode;
  /** The entity's page, or in the full view its Usage tab with its map open */
  to: To;
  summary?: EntitySummary;
  setKey?: string;
  dimmed: boolean;
  lit: boolean;
  onHover: (id: string | null) => void;
}) {
  const { node, summary } = props;
  const status = summary?.archived ? "archived" : summary?.deprecated ? "deprecated" : undefined;
  // Pointing at an entity starts loading it, so following it is quick
  const point = () => {
    props.onHover(node.id);
    prefetchEntityDetail(node.type, node.key, props.setKey);
  };

  return (
    <Link
      to={props.to}
      draggable={false}
      title={nodeTitle(node, summary, true)}
      onMouseEnter={point}
      onMouseLeave={() => props.onHover(null)}
      onFocus={point}
      onBlur={() => props.onHover(null)}
      className={[
        "absolute flex items-center rounded-lg border bg-surface px-3 shadow-sm outline-none transition-[opacity,border-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-primary",
        props.lit ? "border-slate-400 shadow-md" : "border-border hover:border-slate-400",
        props.dimmed ? "opacity-40" : "",
        summary?.archived ? "border-dashed" : "",
      ].join(" ")}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
    >
      <NodeContent
        node={node}
        summary={summary}
        label={
          <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-faint">
            {typeName(node)}
            {status && (
              <span className={status === "deprecated" ? "text-amber-800" : ""}>· {status}</span>
            )}
          </span>
        }
        name={<span className="block truncate text-sm font-medium text-text">{node.key}</span>}
      />
    </Link>
  );
}

/** Key, what its dot says for a feature, then its description */
function nodeTitle(node: PlacedNode, summary: EntitySummary | undefined, described: boolean) {
  const status = node.type === "feature" ? describeEnvironmentStatus(summary) : undefined;
  return [
    node.key,
    ...(status ? [status] : []),
    ...(described && summary?.description ? [summary.description] : []),
  ].join("\n");
}

/**
 * A node's two lines, its type over its key. In a column holding a feature, both lines sit past
 * a gutter, so keys start level down the column, and a feature's status dot hangs in that gutter
 * on its key's line, as list rows set the dot on the key's line. The dot dims with its node.
 */
function NodeContent(props: {
  node: PlacedNode;
  summary?: EntitySummary;
  /** The type line, such as FEATURE · deprecated */
  label: React.ReactNode;
  /** The key, which truncates */
  name: React.ReactNode;
  /** On the middle box's dark fill */
  inverse?: boolean;
}) {
  if (!props.node.dotted) {
    return (
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        {props.label}
        {props.name}
      </span>
    );
  }

  return (
    <span className="grid min-w-0 flex-1 grid-cols-[0.5rem_minmax(0,1fr)] items-center gap-x-1.5">
      <span className="col-start-2">{props.label}</span>
      <span className="row-start-2 flex justify-center">
        {props.node.type === "feature" && (
          <EnvironmentDot
            summary={props.summary}
            size="sm"
            tooltip={false}
            pulse={false}
            inverse={props.inverse}
          />
        )}
      </span>
      <span className="col-start-2 row-start-2 min-w-0">{props.name}</span>
    </span>
  );
}

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Arrows apart, for showing everything */
function UnfoldIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path
        d="M5 6.5l3-3 3 3M5 9.5l3 3 3-3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Arrows together, for going back to how the map opened */
function FoldIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path
        d="M5 3.5l3 3 3-3M5 12.5l3-3 3 3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function CentreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5">
      <circle cx="8" cy="8" r="2.25" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M8 1.75v2.5M8 11.75v2.5M1.75 8h2.5M11.75 8h2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
