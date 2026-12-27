import * as React from "react";
import { useNavigate } from "react-router-dom";

import { useEditorialShortcuts } from "../editable";
import { getBasePath } from "../entityTypes";
import { getSearchKeys } from "../platform";
import { CATALOG_PAGES, getPageRoute } from "./pages";
import { CloseButton, DIALOG_CLASS, Key, OVERLAY_CLASS } from "./ui";

const SEQUENCE_TIMEOUT = 1200;

function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;

  return Boolean(
    element &&
    (element.tagName === "INPUT" ||
      element.tagName === "TEXTAREA" ||
      element.tagName === "SELECT" ||
      element.isContentEditable),
  );
}

/** The rest of the shortcuts, each with the keys that do it */
const getGeneral = (): Array<{ label: string; keys: string[] }> => [
  { label: "Search, or run a command", keys: getSearchKeys() },
  { label: "The next and the previous row of a list", keys: ["j", "k"] },
  { label: "The previous and the next tab", keys: ["←", "→"] },
  { label: "Collapse or expand the sidebar", keys: ["["] },
  { label: "This list", keys: ["?"] },
];

function ShortcutRow(props: { label: string; keys: string[] }) {
  return (
    <div className="flex items-center justify-between gap-4 text-ui leading-6">
      <dt className="text-muted">{props.label}</dt>
      <dd className="flex shrink-0 gap-1">
        {props.keys.map((key) => (
          <Key key={key}>{key}</Key>
        ))}
      </dd>
    </div>
  );
}

/** "g" then a letter jumps to a section; "?" lists every shortcut. */
export function KeyboardShortcuts(props: {
  setKey?: string;
  onToggleSidebar?: () => void;
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  const navigate = useNavigate();
  const { open, setOpen } = props;
  const editing = useEditorialShortcuts();
  const pendingSince = React.useRef(0);
  const basePath = getBasePath(props.setKey);
  // The document listener outlives a render, so it reaches the latest handler through a ref.
  const toggleSidebarRef = React.useRef(props.onToggleSidebar);
  toggleSidebarRef.current = props.onToggleSidebar;

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;

      if (event.key === "Escape") {
        setOpen(false);
        return;
      }

      if (event.key === "?") {
        event.preventDefault();
        setOpen((current) => !current);
        return;
      }

      if (event.key === "[") {
        event.preventDefault();
        toggleSidebarRef.current?.();
        return;
      }

      const pending = Date.now() - pendingSince.current < SEQUENCE_TIMEOUT;

      if (pending) {
        pendingSince.current = 0;
        const target = CATALOG_PAGES.find((item) => item.key === event.key.toLowerCase());

        if (target) {
          event.preventDefault();
          setOpen(false);
          navigate(getPageRoute(basePath, target));
        }
        return;
      }

      if (event.key.toLowerCase() === "g") pendingSince.current = Date.now();
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [basePath, navigate, setOpen]);

  if (!open) return null;

  return (
    <div className={OVERLAY_CLASS} onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className={`${DIALOG_CLASS} max-w-md`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border py-3 pl-5 pr-3">
          <h2 className="section-title">Keyboard shortcuts</h2>
          <CloseButton onClick={() => setOpen(false)} autoFocus />
        </div>
        <div className="max-h-[70vh] space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
          <dl className="space-y-1.5">
            {getGeneral().map((item) => (
              <ShortcutRow key={item.label} {...item} />
            ))}
          </dl>
          {editing.length > 0 && (
            <section>
              <h3 className="caption mb-2">Edit</h3>
              <dl className="grid gap-x-10 gap-y-1.5 sm:grid-cols-2">
                {editing.map((item) => (
                  <ShortcutRow key={item.label} {...item} />
                ))}
              </dl>
              <p className="mt-2 text-xs leading-5 text-faint">
                What is pointed at, or has the keyboard, is what is copied or moved, and is where
                something is pasted.
              </p>
            </section>
          )}
          <section>
            <h3 className="caption mb-2">Go to a page</h3>
            <dl className="grid gap-x-10 gap-y-1.5 sm:grid-cols-2">
              {CATALOG_PAGES.map((page) => (
                <ShortcutRow key={page.key} label={page.label} keys={["g", page.key]} />
              ))}
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
