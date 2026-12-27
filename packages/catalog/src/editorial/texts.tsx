import * as React from "react";
import { useNavigate } from "react-router-dom";

import type { Path, Places } from "../editable";
import type { Definition } from "./client";
import { getComments, type Comment } from "./comments";
import { ChangeMark, NewContext, type Marked } from "./marks";
import {
  AddButton,
  Hint,
  isOnlySettled,
  Problems,
  TypedText,
  useKeyboardBack,
  WITH_ROW_CLASS,
  INLINE_BUTTON_CLASS,
} from "./parts";
import { getNames, NAMED_BY, toName } from "./names";
import { getPressed, measureUpTo } from "./pressed";
import { renameRoot, renameNamed } from "./references";
import { getRoute } from "./routes";
import {
  drafts,
  openAt,
  useEntry,
  useField,
  useLocate,
  useOpened,
  useShown,
  useTypingOver,
  useWhose,
} from "./state";
import { useExpecting } from "./testsOf";
import type { Value } from "./values";

const OPEN_CLASS = "-mx-1 rounded bg-surface px-1 ring-1 ring-accent";
const CLOSED_CLASS =
  "-mx-1 cursor-text rounded px-1 outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent";

/** Goes to a definition's file, where a hint says what to do there: see `SourceEditor` */
export function useGoToSource() {
  const { setKey } = useShown();
  const navigate = useNavigate();
  return ({ kind, key }: Definition, hint: string) => {
    navigate(`${getRoute(kind, key, setKey)}/source`);
    openAt(["source"], hint);
  };
}

/** What a file says of one of a list in comments, which are changed where they are */
function RowComments({ at, className = "mt-0.5" }: { at: Path; className?: string }) {
  const { definition } = useLocate()(at);
  const entry = useEntry(definition);
  const file = entry && (entry.draft?.text ?? entry.draft?.base ?? entry.file);
  const comments = file && getComments(file, entry.file?.path);
  return comments?.size ? <CommentsOf {...{ at, comments, className }} /> : null;
}

function CommentsOf(props: { at: Path; comments: Map<unknown, Comment[]>; className: string }) {
  const { at, comments, className } = props;
  const { definition, value, original } = useField<Value>(at);
  const goToSource = useGoToSource();
  const found = comments.get(value) ?? comments.get(original);
  return found?.map(({ text, start, line, beside, part }) => (
    <button
      key={start}
      type="button"
      data-tip={`A comment ${beside ? `beside ${beside.join(".")} ` : ""}in its file\nPress to go to it`}
      onClick={() => goToSource(definition, `${start} ${line}`)}
      className={`${className} block max-w-full cursor-pointer rounded-sm text-left text-xs leading-5 text-faint outline-none transition-colors [overflow-wrap:anywhere] hover:text-muted focus-visible:ring-2 focus-visible:ring-accent`}
    >
      <span className="line-clamp-3">
        <span className="font-mono">{part && `${part} `}#</span> {text}
      </span>
    </button>
  ));
}

/** Words where they stand, typed over in the type they are read in */
export function TextControl(props: Places["text"] & { children?: React.ReactNode }) {
  const isOfRow = props.at.length > 1 && props.at[props.at.length - 1] === "description";
  const row = props.at.slice(0, -1);
  if (!isOfRow) return <WordsControl {...props} />;
  if (props.offer !== "with-row") {
    return (
      <>
        <WordsControl {...props} />
        <RowComments at={row} />
      </>
    );
  }
  // On the line of what it is called, for as long as a row has only that
  return (
    <span
      className={
        props.children ? "block" : "flex flex-wrap items-start gap-x-3 has-[textarea]:block"
      }
    >
      <WordsControl {...props} />
      <RowComments at={row} className={props.children ? "" : "order-first"} />
    </span>
  );
}

