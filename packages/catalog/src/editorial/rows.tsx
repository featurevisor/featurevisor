import * as React from "react";

import { getOverridden } from "../components/changes";
import { useOptionalCatalog } from "../context/CatalogContext";
import { getLastKey, isMac } from "../platform";
import type { Listed, Path, Places } from "../editable";
import { getInheritedFrom } from "../environmentInheritance";
import { useCatalogIndex } from "../useCatalogIndex";
import { EditIcon } from "./icons";
import { NewContext, RowMarks, VariableMarks } from "./marks";
import {
  type Action,
  ActionMenu,
  ADD_CLASS,
  AddButton,
  focusFirst,
  ICON_BUTTON_CLASS,
  OVER_ROW_CLASS,
  REMOVE_KEYS,
  WITH_ROW_CLASS,
} from "./parts";
import { moveInside, moveItem, moveOutside } from "./arrange";
import { asChanges, writeChanges } from "./asChanges";
import { AddAssertion, AddChild, AssertionSetter } from "./assertions";
import { AddCheck, getCheckActions, getLogic } from "./checks";
import { withSaid } from "./ownSettings";
import { nameRows } from "./pieces";
import {
  DUPLICATE_KEYS,
  isValueOf,
  showArrived,
  useClip,
  useTake,
  useTakeSettings,
} from "./clipboard";
import { AddEntry, getSchemaOf, insert, startEntry, useOverridden } from "./entries";
import { Setter } from "./ownVariables";
import { removeNamed, renameRoot } from "./references";
import {
  drafts,
  openAt,
  useChange,
  useConfig,
  useEntry,
  useField,
  useLocate,
  useOpened,
  usePutBack,
  useRead,
  useReader,
  useShown,
  type Field,
} from "./state";
import { getFreeName, getNames, NAMED_BY } from "./names";
import { findUnreached } from "./reached";
import { getOnlyName, replaceSame } from "./sameConditions";
import { startConditions } from "./conditions";
import { openCreate } from "./wanted";
import { getFormat } from "./outline";
import { NameInput, openName, useGoToSource } from "./texts";
import { useGoToTab } from "./tabs";
import { useExpecting } from "./testsOf";
import { useSwitch } from "./rollout";
import { getDisabledActions, getExposeActions, getPromotableActions } from "./settings";
import { Grip, useSortable, type Shift } from "./sortable";
import { isObject, omit, type Value } from "./values";
import { useShares } from "./outcome";
import { round, splitEvenly } from "./weights";

/** What one of each is called in a sentence */
const NOUNS: Record<Listed, string> = {
  rule: "rule",
  force: "entry",
  override: "override",
  variation: "variation",
  variable: "variable",
  variableOverride: "override",
  assertion: "assertion",
  check: "check",
  child: "child instance",
  mutation: "mutation",
  issue: "issue",
};

/** Whether a list says something by having nothing in it, where others are better left out */
const staysEmpty = (list: Path) => {
  const [field, environment] = list;
  if (list.some((part) => typeof part === "number")) return false;
  return (
    // A scenario is one for its checks, which are at its root
    ["rules", "assertions", "checks"].includes(String(field)) ||
    (["mutations", "issues"].includes(String(field)) && typeof environment === "string")
  );
};

/** The list with an item at a place, over the one there or before it */
const putAt = (list: unknown[], index: number, item: unknown, over = false) => [
  ...list.slice(0, index),
  item,
  ...list.slice(over ? index + 1 : index),
];

/** One of a list: its place there, and all that is to be done with it as a whole */
export function RowControl(props: Places["row"] & { children?: React.ReactNode }) {
  // A scenario is its one assertion, which there are no others beside
  if (props.at.length === 0) return <OnlyRow {...props} />;
  return props.what === "variation" || props.what === "variable" ? (
    <NamedRow {...props} />
  ) : (
    <OrderedRow {...props} />
  );
}

function OnlyRow(props: Places["row"] & { children?: React.ReactNode }) {
  return (
    <div data-row="" className="group/row relative">
      {props.children}
      <div className={`absolute right-2 top-2 flex ${OVER_ROW_CLASS}`}>
        <AssertionSetter at={props.at} />
      </div>
    </div>
  );
}

