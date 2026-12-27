import * as React from "react";

import { isOrdered, readChange, type Change } from "../components/changes";
import { CHANGES_CORNER_CLASS, CHANGES_FRAME_CLASS } from "../components/given";
import { Icon } from "../components/icons";
import { getMutationEntries } from "../components/mutationPath";
import { Missing, Place, Removed, Sign, useDefinition, useMissing } from "../components/mutations";
import {
  CHANGE_CLASS,
  CHANGES_CLASS,
  getIcons,
  isBase,
  NAME_CLASS,
  NUMBER_CLASS,
  NUMBERED_CHANGES_CLASS,
  partAt,
  tellBrief,
  ValueView,
  WIDE_CHANGE_CLASS,
  type Base,
} from "../components/value";
import { isLarge as hasLines, isSame } from "../components/valueShape";
import type { Path, Places } from "../editable";
import { moveItem } from "./arrange";
import { amendChanges, isTold, writeChanges } from "./asChanges";
import type { Marked } from "./marks";
import {
  getOwnChanges,
  getSetting,
  withDifference,
  withOwnChanges,
  withSaid,
  withSetting,
  withWhole,
} from "./ownSettings";
import {
  ADD_CLASS,
  bringIntoView,
  EditArea,
  focusFirst,
  INLINE_BUTTON_CLASS,
  openInPlace,
  Picker,
} from "./parts";
import { fromPointer } from "./patch";
import { getFirstChange, getMutatedSchema, offerPlaces } from "./places";
import { getMutatedRuleSchema, listRulePaths } from "./rules";
import { getFirstValue, type Read, type Schema } from "./schemas";
import { Grip, useSortable } from "./sortable";
import { useField, useOpened, useReached, useRead, useShown } from "./state";
import { NameInput } from "./texts";
import { takeValue, useClip } from "./clipboard";
import { useAdder, ValueFrame, ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";
import { changeAt, equal, stepOf, type Value } from "./values";
import { useSchemaAt, ValueControl } from "./variables";

/*
 * What some get of a value that others get too: changed as all of it, which is what they get, or
 * as what they get another part of. Whatever is changed, only what differs is written.
 */

/** The changes a schema makes to its own rules, one after another: where, and what is there then */
export function MutationControl({
  at,
  base,
  children,
}: Places["mutation"] & React.PropsWithChildren) {
  const field = useField(at);
  const changes = getMutationEntries(field.value) as Change[];
  const [open, setOpen] = React.useState(false);
  // Which of them is to be said next, by where it goes
  const [wanted, setWanted] = React.useState<string>();
  useOpened(at, (path) => {
    setWanted(path);
    setOpen(true);
  });
  return (
    <EditArea
      label="Edit these changes"
      field={field}
      // One without any does not say what it is for
      open={open || changes.length === 0}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpen(true));
        else setOpen(next);
        if (!next) setWanted(undefined);
      }}
      editor={() => (
        <ChangesEditor
          at={at}
          changes={changes}
          base={base}
          wanted={wanted}
          put={(next, step) => {
            // Open for having nothing in it so far, it stays that way with the first of them
            setOpen(true);
            field.set(writeChanges(next, Array.isArray(field.value)), step);
          }}
        />
      )}
    >
      {children}
    </EditArea>
  );
}

/**
 * What an override says of its value, or a row of the feature `of` a variable, and what has it say
 * another
 */
