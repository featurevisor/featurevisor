import * as React from "react";

import { getGiven, getSettings, type Setting } from "../components/changes";
import { Icon } from "../components/icons";
import { readKey } from "../components/mutationPath";
import { useDefinition } from "../components/mutations";
import { tellBrief } from "../components/value";
import type { Path, Places } from "../editable";
import { isValueOf, useClip, usePasting, useTake, useTakeSettings } from "./clipboard";
import { AddEntry } from "./entries";
import { compareLists } from "./lists";
import { ChangeMark, GoneMark, NewContext } from "./marks";
import {
  type Action,
  ActionMenu,
  Floating,
  ICON_BUTTON_CLASS,
  type Option,
  OptionList,
  OVER_ROW_CLASS,
  REMOVE_KEYS,
  useFloating,
  WITH_ROW_CLASS,
} from "./parts";
import { getFirstChange, offerPlaces, tellType } from "./places";
import {
  canHaveOverrides,
  getSetting,
  toDifference,
  toKey,
  toWhole,
  withSetting,
  withWhole,
} from "./ownSettings";
import { getSettingPiece } from "./pieces";
import { getFirstValue, type Schema } from "./schemas";
import { openAt, useField, usePutBack, useRead, useReader } from "./state";
import { getNames } from "./names";
import { changeAt, getAt, has, isObject, omit, type Value } from "./values";

/*
 * The variables of a variation, a rule or a force entry: what sets one more, and what is to be
 * done with one that is set. Its file keeps the value and those that some get instead apart, and
 * here they are one thing.
 */

const isWhole = ({ path }: { path: string }) => path === "";

/** Around all that is said of one variable: see `Places` */
export function SettingControl(props: Places["setting"] & React.PropsWithChildren) {
  const { at, name, defaultValue } = props;
  const definition = useDefinition();
  const row = useField<Value>(at);
  const putBack = usePutBack();
  const isInNew = React.useContext(NewContext);
  const setting = getSetting(definition, row.value, name);
  const was = getSetting(definition, row.original, name);
  const { entries, overrides } = setting;
  const isNew = was.entries.length === 0 && was.overrides.length === 0;
  const say = (next?: Setting) =>
    row.update((now) => withSetting(definition, now || {}, name, next));

  // Its value and its changes have marks of their own, which say nothing of one that is gone
  const isGone = !isNew && was.entries.length > 0 && entries.length === 0;
  const isTurned = !isNew && !isGone && was.entries.some(isWhole) !== entries.some(isWhole);
  const isSaid = row.changed && !isInNew && (isNew || isGone || isTurned);

  const read = useReader(row.definition.set);
  const takeSettings = useTakeSettings(at);
  const takeOverrides = useTake([...at, "variableOverrides", name], "variableOverride");
  const schema = (useRead()(["variablesSchema"]) as Record<string, Schema> | undefined)?.[name];
  const clip = useClip({
    at: [...at, "variables", name],
    label: name,
    read: () => getSettingPiece(definition, row.value, name),
    remove: () => say(),
    take: (piece, isItem) =>
      takeSettings(piece) ??
      (canHaveOverrides(at) ? takeOverrides(piece) : undefined) ??
      (!isItem && isValueOf(schema, piece, read)
        ? {
            label: `as its value`,
            run: () => {
              say(withWhole(setting, piece));
              return { at: [...at, "variables", name] };
            },
          }
        : undefined),
  });

  return (
    <div
      {...clip.place}
      data-row=""
      // Where there is no room beside its name, its value is below it and what the row can do
      className="group/row relative [--menu:2.75rem] pointer-coarse:[--menu:0rem] pointer-coarse:@lg:[--menu:4rem]"
    >
      <ChangeMark
        field={{
          changed: isSaid,
          added: isNew,
          problems: [],
          savedAt: row.savedAt,
          putBack: () => say({ ...setting, entries: was.entries }),
        }}
        was={
          isGone || isTurned
            ? was.entries.map(({ key, value }) => `${key}: ${tellBrief(value)}`).join("\n")
            : undefined
        }
        className="!-left-3"
      />
      <GoneSettings
        now={getSettings(definition, row.value)}
        file={row.changed ? getSettings(definition, row.original) : []}
        name={name}
        putBack={(names) =>
          putBack(
            at,
            (file, path) =>
              changeAt(file, path, (own) =>
                names.reduce((rest, each) => withSetting(definition, rest, each), own as Value),
              ) as Value,
          )
        }
      />
      <NewContext.Provider value={isInNew || isSaid}>{props.children}</NewContext.Provider>
      <div className={`absolute -right-2 top-0 z-[1] flex gap-0.5 ${OVER_ROW_CLASS}`}>
        {canHaveOverrides(at) && (
          <AddEntry
            at={[...at, "variableOverrides", name]}
            what="variableOverride"
            beside={`Who gets another ${name}?`}
          />
        )}
        <ActionMenu
          label={`More for ${name}`}
          align="right"
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
          actions={[
            ...getSayings(setting, defaultValue, say),
            ...clip.actions,
            {
              label: "Remove",
              detail:
                overrides.length > 0 && entries.length > 0
                  ? "Along with what some get instead"
                  : undefined,
              tone: "danger",
              keys: REMOVE_KEYS,
              run: () => say(),
            },
          ]}
        />
      </div>
    </div>
  );
}

