import * as React from "react";
import { createPortal, flushSync } from "react-dom";

import { Icon, KindIcon, type Kind } from "../components/icons";
import { MENU_ITEM_CLASS, moveInMenu } from "../components/menu";
import { usePresence } from "../components/presence";
import { isLeaving } from "../components/tabOrder";
import { BUTTON_CLASS, Message, SEARCH_INPUT } from "../components/ui";
import { getLastKey, isMac, prefersStill } from "../platform";
import { keepInPlace } from "../viewChoice";
import { isWalkedTo } from "./arrows";
import { EditIcon, type EditIconName } from "./icons";
import { ChangeMark, type Marked } from "./marks";
import { getPressed } from "./pressed";
import type { Field } from "./state";

const GAP = 6;
const MARGIN = 8;
/** As long as `pop-out` takes */
const LEAVE = 90;

/** How long after a press is let go of it is still to come to what was pressed */
const RELEASE = 100;

/**
 * Whether a press was elsewhere. What a part opens in a layer of its own still belongs to it, which
 * React knows and the document does not, so the part says what it saw before the document asks. One
 * that makes room for others as it closes waits until the press is over, or what was pressed would
 * be somewhere else by then.
 */
export function usePressElsewhere(active: boolean, onPress: () => void, isInTheWay = false) {
  const inside = React.useRef(false);
  const latest = React.useRef(onPress);
  React.useEffect(() => {
    latest.current = onPress;
  });

  React.useEffect(() => {
    if (!active) return;
    inside.current = false;
    let press = new AbortController();
    function onPointerDown() {
      const isInside = inside.current;
      inside.current = false;
      press.abort();
      if (isInside) return;
      if (!isInTheWay) return latest.current();

      const { signal } = (press = new AbortController());
      const finish = () => {
        if (signal.aborted) return;
        press.abort();
        // What was opened by the press stays under the pointer, whatever closes above it
        const active = document.activeElement;
        const anchor = active === document.body ? undefined : active;
        keepInPlace(anchor, () => flushSync(latest.current));
      };
      document.addEventListener("click", finish, { signal });
      document.addEventListener("pointerup", () => window.setTimeout(finish, RELEASE), { signal });
      // It was only to scroll the page
      document.addEventListener("pointercancel", () => press.abort(), { signal });
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      press.abort();
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [active]);

  return () => {
    inside.current = true;
  };
}

/**
 * What a control opens beside itself, in a layer over the page, since the cards and tables it opens
 * in cut off what hangs out of them. Below its anchor, or above where there is more room.
 */
export function Floating(props: {
  open: boolean;
  onClose: (restoreFocus: boolean) => void;
  anchor: React.RefObject<HTMLElement | null>;
  align?: "left" | "right";
  role?: string;
  label: string;
  /** As what is in it is narrowed down, it stays as tall, so that a field in it stays in place */
  isSteady?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const { open, onClose, anchor, align = "left", isSteady } = props;
  const ref = React.useRef<HTMLDivElement | null>(null);
  const { present, leaving } = usePresence(open, LEAVE);
  const instant = React.useMemo(() => open && getLastKey() !== undefined, [open]);
  const held = React.useRef(props.children);
  if (open) held.current = props.children;

  React.useLayoutEffect(() => {
    const layer = ref.current;
    if (!open || !layer) return;
    let isUp = false;
    let tallest = 0;
    function place() {
      const from = anchor.current?.getBoundingClientRect();
      if (!from || !layer) return;
      const { clientWidth, clientHeight } = document.documentElement;
      const below = clientHeight - from.bottom - GAP - MARGIN;
      const above = from.top - GAP - MARGIN;
      layer.style.maxHeight = layer.style.minHeight = "";
      const height = layer.offsetHeight;
      // Where it opened is where it stays for as long as it fits there
      if (isUp ? height > above && below > above : height > below && above > below) isUp = !isUp;
      const room = Math.max(isUp ? above : below, 120);
      tallest = Math.max(tallest, height);
      layer.style.maxHeight = `${room}px`;
      if (isUp && isSteady) layer.style.minHeight = `${Math.min(tallest, room)}px`;
      const wanted = align === "right" ? from.right - layer.offsetWidth : from.left;
      const left = Math.max(MARGIN, Math.min(wanted, clientWidth - layer.offsetWidth - MARGIN));
      layer.style.left = `${Math.round(left)}px`;
      layer.style.top = `${Math.round(isUp ? from.top - GAP - layer.offsetHeight : from.bottom + GAP)}px`;
      layer.style.transformOrigin = `${align} ${isUp ? "bottom" : "top"}`;
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(layer);
    document.addEventListener("scroll", place, { passive: true, capture: true });
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      document.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [open, anchor, align, isSteady]);

  // Unless something in it asks for the keyboard, it has it itself, so that Escape is for it
  React.useEffect(() => {
    const layer = ref.current;
    if (open && !layer?.contains(document.activeElement)) layer?.focus({ preventScroll: true });
  }, [open]);

  const noteInside = usePressElsewhere(open, () => onClose(false));
  React.useEffect(() => {
    if (!open) return;
    // Its own button closes it by itself, rather than closing and opening it again
    const button = anchor.current;
    button?.addEventListener("pointerdown", noteInside);
    return () => button?.removeEventListener("pointerdown", noteInside);
  });

  if (!present) return null;

  return createPortal(
    <div
      ref={ref}
      role={leaving ? "presentation" : props.role || "dialog"}
      aria-label={props.label}
      inert={leaving}
      tabIndex={-1}
      onPointerDownCapture={noteInside}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Only this layer, and not what it was opened from
          event.stopPropagation();
          onClose(true);
        } else if (isLeaving(event, ref.current)) {
          // Back to its button, or on to what comes after that, as the page has them
          if (event.shiftKey) event.preventDefault();
          onClose(true);
        }
      }}
      className={`fixed left-0 top-0 z-[60] flex flex-col overflow-hidden rounded-lg bg-elevated text-text shadow-pop outline-none ${
        leaving ? "pop-out" : instant ? "" : "pop-in"
      } ${props.className || ""}`}
    >
      {held.current}
    </div>,
    document.body,
  );
}

/** A button and the layer it opens */
export function useFloating(initiallyOpen = false) {
  const [open, setOpen] = React.useState(initiallyOpen);
  const anchor = React.useRef<HTMLButtonElement | null>(null);
  const onClose = React.useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) anchor.current?.focus();
  }, []);
  return {
    open,
    setOpen,
    layer: { open, onClose, anchor },
    button: {
      ref: anchor,
      type: "button" as const,
      "aria-haspopup": "dialog" as const,
      "aria-expanded": open,
      onClick: () => setOpen((now) => !now),
    },
  };
}

