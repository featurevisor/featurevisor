import * as React from "react";

import { getSettings } from "../components/changes";
import { useDefinition } from "../components/mutations";
import { toPlainMessage } from "../components/ui";
import type { Path } from "../editable";
import { compareLists, orderLike } from "./lists";
import { withSetting } from "./ownSettings";
import { joinNames } from "./pieces";
import { removeNamed } from "./references";
import { useField, usePutBack, type Field } from "./state";
import { changeAt, getAt, type Value } from "./values";

/*
 * What is changed is told in the margin, as an editor of code has it: a line beside what is new
 * or changed, and a dash between the rows where one is gone. A press puts back what the file has
 * there and nothing else, and once saved the line turns green and goes.
 */

/** Inside something that is new as a whole, which its own mark says for all that is in it */
export const NewContext = React.createContext(false);

/** What a mark needs to know of a field, which part of one may stand in for */
export type Marked = Pick<Field, "changed" | "added" | "problems"> &
  Partial<Pick<Field, "savedAt" | "putBack">>;

/** As long as `change-saved` takes */
export const SAVED = 1100;

/** Whether what was marked is so no longer because it was saved, for as long as that is news */
function useJustSaved(isMarked: boolean, savedAt: number | undefined) {
  const [isNews, setNews] = React.useState(false);
  const before = React.useRef({ isMarked, savedAt });
  React.useLayoutEffect(() => {
    const was = before.current;
    before.current = { isMarked, savedAt };
    if (isMarked) return setNews(false);
    if (was.isMarked && savedAt !== was.savedAt) setNews(true);
  }, [isMarked, savedAt]);
  React.useEffect(() => {
    if (!isNews) return;
    const timer = window.setTimeout(() => setNews(false), SAVED);
    return () => window.clearTimeout(timer);
  }, [isNews]);
  return isNews;
}

/**
 * The mark on what is changed: sky for a change, rose for a problem. What the file has is a hover
 * away, and a press of it brings that back.
 */
