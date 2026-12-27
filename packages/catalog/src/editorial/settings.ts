import type { Action } from "./parts";
import { isObject, omit, type Value } from "./values";

/**
 * Settings that most definitions do without, which their menus offer by what they come to. One
 * that is made is shown on the page, and the same menu takes it back.
 */

type Update = (change: (value: Value) => Value) => void;

/** A force entry as a kill switch, which is checked before the rules and leaves them as they are */
const OFF = { conditions: "*", enabled: false };

const isForAll = (entry: unknown) => isObject(entry) && entry.conditions === "*";

/**
 * Switches a feature off for everyone, or lets its rules decide again. The force entry for it goes
 * above all others, and once it is gone, everyone who had the feature has it again.
 */
export function getSwitchAction(
  force: unknown,
  options: {
    /** Whether anyone gets it as it is */
    isOn: boolean;
    where?: string;
    /** Environments without force entries of their own, which take these */
    along?: string[];
    /** Whether having none is said by an empty list, as it would inherit some without one */
    inherits?: boolean;
    write: (change: (force: unknown) => unknown) => void;
  },
): Action | undefined {
  const { isOn, where, along = [], write } = options;
  const place = where ? ` in ${where}` : "";
  const list = Array.isArray(force) ? force : [];
  const alongside = along.length > 0 ? `, in ${along.join(" and ")} as well` : "";
  if (list.find(isForAll)?.enabled === false) {
    return {
      label: `Turn back on${place}`,
      detail: `Its rules decide again${alongside}`,
      run: () =>
        write((now) => {
          const entries = (now as unknown[]) || [];
          const left = entries.filter((entry) => entry !== entries.find(isForAll));
          return left.length > 0 || options.inherits ? left : undefined;
        }),
    };
  }
  return isOn
    ? {
        label: `Turn off${place}`,
        detail: `Its rules stay as they are${alongside}`,
        run: () => write((now) => [OFF, ...((now as unknown[]) || [])]),
      }
    : undefined;
}

/**
 * Which datafiles a feature is in: all, none, or those of the targets that select some tags.
 * `write` is told nothing for all of them, as that needs no saying.
 */
export function getExposeActions(
  expose: unknown,
  options: { where?: string; tags: string[]; write: (expose: unknown) => void; edit: () => void },
): Action[] {
  const { where, tags, write } = options;
  const isLimited = Array.isArray(expose);
  return [
    ...(expose === false || isLimited
      ? [
          {
            label: isLimited ? "Put in every datafile again" : "Put in datafiles again",
            run: () => write(undefined),
          },
        ]
      : []),
    ...(!isLimited && tags.length > 0
      ? [
          {
            label: "Put in some datafiles only",
            detail: "Those of targets that select a tag",
            run: () => {
              write(tags.slice(0, 1));
              options.edit();
            },
          },
        ]
      : []),
    ...(expose === false
      ? []
      : [
          {
            label: "Leave out of datafiles",
            detail: `Applications cannot evaluate it${where ? ` in ${where}` : ""}`,
            run: () => write(false),
          },
        ]),
  ];
}

/** Whether something goes along to the next set, where a project has sets to promote between */
export function getPromotableActions(
  item: Value,
  set: string | undefined,
  update: Update,
): Action[] {
  if (set === undefined) return [];
  return [
    item.promotable === false
      ? {
          label: "Promote along with the rest",
          run: () => update((now) => omit(now, "promotable")),
        }
      : {
          label: "Keep out of promotions",
          detail: `It stays in ${set} when the rest is promoted`,
          run: () => update((now) => ({ ...now, promotable: false })),
        },
  ];
}

/** What a variable comes to while what it depends on is off: nothing, its default, or its own */
export function getDisabledActions(
  schema: Value,
  options: { label: string; update: Update; edit: () => void },
): Action[] {
  const { update } = options;
  const isDefault = schema.useDefaultWhenDisabled === true;
  const hasOwn = schema.disabledValue !== undefined;
  const without = (now: Value) => omit(now, "disabledValue", "useDefaultWhenDisabled");
  const actions: Action[] = [];
  if (isDefault || hasOwn) {
    actions.push({ label: "No value", detail: "It is null", run: () => update(without) });
  }
  // Only one of them counts, so with both there each is still to be chosen
  if ((!isDefault || hasOwn) && schema.compose === undefined) {
    actions.push({
      label: "Its default",
      run: () => update((now) => ({ ...without(now), useDefaultWhenDisabled: true })),
    });
  }
  if (!hasOwn || isDefault) {
    actions.push({
      label: "A value of its own",
      run: () => {
        update((now) => ({
          ...without(now),
          disabledValue: now.defaultValue ?? (isObject(now.compose) ? {} : ""),
        }));
        options.edit();
      },
    });
  }
  return [{ label: options.label, actions }];
}