/** Something to do from a menu */
export interface Action {
  label: string;
  /** A second line, or the reason it cannot be done */
  detail?: string;
  icon?: React.ReactNode;
  tone?: "danger";
  disabled?: boolean;
  /** The keys that do the same to what is pointed at */
  keys?: string;
  /** What a file calls it, which finds it as well */
  word?: string;
  run?: () => void;
  /** More to choose from, which take the menu's place */
  actions?: Action[];
}

/** What deletes one of a list where the button of its menu has the keyboard */
export const REMOVE_KEYS = isMac() ? "⌫" : "Del";

/** A menu of things to do, from the button that opens it */
export function ActionMenu(props: {
  label: string;
  actions: Array<Action | false | undefined>;
  align?: "left" | "right";
  className?: string;
  children?: React.ReactNode;
  /** Its icon is all there is of it */
  isIcon?: boolean;
}) {
  const hasWords = Boolean(props.children) && !props.isIcon;
  const floating = useFloating();
  const [inner, setInner] = React.useState<Action>();
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const { open } = floating;
  const actions = (inner?.actions || props.actions).filter(Boolean) as Action[];
  // What cannot be undone by the same menu stands apart from what can
  const firstDanger = actions.findIndex(({ tone }) => tone === "danger");
  const getItems = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") || []),
  ];
  // Back in the menu it came from, the one that led there is where it was left
  const cameFrom = React.useRef<Action>(undefined);
  const goBack = () => {
    cameFrom.current = inner;
    setInner(undefined);
  };

  /** Deletes what the menu is of from its button already, as there is always a way back */
  const runByKey = (event: React.KeyboardEvent) => {
    const { key, metaKey, ctrlKey, altKey, repeat } = event;
    if (!["Backspace", "Delete"].includes(key) || metaKey || ctrlKey || altKey || repeat) {
      return false;
    }
    const found = actions.find((action) => action.keys === REMOVE_KEYS);
    if (!found) return false;
    event.preventDefault();
    if (open) floating.layer.onClose(true);
    found.run?.();
    return true;
  };

  React.useEffect(() => {
    if (!open) setInner(undefined);
  }, [open]);
  React.useEffect(() => {
    if (!open) return;
    const items = getItems();
    const from = cameFrom.current?.label;
    const last = from && items.find((item) => item.dataset.item === from);
    cameFrom.current = undefined;
    // Within an inner menu the first one leads back
    (last || items[inner ? 1 : 0] || items[0])?.focus();
  }, [open, inner]);

  return (
    <>
      <button
        {...floating.button}
        aria-haspopup="menu"
        onKeyDown={(event) => {
          if (runByKey(event)) return;
          // With Alt it is the row that is meant, and on a walk what comes below it
          if (event.key !== "ArrowDown" || event.altKey || isWalkedTo(event.currentTarget)) return;
          event.preventDefault();
          floating.setOpen(true);
        }}
        // Named by its words where it has some, as a picker is
        aria-label={hasWords ? undefined : props.label}
        aria-description={hasWords ? props.label : undefined}
        data-tip={hasWords ? undefined : props.label}
        className={props.className || ICON_BUTTON_CLASS}
      >
        {props.children || <EditIcon name="more" />}
      </button>
      <Floating
        {...floating.layer}
        role="menu"
        label={props.label}
        align={props.align}
        className="min-w-44 max-w-80"
      >
        <div
          ref={listRef}
          className="overflow-y-auto p-1"
          onKeyDown={(event) => {
            const focused = document.activeElement as HTMLElement;
            if (runByKey(event)) return;
            if (inner && (event.key === "ArrowLeft" || event.key === "Escape")) {
              event.stopPropagation();
              goBack();
            } else if (event.key === "ArrowRight" && focused.dataset.inner !== undefined) {
              focused.click();
            } else if (event.key === "Tab") {
              event.preventDefault();
              floating.layer.onClose(true);
            } else moveInMenu(event, getItems());
          }}
        >
          {inner && (
            <>
              <button
                type="button"
                role="menuitem"
                aria-label={`${inner.label}, back`}
                onClick={goBack}
                className={`${MENU_ITEM_CLASS} !text-faint`}
              >
                <Icon name="chevronRight" className="h-3.5 w-3.5 rotate-180" />
                {inner.label}
              </button>
              <MenuLine />
            </>
          )}
          {actions.map((action, index) => (
            <React.Fragment key={action.label}>
              {index > 0 && index === firstDanger && <MenuLine />}
              <button
                type="button"
                role="menuitem"
                data-item={action.label}
                data-word={action.word}
                data-inner={action.actions && ""}
                disabled={action.disabled}
                onClick={() => {
                  if (action.actions) return setInner(action);
                  floating.layer.onClose(true);
                  action.run?.();
                }}
                className={`${MENU_ITEM_CLASS} disabled:pointer-events-none disabled:opacity-60 ${
                  action.tone === "danger" ? "hover:!text-danger focus:!text-danger" : ""
                }`}
              >
                {action.icon && <span className="flex shrink-0 text-faint">{action.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{action.label}</span>
                  {action.detail && (
                    <span className="block whitespace-normal text-xs leading-4 text-faint">
                      {action.detail}
                    </span>
                  )}
                </span>
                {action.word && (
                  <span className="pl-3 font-mono text-2xs text-faint">{action.word}</span>
                )}
                {action.keys && (
                  <kbd className="self-start pl-3 font-sans text-xs text-faint pointer-coarse:hidden">
                    {action.keys}
                  </kbd>
                )}
                {action.actions && <Icon name="chevronRight" className="h-3.5 w-3.5 text-faint" />}
              </button>
            </React.Fragment>
          ))}
        </div>
      </Floating>
    </>
  );
}

const MenuLine = () => <div role="separator" className="-mx-1 my-1 border-t border-border" />;

/** As high as a line of text, also where a finger needs more to press, which reaches past it */
export const ICON_BUTTON_CLASS =
  "relative inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text disabled:pointer-events-none disabled:opacity-40 pointer-coarse:w-9 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-2 pointer-coarse:before:inset-x-0";

/** Shows with its row, by pointer or keyboard, and always where there is no pointer to bring near */
export const WITH_ROW_CLASS = "with-row";

/** What is beneath the buttons of a row shows through at rest, and makes room for them with it */
export const OVER_ROW_CLASS = "over-row rounded-md";

export const ADD_CLASS =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text pointer-coarse:h-10";

/** Adds one more of something, quiet at the end of what there is, or plain where there is none */
export function AddButton(
  props: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    ref?: React.Ref<HTMLButtonElement>;
    first?: boolean;
  },
) {
  const { className = "", first, children, ...rest } = props;
  return (
    <button type="button" {...rest} className={`${first ? BUTTON_CLASS : ADD_CLASS} ${className}`}>
      <Icon name="plus" className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}

export interface Option {
  value: string;
  label?: string;
  /** What tells it from others alike, such as a type or a description */
  detail?: string;
  /** What is told of each of them, at the end of its row */
  aside?: string;
  /** What finds it besides, though it does not say so */
  words?: string;
  kind?: Kind;
  /** Something to do, said in words rather than by a name */
  icon?: EditIconName;
  /** Told in words, which a name never is */
  inWords?: boolean;
  /** Says how to choose rather than being a choice, so the list stays open after it */
  isMode?: boolean;
}

/** How many options a list draws. Whoever looks for one of the rest types a letter of it. */
const MOST_OPTIONS = 80;

/** A searchable list to choose from, by name. With `create`, what was typed can be chosen too. */
export function OptionList(props: {
  label: string;
  options: Option[];
  chosen?: string[];
  /** Told which way it is to be made where there is more than one to make it */
  onChoose: (value: string, way?: number) => void;
  /** What to say of making what was typed, or of each way there is to do that */
  create?: (typed: string) => React.ReactNode | React.ReactNode[];
  /** What is likely to be made, which comes first for as long as nothing is typed */
  suggested?: string;
  /** Offered besides once something is typed, where they are too many to be read through */
  listDeeper?: () => Option[];
  /** As wide as what is said of any of them may need, for one of several lists in one place */
  isWide?: boolean;
  /** What was chosen on the way here, with a way back to choosing that */
  within?: { label: string; onLeave: () => void };
  /** What to say when there is nothing to choose from */
  empty?: string;
  /** Why what was typed is not there, where that is for a reason */
  missing?: string;
  /** Where several can be chosen, Enter once more, which would only take back the last one */
  onDone?: () => void;
  /** Whether a text that is pasted was more than something to look for, and is done with */
  onPaste?: (text: string) => boolean;
  /** What was typed before it opened */
  typed?: string;
}) {
  const id = React.useId();
  const [typed, setTyped] = React.useState(props.typed ?? "");
  const [position, setPosition] = React.useState(0);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const { chosen = [], listDeeper } = props;
  const isTyped = typed.trim() !== "";
  const deeper = React.useMemo(() => (isTyped ? listDeeper?.() : undefined), [isTyped]);
  const options = deeper ? [...props.options, ...deeper] : props.options;

  const found = React.useMemo(() => {
    const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = options.filter((option) => {
      const { value, label = "", detail = "", words: besides = "" } = option;
      const text = `${label} ${value} ${detail} ${besides}`;
      return words.every((word) => text.toLowerCase().includes(word));
    });
    // What starts with it before what only has it somewhere
    const starts = (option: Option) =>
      (option.label ?? option.value).toLowerCase().startsWith(words[0]) ? 0 : 1;
    return words.length > 0 ? matches.sort((a, b) => starts(a) - starts(b)) : matches;
  }, [props.options, deeper, typed]);
  const wanted = typed.trim() || props.suggested;
  const isMissing = wanted && !options.some(({ value }) => value === wanted);
  const created = isMissing ? props.create?.(wanted) : undefined;
  const ways = (Array.isArray(created) ? created : [created]).filter(Boolean) as React.ReactNode[];
  const shown = found.slice(0, MOST_OPTIONS);
  const count = shown.length + ways.length;
  // Where the one to make stands, and with it where the others begin
  const at = isTyped ? shown.length : 0;
  const first = at === 0 ? ways.length : 0;
  const active = Math.min(position, count - 1);
  // Names alone need little, and what is told from others by a description has room to be read
  const isDescribed = React.useMemo(
    () => props.isWide || props.options.some(({ detail = "" }) => detail.length > 24),
    [props.options],
  );

  React.useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (index: number) => {
    const way = ways.length > 0 && index >= at && index < at + ways.length ? index - at : undefined;
    const option = way === undefined ? shown[index - first] : undefined;
    const value = way === undefined ? option?.value : wanted;
    if (value === undefined) return;
    props.onChoose(value, way);
    setTyped("");
    if (option?.isMode) setPosition(0);
  };
  const optionProps = (index: number) => ({
    id: `${id}-${index}`,
    role: "option",
    "data-active": index === active,
    tabIndex: -1,
    onPointerMove: () => setPosition(index),
    onClick: () => choose(index),
    className: `flex w-full cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 text-left text-ui leading-5 pointer-coarse:py-2.5 ${
      index === active ? "bg-raised text-text" : "text-muted"
    }`,
  });

  const making = ways.map((way, index) => (
    <div key={`new ${index}`} aria-selected={false} {...optionProps(at + index)}>
      <Icon name="plus" className="h-3.5 w-3.5 text-faint" />
      {way}
    </div>
  ));

  return (
    <div
      className={`flex min-h-0 max-w-[calc(100vw-1rem)] flex-col ${isDescribed ? "w-[26rem]" : "w-80"}`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 text-faint">
        {props.within ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Not ${props.within.label}, but another`}
            data-tip="Another"
            // Whoever is about to type goes on typing
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.within.onLeave}
            className="group/within inline-flex h-5 min-w-0 max-w-[50%] shrink-0 cursor-pointer items-center gap-1 rounded bg-raised pl-1.5 pr-1 font-mono text-xs text-text"
          >
            <span className="truncate">{props.within.label}</span>
            <Icon name="close" className="h-3 w-3 text-faint group-hover/within:text-text" />
          </button>
        ) : (
          <Icon name="search" className="h-3.5 w-3.5" />
        )}
        <input
          autoFocus
          role="combobox"
          aria-label={props.label}
          aria-expanded
          aria-controls={id}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          value={typed}
          placeholder={props.label}
          onChange={(event) => {
            setTyped(event.target.value);
            setPosition(0);
          }}
          onPaste={(event) => {
            if (props.onPaste?.(event.clipboardData.getData("text/plain"))) event.preventDefault();
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              const from = active < 0 && step < 0 ? 0 : active;
              setPosition((from + step + count) % Math.max(count, 1));
            } else if (event.key === "Backspace" && !typed && props.within) {
              event.preventDefault();
              props.within.onLeave();
            } else if (event.key === "Enter") {
              event.preventDefault();
              const isDone = event.metaKey || event.ctrlKey;
              // It is done with the list, and not with what that was opened from as well
              if (isDone) event.stopPropagation();
              if (active < 0 && !typed) return props.onDone?.();
              choose(active);
              if (props.onDone) setPosition(-1);
              if (isDone) props.onDone?.();
            }
          }}
          {...SEARCH_INPUT}
          className="h-9 w-full min-w-0 bg-transparent text-ui text-text outline-none placeholder:text-faint max-sm:text-base"
        />
      </div>
      <div
        ref={listRef}
        id={id}
        role="listbox"
        aria-label={props.label}
        className="max-h-72 overflow-y-auto overscroll-contain p-1"
      >
        {at === 0 && making}
        {shown.map((option, index) => {
          const isChosen = chosen.includes(option.value);
          return (
            <div key={option.value} aria-selected={isChosen} {...optionProps(index + first)}>
              {option.kind && <KindIcon kind={option.kind} className="h-3.5 w-3.5 text-faint" />}
              {option.icon && <EditIcon name={option.icon} className="h-3.5 w-3.5 text-faint" />}
              {/* What it says of itself gives way to its name, down to nothing, and a name is told
                  from the others by any part of it */}
              <span
                className={`min-w-0 leading-5 [overflow-wrap:anywhere] ${option.icon || option.inWords ? "" : "font-mono text-xs !leading-5"}`}
              >
                {option.label ?? option.value}
              </span>
              {option.detail && (
                <span className="min-w-0 shrink-[999] truncate text-xs text-faint">
                  {option.detail}
                </span>
              )}
              {option.kind && <span className="sr-only">{option.kind}</span>}
              {option.aside && (
                <span className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-faint">
                  {option.aside}
                </span>
              )}
              {isChosen && (
                <Icon
                  name="check"
                  className={`h-3.5 w-3.5 text-accent ${option.aside ? "" : "ml-auto"}`}
                />
              )}
            </div>
          );
        })}
        {at > 0 && making}
        {count === 0 && (
          <p className="px-2 py-5 text-center text-ui text-muted">
            {options.length === 0
              ? props.empty || "Nothing to choose from"
              : props.missing || "Nothing matches"}
          </p>
        )}
        {found.length > shown.length && (
          <p className="px-2 py-1.5 text-xs text-faint">
            {found.length - shown.length} more. Type to find them.
          </p>
        )}
      </div>
    </div>
  );
}

/** A button that opens a list to choose from. With `several` it stays open for the next one. */
export function Picker(
  props: React.ComponentProps<typeof OptionList> & {
    className?: string;
    align?: "left" | "right";
    several?: boolean;
    tip?: string;
    /** Opens as it comes, for what is chosen next anyway */
    initiallyOpen?: boolean;
    /** Where one list leads to another, so that the next time it is the first again */
    onClosed?: () => void;
    children: React.ReactNode;
  },
) {
  const { className, align, several, tip, initiallyOpen, onClosed, children, onChoose, ...list } =
    props;
  const floating = useFloating(initiallyOpen);
  const { open } = floating;
  React.useEffect(() => {
    if (!open) onClosed?.();
  }, [open]);
  return (
    <>
      <button
        {...floating.button}
        // An icon is named by its tip, and words by themselves, with what is asked besides
        aria-label={tip}
        aria-description={list.label}
        data-tip={tip}
        className={className}
        onKeyDown={(event) => {
          if (open || !isTyping(event)) return;
          // The key goes on to the field of the list, which has the keyboard by then
          event.stopPropagation();
          flushSync(() => floating.setOpen(true));
        }}
      >
        {children}
      </button>
      <Floating {...floating.layer} label={list.label} align={align} isSteady>
        <OptionList
          {...list}
          onChoose={(value, way) => {
            const isMode = list.options.some((option) => option.isMode && option.value === value);
            if (!several && !isMode) floating.layer.onClose(true);
            onChoose(value, way);
          }}
          onPaste={(text) => {
            const isTaken = Boolean(list.onPaste?.(text));
            if (isTaken) floating.layer.onClose(true);
            return isTaken;
          }}
          onDone={several ? () => floating.layer.onClose(true) : undefined}
        />
      </Floating>
    </>
  );
}

let isSettling = false;

/**
 * Whether a field is left only for what is in it to be taken, as when it is saved from within it.
 * What closes once it is left stays open then, with the keyboard back in it.
 */
export const isOnlySettled = () => isSettling;

export function settle(field: HTMLElement) {
  isSettling = true;
  field.blur();
  isSettling = false;
}

/**
 * Has what is read take the keyboard back once the field that was open in its place is closed from
 * the keyboard, unless that went on to somewhere else
 */
export function useKeyboardBack(isOpen: boolean) {
  const ref = React.useRef<HTMLElement | null>(null);
  const wasOpen = React.useRef(isOpen);
  React.useEffect(() => {
    const isClosed = wasOpen.current && !isOpen;
    wasOpen.current = isOpen;
    if (!isClosed || getLastKey() === undefined) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);
  return ref;
}

/**
 * Whether a press on a field has all of it to type over. A number is another one rather than a
 * longer one, and what is given by something else is said anew. Words of one's own are corrected.
 */
const isTypedOver = (field: HTMLElement) =>
  field.inputMode === "decimal" || field.closest("[data-same]") !== null;

/**
 * For a field that has all of it selected as it is entered. Once the press that entered it is over
 * Safari puts the caret where that was instead.
 */
export function keepSelected({ currentTarget: field }: React.PointerEvent<HTMLTextAreaElement>) {
  if (document.activeElement === field) return;
  const keep = (event: MouseEvent) => {
    const isAll = field.selectionStart === 0 && field.selectionEnd === field.value.length;
    if (isAll) event.preventDefault();
  };
  field.addEventListener("mouseup", keep, { once: true });
}

/**
 * What reads as text on the page and takes typing, as wide or as tall as what is in it. Where Enter
 * leads nowhere else the field stays the one in use, with all of it to type over, so that whoever
 * goes on from the keyboard does so from there.
 */
export function TypedText(props: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  /**
   * Takes more than one line. Enter is done with a single one, as anywhere else, and Shift with it
   * starts the second, from where Enter does so by itself.
   */
  multiline?: boolean;
  /** Enter, or Escape, which has put back what was there, or is for what is around it to `leave` */
  onDone?: (kept: boolean) => void | "leave";
  onBlur?: () => void;
  /** At its end or as far into it as it says. With `all`, typing takes the place of what is there. */
  autoFocus?: boolean | number | "all";
  invalid?: boolean;
  inputMode?: "decimal";
  className?: string;
}) {
  const { value, multiline } = props;
  // What Escape goes back to, which is what was there when typing began
  const first = React.useRef(value);
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  const isEntering = React.useRef(false);

  React.useLayoutEffect(() => {
    const field = ref.current;
    const { autoFocus = false } = props;
    if (autoFocus === false || !field) return;
    field.focus();
    if (autoFocus === "all") return field.select();
    const caret = autoFocus === true ? field.value.length : autoFocus;
    field.setSelectionRange(caret, caret);
    // Only as it opens
  }, []);

  function stay() {
    // The keys on a screen are in the way of everything else
    if (window.matchMedia("(pointer: coarse)").matches) return ref.current?.blur();
    props.onBlur?.();
    // Once it shows what came of it
    requestAnimationFrame(() => {
      if (!ref.current) return;
      first.current = ref.current.value;
      ref.current.select();
    });
  }

  const said = value || props.placeholder || "";
  return (
    <span
      className={`inline-grid min-w-0 max-w-full [&>*]:[grid-area:1/1] ${props.className || ""}`}
    >
      {/* Takes the room the text needs, which a field by itself does not. A last line has it too. */}
      <span
        aria-hidden="true"
        className="invisible min-w-[1ch] whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {said + (/\n$|^$/.test(said) ? "\u200b" : "")}
      </span>
      <textarea
        ref={ref}
        rows={1}
        cols={1}
        value={value}
        aria-label={props.label}
        aria-invalid={props.invalid || undefined}
        placeholder={props.placeholder}
        inputMode={props.inputMode}
        onChange={(event) =>
          props.onChange(
            multiline ? event.target.value : event.target.value.replace(/\s*\n\s*/g, " "),
          )
        }
        onFocus={(event) => {
          first.current = value;
          // Whoever goes from one to the next types over it, as in any field of one line
          if (getLastKey() === "Tab") event.currentTarget.select();
        }}
        onPointerDown={(event) => {
          isEntering.current = document.activeElement !== event.currentTarget;
          keepSelected(event);
        }}
        // Once the press is over, as it is what puts the caret somewhere. The next one does so.
        onClick={({ currentTarget: field }) => {
          const isPart = field.selectionStart !== field.selectionEnd;
          if (isEntering.current && !isPart && isTypedOver(field)) field.select();
        }}
        onBlur={props.onBlur}
        onKeyDown={(event) => {
          const { nativeEvent } = event;
          if (nativeEvent.isComposing) return;
          const isNewLine =
            multiline &&
            !event.metaKey &&
            !event.ctrlKey &&
            (event.shiftKey || value.includes("\n"));
          if (event.key === "Enter" && !isNewLine) {
            event.preventDefault();
            // Right away, as Escape may come before what came of it is shown
            first.current = value;
            if (props.onDone) props.onDone(true);
            else stay();
          } else if (event.key === "Escape") {
            const isChanged = value !== first.current;
            if (isChanged) props.onChange(first.current);
            const isTaken = props.onDone && props.onDone(false) !== "leave";
            // Once more, or with nothing to go back from, it closes what the field is in
            if (isChanged || isTaken) event.stopPropagation();
            if (props.onDone) return;
            if (isChanged) stay();
            else event.currentTarget.blur();
          }
        }}
        {...(multiline ? { "data-1p-ignore": "" } : SEARCH_INPUT)}
        // What is above gives it its width, as a field by itself is never as narrow as a letter
        className="block h-full w-0 min-w-full resize-none overflow-hidden whitespace-pre-wrap bg-transparent text-inherit outline-none [font:inherit] [letter-spacing:inherit] placeholder:text-faint [overflow-wrap:anywhere]"
      />
    </span>
  );
}

/**
 * A number that can be typed over, or moved with the arrow keys where it stands alone. What is none, or too much, stays in
 * the field for as long as it is typed, and has the definition as it was before. A part of it, such
 * as the 15 of 150, is not what was meant either.
 */
export function NumberText(props: {
  label: string;
  value: number | undefined;
  onChange: (value: number) => void;
  parse: (typed: string) => number | undefined;
  onStep?: (value: number, step: number) => number;
  /** Among others, where the arrow keys lead to the next of them instead */
  isAmongOthers?: boolean;
  suffix?: string;
  /** What it takes, said to whoever types something else */
  takes?: string;
  autoFocus?: boolean | number | "all";
  className?: string;
}) {
  const { value, parse } = props;
  // Along with what it came to, as it gives way once something else is there, such as in the file
  const [last, setLast] = React.useState<{ text: string; value?: number; before?: number }>();
  const typed = last?.value === value ? last?.text : undefined;
  const parsed = typed === undefined ? value : parse(typed);
  // Nothing at all is on the way to something, and so is a minus
  const isOther = /\w/.test(typed ?? "") && parsed === undefined;

  return (
    // Its suffix and its edges lead to the field as well
    <label
      onFocus={(event) => (event.target as EventTarget as HTMLTextAreaElement).select?.()}
      onKeyDown={(event) => {
        const step = { ArrowUp: 1, ArrowDown: -1 }[event.key];
        if (!step || props.isAmongOthers || isWalkedTo(event.target)) return;
        event.preventDefault();
        setLast(undefined);
        const size = step * (event.shiftKey ? 10 : 1);
        const from = parsed ?? value ?? 0;
        props.onChange(props.onStep ? props.onStep(from, size) : from + size);
      }}
      className={`${INLINE_FIELD_CLASS} relative shrink-0 tabular-nums ${
        typed !== undefined && parsed === undefined ? "focus-within:!ring-danger" : ""
      } ${props.className || ""}`}
    >
      <TypedText
        className="shrink-0"
        label={props.label}
        inputMode="decimal"
        value={typed ?? (value === undefined ? "" : String(value))}
        placeholder="0"
        autoFocus={props.autoFocus}
        invalid={typed !== undefined && parsed === undefined}
        onChange={(text) => {
          const before = typed === undefined ? value : last?.before;
          const next = parse(text) ?? before;
          setLast({ text, value: next, before });
          if (next !== undefined) props.onChange(next);
        }}
        onBlur={() => setLast(undefined)}
      />
      {props.suffix}
      {isOther && props.takes && <Hint>{props.takes}</Hint>}
    </label>
  );
}

/** Why what is being typed is not taken, right under it and in the way of nothing */
export const Hint = (props: { children: React.ReactNode }) => (
  <span
    // From the other end of the field where the page has no room for it, as on a phone
    ref={(hint) => {
      if (hint && hint.getBoundingClientRect().right > window.innerWidth) {
        hint.style.left = "auto";
        hint.style.right = "0";
      }
    }}
    role="alert"
    className="absolute left-0 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-elevated px-2 py-1 font-sans text-xs font-normal leading-4 text-danger shadow-pop"
  >
    {props.children}
  </span>
);

/**
 * Something typed over where it stands: as the text around it, until it is pointed at or in use.
 * Its margins take back the room its edges need, so it is that much wider than what it stands in.
 */
export const INLINE_FIELD_CLASS =
  "-mx-1 inline-flex min-w-0 max-w-[calc(100%+0.5rem)] cursor-text rounded px-1 transition-colors hover:bg-raised focus-within:bg-surface focus-within:ring-1 focus-within:ring-accent";

/** The same for what is chosen from a list */
export const INLINE_BUTTON_CLASS =
  "-mx-1 inline-flex min-w-0 max-w-[calc(100%+0.5rem)] cursor-pointer items-center gap-1 rounded px-1 text-left outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised";

/** An icon that opens something, which is named by its tip, is there to add to a value */
const SAYS_VALUE =
  "textarea, input:not([type=color]), [role=switch], [aria-haspopup]:not(.with-part, [data-tip])";
const CONTROL = `${SAYS_VALUE}, [data-set]`;

/** The first thing in an element that can be typed in, chosen from or pressed */
export function focusFirst(element: Element | null | undefined) {
  return takeKeyboard(element?.querySelector<HTMLElement>(CONTROL));
}

/** Goes on in what was just added. One that is chosen from a list has that open for it. */
export function sayFirst(element: Element | null | undefined) {
  const control = focusFirst(element);
  if (control?.matches("[aria-haspopup][aria-expanded=false]")) control.click();
  return control;
}

/** Whether a key is a letter or a digit that is typed, wherever the keyboard is */
export const isTyping = ({ key, metaKey, ctrlKey, altKey }: React.KeyboardEvent) =>
  /^[\p{L}\d]$/u.test(key) && !metaKey && !ctrlKey && !altKey;

/** Goes on in a control, where typing takes the place of what it says */
function takeKeyboard(control: HTMLElement | null | undefined) {
  control?.focus();
  (control as HTMLTextAreaElement | undefined)?.select?.();
  return control;
}

/** What the header takes of the window at its top, and the bar with what is unsaved at its end */
const [COVERED_ABOVE, COVERED_BELOW] = [128, 96];

/** Has all of what was just added be seen, or as much of it from its start as there is room for */
export function bringIntoView(element: Element, last = element) {
  const above = element.getBoundingClientRect().top - COVERED_ABOVE;
  const below = last.getBoundingClientRect().bottom - (window.innerHeight - COVERED_BELOW);
  const top = above < 0 ? above : Math.min(Math.max(below, 0), above);
  if (top !== 0) window.scrollBy({ top, behavior: prefersStill() ? "instant" : "smooth" });
}

/** The first value there is in it, before its names and what arranges it */
export const findFirst = (element: Element) =>
  element.querySelector<HTMLElement>(SAYS_VALUE) ??
  element.querySelector<HTMLElement>(
    "button:not([data-put-back]):not([data-grip]), input, textarea, [tabindex='0']",
  );

/** Whatever says the same in an element, be it to read or to type in, which has no quotes */
function listSaying(text: string, within: Element) {
  const unquote = (each: string) => each.replace(/^"(.*)"$/s, "$1").trim();
  const said = unquote(text);
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const found: Node[] = [];
  while (said && walker.nextNode()) {
    const node = walker.currentNode;
    // What a field began with is still in it, where nobody sees it
    if (node.parentNode instanceof HTMLTextAreaElement) continue;
    const its = node instanceof HTMLTextAreaElement ? node.value : node.nodeValue;
    if (its !== null && unquote(its) === said) found.push(node);
  }
  return found;
}

/** The middle of it, as a field is as tall as its line and a text only as its letters */
function getMiddle(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const { top, bottom } = (node instanceof Element ? node : range).getBoundingClientRect();
  return (top + bottom) / 2;
}

/**
 * Opens what changes something, and goes on in whatever of it stands where it was pressed. This is
 * for what looks the same open as it did, so that a part of it is one press away and not two. What
 * was pressed stays under the pointer, also where something above it takes more room by then.
 */
export function openInPlace(event: React.MouseEvent, open: () => void) {
  const { clientX: x, clientY: y, currentTarget } = event;
  const pressed = getPressed(event);
  const { parentElement } = currentTarget;
  const alike = pressed && parentElement ? listSaying(pressed.text, parentElement) : [];
  const index = pressed ? alike.indexOf(pressed.node) : -1;
  const before = index === -1 ? 0 : getMiddle(alike[index]);
  flushSync(open);
  const same = index === -1 ? undefined : listSaying(pressed!.text, parentElement!)[index];
  if (same) window.scrollBy({ top: getMiddle(same) - before, behavior: "instant" });
  let element = document.elementFromPoint(x, y);
  // Beside it is as good, such as on the name of a value
  while (element && !element.matches(CONTROL) && !element.querySelector(CONTROL)) {
    element = element.parentElement;
  }
  if (!element || !parentElement?.contains(element)) return;
  const control = element.matches(CONTROL)
    ? (element as HTMLElement)
    : element.querySelector<HTMLElement>(CONTROL)!;
  control.focus({ preventScroll: true });
  if (control instanceof HTMLTextAreaElement && isTypedOver(control)) {
    control.select();
  } else if (control instanceof HTMLTextAreaElement) {
    const { length } = control.value;
    const caret = pressed?.text === control.value ? pressed.offset : length;
    control.setSelectionRange(caret, caret);
  } else if (
    pressed?.text.trim() &&
    control.matches("[aria-haspopup], [data-renames], [role=switch]")
  ) {
    // What it says was pressed, rather than its name or an empty place
    if (control.textContent?.includes(pressed.text.trim())) control.click();
  }
}

/** Around whatever is being typed into, so that a field looks the same everywhere */
export const FIELD_CLASS =
  "rounded-md bg-surface ring-1 ring-edge transition-shadow focus-within:ring-accent";

/** What is wrong, right under what it is about */
export function Problems(props: { field: Pick<Field, "problems"> }) {
  if (props.field.problems.length === 0) return null;
  // One for every item that has it says no more than one does
  const messages = [...new Set(props.field.problems.map(({ message }) => message))];
  return (
    <ul className="mt-1 space-y-0.5 text-xs leading-4 text-danger" role="alert">
      {messages.map((message) => (
        <li key={message} className="[overflow-wrap:anywhere]">
          <Message>{message}</Message>
        </li>
      ))}
    </ul>
  );
}

/** What adds to a value: a field that is empty so far, or a list to choose from */
const ADDS_VALUE = "textarea, [aria-haspopup=dialog]";

/** Goes on to what a value gets next, besides what it has already */
export function focusAdder(line: Element | null | undefined) {
  const adder = [...(line?.querySelectorAll<HTMLElement>(ADDS_VALUE) || [])].pop();
  adder?.focus();
  if (adder?.matches("button")) adder.click();
}

/**
 * Keeps the keyboard where it is as that becomes another control. A field turns into a list to
 * choose from once it has been read what its value may be, which can be after it is in use.
 */
function useKeptKeyboard(ref: React.RefObject<HTMLElement | null>) {
  const held = React.useRef<Element | undefined>(undefined);
  const name = React.useRef<string | null | undefined>(undefined);
  React.useLayoutEffect(() => {
    const [last, area] = [held.current, ref.current];
    if (last?.isConnected) return;
    // Closed since, it begins anew
    held.current = undefined;
    if (!last || !area || document.activeElement !== document.body) return;
    const line = name.current && area.querySelector(`[data-name="${CSS.escape(name.current)}"]`);
    if (!line) return;
    if (last.matches("textarea") && (last as HTMLTextAreaElement).value === "") focusAdder(line);
    else focusFirst(line);
  });
  return (event: React.FocusEvent) => {
    held.current = event.target;
    name.current = event.target.closest("[data-name]")?.getAttribute("data-name");
  };
}

/**
 * Something that is read far more often than changed, such as conditions. It looks as it always
 * does, a press anywhere but on a link opens what changes it in its place, and a press elsewhere
 * or Escape closes that again. What was changed is already kept.
 */
export function EditArea(props: {
  label: string;
  field: Marked;
  /** What reads it, or nothing where there is nothing yet */
  children?: React.ReactNode;
  open: boolean;
  /** With the press that opens it, where it was one */
  setOpen: (open: boolean, event?: React.MouseEvent) => void;
  /** Opened from elsewhere, for what is said next */
  autoFocus?: boolean;
  /** Where to go from here once it is said, instead of staying */
  onDone?: () => void;
  editor: () => React.ReactNode;
  /** Shows where to press besides, as what reads it may be links for the most part */
  hasPencil?: boolean;
  className?: string;
  "data-clip"?: string;
}) {
  const { open, setOpen } = props;
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const editorRef = React.useRef<HTMLDivElement | null>(null);
  const close = () => setOpen(false);
  const noteInside = usePressElsewhere(open, close, true);
  // Whoever opened it from the keyboard goes on in it, unless a part of it asked for that itself
  const byKeyboard = React.useRef(false);
  const noteFocus = useKeptKeyboard(editorRef);
  const { autoFocus = false } = props;
  const openedAt = React.useRef(0);
  React.useEffect(() => {
    openedAt.current = Date.now();
    const editor = editorRef.current;
    if (!open || !(byKeyboard.current || autoFocus) || !editor) return;
    byKeyboard.current = false;
    if (!editor.contains(document.activeElement)) takeKeyboard(findFirst(editor));
    if (autoFocus) bringIntoView(editor);
  }, [open, autoFocus]);

  if (open) {
    return (
      <div
        ref={editorRef}
        role="group"
        data-clip={props["data-clip"]}
        data-open=""
        data-in-reading=""
        aria-label={props.label}
        onPointerDownCapture={noteInside}
        onFocus={noteFocus}
        onClickCapture={(event) => {
          // The second half of a double click is not for what came to be under the pointer
          if (event.detail > 1 && Date.now() - openedAt.current < 500) event.stopPropagation();
        }}
        onKeyDown={(event) => {
          const isDone = event.key === "Enter" && (event.metaKey || event.ctrlKey);
          if (event.key !== "Escape" && !isDone) return;
          event.stopPropagation();
          close();
          if (isDone && props.onDone) return props.onDone();
          // Where it was read, as what it is of can begin far above that
          requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
        }}
        onBlur={({ relatedTarget, currentTarget }) => {
          // Left with the keyboard, it closes as it does by a press elsewhere
          if (getLastKey() === undefined || !(relatedTarget instanceof Element)) return;
          if (currentTarget.contains(relatedTarget)) return;
          if (!relatedTarget.closest("[role=dialog], [role=menu]")) close();
        }}
        className={`relative ${props.className || ""}`}
      >
        <ChangeMark field={props.field} />
        {props.editor()}
        <Problems field={props.field} />
      </div>
    );
  }

  return (
    <div
      data-area=""
      data-clip={props["data-clip"]}
      className={`group/area relative cursor-text rounded-md outline-offset-4 transition-colors ${props.className || ""}`}
      onClick={(event) => {
        // Reading goes on: links lead, buttons act, and a selection is to be copied
        if ((event.target as Element).closest("a, button")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        setOpen(true, event);
      }}
    >
      <ChangeMark field={props.field} />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-1.5 rounded-md bg-raised/50 opacity-0 transition-opacity group-hover/area:opacity-100 group-has-[>button:focus-visible]/area:opacity-100 group-has-[>button:focus-visible]/area:ring-2 group-has-[>button:focus-visible]/area:ring-accent"
      />
      <div className="relative">
        {props.children}
        <Problems field={props.field} />
      </div>
      <button
        ref={buttonRef}
        type="button"
        aria-label={props.label}
        onClick={(event) => {
          byKeyboard.current = event.detail === 0;
          setOpen(true);
        }}
        // The whole area is there to be pressed, so mostly this is for whoever comes by keyboard,
        // which is around all of it then
        className={`absolute right-0 top-0 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-raised opacity-0 outline-none transition-opacity ${
          props.hasPencil
            ? "text-muted hover:text-text focus-visible:opacity-100 pointer-fine:group-hover/area:opacity-100"
            : "pointer-events-none"
        }`}
      >
        {props.hasPencil && <EditIcon name="pencil" className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}
