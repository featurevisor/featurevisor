import * as React from "react";

import type { Path, Places } from "../editable";
import { ChangeMark, NewContext, type Marked } from "./marks";
import { AddButton, Hint, Problems, TypedText, WITH_ROW_CLASS } from "./parts";
import { renameNamed } from "./references";
import { drafts, openAt, useField, useOpened } from "./state";
import { getAt, isObject } from "./values";

const OPEN_CLASS = "-mx-1 rounded bg-surface px-1 ring-1 ring-accent";
const CLOSED_CLASS =
  "-mx-1 cursor-text rounded px-1 outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent";

/** Words where they stand, typed over in the type they are read in */
export function TextControl(props: Places["text"] & { children?: React.ReactNode }) {
  const { at, label, block, children } = props;
  const field = useField<string>(at);
  // Where the caret goes, once it is open
  const [open, setOpen] = React.useState<number | boolean>(false);
  useOpened(at, () => setOpen(true));

  if (open !== false) {
    return (
      <span className={`relative ${block ? "mt-0.5 block text-ui leading-5 text-muted" : "block"}`}>
        <ChangeMark field={field} />
        <span className={`flex ${OPEN_CLASS}`}>
          <TypedText
            label={label}
            value={field.value ?? ""}
            placeholder={`Add a ${label}`}
            // A summary or a message is one line, unless its file has more already
            multiline={label === "description" || block || field.value?.includes("\n")}
            autoFocus={open}
            onChange={(text) => field.set(text || undefined, "text")}
            onDone={() => setOpen(false)}
            onBlur={() => {
              setOpen(false);
              // One that was added and then left alone never was
              if (field.value === "") field.set(undefined);
            }}
            className="flex-1"
          />
        </span>
        <Problems field={field} />
      </span>
    );
  }
  if (!children) {
    // What is there may be shown elsewhere, as a long description is
    return props.offer && !field.value ? (
      <AddButton
        // Where a row has no room for it, or no pointer to bring it, its menu has the same
        className={`-ml-1.5 ${props.offer === "with-row" ? `-my-1 hidden @xl:inline-flex pointer-coarse:!hidden ${WITH_ROW_CLASS}` : ""}`}
        onClick={() => setOpen(true)}
      >
        Add a {label}
      </AddButton>
    ) : null;
  }
  return (
    <Rest
      field={field}
      label={`Edit ${label}`}
      block={block}
      onOpen={(event) => setOpen(getOffset(event, field.value) ?? true)}
    >
      {children}
    </Rest>
  );
}

/** How far into a text a press was, where the page has it as it is written */
export function getOffset(event: React.MouseEvent | undefined, text: unknown): number | undefined {
  const target = event?.currentTarget;
  if (!event || !target || target.textContent !== text) return undefined;
  const { clientX, clientY } = event;
  const caret = document.caretPositionFromPoint?.(clientX, clientY);
  const range = caret ? undefined : document.caretRangeFromPoint?.(clientX, clientY);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE || !target.contains(node)) return undefined;
  // A text may be in several parts, such as one for each of its words
  const before = document.createRange();
  before.setStart(target, 0);
  before.setEnd(node, caret?.offset ?? range?.startOffset ?? 0);
  return before.toString().length;
}

/** Reads as it always does, and opens at a press that is not on a link */
export function Rest(props: {
  field: Marked;
  label: string;
  block?: boolean;
  /** With the press that opens it, where it was not opened from the keyboard */
  onOpen: (event?: React.MouseEvent) => void;
  /** What was there before, where that is short enough to say */
  was?: string;
  markClassName?: string;
  children: React.ReactNode;
}) {
  const Tag = props.block ? "div" : "span";
  return (
    <Tag className={props.block ? "relative" : "relative inline-block max-w-full"}>
      <ChangeMark field={props.field} was={props.was} className={props.markClassName} />
      <Tag
        role="button"
        tabIndex={0}
        aria-label={props.label}
        className={`${CLOSED_CLASS} ${
          // As wide as its text and the room beside it, which the margins take back
          props.block ? "block" : "inline-block max-w-[calc(100%+0.5rem)]"
        }`}
        onClick={(event: React.MouseEvent) => {
          const link = (event.target as Element).closest("a");
          if (link && !link.getAttribute("href")?.startsWith("#")) return;
          if (window.getSelection()?.isCollapsed === false) return;
          event.preventDefault();
          props.onOpen(event);
        }}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          props.onOpen();
        }}
      >
        {props.children}
      </Tag>
      <Problems field={props.field} />
    </Tag>
  );
}

