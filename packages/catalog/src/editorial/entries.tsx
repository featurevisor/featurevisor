import * as React from "react";

import { getGiven, getOverridden, type VariableOverrideRecord } from "../components/changes";
import { Icon } from "../components/icons";
import { useDefinition } from "../components/mutations";
import { BUTTON_CLASS } from "../components/ui";
import { useConditionView } from "../conditionView";
import type { Listed, Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { usePasting, useTake } from "./clipboard";
import { getAudiences, getSubjects, startConditions, startTyped, useInputs } from "./conditions";
import { isTold } from "./asChanges";
import { getSetting } from "./ownSettings";
import { ADD_CLASS, ICON_BUTTON_CLASS, Picker, WITH_ROW_CLASS, type Option } from "./parts";
import { getFirstValue, type Schema } from "./schemas";
import { openAt, openNext, useConfig, useField, useRead, useReader, useShown } from "./state";
import { getFreeName, getNames, isExpression, nameSubject } from "./names";
import { isObject, type Value } from "./values";
import { isKey, openCreate } from "./wanted";

/*
 * One more rule, force entry or override, or one more of a schema's mutations or issues. Who it is
 * for is all there is to say of it to begin with, and its name follows from that.
 */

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

/** What there is of a variable without an override, for as much as its definition says */
export function useOverridden() {
  const read = useRead();
  const definition = useDefinition();
  return (at: Path): unknown => {
    const position = at.indexOf("variableOverrides");
    if (position !== -1) {
      const name = String(at[position + 1]);
      const schema = read(["variablesSchema", name]) as Schema | undefined;
      const setting = getSetting(definition, read(at.slice(0, position)), name);
      return getGiven(setting, schema?.defaultValue);
    }
    const { compose, defaultValue } = (read([]) || {}) as Schema;
    // One within another changes what that one makes of it
    const outer = at.flatMap((part, index) =>
      part === "overrides" && index > 1 ? [read(at.slice(0, index)) as VariableOverrideRecord] : [],
    );
    return compose === undefined
      ? outer.reduce((value, override) => getOverridden(override, value), defaultValue)
      : undefined;
  };
}

/** One more of a schema's mutations or issues, which are about a field where one is what it reads */
export function startEntry(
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

/**
 * What asks who the new one is for: at the end of its list, or `beside` what it makes an exception
 * of, with a question of its own
 */
export function AddEntry(props: Places["add"] & { beside?: string }) {
  const { at, what, first, beside } = props;
  const list = useField<unknown[]>(at);
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const read = useRead();
  const readOther = useReader(list.definition.set);
  const config = useConfig();
  const inputs = useInputs(at);
  const getBase = useOverridden();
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

  const pasting = usePasting(useTake(at, what));

  return (
    <div className={first || beside ? "flex" : "-ml-1.5"}>
      <Picker
        label={beside ?? (isOfSchema ? "What does it depend on?" : "Who is it for?")}
        tip={beside && "Give some of them another"}
        align={beside ? "right" : undefined}
        options={[...pasting.options, ...options]}
        onPaste={pasting.onPaste}
        create={(typed) =>
          isExpression(typed)
            ? `For ${typed}`
            : !isOfSchema && isKey(typed)
              ? `New segment ${typed}`
              : undefined
        }
        className={
          beside ? `${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}` : first ? BUTTON_CLASS : ADD_CLASS
        }
        onChoose={(chosen) => {
          if (pasting.choose(chosen)) return;
          const isNew = !isExpression(chosen) && !options.some(({ value }) => value === chosen);
          const subject = isNew ? `segment:${chosen}` : chosen;
          const settings = {
            namespaceCharacter: config?.namespaceCharacter,
            conditionExpressions: config?.conditionExpressions,
          };
          const isTyped = isExpression(subject);
          const schema = getSchemaOf(at, read);
          // What there is without it
          const isOfValue = what === "override" || what === "variableOverride";
          const base = isOfValue ? getBase([...at, items.length]) : undefined;
          const { conditions, isWhole } = isTyped
            ? startTyped(subject, settings)
            : startConditions(subject, index, { ...settings, view, inputs });
          // What is started in words goes on from there
          const start = view === "expression" && !isTyped ? subject : undefined;
          const add = (next: unknown[], item: Value) => {
            const itemAt = [...at, next.indexOf(item)];
            list.set(next);
            // All of the value is there to press what is to be another in it
            if (isWhole && isTold(base)) openAt([...itemAt, "value"]);
            else if (isWhole) openNext(itemAt, item);
            else openAt([...itemAt, "conditions"], start);
          };
          if (isOfSchema) {
            const item = startEntry(what, subject, conditions, items);
            return add([...items, item], item);
          }
          const key = getFreeName(nameSubject(subject), getNames(items, "key"));
          const item: Value =
            what === "rule"
              ? { key, conditions, percentage: subject === "*" ? 100 : 0 }
              : what === "force"
                ? { conditions, enabled: true }
                : {
                    ...(what === "override" ? { key } : {}),
                    conditions,
                    // What has parts mostly has one of them changed, so it says nothing yet, and then
                    // no more than what differs. The rest starts as what there is without it.
                    ...(isObject(schema?.compose) || isTold(base)
                      ? { mutate: {} }
                      : { value: base ?? getFirstValue(schema, readOther) }),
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
        {!beside && (
          <span>
            Add {ADDED[what]}
            {props.to && (
              <>
                {" "}
                at <code className="font-mono text-xs">{props.to}</code>
              </>
            )}
          </span>
        )}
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
