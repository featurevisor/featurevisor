import * as React from "react";

import { Icon } from "../components/icons";
import { useOptionalCatalog } from "../context/CatalogContext";
import { getLastKey } from "../platform";
import type { Listed, Path, Places } from "../editable";
import { useConditionView } from "../conditionView";
import { getInheritedFrom } from "../environmentInheritance";
import { useCatalogIndex } from "../useCatalogIndex";
import {
  getAudiences,
  getSubjects,
  isExpression,
  nameSubject,
  startConditions,
  startTyped,
  useInputs,
} from "./conditions";
import { BUTTON_CLASS } from "../components/ui";
import { EditIcon } from "./icons";
import { NewContext, RowMarks, VariableMarks } from "./marks";
import {
  ActionMenu,
  ADD_CLASS,
  AddButton,
  ICON_BUTTON_CLASS,
  Picker,
  OVER_ROW_CLASS,
  WITH_ROW_CLASS,
  type Action,
  type Option,
} from "./parts";
import { moveItem } from "./arrange";
import { removeNamed } from "./references";
import { getFirstValue, type Schema } from "./schemas";
import {
  drafts,
  openAt,
  openNext,
  useChange,
  useConfig,
  useField,
  useLocate,
  usePutBack,
  useRead,
  useReader,
  useShown,
  type Field,
} from "./state";
import { getFreeName, getNames, NAMED_BY, NameInput, openName } from "./texts";
import { getFirstAssertion } from "./shapes";
import { useSwitch } from "./rollout";
import { getDisabledActions, getExposeActions, getPromotableActions } from "./settings";
import { Grip, useSortable } from "./sortable";
import { getAt, isObject, omit, type Value } from "./values";
import { isKey, openCreate } from "./wanted";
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
  mutation: "mutation",
  issue: "issue",
};

/** Whether a list says something by having nothing in it, where others are better left out */
const staysEmpty = ([field, environment]: Path) =>
  ["rules", "assertions"].includes(String(field)) ||
  (["mutations", "issues"].includes(String(field)) && typeof environment === "string");

/** Whether a rule or an override is for everyone, so that none after it is ever looked at */
const isForEveryone = (item: unknown) =>
  isObject(item) && (item.conditions === "*" || item.segments === "*");

/** Before the one for everyone at the end, as nothing after that one is reached */
export function insert(list: unknown[], item: unknown): unknown[] {
  const last = list.length - 1;
  return !isForEveryone(item) && isForEveryone(list[last])
    ? [...list.slice(0, last), item, list[last]]
    : [...list, item];
}

/** The list with an item at a place, over the one there or before it */
const putAt = (list: unknown[], index: number, item: unknown, over = false) => [
  ...list.slice(0, index),
  item,
  ...list.slice(over ? index + 1 : index),
];