function useSaid(at: Path, of?: string) {
  const definition = useDefinition();
  const row = useField<Value>(at);
  const value = useField(of === undefined ? [...at, "value"] : [...at, "variables", of]);
  const mutation = useField(of === undefined ? [...at, "mutate"] : [...at, "variables"]);
  const update = (change: (now: Value) => Value, step?: string) =>
    row.update((now) => change(now || {}), step);

  if (of === undefined) {
    const isChanged = mutation.value !== undefined;
    return {
      field: (isChanged ? mutation : value) as Marked,
      whole: isChanged ? undefined : value.value,
      isChanged,
      hadWhole: value.original !== undefined,
      changes: getMutationEntries(mutation.value) as Change[],
      putWhole: (next: unknown, step?: string) =>
        update((now) => withSaid(now, "value", next), step),
      putChanges: (next: Change[], step?: string) =>
        update(
          (now) => withSaid(now, "mutate", writeChanges(next, Array.isArray(now.mutate))),
          step,
        ),
    };
  }
  const setting = getSetting(definition, row.value, of);
  const was = getSetting(definition, row.original, of);
  const changes = getOwnChanges(setting);
  const isChanged = changes.length > 0;
  const keys = setting.entries.map(({ key }) => key);
  const isWhole = ({ path }: { path: string }) => path === "";
  const put = (next: typeof setting, step?: string) =>
    update((now) => withSetting(definition, now, of, next), step && `${of} ${step}`);
  return {
    field: (isChanged
      ? {
          changed: row.changed && !equal(getOwnChanges(was), changes),
          added: getOwnChanges(was).length === 0,
          savedAt: row.savedAt,
          putBack: () => put(withOwnChanges(setting, getOwnChanges(was))),
          problems: mutation.problems.filter(({ path = "" }) =>
            fromPointer(path).some((part) => keys.includes(part)),
          ),
        }
      : value) as Marked,
    whole: setting.entries.find(isWhole)?.value,
    isChanged,
    hadWhole: was.entries.some(isWhole),
    changes,
    putWhole: (next: unknown, step?: string) => put(withWhole(setting, next), step),
    putChanges: (next: Change[], step?: string) =>
      // In place of the whole value, unless they are made to that one
      put(isChanged ? withOwnChanges(setting, next) : withDifference(setting, next), step),
  };
}

export function GivenControl(props: Places["given"] & React.PropsWithChildren) {
  const { at, of, label, value, base, isWhole, onWhole, corner } = props;
  const said = useSaid(at, of);
  if (!said.isChanged && (value === null || typeof value !== "object")) {
    const valueAt = of === undefined ? [...at, "value"] : [...at, "variables", of];
    return (
      <ValueControl at={valueAt} label={label} base={base}>
        {props.children}
      </ValueControl>
    );
  }
  return (
    <GivenArea
      at={at}
      of={of}
      label={label}
      value={value}
      base={base}
      isWhole={isWhole}
      onWhole={onWhole}
      corner={corner}
      said={said}
    >
      {props.children}
    </GivenArea>
  );
}

function GivenArea(
  props: Places["given"] & { said: ReturnType<typeof useSaid> } & React.PropsWithChildren,
) {
  const { at, of, label, value, base, isWhole, onWhole, corner, said } = props;
  const { changes, isChanged } = said;
  const place = of === undefined ? at : [...at, "variables", of];
  const valueAt = of === undefined ? [...at, "value"] : place;
  const { schema, read } = useSchemaAt(valueAt);
  const [open, setOpen] = React.useState<boolean | "all">(false);
  // Which of the changes is to be said next, by where it goes
  const [wanted, setWanted] = React.useState<string>();
  // One that was only just set has something in it to type over
  useOpened(valueAt, () => {
    onWhole(true);
    setOpen("all");
  });
  useOpened([...place, "mutate"], (path) => {
    onWhole(false);
    setWanted(path);
    setOpen(true);
  });
  const isEmpty = isChanged && changes.length === 0;

  // Halfway through a name there may be no way to tell what differs, as with two items of one name.
  // It is whole for as long as that takes, and these are what it goes on from.
  const before = React.useRef<Change[]>(undefined);
  const isFresh = !said.hadWhole && isTold(base?.value) && isSame(value, base?.value);

  /** Has them get another value, which is written as what differs wherever there is a way to */
  const say = (next: unknown) => {
    const step = stepOf(value, next);
    // As it is told in another way now, it goes on being changed as what it comes to
    onWhole(true);
    // Open for not saying anything yet, it stays that way for what is being typed
    if (isEmpty) setOpen(true);
    const known = isChanged ? changes : (before.current ?? (isFresh ? [] : undefined));
    const from = isChanged && said.whole !== undefined ? said.whole : base?.value;
    const amended = known && amendChanges(known, from, next, of !== undefined);
    if (amended) said.putChanges(amended, step);
    else said.putWhole(next, step);
    before.current = amended ? undefined : known;
  };

  const { place: clip } = useClip({
    at: valueAt,
    label,
    take: (piece, isItem) => {
      const taken = takeValue(value, schema, read, label, say)(piece, isItem);
      return taken && { ...taken, run: () => (taken.run(), { at: valueAt }) };
    },
  });

  return (
    <EditArea
      {...clip}
      label={isWhole ? `Edit ${label}` : "Edit these changes"}
      field={said.field}
      // One without any does not say what it is for
      open={Boolean(open) || isEmpty}
      autoFocus={open === "all"}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpen(true));
        else setOpen(next);
        if (!next) setWanted(undefined);
      }}
      className="min-w-0"
      editor={() =>
        isWhole ? (
          <ValueFrame
            label={label}
            schema={schema}
            value={value}
            onChange={say}
            read={read}
            base={base}
            corner={corner}
          />
        ) : (
          <div className={CHANGES_FRAME_CLASS} style={getIcons(corner ? 1 : 0)}>
            {said.whole !== undefined && <ValueView value={said.whole} base={base} />}
            <ChangesEditor
              at={[...at, of === undefined ? "mutate" : "variables"]}
              of={of}
              changes={changes}
              base={base}
              wanted={wanted}
              put={(next, step) => {
                // Open for having nothing in it so far, it stays that way with the first of them
                setOpen(true);
                said.putChanges(next, step);
              }}
            />
            {corner && <div className={CHANGES_CORNER_CLASS}>{corner}</div>}
          </div>
        )
      }
    >
      {props.children}
    </EditArea>
  );
}

