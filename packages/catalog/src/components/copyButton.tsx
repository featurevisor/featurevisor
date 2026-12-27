import * as React from "react";

import { Icon } from "./icons";

/** Puts a text on the clipboard, with whatever way the browser has for it */
export async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through for browsers that expose the API but deny access in the current context.
    }
  }

  const active = document.activeElement as HTMLElement | null;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();

  let copied = false;

  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
    active?.focus({ preventScroll: true });
  }

  if (!copied) {
    throw new Error("Could not copy");
  }
}

/** Copies something, and says in its own place whether it did */
export function CopyButton(props: {
  /** What is copied, in a word or two */
  what: string;
  getText: () => string;
  className: string;
}) {
  const { what } = props;
  const [status, setStatus] = React.useState<"idle" | "copied" | "error">("idle");
  const resetTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => () => clearTimeout(resetTimer.current), []);

  async function handleCopy() {
    clearTimeout(resetTimer.current);
    try {
      await copyText(props.getText());
      setStatus("copied");
    } catch {
      setStatus("error");
    }
    resetTimer.current = setTimeout(() => setStatus("idle"), 2000);
  }

  const verb = { idle: "Copy", copied: "Copied", error: "Could not copy" }[status];
  const tone = {
    idle: "",
    copied: "bg-emerald-50 text-emerald-700 !opacity-100",
    error: "bg-rose-50 text-rose-700 !opacity-100",
  }[status];

  return (
    <>
      <button
        type="button"
        aria-label={`${verb} ${what}`}
        data-tip={`${verb} ${what}`}
        onClick={handleCopy}
        className={`${props.className} ${tone}`}
      >
        <Icon name={status === "copied" ? "check" : "copy"} className="h-3.5 w-3.5" />
      </button>
      <span className="sr-only" aria-live="polite">
        {status === "idle" ? "" : `${verb} ${what}`}
      </span>
    </>
  );
}
