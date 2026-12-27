import * as React from "react";

import { Editable, type Path } from "../editable";
import { getGiven, getSettings, type Setting, type VariableOverrideRecord } from "./changes";
import { MutationView, useDefinition } from "./mutations";
import { ConditionTree } from "./trees";
import { EntityKey } from "./ui";
import { ValueView, type Base } from "./value";
import { isEntries, isLarge } from "./valueShape";
import { slugifyFragment, VariablePermalink } from "./variables";

/** Where a variable of a variation, a rule or a force entry is on its page */
export const getSettingId = (prefix: string, name: string) =>
  `${prefix}-variables-${slugifyFragment(name)}`;

const getDefault = (feature: unknown, name: string): unknown => {
  const { variablesSchema } = (isEntries(feature) ? feature : {}) as Record<string, unknown>;
  const schema = isEntries(variablesSchema) ? variablesSchema[name] : undefined;
  return isEntries(schema) ? schema.defaultValue : undefined;
};

/** Whether those a rule or an entry says nothing to of a variable have it from their variation */
const isByVariation = (feature: unknown, at: Path, name: string) =>
  at[0] !== "variations" &&
  ((isEntries(feature) && (feature.variations as unknown[])) || []).some((variation) =>
    getSettings(feature, variation).some((setting) => setting.name === name),
  );

/**
 * Who gets something else of a variable than the rest, and what: a line for each in the order they
 * are looked at. What is too large to stand beside its conditions comes below them.
 */
function Exception(props: {
  override: VariableOverrideRecord;
  at: Path;
  name: string;
  base: Base | undefined;
  setKey?: string;
}) {
  const { override, at, base } = props;
  return (
    <Editable kind="row" at={at} what="variableOverride">
      <div
        className={`grid min-w-0 gap-x-6 gap-y-1 ${
          isLarge(override.value) ? "" : "@lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
        }`}
      >
        <div className="min-w-0">
          {override.key && (
            <p className="font-mono text-xs leading-6 text-text [overflow-wrap:anywhere]">
              <Editable kind="name" at={at} what="variableOverride">
                <EntityKey value={override.key} />
              </Editable>
            </p>
          )}
          <Editable kind="conditions" at={[...at, "conditions"]} everyone>
            <ConditionTree conditions={override.conditions as any} setKey={props.setKey} />
          </Editable>
          <Editable kind="text" at={[...at, "description"]} label="description" block>
            {override.description && (
              <p className="text-ui leading-5 text-muted">{override.description}</p>
            )}
          </Editable>
        </div>
        <div className="min-w-0 @container">
          {override.mutate !== undefined ? (
            <Editable kind="mutation" at={[...at, "mutate"]} base={base}>
              <MutationView value={override.mutate} variable={props.name} base={base} />
            </Editable>
          ) : (
            <Editable kind="value" at={[...at, "value"]} label="value" base={base}>
              <ValueView value={override.value} base={base} />
            </Editable>
          )}
        </div>
      </div>
    </Editable>
  );
}

/** One variable with all that is said of it here: what it is, and what it is for some instead */
function SettingRow(props: {
  setting: Setting;
  defaultValue: unknown;
  at: Path;
  idPrefix: string;
  setKey?: string;
}) {
  const { setting, defaultValue, at, idPrefix } = props;
  const { name, entries, overrides } = setting;
  const definition = useDefinition();
  const id = getSettingId(idPrefix, name);
  const base: Base = { value: defaultValue, when: "by default" };
  const whole = entries.find(({ path }) => path === "");
  const changes = entries.filter(({ path }) => path !== "");

  return (
    <Editable kind="setting" at={at} name={name} defaultValue={defaultValue}>
      <div
        id={id}
        className="group grid scroll-mt-20 gap-x-6 gap-y-1 @lg:grid-cols-[minmax(6rem,11rem)_minmax(0,1fr)]"
      >
        <div className="flex min-w-0 items-start gap-1 self-start">
          <a
            href={`#${id}`}
            className="min-w-0 font-mono text-xs leading-6 text-muted no-underline hover:text-primary [overflow-wrap:anywhere]"
          >
            <EntityKey value={name} />
          </a>
          <VariablePermalink targetId={id} />
        </div>
        <div className="min-w-0 space-y-2 @container">
          {entries.length === 0 && (
            <Editable kind="value" at={[...at, "variables", name]} label={name} cell>
              <span className="text-xs leading-6 text-faint">
                {isByVariation(definition, at, name) ? "as in its variation" : "default"}
              </span>
            </Editable>
          )}
          {whole && (
            <Editable kind="value" at={[...at, "variables", whole.key]} label={name} base={base}>
              <ValueView value={whole.value} base={base} />
            </Editable>
          )}
          <Editable kind="mutation" at={[...at, "variables"]} of={name} base={base}>
            {changes.length > 0 && (
              <MutationView
                value={Object.fromEntries(changes.map(({ path, value }) => [path, value]))}
                variable={name}
                base={base}
              />
            )}
          </Editable>
          {overrides.length > 0 && (
            <div className="space-y-3 border-l border-edge pl-4">
              {overrides.map((override, index) => (
                <Exception
                  key={override.key || index}
                  override={override}
                  at={[...at, "variableOverrides", name, index]}
                  name={name}
                  base={{ value: getGiven(setting, defaultValue), when: "otherwise" }}
                  setKey={props.setKey}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </Editable>
  );
}

/**
 * What a variation, a rule or a force entry sets, one variable below another. Each has its own
 * value and those that some get instead in one place, wherever its file keeps them.
 */
export function Settings(props: {
  settings: Setting[];
  /** Where the variation, rule or force entry is */
  at: Path;
  idPrefix: string;
  setKey?: string;
}) {
  const definition = useDefinition();
  return (
    <div className="space-y-3 @container">
      {props.settings.map((setting) => (
        <SettingRow
          key={setting.name}
          setting={setting}
          defaultValue={getDefault(definition, setting.name)}
          at={props.at}
          idPrefix={props.idPrefix}
          setKey={props.setKey}
        />
      ))}
    </div>
  );
}

/** The settings of a row of the feature that is shown */
export function useSettings(row: unknown): Setting[] {
  const definition = useDefinition();
  return React.useMemo(() => getSettings(definition, row), [definition, row]);
}