/** What a list of changes can lead to: parts of a value, or the rules of a schema */
function useChangeable(at: Path, of?: string) {
  const { detail } = useShown();
  const page = useRead();
  const value = useSchemaAt(
    of === undefined ? [...at.slice(0, -1), "value"] : ["variablesSchema", of],
  );
  const { read } = value;
  if (detail.type === "schema") {
    const own = at.slice(0, Math.max(0, at.indexOf("mutations")));
    const schema = page(own) as Schema | undefined;
    const root = (page([]) || {}) as Schema;
    return {
      read,
      options: listRulePaths(schema, read),
      getSchema: (path: string) => getMutatedRuleSchema(schema, path, root, read),
      getFirst: (path: string) =>
        getFirstValue(getMutatedRuleSchema(schema, path, root, read), read),
    };
  }
  return {
    read,
    options: offerPlaces(value.schema, read),
    getSchema: (path: string) => getMutatedSchema(value.schema, path, read),
    getFirst: (path: string) => getFirstChange(value.schema, path, read),
  };
}

const DONE = { set: "", add: "added", take: "taken out", remove: "removed" };

/** A change on the line that it is read on: see `ChangeLine` */
function ChangeRow(props: {
  path: string;
  onRename: (path: string) => void;
  /** Those of the others, where none can go to the same place */
  taken?: string[];
  /** Where another order would come to something else */
  number: number | undefined;
  /** Where there are others that it may be moved before or after */
  onMove?: (from: number, to: number) => void;
  onRemove: () => void;
  schema: Schema | undefined;
  value: unknown;
  onChange: (value: unknown) => void;
  read: Read;
  autoFocus: boolean;
  /** What it does not find, where that has it do nothing */
  missing: string | undefined;
  /** What the value is that it changes */
  base: Base | undefined;
}) {
  const { path, number, value, onRemove, onRename, onMove, missing } = props;
  const [isNaming, setNaming] = React.useState(false);
  const { item, grip } = useSortable({ label: path, look: "loose", onMove: onMove ?? (() => {}) });
  const [adder, adderPlace] = useAdder();
  const { deed, place } = readChange(path);
  // In words, for whoever has it read out
  const told = [place || (deed === "add" ? "one more" : "all of it"), place && DONE[deed]]
    .filter(Boolean)
    .join(", ");
  const isWide = hasLines(value);
  const base = partAt(props.base, path);
  const remove = (className?: string) => (
    <RemoveButton
      ofPart
      label={`Remove ${told}`}
      // Without it there is what there was
      tip={base?.value === undefined ? undefined : `Back to ${tellBrief(base.value)}`}
      onClick={onRemove}
      className={className}
    />
  );
  return (
    <li
      {...item}
      data-part="property"
      data-same={isBase(base, value) || undefined}
      className={`relative ${CHANGE_CLASS}`}
    >
      {onMove && <Grip {...grip} className="-left-4" />}
      {number !== undefined && <span className={NUMBER_CLASS}>{number}.</span>}
      <span data-own="" className={`${NAME_CLASS} ${place || isNaming ? "pr-3" : ""}`}>
        {isNaming ? (
          <span className="text-text">
            <NameInput
              label="Where the change goes"
              value={path}
              taken={props.taken}
              onDone={(name) => {
                setNaming(false);
                if (name) onRename(name);
              }}
            />
          </span>
        ) : (
          <button
            type="button"
            data-set=""
            aria-label={`Change ${told}`}
            onClick={() => setNaming(true)}
            className={`${INLINE_BUTTON_CLASS} [overflow-wrap:anywhere]`}
          >
            <span className="min-w-0">
              <Place path={path} />
            </span>
          </button>
        )}
        {isWide && adderPlace}
      </span>
      <Sign deed={deed} className="pr-2.5" />
      <div data-own="" className={isWide ? WIDE_CHANGE_CLASS : "flex min-w-0 items-start"}>
        <div data-given="" className="min-w-0">
          {deed === "remove" ? (
            <Removed />
          ) : (
            <ValueInput
              isPart
              label={told}
              schema={props.schema}
              value={value}
              onChange={props.onChange}
              read={props.read}
              adder={adder}
              autoFocus={props.autoFocus ? "all" : false}
              base={base}
            />
          )}
          {missing && <Missing>{missing}</Missing>}
        </div>
        {!isWide && remove("-mr-7 ml-1")}
      </div>
      {isWide && (
        <span data-own="" className="absolute right-0 top-0 [ol>li>&]:-right-7">
          {remove()}
        </span>
      )}
    </li>
  );
}

