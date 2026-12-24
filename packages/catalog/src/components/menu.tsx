import * as React from "react";

/**
 * A button and the menu it opens. Arrow keys move between items and wrap, Home and End jump, Tab
 * leaves, and Escape or a press elsewhere closes, handing focus back to the button.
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
      ref: menuRef,
      id,
      role: "menu",
      "aria-label": label,
      onKeyDown: (event: React.KeyboardEvent) => {
        const items = getItems();
        const current = items.indexOf(document.activeElement as HTMLElement);
        const move = (index: number) => {
          event.preventDefault();
          items[(index + items.length) % items.length]?.focus();
        };
        if (event.key === "ArrowDown") move(current + 1);
        else if (event.key === "ArrowUp") move(current - 1);
        else if (event.key === "Home") move(0);
        else if (event.key === "End") move(items.length - 1);
        else if (event.key === "Tab") close(false);
      },
    },
  };
}

/** The surface of anything that floats: a menu, a list of suggestions, a filter's choices */
export const POPOVER_CLASS = "overflow-hidden rounded-lg bg-elevated p-1 shadow-pop";

export const MENU_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-[5px] px-2 py-1.5 text-left text-[13px] leading-5 text-muted outline-none hover:bg-raised hover:text-text focus:bg-raised focus:text-text";
