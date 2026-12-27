import * as React from "react";

import { getLastKey } from "../platform";
import { Icon, type IconName } from "./icons";
import { usePresence } from "./presence";

/** How soon a letter follows another where both are of one word */
const WORD_TIME = 700;
let typed = { text: "", at: -WORD_TIME };

/**
 * What the keys do in a menu: the arrows go around it, Home and End to its ends, and a letter to
 * the next item that starts with it.
 */
export function moveInMenu(event: React.KeyboardEvent, items: HTMLElement[]) {
  const current = items.indexOf(document.activeElement as HTMLElement);
  const move = (index: number) => {
    event.preventDefault();
    items[(index + items.length) % items.length]?.focus();
  };
  if (event.key === "ArrowDown") move(current + 1);
  else if (event.key === "ArrowUp") move(current - 1);
  else if (event.key === "Home") move(0);
  else if (event.key === "End") move(items.length - 1);
  else if (/^.$/u.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const letter = event.key.toLowerCase();
    const isGoingOn = event.timeStamp - typed.at < WORD_TIME && typed.text !== letter;
    // A space is one of its letters within a word, and otherwise presses the item
    if (letter === " " && !isGoingOn) return;
    event.preventDefault();
    typed = { text: isGoingOn ? typed.text + letter : letter, at: event.timeStamp };
    // A letter goes on to the next, and a word stays with the one that it still is
    const from = isGoingOn ? Math.max(current, 0) : current + 1;
    const next = [...items.slice(from), ...items.slice(0, from)].find((item) =>
      [item.textContent, item.dataset.word].some((each) =>
        each?.trim().toLowerCase().startsWith(typed.text),
      ),
    );
    if (next) move(items.indexOf(next));
  }
}

/**
 * A button and the menu it opens. Arrow keys move between items and wrap, Home and End jump, a
 * letter goes to the next item starting with it, Tab leaves, and Escape or a press elsewhere
 * closes, handing focus back to the button.
 */
export function useMenu(label: string) {
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  // Which item takes focus when the menu opens: the first, or the last after ArrowUp.
  const [initialFocus, setInitialFocus] = React.useState<"first" | "last">("first");
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  const close = React.useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const getItems = () => [
    ...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') || []),
  ];

  React.useEffect(() => {
    if (!open) return;

    const items = getItems();
    const chosen = items.find((item) => item.getAttribute("aria-checked") === "true");
    (initialFocus === "last" ? items[items.length - 1] : chosen || items[0])?.focus();

    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) close(false);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        close(Boolean(containerRef.current?.contains(document.activeElement)));
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, initialFocus, close]);

  function openAt(focus: "first" | "last") {
    setInitialFocus(focus);
    setOpen(true);
  }

  return {
    open,
    close,
    containerRef,
    buttonProps: {
      ref: buttonRef,
      type: "button" as const,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      "aria-controls": open ? id : undefined,
      onClick: () => (open ? close(false) : openAt("first")),
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        openAt(event.key === "ArrowUp" ? "last" : "first");
      },
    },
    menuProps: {
      open,
      ref: menuRef,
      id,
      role: "menu",
      "aria-label": label,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === "Tab") close(false);
        else moveInMenu(event, getItems());
      },
    },
  };
}

/** As long as `pop-out` takes */
const LEAVE = 90;

/**
 * What a button opens beneath it: a menu, or a filter's choices. It grows from the button's
 * corner and fades when it closes, showing what it last held. While it leaves, nothing in it can
 * be reached, and with the keyboard it comes and goes at once.
 */
export function Popover(
  props: React.HTMLAttributes<HTMLDivElement> & {
    open: boolean;
    align?: "left" | "right";
    ref?: React.Ref<HTMLDivElement>;
  },
) {
  const { open, align = "left", className = "", children, role, ...rest } = props;
  const { present, leaving } = usePresence(open, LEAVE);
  const instant = React.useMemo(() => open && getLastKey() !== undefined, [open]);
  const held = React.useRef(children);
  if (open) held.current = children;
  if (!present) return null;

  return (
    <div
      {...rest}
      role={leaving ? "presentation" : role}
      inert={leaving}
      className={`absolute top-full z-40 mt-1.5 overflow-hidden rounded-lg bg-elevated shadow-pop ${
        align === "right" ? "right-0 origin-top-right" : "left-0 origin-top-left"
      } ${leaving ? "pop-out" : instant ? "" : "pop-in"} ${className}`}
    >
      {held.current}
    </div>
  );
}

export const MENU_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2.5 whitespace-nowrap rounded px-2 py-1.5 text-left text-ui leading-5 text-muted outline-none hover:bg-raised hover:text-text focus:bg-raised focus:text-text pointer-coarse:py-2.5";

/**
 * One value out of several, such as a sort order or an environment: a button that says the
 * chosen one and a menu of them all. The browser's own select would bring its own look with it.
 */
export function SelectMenu<Value extends string>(props: {
  label: string;
  value: Value;
  options: Array<{ value: Value; label: string; detail?: React.ReactNode }>;
  onChange: (value: Value) => void;
  icon?: IconName;
  /** Where it sits in its row, such as pulled out so its text lines up with the page */
  containerClassName?: string;
  /** The button's look, which is quiet text unless told */
  className?: string;
  /** What the button says, when not the chosen option's label */
  children?: React.ReactNode;
  align?: "left" | "right";
  menuClassName?: string;
}) {
  const menu = useMenu(props.label);
  const chosen = props.options.find((option) => option.value === props.value);

  return (
    <div ref={menu.containerRef} className={`relative min-w-0 ${props.containerClassName || ""}`}>
      <button
        {...menu.buttonProps}
        aria-label={`${props.label}: ${chosen?.label ?? props.value}`}
        className={`inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-md text-ui outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
          props.className ??
          "px-2 text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised aria-expanded:text-text"
        }`}
      >
        {props.icon && <Icon name={props.icon} className="h-3.5 w-3.5 text-faint" />}
        {props.children ?? <span className="min-w-0 truncate">{chosen?.label ?? props.value}</span>}
        <Icon name="chevronDown" className="h-3.5 w-3.5 text-faint" />
      </button>
      <Popover
        {...menu.menuProps}
        align={props.align}
        className={`max-h-80 min-w-44 overflow-y-auto overscroll-contain p-1 ${props.menuClassName || ""}`}
      >
        {menu.open &&
          props.options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === props.value}
              tabIndex={-1}
              onClick={() => {
                menu.close(true);
                props.onChange(option.value);
              }}
              className={`${MENU_ITEM_CLASS} aria-checked:text-text`}
            >
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {option.detail}
              <Icon
                name="check"
                className={`h-3.5 w-3.5 text-accent ${option.value === props.value ? "" : "invisible"}`}
              />
            </button>
          ))}
      </Popover>
    </div>
  );
}