/**
 * A name that is typed over, and only taken once it is typed in full, as others may go by it.
 * Whatever else in the definition says it follows along.
 */
export function NameInput(props: {
  value: string;
  label: string;
  taken?: string[];
  /** With whether it was Enter that ended it, for what is said after a name */
  onDone: (name: string | undefined, isEntered: boolean) => void;
  className?: string;
}) {
  const [typed, setTyped] = React.useState(props.value);
  const isTaken = typed !== props.value && props.taken?.includes(typed);
  const finished = React.useRef(false);
  const finish = (kept: boolean, isEntered = false) => {
    if (finished.current) return;
    finished.current = true;
    const isNew = kept && typed && typed !== props.value && !isTaken;
    props.onDone(isNew ? typed : undefined, isEntered);
  };
  return (
    <span
      className={`relative inline-flex min-w-0 max-w-[calc(100%+0.5rem)] ${OPEN_CLASS} ${isTaken ? "!ring-danger" : ""}`}
    >
      <TypedText
        label={props.label}
        value={typed}
        placeholder={props.label}
        autoFocus="all"
        invalid={isTaken}
        // A name is one word, and a space typed in it is most likely meant as a dash
        onChange={(text) => setTyped(text.replace(/\s+/g, "-"))}
        onDone={(kept) => finish(kept, kept)}
        onBlur={() => finish(true)}
        // One that is still to be named has nothing yet to be as wide as
        className={`${props.value ? "" : "min-w-48"} ${props.className || ""}`}
      />
      {isTaken && <Hint>There is one called that already</Hint>}
    </span>
  );
}

/** The property an item of a list is named by, where it is not named by where it is */
export const NAMED_BY: Partial<Record<Places["name"]["what"], string>> = {
  rule: "key",
  override: "key",
  variableOverride: "key",
  variation: "value",
  mutation: "key",
  issue: "key",
};

export function NameControl(props: Places["name"] & { children?: React.ReactNode }) {
  const { at, what, again } = props;
  const isInNew = React.useContext(NewContext);
  const property = NAMED_BY[what];
  const nameAt = property ? [...at, property] : at;
  const [open, setOpen] = React.useState(false);
  const own = String(at[at.length - 1]);
  const field = useField<string>(nameAt);
  const { definition } = field;
  const siblings = useField(at.slice(0, -1)).value;
  useOpened([...at, again ? "name again" : "name"], () => setOpen(true));
  if (what === "force") return props.children;

  const name = property ? (field.value ?? "") : own;
  const rename = (next: string) =>
    what === "variation" || what === "variable"
      ? drafts.change(definition, (value) => renameNamed(value, what, name, next))
      : field.set(next);
  if (open) {
    return (
      <NameInput
        label={`Name of this ${what === "variableOverride" ? "override" : what}`}
        value={name}
        taken={getNames(siblings, property)}
        onDone={(next, isEntered) => {
          setOpen(false);
          if (next) rename(next);
          // How many get it is what is said next of one that nobody has yet
          if (isEntered && isInNew && what === "variation") openAt([...at, "weight"]);
        }}
      />
    );
  }
  const mark = {
    ...field,
    changed: property ? field.changed && !field.added && !again : false,
    problems: [],
    putBack: () => rename(field.original!),
  };
  return (
    <Rest
      field={mark}
      label={`Rename ${name}`}
      onOpen={() => setOpen(true)}
      was={field.original}
      // In the margin of its row, where its colour is before it
      markClassName={what === "variation" ? "!-left-[1.875rem]" : undefined}
    >
      {props.children}
    </Rest>
  );
}

export function getNames(list: unknown, property?: string): string[] {
  if (Array.isArray(list)) {
    return list.map((item) => String(getAt(item, [property ?? "key"]) ?? ""));
  }
  return isObject(list) ? Object.keys(list) : [];
}

/** A name like the one wanted that none of the others has */
export function getFreeName(wanted: string, taken: string[]) {
  if (!taken.includes(wanted)) return wanted;
  const stem = wanted.replace(/-?\d+$/, "");
  if (!stem) {
    // Rules that are only numbered go on being so
    let next = Number(wanted);
    while (taken.includes(String(next))) next++;
    return String(next);
  }
  let count = 2;
  while (taken.includes(`${stem}-${count}`)) count++;
  return `${stem}-${count}`;
}

/** Adds one more, and has it named at once */
export function openName(at: Path) {
  openAt([...at, "name"]);
}