export function ChangeMark(props: {
  field: Marked;
  /** What was there before, in words */
  was?: string;
  className?: string;
  /** With other words before it on its line, which a line beside it would go through */
  isAmid?: boolean;
}) {
  const { changed, added, problems, savedAt, putBack } = props.field;
  const isInNew = React.useContext(NewContext);
  const isWrong = problems.length > 0;
  const isMarked = changed && !isInNew;
  const isSaved = useJustSaved(isMarked, savedAt);
  // Over the column that stays in view in a table, which covers the margin as well
  const className = `group/mark absolute z-[2] flex ${
    props.isAmid
      ? "inset-x-0 -bottom-1 h-2 items-center"
      : "-left-3 inset-y-0 w-2.5 items-stretch py-0.5"
  } ${props.className || ""}`;
  const lineClass = props.isAmid ? "h-0.5 w-full rounded-full" : "w-0.5 rounded-full";

  if (isWrong) {
    return (
      <span
        data-mark=""
        data-tip={toPlainMessage(problems[0].message)}
        data-problem={problems[0].path || ""}
        className={className}
      >
        <span className={`${lineClass} bg-danger`} />
        <span className="sr-only">Problem</span>
      </span>
    );
  }
  if (isSaved) {
    return (
      <span aria-hidden="true" className={`${className} pointer-events-none`}>
        <span className={`change-saved ${lineClass} bg-success`} />
      </span>
    );
  }
  if (!isMarked) return null;

  const told = added ? "New" : props.was ? `Was ${props.was}` : "Changed";
  if (added || !putBack) {
    return (
      <span data-mark="" data-tip={told} className={className}>
        <span className={`${lineClass} bg-accent`} />
        <span className="sr-only">{told}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      // Whoever comes by keyboard has the change itself, and ⌘Z
      tabIndex={-1}
      data-mark=""
      data-put-back="changed"
      data-tip={`${told}\nPress to put it back`}
      aria-label={`${told}. Put it back`}
      onClick={(event) => {
        event.stopPropagation();
        putBack();
      }}
      className={`${className} cursor-pointer`}
    >
      <span className={`${props.isAmid ? "change-under" : "change-line"} ${lineClass} bg-accent`} />
    </button>
  );
}

const ORDINALS = new Intl.PluralRules("en", { type: "ordinal" });
const ENDINGS: Record<string, string> = { one: "st", two: "nd", few: "rd" };
const toOrdinal = (number: number) => `${number}${ENDINGS[ORDINALS.select(number)] || "th"}`;

/** What is gone from beside a row, and how to have it back */
interface Missing {
  names: Array<string | undefined>;
  putBack: () => void;
}

const NOTHING: ReturnType<typeof compareLists> = { gone: [], moved: new Map() };

/** On one of a list: that it is new or stands elsewhere, and that others beside it are gone */
export function RowMarks(props: {
  at: Path;
  field: Field;
  className: string;
  /** The definition without some of them, where more than the list goes along with one */
  without?: (file: Value, names: string[]) => Value;
}) {
  const { at, field, className, without } = props;
  const listAt = at.slice(0, -1);
  const index = Number(at[at.length - 1]);
  const list = useField<unknown[]>(listAt);
  const putBack = usePutBack();
  const { value: now, original: file } = list;
  const name = String(listAt[listAt.length - 1]);
  const isListed = list.changed && Array.isArray(now) && Array.isArray(file);
  const { gone, moved } = isListed ? compareLists(file, now, name) : NOTHING;
  const was: number | undefined = moved.get(index);
  // Without any that it sets there is nothing left within it that could say so
  const definition = useDefinition();
  const lost =
    field.changed && getSettings(definition, field.value).length === 0
      ? getSettings(definition, field.original)
      : [];
  const giveBack = () =>
    (field as Field<Value>).update((row) =>
      lost.reduce((rest, setting) => withSetting(definition, rest, setting.name, setting), row!),
    );

  /** The file as if its list were another one, which is what putting something back starts from */
  const putBackFrom = (change: (list: unknown[], now: unknown[]) => unknown[]) =>
    putBack(listAt, (whole, path, page) => {
      const other = change(getAt(whole, path) as unknown[], getAt(page, path) as unknown[]);
      return changeAt(whole, path, () => other) as Value;
    });
  const missingBefore = (position: number): Missing => {
    const here = gone.filter(({ before }) => before === position);
    const places = here.map(({ from }) => from);
    return {
      names: here.map((each) => each.name),
      putBack: () =>
        without
          ? putBack([], (file) =>
              without(
                file,
                here.map((each) => each.name!),
              ),
            )
          : putBackFrom((all) => all.filter((_, place) => !places.includes(place))),
    };
  };

  return (
    <>
      <ChangeMark
        field={{
          ...field,
          problems: [],
          changed: field.added || was !== undefined || lost.length > 0,
          putBack:
            was === undefined
              ? giveBack
              : () => putBackFrom((all, page) => orderLike(all, page, name)),
        }}
        was={
          was !== undefined
            ? `${toOrdinal(was + 1)} in the list`
            : lost.length > 0
              ? `setting ${joinNames(lost.map((each) => each.name))}`
              : undefined
        }
        className={className}
      />
      <GoneMark {...missingBefore(index)} className={className} />
      {isListed && index === now.length - 1 && (
        <GoneMark {...missingBefore(index + 1)} className={className} isAfter />
      )}
    </>
  );
}

/** The same for a variable, which its feature has by name, and shows from A to Z */
export function VariableMarks(props: { at: Path; field: Field; className: string }) {
  const { at, field, className } = props;
  const all = useField<Value>(at.slice(0, -1));
  const putBack = usePutBack();
  const byName = (left: string, right: string) => left.localeCompare(right);
  const names = Object.keys(all.value || {}).sort(byName);
  const gone = Object.keys(all.original || {}).filter((name) => !names.includes(name));
  const index = names.indexOf(String(at[at.length - 1]));
  const missingBetween = (before: string | undefined, after: string | undefined): Missing => {
    const here = gone
      .filter((name) => before === undefined || byName(before, name) < 0)
      .filter((name) => after === undefined || byName(name, after) < 0)
      .sort(byName);
    return {
      names: here,
      // Along with what the rest of the feature gave it
      putBack: () =>
        putBack([], (file) =>
          here.reduce((rest, name) => removeNamed(rest, "variable", name), file),
        ),
    };
  };

  return (
    <>
      <ChangeMark field={{ ...field, problems: [], changed: field.added }} className={className} />
      <GoneMark {...missingBetween(names[index - 1], names[index])} className={className} />
      {index === names.length - 1 && (
        <GoneMark {...missingBetween(names[index], undefined)} className={className} isAfter />
      )}
    </>
  );
}

/** A dash on the line between two rows, where the file has others */
export function GoneMark(props: Missing & { className: string; isAfter?: boolean }) {
  const { names } = props;
  if (names.length === 0) return null;
  const [be, them] = names.length === 1 ? ["was", "it"] : ["were", "them"];
  const said = `${names.every(Boolean) ? names.join(", ") : names.length} ${be} here`;
  return (
    <button
      type="button"
      tabIndex={-1}
      data-mark=""
      data-put-back="gone"
      data-tip={`${said}\nPress to put ${them} back`}
      aria-label={`${said}. Put ${them} back`}
      onClick={props.putBack}
      className={`group/mark absolute z-10 flex h-4 w-5 cursor-pointer items-center ${
        props.isAfter ? "-bottom-2" : "-top-2"
      } ${props.className}`}
    >
      <span className="change-dash h-0.5 w-3 rounded-full bg-accent" />
    </button>
  );
}
