import type { ComposeReference } from "@featurevisor/types";
import * as React from "react";

import { Icon, KindIcon } from "../components/icons";
import type { CatalogIndex } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import { ADD_CLASS, EditArea, INLINE_BUTTON_CLASS, Picker, type Option } from "./parts";
import { useField, useOpened, useShown } from "./state";
import { getFreeName } from "./names";
import { NameInput } from "./texts";
import { omit } from "./values";
import { RemoveButton } from "./valueInputs";

/** Another variable by its key, or what each property is read from */
export type Composition = string | Record<string, ComposeReference>;

/** The same as its option has it, whatever order the file has its parts in */
const getId = ({ feature, variable, variation }: ComposeReference) =>
  JSON.stringify({ feature, variable, variation });

function getLabel({ feature, variable, variation }: ComposeReference) {
  if (feature === undefined) return variable;
  return variation || variable !== undefined ? `${feature} / ${variable ?? "variation"}` : feature;
}

/** Everything that comes to a value: variables, and of a feature its flag, variation and variables */
export function getSources(index: CatalogIndex | null, own?: string): Option[] {
  const { variable = [], feature = [] } = index?.entities || {};
  const option = (source: ComposeReference, detail?: string): Option => ({
    value: getId(source),
    label: getLabel(source),
    detail,
    kind: source.feature === undefined ? "variable" : "feature",
  });
  return [
    ...variable
      .filter(({ key, archived }) => !archived && key !== own)
      .map(({ key, description }) => option({ variable: key }, description)),
    ...feature
      .filter(({ archived }) => !archived)
      .flatMap(({ key, hasVariations, variableKeys = [] }) => [
        option({ feature: key }, "whether it is on"),
        ...(hasVariations ? [option({ feature: key, variation: true }, "which one")] : []),
        ...variableKeys.map((name) => option({ feature: key, variable: name }, "its variable")),
      ]),
  ];
}

/** What a variable is made of. Pressed, each property has its source to choose. */
export function CompositionControl({ children }: React.PropsWithChildren) {
  const at = ["compose"];
  const { detail, setKey } = useShown();
  const field = useField<Composition>(at);
  const [open, setOpen] = React.useState(false);
  useOpened(at, () => setOpen(true));
  return (
    <EditArea
      label="Edit what it is made of"
      field={field}
      open={open}
      setOpen={setOpen}
      hasPencil
      editor={() => (
        <div className={typeof field.value === "string" ? "" : "card px-4 py-2.5"}>
          <CompositionInput
            value={field.value ?? {}}
            onChange={(value) => field.set(value)}
            own={detail.key}
            setKey={setKey}
          />
        </div>
      )}
    >
      {children}
    </EditArea>
  );
}

export function CompositionInput(props: {
  value: Composition;
  onChange: (value: Composition) => void;
  /** The variable's own key, which it cannot be made of */
  own?: string;
  setKey?: string;
}) {
  const { value, onChange } = props;
  const { index } = useCatalogIndex(props.setKey);
  const [naming, setNaming] = React.useState<string>();
  const sources = getSources(index, props.own);

  if (typeof value === "string") {
    return (
      <SourcePicker
        source={value ? { variable: value } : undefined}
        options={sources.filter(({ kind }) => kind === "variable")}
        onChoose={({ variable }) => onChange(String(variable))}
      />
    );
  }

  const names = Object.keys(value);
  return (
    <div className="min-w-0 space-y-1">
      {names.map((name) => (
        <div
          key={name}
          className="group/row grid min-h-6 min-w-0 grid-cols-[minmax(4rem,1fr)_minmax(0,2fr)_1.5rem] items-start gap-x-4 font-mono text-xs leading-6 text-text"
        >
          <span className="min-w-0">
            {naming === name ? (
              <NameInput
                label="Name of the property"
                value={name}
                taken={names}
                onDone={(next) => {
                  setNaming(undefined);
                  if (!next) return;
                  onChange(
                    Object.fromEntries(
                      names.map((each) => [each === name ? next : each, value[each]]),
                    ),
                  );
                }}
              />
            ) : (
              <button
                type="button"
                aria-label={`Rename ${name}`}
                onClick={() => setNaming(name)}
                className={INLINE_BUTTON_CLASS}
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
              </button>
            )}
          </span>
          <span className="min-w-0">
            <SourcePicker
              source={value[name]}
              options={sources}
              onChoose={(source) => onChange({ ...value, [name]: source })}
            />
          </span>
          <RemoveButton
            label={`Remove ${name}`}
            onClick={() => onChange(omit(value, name) as Composition)}
          />
        </div>
      ))}
      <Picker
        label="Where does it come from?"
        options={sources}
        onChoose={(id) => {
          const source = JSON.parse(id) as ComposeReference;
          // Called as what it comes from, until someone says otherwise
          const name = getFreeName(source.variable ?? source.feature ?? "", names);
          onChange({ ...value, [name]: source });
        }}
        className={`-ml-1.5 ${ADD_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a property
      </Picker>
    </div>
  );
}

function SourcePicker(props: {
  source: ComposeReference | undefined;
  options: Option[];
  onChoose: (source: ComposeReference) => void;
}) {
  const { source } = props;
  return (
    <Picker
      label="Where does it come from?"
      options={props.options}
      chosen={source ? [getId(source)] : []}
      onChoose={(id) => props.onChoose(JSON.parse(id) as ComposeReference)}
      className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`}
    >
      {source && (
        <KindIcon
          kind={source.feature === undefined ? "variable" : "feature"}
          className="h-3.5 w-3.5 shrink-0 text-faint"
        />
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {source ? getLabel(source) : "choose"}
      </span>
      <Icon name="chevronDown" className="h-3 w-3 shrink-0 text-faint" />
    </Picker>
  );
}