/** One of a list: its place there, and all that is to be done with it as a whole */
export function RowControl(props: Places["row"] & { children?: React.ReactNode }) {
  return props.what === "variation" || props.what === "variable" ? (
    <NamedRow {...props} />
  ) : (
    <OrderedRow {...props} />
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
  // One within another stands on the line beside it, with no room of its own around it
  const isNested = listAt.some((part) => typeof part === "number") && !at.includes("oneOf");
  const isCard = !isNested && (what === "mutation" || what === "issue");
  const sortable = useSortable({
    label: typeof item.key === "string" ? item.key : `${NOUNS[what]} ${index + 1}`,
    look: isCard ? "cards" : isNested ? "loose" : "rows",
    onMove: (from, to) => list.update((now) => moveItem(now as unknown[], from, to)),
  });

  return (
    <div
      {...sortable.item}
      data-row=""
      // Where its buttons are always there, what a rule does is said beside them, not beneath
      className={`group/row relative ${what === "rule" || what === "force" ? "pointer-coarse:@2xl:[&_dl]:pr-18" : what === "override" ? "[--menu:1.25rem]" : ""}`}
    >
      <RowMarks
        at={at}
        field={field}
        // Beside the card, or where it is a row within one, beside what takes it by the hand
        className={isNested ? "!-left-7" : "!-left-3.5"}
      />
      {items.length > 1 && (
        <Grip
          {...sortable.grip}
          className={isNested ? "-left-4" : undefined}
          dotsClassName={isNested ? "" : what === "assertion" ? "mt-2" : "mt-4"}
        />
      )}
      <NewContext.Provider value={field.added}>{props.children}</NewContext.Provider>
      <div
        className={`absolute flex gap-0.5 ${OVER_ROW_CLASS} ${isNested ? "right-0 top-0" : what === "assertion" ? "right-2 top-2" : "right-2 top-4"}`}
      >
        {(what === "rule" || what === "force") && <Setter at={at} isRule={what === "rule"} />}
        <ActionMenu
          label={`More for this ${NOUNS[what]}`}
          align="right"
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
          actions={[
            item.description === undefined &&
              what !== "assertion" && {
                label: "Add a description",
                run: () => openAt([...at, "description"]),
              },
            ...(what === "override" ? getOverrideActions(at, item, field.update) : []),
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
            {
              label: "Duplicate",
              run: () => {
                const copy = { ...item };
                if (typeof item.key === "string") {
                  copy.key = getFreeName(item.key, getNames(items, "key"));
                }
                list.update((now) => putAt(now as unknown[], index + 1, copy));
                if (what === "assertion") openAt([...listAt, index + 1]);
                else if (copy.key) openName([...listAt, index + 1]);
              },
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
              run: () => {
                goOnNearby();
                list.update((now) => {
                  const left = (now as unknown[]).filter((_, position) => position !== index);
                  return left.length > 0 || staysEmpty(at) ? left : undefined;
                });
              },
            },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * Before the row whose menu has the keyboard is gone: the one that takes its place has it next, or
 * the one before it, or else what adds another
 */
function goOnNearby() {
  if (getLastKey() === undefined) return;
  const row = document.activeElement?.closest("[data-row]");
  const list = row?.parentElement;
  const getRows = () => [...(list?.children || [])].filter((each) => each.matches("[data-row]"));
  const index = getRows().indexOf(row!);
  // Once the page is without it, which no frame has to be drawn for
  setTimeout(() => {
    const rows = list?.isConnected ? getRows() : [];
    const menus = (rows[index] ?? rows[index - 1])?.querySelectorAll<HTMLElement>(
      "[aria-haspopup=menu]",
    );
    (menus?.[menus.length - 1] ?? document.getElementById("main-content"))?.focus();
  });
}

function getOverrideActions(
  at: Path,
  item: Value,
  update: (change: (value: Value | undefined) => Value | undefined) => void,
): Action[] {
  const change = (next: (now: Value) => Value) => update((now) => next(now || {}));
  return [
    item.mutate === undefined && item.overrides === undefined
      ? {
          label: "Change parts of the value",
          detail: "Instead of putting another in its place",
          run: () => change((now) => ({ ...omit(now, "value"), mutate: {} })),
        }
      : {
          label: "Set the whole value",
          run: () => {
            change((now) => omit(now, "mutate"));
            openAt([...at, "value"]);
          },
        },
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

/** What else a rule or a force entry gives those it matches */
function Setter(props: { at: Path; isRule: boolean }) {
  const { at, isRule } = props;
  const row = useField<Value>(at);
  const read = useRead();
  const readOther = useReader(row.definition.set);
  const value = row.value || {};
  const variations = getNames(read(["variations"]), "value");
  const schemas = (read(["variablesSchema"]) || {}) as Record<string, Schema>;
  const set = (value.variables || {}) as Value;
  const options: Option[] = [
    ...(isRule || value.enabled !== undefined
      ? []
      : [{ value: "enabled", label: "enabled", detail: "on or off for them" }]),
    ...variations
      .filter((name) => name !== value.variation)
      .map((name) => ({ value: `variation:${name}`, label: name, detail: "variation" })),
    ...(isRule && variations.length > 1 && value.variationWeights === undefined
      ? [{ value: "weights", label: "weights", detail: "split them another way" }]
      : []),
    ...Object.keys(schemas)
      .filter((name) => !(name in set))
      .map((name) => ({
        value: `variable:${name}`,
        label: name,
        detail: String(schemas[name].type ?? schemas[name].schema ?? "variable"),
        kind: "variable" as const,
      })),
    ...Object.keys(schemas).map((name) => ({
      value: `override:${name}`,
      label: name,
      detail: "only for some of them",
      kind: "variable" as const,
    })),
  ];
  if (options.length === 0) return null;

  return (
    <Picker
      label="What else do they get?"
      tip="Set a variation or a variable"
      align="right"
      options={options}
      className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
      onChoose={(chosen) => {
        const [kind, ...rest] = chosen.split(":");
        const name = rest.join(":");
        const schema = schemas[name];
        const initial = () => schema?.defaultValue ?? getFirstValue(schema, readOther);
        const change = (next: (now: Value) => Value) => row.update((now) => next(now || {}));
        if (kind === "enabled") change((now) => ({ ...now, enabled: true }));
        if (kind === "variation") {
          change((now) => ({ ...omit(now, "variationWeights"), variation: name }));
        }
        if (kind === "weights") {
          const weights = Object.fromEntries(
            ((read(["variations"]) as Value[]) || []).map(({ value, weight }) => [value, weight]),
          );
          change((now) => ({ ...omit(now, "variation"), variationWeights: weights }));
        }
        if (kind === "variable") {
          change((now) => ({
            ...now,
            variables: { ...((now.variables as Value) || {}), [name]: initial() },
          }));
          openAt([...at, "variables", name]);
        }
        if (kind === "override") {
          const list = (getAt(value, ["variableOverrides", name]) as unknown[]) || [];
          change((now) => ({
            ...now,
            variableOverrides: {
              ...((now.variableOverrides as Value) || {}),
              [name]: [...list, { conditions: "*", value: initial() }],
            },
          }));
          openAt([...at, "variableOverrides", name, list.length, "conditions"]);
        }
      }}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
    </Picker>
  );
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
        {
          label: "Delete",
          detail: isVariable
            ? "Along with every value it is set to here"
            : "Along with what rules and force entries say of it",
          tone: "danger",
          run: () => {
            goOnNearby();
            drafts.change(field.definition, (value) =>
              isVariable ? removeNamed(value, what, name) : withoutVariations(value, [name]),
            );
          },
        },
      ]}
    />
  );

  const Row = isVariable ? VariableRow : VariationRow;
  return (
    <Row at={at} field={field} name={name} menu={menu}>
      <NewContext.Provider value={field.added}>{props.children}</NewContext.Provider>
    </Row>
  );
}

interface NamedRowProps {
  at: Path;
  field: Field<Value>;
  name: string;
  menu: React.ReactNode;
  children: React.ReactNode;
}

/** Shown from A to Z, so it has no place to be moved to */
function VariableRow({ at, field, menu, children }: NamedRowProps) {
  return (
    <div data-row="" className="group/row relative [--menu:1.25rem]">
      <VariableMarks at={at} field={field} className="!-left-3.5" />
      {children}
      <div className={`absolute right-2 top-3.5 flex ${OVER_ROW_CLASS}`}>{menu}</div>
    </div>
  );
}

/** In the order that the bar above has them, which who gets which goes by */
function VariationRow({ at, field, name, menu, children }: NamedRowProps) {
  const list = useField<Value[]>(at.slice(0, -1));
  const sortable = useSortable({
    label: name,
    look: "rows",
    onMove: (from, to) => list.update((now) => moveItem(now || [], from, to)),
  });
  return (
    <div
      {...sortable.item}
      data-row=""
      // Beside the share at its end where that is all there is room for, or no pointer to bring it
      className="group/row relative pointer-coarse:pr-9 @max-xl:pr-7"
    >
      <RowMarks at={at} field={field} without={withoutVariations} className="!-left-3.5" />
      {(list.value?.length || 0) > 1 && <Grip {...sortable.grip} dotsClassName="mt-2" />}
      {children}
      <div className={`absolute right-2 top-3 flex ${OVER_ROW_CLASS}`}>{menu}</div>
    </div>
  );
}

/** A feature without some of its variations, and without what it says of them anywhere else */
const withoutVariations = (value: Value, names: string[]) =>
  fillWeights(names.reduce((rest, name) => removeNamed(rest, "variation", name), value));

/** Once a variation is gone, what it had goes to the first of those that are left */
function fillWeights(value: Value): Value {
  if (!Array.isArray(value.variations)) return value;
  const variations = value.variations as Array<{ weight?: number }>;
  const total = variations.reduce((sum, { weight }) => sum + (weight || 0), 0);
  if (total >= 100 || variations.length === 0) return value;
  const [first, ...rest] = variations;
  return {
    ...value,
    variations: [{ ...first, weight: round((first.weight || 0) + 100 - total) }, ...rest],
  };
}

/** One more at the end of a list, asked only for what tells it from the others */
export function AddControl(props: Places["add"]) {
  const { what } = props;
  const Add =
    { variation: AddVariation, variable: AddVariable, assertion: AddAssertion }[what as string] ??
    AddEntry;
  const { names, putBack } = useEmptied(props);
  if (names.length === 0) return <Add {...props} />;
  return (
    <div
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${props.first ? "justify-center" : ""}`}
    >
      <Add {...props} />
      <button type="button" onClick={putBack} className={ADD_CLASS}>
        <EditIcon name="undo" className="h-3.5 w-3.5" />
        Put back {names.length === 1 ? names[0] || "the one it had" : `all ${names.length}`}
      </button>
    </div>
  );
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
    putBack: () =>
      isNamed
        ? // Along with what the rest of the feature gave them
          putBack([], (file) => names.reduce((rest, name) => removeNamed(rest, what, name), file))
        : list.putBack(),
  };
}

/** One more of a schema's mutations or issues, which are about a field where one is what it reads */
function startEntry(
  what: "mutation" | "issue",
  subject: string,
  conditions: unknown,
  items: unknown,
): Value {
  const [kind, ...rest] = subject.split(":");
  const key = getFreeName(
    subject === "*" ? "always" : nameSubject(subject),
    getNames(items, "key"),
  );
  return what === "mutation"
    ? { key, conditions, mutate: {} }
    : { key, conditions, ...(kind === "input" ? { path: rest.join(":") } : {}), message: "" };
}

const ADDED: Partial<Record<Listed, string>> = {
  rule: "a rule",
  force: "a force entry",
  mutation: "a mutation",
  issue: "an issue",
  override: "an override",
  variableOverride: "an override",
};

/** Who a new rule is for says all there is to know of it to begin with, its name included */
function AddEntry({ at, what, first }: Places["add"]) {
  const list = useField<unknown[]>(at);
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const read = useRead();
  const readOther = useReader(list.definition.set);
  const config = useConfig();
  const inputs = useInputs(at);
  const [view] = useConditionView();
  const items = Array.isArray(list.value) ? list.value : [];
  // Every one of a schema's applies, where only the first of the others does
  const isOfSchema = what === "mutation" || what === "issue";
  const options: Option[] = [
    ...(isOfSchema
      ? what === "mutation"
        ? [{ value: "*", label: "always", detail: "whatever the value" }]
        : []
      : items.some(isForEveryone)
        ? []
        : [{ value: "*", label: "everyone", detail: "whoever nothing above matches" }]),
    ...(isOfSchema ? getSubjects(index, inputs) : getAudiences(index)),
  ];

  return (
    <div className={first ? undefined : "-ml-1.5"}>
      <Picker
        label={isOfSchema ? "What does it depend on?" : "Who is it for?"}
        options={options}
        create={(typed) =>
          isExpression(typed)
            ? `For ${typed}`
            : !isOfSchema && isKey(typed)
              ? `New segment ${typed}`
              : undefined
        }
        className={first ? BUTTON_CLASS : ADD_CLASS}
        onChoose={(chosen) => {
          const isNew = !isExpression(chosen) && !options.some(({ value }) => value === chosen);
          const subject = isNew ? `segment:${chosen}` : chosen;
          const settings = {
            namespaceCharacter: config?.namespaceCharacter,
            conditionExpressions: config?.conditionExpressions,
          };
          const isTyped = isExpression(subject);
          const { conditions, isWhole } = isTyped
            ? startTyped(subject, settings)
            : startConditions(subject, index, { ...settings, view, inputs });
          // What is started in words goes on from there
          const start = view === "expression" && !isTyped ? subject : undefined;
          const add = (next: unknown[], item: Value) => {
            const itemAt = [...at, next.indexOf(item)];
            list.set(next);
            if (isWhole) openNext(itemAt, item);
            else openAt([...itemAt, "conditions"], start);
          };
          if (isOfSchema) {
            const item = startEntry(what, subject, conditions, items);
            return add([...items, item], item);
          }
          const key = getFreeName(nameSubject(subject), getNames(items, "key"));
          const schema = getSchemaOf(at, read);
          const item: Value =
            what === "rule"
              ? { key, conditions, percentage: subject === "*" ? 100 : 0 }
              : what === "force"
                ? { conditions, enabled: true }
                : {
                    ...(what === "override" ? { key } : {}),
                    conditions,
                    // What is made of others mostly has a part of it changed
                    ...(isObject(schema?.compose)
                      ? { mutate: {} }
                      : { value: schema?.defaultValue ?? getFirstValue(schema, readOther) }),
                  };
          if (!isNew) return add(insert(items, item), item);
          // There is a rule for it as soon as there is one, and not where it is left at that
          openCreate({
            type: "segment",
            name: chosen,
            setKey,
            onCreated: () => add(insert(items, item), item),
          });
        }}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add {ADDED[what]}
      </Picker>
    </div>
  );
}

/** The schema of the variable that a list of overrides is about */
export function getSchemaOf(at: Path, read: (at: Path) => unknown): Schema | undefined {
  const position = at.indexOf("variableOverrides");
  return (position === -1 ? read([]) : read(["variablesSchema", at[position + 1]])) as
    | Schema
    | undefined;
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

/** Another situation, evaluated where the last one is */
function AddAssertion({ at, first }: Places["add"]) {
  const list = useField<Value[]>(at);
  const test = useField<Value>([]).value || {};
  const config = useConfig();
  const read = useReader(list.definition.set);
  const items = Array.isArray(list.value) ? list.value : [];
  const { index } = useCatalogIndex(useShown().setKey);
  const { environment, target, at: bucket } = items[items.length - 1] || {};
  const like = Object.entries({ environment, target, at: bucket }).filter(
    ([, value]) => value !== undefined && !String(value).includes("${{"),
  );
  return (
    <AddButton
      first={first}
      className={first ? "" : "-ml-1.5"}
      onClick={() => {
        const project = { index, config, read };
        const next = { ...getFirstAssertion(test, project), ...Object.fromEntries(like) };
        list.set([...items, next]);
        openAt([...at, items.length]);
      }}
    >
      Add an assertion
    </AddButton>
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
export function EnvironmentControl({ at }: Places["environment"]) {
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
  const others = environment
    ? (detail.environments || []).filter((each) => each !== environment)
    : [];
  const from = environment && getInheritedFrom(authored, environment, inherit);
  const sources = others.filter((other) => {
    const list = read([field, other]);
    return Array.isArray(list) && list.length > 0;
  });
  const noun = field === "force" ? "force entries" : field;
  const isRules = field === "rules";
  const inheritsFrom = environment && inherit?.[environment]?.from;
  const hasOwn = environment && !from && read(at) !== undefined;
  const isSet = locate(at).definition.set !== undefined && at.length > 1 && !isObject(authored);

  const switchIn = useSwitch();

  const actions: Array<Action | false | undefined | ""> = [
    switchIn(environment),
    ...(sources.length > 1
      ? [
          {
            label: `Take the ${noun} of`,
            actions: sources.map((other) => ({
              label: other,
              run: () => change(at, () => read([field, other])),
            })),
          },
        ]
      : sources.map((other) => ({
          label: `Take the ${noun} of ${other}`,
          detail: `In place of what ${environment} has`,
          run: () => change(at, () => read([field, other])),
        }))),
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
          edit: () => openAt(exposeAt),
        })
      : []),
  ];
  const offered = actions.filter(Boolean) as Action[];
  if (offered.length === 0) return null;
  return (
    <ActionMenu
      label={environment ? `More for ${environment}` : "More"}
      actions={offered}
      className={`${ICON_BUTTON_CLASS} !h-9 !w-9`}
    />
  );
}