function WordsControl(props: Places["text"] & { children?: React.ReactNode }) {
  const { at, label, block, children } = props;
  const whose = useWhose(at);
  const field = useField<string>(at);
  // Where the caret goes, once it is open
  const [open, setOpen] = React.useState<number | boolean | "all">(false);
  useOpened(at, (hint) => setOpen(hint === "all" ? "all" : true));
  const isInNew = React.useContext(NewContext);
  const back = useKeyboardBack(open !== false);
  useTypingOver(at, open !== false);

  if (open !== false) {
    // Its place says what it waits for, which is only wrong once it is left with nothing in it
    const told = field.value ? field : { ...field, problems: [] };
    return (
      <span className={`relative ${block ? "mt-0.5 block text-ui leading-5 text-muted" : "block"}`}>
        <ChangeMark field={told} />
        <span className={`flex ${OPEN_CLASS}`}>
          <TypedText
            label={label}
            value={field.value ?? ""}
            placeholder={`Add a ${label}`}
            // A summary or a message is one line, unless its file has more already
            multiline={label === "description" || block || field.value?.includes("\n")}
            autoFocus={open}
            onChange={(text) => field.set(text || undefined, "text")}
            onDone={(kept) => {
              setOpen(false);
              if (kept && isInNew && props.next) openAt(props.next);
            }}
            onBlur={() => {
              if (!isOnlySettled()) setOpen(false);
              // One that was added and then left alone never was
              if (field.value === "") field.set(undefined);
            }}
            className="flex-1"
          />
        </span>
        <Problems field={told} />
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
      label={`Edit ${label}${whose}`}
      says={field.value}
      block={block}
      buttonRef={back}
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
  const pressed = getPressed(event);
  return pressed && target.contains(pressed.node) ? measureUpTo(target, pressed) : undefined;
}

/** Reads as it always does, and opens at a press that is not on a link */
export function Rest(props: {
  field: Marked;
  label: string;
  /** What there is to read, for whoever hears the label in its place */
  says?: string;
  block?: boolean;
  /** With the press that opens it, where it was not opened from the keyboard */
  onOpen: (event?: React.MouseEvent) => void;
  /** What was there before, where that is short enough to say */
  was?: string;
  markClassName?: string;
  /** With other words before it on its line */
  isAmid?: boolean;
  /** What the keyboard comes back to: see `useKeyboardBack` */
  buttonRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const Tag = props.block ? "div" : "span";
  return (
    <Tag className={props.block ? "relative" : "relative inline-block max-w-full"}>
      <ChangeMark
        field={props.field}
        was={props.was}
        className={props.markClassName}
        isAmid={props.isAmid}
      />
      <Tag
        ref={props.buttonRef as React.RefObject<HTMLDivElement & HTMLSpanElement>}
        role="button"
        tabIndex={0}
        aria-label={props.label}
        aria-description={props.says}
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
        onChange={(text) => setTyped(toName(text))}
        onDone={(kept) => finish(kept, kept)}
        onBlur={() => finish(true)}
        // One that is still to be named has nothing yet to be as wide as
        className={`${props.value ? "" : "min-w-48"} ${props.className || ""}`}
      />
      {isTaken && <Hint>There is one called that already</Hint>}
    </span>
  );
}

/** A name that a press turns into a field for another one, where it can have another */
export function Renamable(props: {
  name: string;
  label: string;
  taken?: string[];
  onRename?: (name: string) => void;
  /** Whether it is typed over right now, for a menu that asks for that too */
  naming?: [boolean, (isNaming: boolean) => void];
  /** Of the button around what it is read as, along with whatever else that has */
  className?: string;
  children: React.ReactNode;
}) {
  const { name, label, taken, onRename, naming, className = "", children, ...button } = props;
  const own = React.useState(false);
  const [isNaming, setNaming] = naming ?? own;
  if (!onRename) return children;
  if (isNaming) {
    return (
      <NameInput
        label={label}
        value={name}
        taken={taken}
        onDone={(next) => {
          setNaming(false);
          if (next) onRename(next);
        }}
        className="text-text"
      />
    );
  }
  return (
    <button
      type="button"
      {...button}
      aria-label={`Rename ${name}`}
      onClick={() => setNaming(true)}
      className={`${INLINE_BUTTON_CLASS} ${className}`}
    >
      {children}
    </button>
  );
}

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
  const expect = useExpecting();
  useOpened([...at, again ? "name again" : "name"], () => setOpen(true));
  const back = useKeyboardBack(open);
  if (what === "force") return props.children;

  const name = property ? (field.value ?? "") : own;
  const rename = (next: string) => {
    if (what !== "variation" && what !== "variable") return field.set(next);
    drafts.change(definition, (value) => renameNamed(value, what, name, next));
    expect(definition, {
      ...(what === "variable"
        ? { variables: (sets) => renameRoot(sets, name, next) as Value }
        : { variation: (value) => (value === name ? next : value) }),
    });
  };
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
      buttonRef={back}
      onOpen={() => setOpen(true)}
      was={field.original}
      // In the margin of its row, where its colour is before it
      markClassName={what === "variation" ? "!-left-[1.875rem]" : undefined}
    >
      {props.children}
    </Rest>
  );
}

/** Has something named, such as one that was just added */
export function openName(at: Path) {
  openAt([...at, "name"]);
}