/** Another way to say the same of a variable: whole, or by what differs from its default */
function getSayings(
  setting: Setting,
  defaultValue: unknown,
  say: (next: Setting) => void,
): Action[] {
  const whole = toWhole(setting, defaultValue);
  const difference = toDifference(setting, defaultValue);
  const count = difference?.entries.length;
  return [
    ...(difference
      ? [
          {
            label: "Keep only what differs",
            detail: `${count} ${count === 1 ? "change" : "changes"} of its default, and the rest follows that`,
            run: () => say(difference),
          },
        ]
      : []),
    ...(whole
      ? [
          {
            label: "Write it in full",
            detail: "A value of its own, whatever becomes of the default",
            run: () => say(whole),
          },
        ]
      : []),
  ];
}

/** Between two of them, that the file has others there */
function GoneSettings(props: {
  now: Setting[];
  file: Setting[];
  name: string;
  putBack: (names: string[]) => void;
}) {
  const { now, file, name, putBack } = props;
  if (file.length === 0) return null;
  const toNames = (settings: Setting[]) => settings.map((each) => each.name);
  const { gone } = compareLists(toNames(file), toNames(now));
  const index = toNames(now).indexOf(name);
  const missing = (position: number) => {
    const names = gone.filter(({ before }) => before === position).map((each) => each.name!);
    return { names, putBack: () => putBack(names) };
  };
  return (
    <>
      <GoneMark {...missing(index)} className="!-left-3" />
      {index === now.length - 1 && (
        <GoneMark {...missing(index + 1)} className="!-left-3" isAfter />
      )}
    </>
  );
}

/** What a rule, a force entry or a variation gives besides what it does already */
export function Setter(props: { at: Path; what: "rule" | "force" | "variation" }) {
  const floating = useFloating();
  const read = useRead();
  const isUnsaid = useField<Value>(props.at).value?.enabled === undefined;
  const words = [
    props.what !== "variation" && getNames(read(["variations"]), "value").length > 0
      ? "a variation"
      : [],
    Object.keys((read(["variablesSchema"]) as Value) || {}).length > 0 ? "a variable" : [],
    props.what === "force" && isUnsaid ? "whether it is on" : [],
  ].flat();
  if (words.length === 0) return null;
  const label = `Set ${words.slice(0, 2).join(" or ")}`;
  return (
    <>
      <button
        {...floating.button}
        aria-label={label}
        data-tip={label}
        className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
      </button>
      <Floating {...floating.layer} label="What else do they get?" align="right" isSteady>
        <SetterList {...props} onDone={() => floating.layer.onClose(true)} />
      </Floating>
    </>
  );
}

const SOME = "some";