/** Rules, force entries and overrides, which are looked at one after another */
function OrderedRow(props: Places["row"] & { children?: React.ReactNode }) {
  const { at, what } = props;
  const index = Number(at[at.length - 1]);
  const listAt = at.slice(0, -1);
  const list = useField<unknown[]>(listAt);
  const field = useField<Value>(at);
  const items = Array.isArray(list.value) ? list.value : [];
  const item = field.value || {};
  const copyTo = useCopyTo(at, item, what);
  const getBase = useOverridden();
  // One within another stands on the line beside it, with no room of its own around it
  const isNested =
    (listAt.some((part) => typeof part === "number") && !at.includes("oneOf")) ||
    what === "check" ||
    what === "child";
  const logic = what === "check" ? getLogic(item) : undefined;
  const isCard = !isNested && (what === "mutation" || what === "issue");
  const nesting = useNesting(at, what, items);
  const sortable = useSortable({
    label: typeof item.key === "string" ? item.key : `${NOUNS[what]} ${index + 1}`,
    look: isCard ? "cards" : isNested ? "loose" : "rows",
    onMove: (from, to) => list.update((now) => moveItem(now as unknown[], from, to)),
    shift: nesting?.shift,
  });
  const remove = () => {
    list.update((now) => {
      const left = (now as unknown[]).filter((_, position) => position !== index);
      return left.length > 0 || staysEmpty(listAt) ? left : undefined;
    });
  };
  const located = useLocate()(at);
  const file = useEntry(located.definition)?.file;
  const goToSource = useGoToSource();
  const takeRows = useTake(listAt, what);
  const takeSettings = useTakeSettings(at);
  const segment = useMakeSegment(at, item, what);
  const read = useRead();
  const readOther = useReader(field.definition.set);
  const clip = useClip({
    at,
    label: nameRows(what, [item]),
    canRepeat: true,
    // One of a list, as its file has it
    read: () => [item],
    remove,
    take: (piece, isItem) =>
      takeRows(piece, index) ??
      (what === "rule" || what === "force" ? takeSettings(piece) : undefined) ??
      ((what === "override" || what === "variableOverride") &&
      !isItem &&
      isValueOf(getSchemaOf(at, read), piece, readOther)
        ? {
            label: "as its value",
            run: () => {
              field.update((now) => withSaid(now || {}, "value", piece));
              return { at };
            },
          }
        : undefined),
  });

  return (
    <div
      {...sortable.item}
      {...clip.place}
      data-row=""
      // Where its buttons are always there, what a rule does is said beside them, not beneath
      className={`group/row relative ${what === "rule" || what === "force" ? "pointer-coarse:[--room:4rem] pointer-coarse:@2xl:[&_dl]:pr-18" : what === "override" ? "[--menu:2.75rem] pointer-coarse:[--menu:0rem] pointer-coarse:[--room:4rem]" : isNested ? "[--menu:1.25rem] pointer-coarse:[--menu:1.75rem]" : ""}`}
    >
      <RowMarks
        at={at}
        field={field}
        // Beside the card, or where it is a row within one, beside what takes it by the hand
        className={isNested ? "!left-[calc(var(--step,0rem)-1.75rem)]" : "!-left-3.5"}
      />
      {(items.length > 1 || nesting?.holder) && (
        <Grip
          {...sortable.grip}
          className={isNested ? "left-[calc(var(--step,0rem)-1rem)]" : undefined}
          dotsClassName={isNested ? "" : what === "assertion" ? "mt-2" : "mt-4"}
        />
      )}
      <NewContext.Provider value={field.added}>{props.children}</NewContext.Provider>
      {list.changed && ["rule", "force", "override", "variableOverride"].includes(what) && (
        <NeverReached
          items={items}
          before={list.original}
          index={index}
          what={what}
          set={field.definition.set}
          onMove={(to) => list.update((now) => moveItem(now as unknown[], index, to))}
        />
      )}
      <div
        className={`absolute flex gap-0.5 ${OVER_ROW_CLASS} ${what === "check" ? "right-0.5 top-0.5" : isNested ? "-right-2 top-0" : what === "assertion" ? "right-2 top-2" : "right-2 top-4"}`}
      >
        {(what === "rule" || what === "force") && <Setter at={at} what={what} />}
        {(what === "assertion" || what === "child") && <AssertionSetter at={at} />}
        {logic && <AddCheck at={[...at, logic]} what="check" beside />}
        {what === "override" && (
          <AddEntry at={[...at, "overrides"]} what="override" beside="Who gets another one?" />
        )}
        <ActionMenu
          label={`More for ${typeof item.key === "string" ? `${NOUNS[what]} ${item.key}` : `this ${NOUNS[what]}`}`}
          align="right"
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
          actions={[
            item.description === undefined &&
              // Which neither of these has a place for, or has it said elsewhere
              what !== "assertion" &&
              what !== "force" && {
                label: "Add a description",
                run: () => openAt([...at, "description"]),
              },
            // It has no place for one, so why it is there is said beside it
            what === "force" &&
              getFormat(file?.path) === "yml" && {
                label: "Add a comment",
                detail: "In its file, right above it",
                run: () => goToSource(located.definition, JSON.stringify(located.path)),
              },
            ...(what === "override" || what === "variableOverride"
              ? getOverrideSayings(item, getBase(at), (change) =>
                  field.update((now) => change(now || {})),
                )
              : []),
            ...(what === "override" ? getOverrideActions(item, field.update) : []),
            (what === "mutation" || what === "issue") &&
              item[`${what}s`] === undefined && {
                label: `Add ${what === "issue" ? "an issue" : "a mutation"} within it`,
                detail: "For when more than its conditions holds",
                run: () => {
                  field.update((now) => ({
                    ...now,
                    [`${what}s`]: [startEntry(what, "*", "*", [])],
                  }));
                  openAt([...at, `${what}s`, 0, "conditions"]);
                },
              },
            what === "issue" &&
              item.message !== undefined &&
              item.params === undefined && {
                label: "Give its message values",
                detail: "Which it has as {name}",
                run: () => {
                  field.update((now) => ({ ...now, params: {} }));
                  openAt([...at, "params"]);
                },
              },
            segment,
            what === "check" &&
              item.key === undefined && {
                label: "Give it a name",
                detail: "Which a link to it goes by",
                run: () => {
                  const key = getFreeName("check", getNames(items, "key"));
                  field.update((now) => ({ key, ...now }));
                  openName(at);
                },
              },
            ...(what === "check" ? getCheckActions(at, item, list) : []),
            {
              label: "Duplicate",
              keys: DUPLICATE_KEYS,
              run: () => {
                const copy = { ...item };
                if (typeof item.key === "string") {
                  copy.key = getFreeName(item.key, getNames(items, "key"));
                }
                list.update((now) => putAt(now as unknown[], index + 1, copy));
                if (what === "assertion") openAt([...listAt, index + 1, "description"], "all");
                else if (what === "check") openAt([...listAt, index + 1]);
                else if (copy.key) openName([...listAt, index + 1]);
              },
            },
            ...clip.actions,
            nesting?.before && {
              label: `Move into ${nesting.before}`,
              detail: "For those who match both",
              keys: isMac() ? "⌥→" : "Alt →",
              run: () => sortable.stepAside(1),
            },
            nesting?.holder && {
              label: `Move out of ${nesting.holder}`,
              detail: "For whoever matches it by itself",
              keys: isMac() ? "⌥←" : "Alt ←",
              run: () => sortable.stepAside(-1),
            },
            ...copyTo,
            ...(["rule", "override", "assertion"].includes(what)
              ? getPromotableActions(item, field.definition.set, (change) =>
                  field.update((now) => change(now || {})),
                )
              : []),
            {
              label: "Delete",
              tone: "danger",
              keys: REMOVE_KEYS,
              run: remove,
            },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * That one entry takes everyone another one is for, as nothing on the page looks wrong then. It is
 * said by the one that is never reached, or once by the one that takes the users of several.
 */
function NeverReached(props: {
  items: unknown[];
  before: unknown;
  index: number;
  what: Listed;
  set: string | undefined;
  onMove: (to: number) => void;
}) {
  const { items, before, index, what } = props;
  const ref = React.useRef<HTMLParagraphElement | null>(null);
  const read = useReader(props.set);
  const settings = { namespaceCharacter: useConfig()?.namespaceCharacter };
  const unreached = findUnreached(items, before, read, settings);
  const below = unreached.get(index) ?? [];
  const isAbove = below.length < 2;
  const to = isAbove
    ? [...unreached].find(([, rows]) => rows.length === 1 && rows[0] === index)?.[0]
    : below[below.length - 1];
  if (to === undefined) return null;
  const nameOf = (at: number) => (items[at] as Value).key;
  const isNamed = below.every((at) => typeof nameOf(at) === "string");
  return (
    <p
      ref={ref}
      role="status"
      className="flex flex-wrap items-baseline gap-x-2 px-4 pb-3 text-xs leading-5 text-warning"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {isAbove ? (
          <>
            {typeof nameOf(to) === "string" ? (
              <code className="font-mono">{nameOf(to) as string}</code>
            ) : (
              `The ${NOUNS[what]} above`
            )}{" "}
            decides for all of these users already, so this is never reached.
          </>
        ) : (
          <>
            {isNamed ? (
              <>
                <code className="font-mono">{nameOf(below[0]) as string}</code>
                {below.length > 2 ? ", " : " and "}
                <code className="font-mono">{nameOf(below[1]) as string}</code>
                {below.length > 2 && ` and ${below.length - 2} more`}
              </>
            ) : (
              `${nameRows(
                what,
                below.map((at) => items[at]),
              )} below`
            )}{" "}
            are never reached, as this decides for all of their users already.
          </>
        )}
      </span>
      <button
        type="button"
        onClick={() => {
          const row = ref.current?.closest("[data-row]");
          props.onMove(to);
          // Its own button is gone then
          if (getLastKey() !== undefined) window.setTimeout(() => focusFirst(row));
        }}
        className="cursor-pointer rounded-sm text-text underline decoration-line underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent"
      >
        {isAbove ? "Move it above" : "Move this below them"}
      </button>
    </p>
  );
}

/** Gives whoever something is for a name, for everything in the file that is for the same ones */
function useMakeSegment(at: Path, item: Value, what: Places["row"]["what"]): Action | undefined {
  const { definition } = useLocate()(at);
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const config = useConfig();
  const { conditions } = item;
  if (!["rule", "force", "override", "variableOverride"].includes(what)) return undefined;
  // One that is of everyone, or goes by one name, has nothing to be named
  if (!conditions || conditions === "*" || getOnlyName(conditions)) return undefined;
  return {
    label: "Turn conditions into a segment",
    detail: "And use it throughout this file",
    run: () =>
      openCreate({
        type: "segment",
        setKey,
        conditions,
        name: typeof item.key === "string" ? item.key : undefined,
        onCreated: (key) => {
          const subject = `segment:${key}`;
          const named = startConditions(subject, index, { ...config, view: "tree" }).conditions;
          drafts.change(definition, (now) => replaceSame(now, conditions, named) as Value);
          openAt(at);
        },
      }),
  };
}

/** What can be in another of its kind, for those that match both */
const NESTED: Partial<Record<Places["row"]["what"], string>> = {
  override: "overrides",
  mutation: "mutations",
  issue: "issues",
};

/** Moves a row into the one before it, or out of the one it is in, as indenting its lines would */
function useNesting(at: Path, what: Places["row"]["what"], items: unknown[]) {
  const index = Number(at[at.length - 1]);
  // Checks are together in a group, which says in its own way how they are
  const isCheck = what === "check";
  const holderAt = at.slice(0, -2);
  const holderIndex = holderAt[holderAt.length - 1];
  const listName = String(at[at.length - 2]);
  const isInside =
    typeof holderIndex === "number" &&
    (isCheck ? ["and", "or", "not"].includes(listName) : listName === NESTED[what]);
  const nestedIn = (holder: unknown) => (isCheck ? getLogic(holder) : NESTED[what]);
  const list = useField<Value[]>(at.slice(0, -1));
  const outer = useField<Value[]>(isInside ? holderAt.slice(0, -1) : at.slice(0, -1));
  if (!isCheck && !NESTED[what]) return undefined;

  // One of a list has a name that none of the others there has
  const rename = (item: Value, others: Value[]) =>
    typeof item.key === "string"
      ? { ...item, key: getFreeName(item.key, getNames(others, "key")) }
      : item;
  const holderBefore = (list: unknown[] | undefined, from: number, to: number) =>
    moveItem(list || [], from, to)[to - 1];
  const goInside = (from: number, to: number) =>
    list.update((now) => {
      const within = nestedIn(holderBefore(now, from, to));
      return within ? moveInside(now || [], within, from, to, rename) : now || [];
    });
  const goOutside = (from: number) =>
    outer.update((now) => {
      const next = moveOutside(now || [], listName, Number(holderIndex), from, rename);
      // A group with nothing in it is none
      return isCheck
        ? next.filter((item) => Object.keys(omit(item, "key", "description")).length > 0)
        : next;
    });
  const before = nestedIn(items[index - 1]) ? (items[index - 1] as Value) : undefined;
  const nameOf = (row: Value | undefined, otherwise: string) =>
    row && (typeof row.key === "string" ? row.key : otherwise);
  const shift: Shift = {
    can: (from, to, by) =>
      by < 0 ? isInside : by > 0 && to > 0 && Boolean(nestedIn(holderBefore(items, from, to))),
    run: (from, to, by) => (by < 0 ? goOutside(from) : goInside(from, to)),
  };
  return {
    shift,
    before: nameOf(before, `the ${NOUNS[what]} before it`),
    holder: nameOf(isInside ? outer.value?.[holderIndex] : undefined, `its ${NOUNS[what]}`),
  };
}

/** Another way to say what an override gives: whole, or by what it changes of what there is */
function getOverrideSayings(
  item: Value,
  base: unknown,
  change: (next: (now: Value) => Value) => void,
): Action[] {
  const say = (field: "value" | "mutate", said: unknown) =>
    change((now) => withSaid(now, field, said));
  if (item.mutate !== undefined) {
    const value = getOverridden(item, base);
    return value === undefined
      ? []
      : [
          {
            label: "Write it in full",
            detail: "A value of its own, whatever becomes of the rest",
            run: () => say("value", value),
          },
        ];
  }
  const isPlainValue = item.value === null || typeof item.value !== "object";
  if (isPlainValue && item.value !== undefined) return [];
  const changes = asChanges(item.value, base);
  const count = changes?.length;
  return [
    changes
      ? {
          label: "Keep only what differs",
          detail: `${count} ${count === 1 ? "change" : "changes"}, and the rest follows what the others get`,
          run: () => say("mutate", writeChanges(changes)),
        }
      : {
          label: "Change parts of it instead",
          detail: "Of what there is without this override",
          run: () => say("mutate", {}),
        },
  ];
}

function getOverrideActions(
  item: Value,
  update: (change: (value: Value | undefined) => Value | undefined) => void,
): Action[] {
  const change = (next: (now: Value) => Value) => update((now) => next(now || {}));
  return [
    {
      label: item.continue === true ? "Stop at this one" : "Continue after this one",
      detail:
        item.continue === true
          ? "Overrides after it are not looked at once it matches"
          : "Overrides after it can change the value further",
      run: () =>
        change((now) =>
          item.continue === true ? omit(now, "continue") : { ...now, continue: true },
        ),
    },
  ];
}

/** The same rule in another environment, over the one that is there by its name */
function useCopyTo(at: Path, item: Value, what: Listed): Action[] {
  const change = useChange();
  const read = useRead();
  const { detail } = useShown();
  const [field, environment] = at;
  if (at.length !== 3 || !detail.environments?.includes(String(environment))) return [];
  const others = (detail.environments || []).filter((each) => each !== environment);
  const copy = (to: string) => {
    change([field, to], (now) => {
      const list = Array.isArray(now) ? now : [];
      const index = item.key
        ? list.findIndex((each) => isObject(each) && each.key === item.key)
        : -1;
      return index === -1 ? insert(list, item) : putAt(list, index, item, true);
    });
  };
  const isThere = (to: string) => {
    const list = read([field, to]);
    return (
      item.key !== undefined &&
      Array.isArray(list) &&
      list.some((each) => isObject(each) && each.key === item.key)
    );
  };
  const actions = others.map((to) => ({
    label: others.length === 1 ? `Copy to ${to}` : to,
    detail: isThere(to) ? `Replaces the ${NOUNS[what]} of that name` : undefined,
    run: () => copy(to),
  }));
  return actions.length > 1 ? [{ label: "Copy to", actions }] : actions;
}

/** Variations and variables, which the rest of the definition knows by their names */
function NamedRow(props: Places["row"] & { children?: React.ReactNode }) {
  const { at, what } = props;
  const field = useField<Value>(at);
  const siblings = useField(at.slice(0, -1));
  const property = NAMED_BY[what];
  const item = field.value || {};
  const name = property ? String(item[property] ?? "") : String(at[at.length - 1]);
  const names = getNames(siblings.value, property);
  const isVariable = what === "variable";
  const disabled = useField(["disabledVariationValue"]);
  const isWhenDisabled = !isVariable && String(disabled.value) === name;
  const takeRows = useTake(at.slice(0, -1), what);
  const takeSettings = useTakeSettings(at);
  const expect = useExpecting();
  const clip = useClip({
    at,
    label: isVariable ? `variable ${name}` : nameRows(what, [item]),
    canRepeat: true,
    read: () => (isVariable ? { [name]: item } : [item]),
    take: (piece) =>
      takeRows(piece, isVariable ? undefined : Number(at[at.length - 1])) ??
      (isVariable ? undefined : takeSettings(piece)),
  });

  const menu = (
    <ActionMenu
      label={`More for ${name}`}
      align="right"
      // No taller than the line that it ends
      className={`-my-1 ${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
      actions={[
        { label: "Rename", run: () => openName(at) },
        item.description === undefined && {
          label: "Add a description",
          run: () => openAt([...at, "description"]),
        },
        isVariable && {
          label: "Say what it can be",
          detail: "Its choices, its limits or its properties",
          run: () => openAt([...at, "structure"]),
        },
        isVariable && {
          label: item.deprecated === true ? "No longer deprecated" : "Mark as deprecated",
          run: () =>
            field.update((now) =>
              now?.deprecated === true ? omit(now, "deprecated") : { ...now, deprecated: true },
            ),
        },
        ...(isVariable
          ? getDisabledActions(item, {
              label: "While the feature is disabled",
              update: (change) => field.update((now) => change(now || {})),
              edit: () => openAt([...at, "disabledValue"]),
            })
          : [
              {
                label: isWhenDisabled
                  ? "Give none while disabled"
                  : "Give it while the feature is disabled",
                run: () => disabled.set(isWhenDisabled ? undefined : item.value),
              },
            ]),
        {
          label: "Duplicate",
          keys: DUPLICATE_KEYS,
          run: () => {
            const free = getFreeName(name, names);
            if (isVariable) {
              siblings.update((now) => ({ ...(now as Value), [free]: item }));
              openName([...at.slice(0, -1), free]);
            } else {
              const copy = { ...item, [property!]: free, weight: 0 };
              siblings.update((now) => [...(now as unknown[]), copy]);
              openName([...at.slice(0, -1), names.length]);
            }
          },
        },
        ...clip.actions,
        {
          label: "Delete",
          detail: isVariable
            ? "Along with every value it is set to here"
            : "Along with what rules and force entries say of it",
          tone: "danger",
          keys: REMOVE_KEYS,
          run: () => {
            drafts.change(field.definition, (value) =>
              isVariable ? removeNamed(value, what, name) : withoutVariations(value, [name]),
            );
            if (isVariable) {
              expect(field.definition, {
                variables: (sets) => renameRoot(sets, name, undefined) as Value,
              });
            }
          },
        },
      ]}
    />
  );

  const Row = isVariable ? VariableRow : VariationRow;
  return (
    <Row at={at} field={field} name={name} menu={menu} place={clip.place}>
      <NewContext.Provider value={field.added}>{props.children}</NewContext.Provider>
    </Row>
  );
}

interface NamedRowProps {
  at: Path;
  field: Field<Value>;
  name: string;
  menu: React.ReactNode;
  place: ReturnType<typeof useClip>["place"];
  children: React.ReactNode;
}

/** Shown from A to Z, so it has no place to be moved to */
function VariableRow({ at, field, menu, place, children }: NamedRowProps) {
  return (
    <div
      {...place}
      data-row=""
      className="group/row relative [--menu:1.25rem] pointer-coarse:[--menu:0rem]"
    >
      <VariableMarks at={at} field={field} className="!-left-3.5" />
      {children}
      <div className={`absolute right-2 top-[1.1875rem] flex ${OVER_ROW_CLASS}`}>{menu}</div>
    </div>
  );
}

/** In the order that the bar above has them, which who gets which goes by */
function VariationRow({ at, field, name, menu, place, children }: NamedRowProps) {
  const list = useField<Value[]>(at.slice(0, -1));
  const sortable = useSortable({
    label: name,
    look: "rows",
    onMove: (from, to) => list.update((now) => moveItem(now || [], from, to)),
  });
  return (
    <div
      {...sortable.item}
      {...place}
      data-row=""
      // Beside the share at its end where that is all there is room for, or no pointer to bring it
      className="group/row relative pointer-coarse:pr-17 @max-xl:pr-15"
    >
      <RowMarks at={at} field={field} without={withoutVariations} className="!-left-3.5" />
      {(list.value?.length || 0) > 1 && <Grip {...sortable.grip} dotsClassName="mt-2" />}
      {children}
      <div className={`absolute right-2 top-3 flex gap-0.5 ${OVER_ROW_CLASS}`}>
        <span className="-my-1 flex">
          <Setter at={at} what="variation" />
        </span>
        {menu}
      </div>
    </div>
  );
}

/** A feature without some of its variations, and without what it says of them anywhere else */
const withoutVariations = (value: Value, names: string[]) =>
  fillWeights(
    names.reduce((rest, name) => removeNamed(rest, "variation", name), value),
    getNames(value.variations, "value").findIndex((name) => names.includes(name)) - 1,
  );

/** Once a variation is gone, what it had goes to the one before it, whose share it was beside */
function fillWeights(value: Value, before: number): Value {
  if (!Array.isArray(value.variations)) return value;
  const variations = value.variations as Array<{ weight?: number }>;
  const total = variations.reduce((sum, { weight }) => sum + (weight || 0), 0);
  if (total >= 100 || variations.length === 0) return value;
  const heir = Math.max(0, before);
  return {
    ...value,
    variations: variations.map((each, index) =>
      index === heir ? { ...each, weight: round((each.weight || 0) + 100 - total) } : each,
    ),
  };
}

/** One more at the end of a list, asked only for what tells it from the others */
const ADDING = "one more";

/** Begins one more of a list, once that is on the page */
export const openAdding = (at: Path) => openAt([...at, ADDING]);

export function AddControl(props: Places["add"]) {
  const { what } = props;
  const Add =
    {
      variation: AddVariation,
      variable: AddVariable,
      assertion: AddAssertion,
      child: AddChild,
      check: AddCheck,
    }[what as string] ?? AddEntry;
  const { names, putBack } = useEmptied(props);
  const take = useTake(props.at, what);
  const { place } = useClip({
    at: props.at,
    label: "",
    take: (piece) => take(piece),
    isList: true,
  });
  const taking = useTaking(props.at);
  const ref = React.useRef<HTMLDivElement | null>(null);
  useOpened([...props.at, ADDING], () => ref.current?.querySelector("button")?.click());
  if (names.length === 0 && !(props.first && taking)) {
    return (
      <div {...place} ref={ref} className="contents">
        <Add {...props} />
      </div>
    );
  }
  return (
    <div
      {...place}
      ref={ref}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${props.first ? "justify-center" : ""}`}
    >
      <Add {...props} />
      {names.length > 0 ? (
        <button type="button" onClick={putBack} className={ADD_CLASS}>
          <EditIcon name="undo" className="h-3.5 w-3.5" />
          Put back {names.length === 1 ? names[0] || "the one it had" : `all ${names.length}`}
        </button>
      ) : taking!.actions ? (
        <ActionMenu label={taking!.label} actions={taking!.actions} className={ADD_CLASS}>
          {taking!.label}…
        </ActionMenu>
      ) : (
        <button type="button" onClick={taking!.run} className={ADD_CLASS}>
          {taking!.label}
        </button>
      )}
    </div>
  );
}

/** What an environment can have as another one does, where any other has something */
function useTaking(at: Path): Action | undefined {
  const { detail } = useShown();
  const read = useRead();
  const change = useChange();
  const [field, environment] = at as [string, string | undefined];
  if (at.length !== 2 || !environment || !detail.environments?.includes(environment)) return;
  const sources = detail.environments.filter((other) => {
    const list = other !== environment && read([field, other]);
    return Array.isArray(list) && list.length > 0;
  });
  if (sources.length === 0) return;
  const label = `Take the ${field === "force" ? "force entries" : field} of`;
  const take = (other: string) => () => {
    const list = read([field, other]) as Value[];
    change(at, () => list);
    showArrived([...at, 0], list.length);
  };
  return sources.length > 1
    ? { label, actions: sources.map((other) => ({ label: other, run: take(other) })) }
    : { label: `${label} ${sources[0]}`, run: take(sources[0]) };
}

/** What a list had that has nothing in it any more, when no row is left to have a mark for it */
function useEmptied({ at, what }: Places["add"]) {
  const list = useField(at);
  const putBack = usePutBack();
  const { value, original } = list;
  const isEmpty = !value || Object.keys(value).length === 0;
  const names = isEmpty ? getNames(original, NAMED_BY[what]) : [];
  const isNamed = what === "variation" || what === "variable";
  return {
    names,
    putBack: () => {
      if (isNamed) {
        // Along with what the rest of the feature gave them
        putBack([], (file) => names.reduce((rest, name) => removeNamed(rest, what, name), file));
      } else list.putBack();
      showArrived([...at, what === "variable" ? names[0] : 0], names.length);
    },
  };
}

function AddVariation({ at, first }: Places["add"]) {
  const list = useField<Value[]>(at);
  const items = list.value || [];
  const { weights, set } = useShares(at);
  const even = splitEvenly(items.length);
  // In whichever order they are written, and in thirds with one digit or with three
  const isEven = weights.every((weight) => Math.abs(weight - even[0]) < 0.1);
  const add = (
    <AddButton
      first={first}
      className={first ? "" : "-ml-1.5"}
      onClick={() => {
        if (items.length === 0) {
          // One alone says nothing, so there are two to begin with
          list.set([
            { value: "control", weight: 50 },
            { value: "treatment", weight: 50 },
          ]);
          openName([...at, 1]);
          return;
        }
        const name = getFreeName("treatment", getNames(items, "value"));
        list.update((now) => [...(now || []), { value: name, weight: 0 }]);
        openName([...at, items.length]);
      }}
    >
      {items.length === 0 ? "Split into variations" : "Add a variation"}
    </AddButton>
  );
  if (first) return add;
  return (
    <div className="mt-2 flex flex-wrap gap-x-2">
      {add}
      {!isEven && (
        <button type="button" onClick={() => set(even)} className={ADD_CLASS}>
          Split evenly
        </button>
      )}
    </div>
  );
}

function AddVariable({ at, first }: Places["add"]) {
  const [open, setOpen] = React.useState(false);
  const change = useChange();
  const taken = getNames(useField(at).value);
  if (!open) {
    return (
      <AddButton first={first} className={first ? "" : "-ml-1.5"} onClick={() => setOpen(true)}>
        Add a variable
      </AddButton>
    );
  }
  return (
    <div className="flex h-7 items-center pl-1 font-mono text-ui font-medium text-text">
      <NameInput
        label="Name of the variable"
        value=""
        taken={taken}
        onDone={(name) => {
          setOpen(false);
          if (!name) return;
          change([...at, name], () => ({ type: "string", defaultValue: "" }));
          openAt([...at, name, "type"]);
        }}
      />
    </div>
  );
}

/** What is done with an environment's whole list, such as having it as another one does */
export function EnvironmentControl({ at, inRow }: Places["environment"]) {
  const [field, environment] = at as [string, string | undefined];
  const { detail } = useShown();
  const read = useRead();
  const change = useChange();
  const locate = useLocate();
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  const authored = (detail.entity as Value)[field];
  // Changes redraw it, as it says what there is to do
  useField(at);
  const exposeAt = environment ? ["expose", environment] : ["expose"];
  const expose = useField(exposeAt);
  const from = environment && getInheritedFrom(authored, environment, inherit);
  const taking = useTaking(at);
  const noun = field === "force" ? "force entries" : field;
  const isRules = field === "rules";
  const inheritsFrom = environment && inherit?.[environment]?.from;
  const hasOwn = environment && !from && read(at) !== undefined;
  const isSet = locate(at).definition.set !== undefined && at.length > 1 && !isObject(authored);

  const switchIn = useSwitch();
  const goToTab = useGoToTab();

  const actions: Array<Action | false | undefined | ""> = [
    switchIn(environment),
    taking && { ...taking, detail: taking.run && `In place of what ${environment} has` },
    !isSet &&
      hasOwn &&
      inheritsFrom && {
        label: `Inherit from ${inheritsFrom} again`,
        detail: `Without ${noun} of its own`,
        run: () => change(at, () => undefined),
      },
    ...(isRules
      ? getExposeActions(expose.value, {
          where: environment,
          tags: (read(["tags"]) as string[] | undefined) || [],
          write: (next) => expose.set(next),
          edit: () => {
            if (inRow) goToTab(at);
            openAt(exposeAt);
          },
        })
      : []),
  ];
  const offered = actions.filter(Boolean) as Action[];
  if (offered.length === 0) return null;
  return (
    <ActionMenu
      label={environment ? `More for ${environment}` : "More"}
      actions={offered}
      className={`${ICON_BUTTON_CLASS} ${inRow ? WITH_ROW_CLASS : "!h-9 !w-9"}`}
    />
  );
}