function ChangesEditor(props: {
  at: Path;
  of?: string;
  changes: Change[];
  put: (changes: Change[], step?: string) => void;
  base?: Base;
  wanted?: string;
}) {
  const { at, of, changes, put } = props;
  const { options, getSchema, getFirst, read } = useChangeable(at, of);
  const getMissing = useMissing();
  const variable = of ?? (at.includes("variableOverrides") ? String(at[at.length - 3]) : undefined);
  const ref = useReached<HTMLDivElement>([...at, of ?? "", "add"], () => ":scope > button");
  const [added, setAdded] = React.useState(props.wanted);
  React.useEffect(() => {
    const index = changes.map(([path]) => path).lastIndexOf(added ?? "");
    const line = ref.current?.querySelectorAll(":scope > ol > li")[index];
    if (!line) return;
    // One with parts has no field of its own that took the keyboard as it came, and where each of
    // them is one of a few, there is only another to add
    if (!line.contains(document.activeElement) && !focusFirst(line.querySelector("[data-given]"))) {
      line
        .querySelector<HTMLElement>("[data-given] button:not([data-action]), [data-adder] button")
        ?.focus();
    }
    bringIntoView(line);
  }, [added]);
  // A schema's changes are told apart by where they go, and none of them waits for another
  const isUnordered = useShown().detail.type === "schema";
  const paths = changes.map(([path]) => path);
  const hasNumbers = !isUnordered && isOrdered(paths);
  // Those in `variables` have a key each
  const isFree = (path: string) => of === undefined || !paths.includes(path);

  return (
    <div ref={ref}>
      <ol className={`mb-1 empty:hidden ${hasNumbers ? NUMBERED_CHANGES_CLASS : CHANGES_CLASS}`}>
        {changes.map(([path, value], index) => (
          <ChangeRow
            key={index}
            path={path}
            onRename={(name) => put(changeAt(changes, [index, 0], () => name) as Change[])}
            taken={of === undefined ? undefined : paths}
            number={hasNumbers ? index + 1 : undefined}
            onMove={
              changes.length > 1 && !isUnordered
                ? (from, to) => put(moveItem(changes, from, to))
                : undefined
            }
            onRemove={() => put(changes.filter((_, position) => position !== index))}
            schema={getSchema(path)}
            value={value}
            onChange={(next) => {
              const step = stepOf(value, next);
              put(
                changeAt(changes, [index, 1], () => next) as Change[],
                step && `change ${index} ${step}`,
              );
            }}
            read={read}
            autoFocus={added === path && index === paths.lastIndexOf(path)}
            missing={getMissing(path, variable)}
            base={props.base}
          />
        ))}
      </ol>
      <Picker
        label="What changes?"
        options={options.filter(({ value }) => isFree(value))}
        create={(typed) =>
          isFree(typed) && getSchema(typed) !== undefined ? `Change ${typed}` : undefined
        }
        empty="Type where, such as labels.title"
        // Without any it was opened to add the first
        initiallyOpen={of !== undefined && changes.length === 0}
        onChoose={(path) => {
          setAdded(path);
          put([...changes, [path, getFirst(path)]]);
        }}
        className={`-ml-1.5 ${ADD_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a change
      </Picker>
    </div>
  );
}