function SetterList(props: React.ComponentProps<typeof Setter> & { onDone: () => void }) {
  const { at, what } = props;
  const row = useField<Value>(at);
  const page = useRead();
  const read = useReader(row.definition.set);
  const definition = useDefinition();
  const [isForSome, setForSome] = React.useState(false);
  const value = row.value || {};
  const variations = what === "variation" ? [] : getNames(page(["variations"]), "value");
  const schemas = (page(["variablesSchema"]) || {}) as Record<string, Schema>;
  const names = Object.keys(schemas);
  const set = (isObject(value.variables) ? value.variables : {}) as Value;
  const isSet = (name: string) => getSetting(definition, value, name).entries.length > 0;
  const toOption = (kind: string, name: string): Option => ({
    value: `${kind}:${name}`,
    label: name,
    detail: tellType(schemas[name]) ?? String(schemas[name].schema ?? "variable"),
    kind: "variable",
  });
  const options: Option[] = isForSome
    ? names.map((name) => toOption("override", name))
    : [
        ...(what === "force" && value.enabled === undefined
          ? [{ value: "enabled", label: "enabled", detail: "on or off for them" }]
          : []),
        ...variations
          .filter((name) => name !== value.variation)
          .map((name) => ({ value: `variation:${name}`, label: name, detail: "variation" })),
        ...(what === "rule" && variations.length > 1 && value.variationWeights === undefined
          ? [{ value: "weights", label: "weights", detail: "split them another way" }]
          : []),
        ...names.filter((name) => !isSet(name)).map((name) => toOption("variable", name)),
        // Whoever looks for one that has a value already is led there
        ...names
          .filter(isSet)
          .map((name) => ({ ...toOption("variable", name), detail: "has a value here" })),
        ...(names.length > 0 && canHaveOverrides(at)
          ? [
              {
                value: SOME,
                label: "only for some of them",
                detail: "a variable",
                isMode: true,
              },
            ]
          : []),
      ];

  /** Parts of those that have no value of their own here, in which each could be changed as well */
  const listParts = (): Option[] =>
    isForSome
      ? []
      : names
          .filter((name) => !has(set, name))
          .flatMap((name) =>
            offerPlaces(schemas[name], read, name)
              .map((place) => ({ ...place, value: toKey(name, place.value) }))
              .filter((place) => !(place.value in set))
              .map((place) => ({ ...place, value: `part:${place.value}` })),
          );

  const change = (next: (now: Value) => Value) => row.update((now) => next(now || {}));
  const setOne = (key: string, first: unknown) =>
    change((now) => ({ ...now, variables: { ...((now.variables as Value) || {}), [key]: first } }));

  const pasting = usePasting(useTakeSettings(at), props.onDone);

  return (
    <OptionList
      key={String(isForSome)}
      label={isForSome ? "Another value of which one?" : "What else do they get?"}
      options={isForSome ? options : [...pasting.options, ...options]}
      onPaste={pasting.onPaste}
      listDeeper={listParts}
      onChoose={(chosen) => {
        if (pasting.choose(chosen)) return;
        if (chosen === SOME) return setForSome(true);
        props.onDone();
        const [kind, ...rest] = chosen.split(":");
        const name = rest.join(":");
        const schema = schemas[name];
        const first = () => schema?.defaultValue ?? getFirstValue(schema, read);
        if (kind === "enabled") change((now) => ({ ...now, enabled: true }));
        if (kind === "variation") {
          change((now) => ({ ...omit(now, "variationWeights"), variation: name }));
        }
        if (kind === "weights") {
          const weights = Object.fromEntries(
            ((page(["variations"]) as Value[]) || []).map(({ value, weight }) => [value, weight]),
          );
          change((now) => ({ ...omit(now, "variation"), variationWeights: weights }));
        }
        if (kind === "variable") {
          if (!isSet(name)) setOne(name, first());
          openAt([...at, "variables", name]);
        }
        if (kind === "part") {
          const [own, path] = readKey(definition, name)!;
          setOne(name, getFirstChange(schemas[own], path, read));
          openAt([...at, "variables", own, "mutate"], path);
        }
        if (kind === "override") {
          const list = (getAt(value, ["variableOverrides", name]) as unknown[]) || [];
          const given = getGiven(getSetting(definition, value, name), schema?.defaultValue);
          change((now) => ({
            ...now,
            variableOverrides: {
              ...((now.variableOverrides as Value) || {}),
              [name]: [...list, { conditions: "*", value: given ?? first() }],
            },
          }));
          openAt([...at, "variableOverrides", name, list.length, "conditions"]);
        }
      }}
    />
  );
}
