import * as React from "react";

import { Icon } from "../components/icons";
import { OverviewSection } from "../components/ui";
import type { Places } from "../editable";
import { moveKey } from "./arrange";
import {
  ADD_CLASS,
  ActionMenu,
  AddButton,
  EditArea,
  INLINE_BUTTON_CLASS,
  type Action,
  Picker,
  TypedText,
  INLINE_FIELD_CLASS,
} from "./parts";
import { SortableRow } from "./sortable";
import { FORMATS, getRuleSchema, listRules, VOCABULARIES } from "./rules";
import { completeValue, getChoices, getValueKind, type Read, type Schema } from "./schemas";
import { openAt, useField, useOpened, useReader, useShown } from "./state";
import { NameInput } from "./texts";
import { TypePicker } from "./variables";
import { changeAt, isObject, omit } from "./values";
import { RemoveButton, useAdder, ValueInput } from "./valueInputs";

/** What a schema's page has other places for */
const SAID_ELSEWHERE = ["description", "tags", "metadata", "mutations", "issues"];

/** What values look like, beyond their type: their choices, their limits and their properties */
export function StructureControl({ at, children }: Places["structure"] & React.PropsWithChildren) {
  const { detail, setKey } = useShown();
  const field = useField<Schema>(at);
  const read = useReader(field.definition.set);
  const ofForms = detail.type === "schema";
  // With what is said first in it, where that is known as it opens
  const [opened, setOpened] = React.useState<string>();
  const open = opened !== undefined;
  const setOpen = (next: boolean) => setOpened(next ? "" : undefined);
  useOpened([...at, "structure"], (first = "") => setOpened(first));
  const schema = field.value;
  const isAtRoot = at.length === 0;

  // An attribute's page offers them among its details, as few attributes say more than their type
  const isOffered = isAtRoot && detail.type !== "attribute";
  if (!schema || (!children && !open && !isOffered)) return null;
  if (!children && !open) {
    // Only an object without properties and the like has nothing to show and all to say
    return getValueKind(schema) === "object" ? (
      <AddButton className="-ml-1.5" onClick={() => setOpened(PROPERTIES)}>
        Add properties
      </AddButton>
    ) : (
      <RuleMenu
        schema={schema}
        root={schema}
        ofForms={ofForms}
        onAdd={(key, initial) => {
          field.set({ ...schema, [key]: initial });
          setOpened(key);
        }}
      />
    );
  }
  const editor = (
    <div className="well space-y-1.5 px-4 py-3">
      {(ofForms || isAtRoot) && (
        <Line label="Type">
          <TypePicker
            schema={schema}
            onChange={field.set}
            read={read}
            setKey={setKey}
            withJson={detail.type === "variable"}
            withSchemas={detail.type !== "attribute"}
            className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`}
          >
            {describeType(schema)}
            <Icon name="chevronDown" className="h-3 w-3 text-faint" />
          </TypePicker>
        </Line>
      )}
      <SchemaEditor
        schema={schema}
        root={schema}
        ofForms={ofForms}
        startWith={opened}
        onChange={(next) => {
          // Its own values keep up with what they have to have
          const kept = { ...next };
          for (const key of ["defaultValue", "disabledValue"]) {
            if (key in next) kept[key] = completeValue(next[key], next, read);
          }
          field.set(kept, "structure");
        }}
        read={read}
        setKey={setKey}
      />
    </div>
  );
  // At the end of a line, where what is shown brings a line of its own
  const problems = ofForms
    ? field.problems.filter(({ path = "" }) => !SAID_ELSEWHERE.includes(path.split("/")[1]))
    : [];
  const shown = { changed: false, added: false, problems };
  return (
    <EditArea
      label="Edit its structure"
      field={shown}
      open={open}
      setOpen={setOpen}
      editor={() =>
        isAtRoot ? (
          <OverviewSection title="Structure">{editor}</OverviewSection>
        ) : (
          <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-baseline">
            <span className="caption w-20 shrink-0 leading-6">Structure</span>
            <div className="min-w-0 flex-1">{editor}</div>
          </div>
        )
      }
    >
      {children}
    </EditArea>
  );
}

/** Not a rule, but as much something to begin with */
const PROPERTIES = "properties";

interface EditorProps {
  schema: Schema;
  /** All of it, whose words for annotations go for every part */
  root: Schema;
  /** A schema of the project, which says more than a type does, as forms go by it */
  ofForms: boolean;
  onChange: (schema: Schema) => void;
  read: Read;
  setKey?: string;
}

/** Everything a schema asks for, a line each, with the properties of objects one inside another */
export function SchemaEditor({
  startWith,
  ...props
}: EditorProps & {
  /** The rule that was only just added, or `properties` for naming the first one */
  startWith?: string;
}) {
  const { schema, onChange, read, root, ofForms } = props;
  const [added, setAdded] = React.useState(startWith);
  const { has } = listRules(schema);
  const set = (key: string, value: unknown) =>
    onChange(value === undefined ? omit(schema, key) : { ...schema, [key]: value });
  const items = isObject(schema.items) ? (schema.items as Schema) : undefined;
  const others = schema.additionalProperties;
  const branches =
    Array.isArray(schema.oneOf) && !getChoices(schema) ? (schema.oneOf as Schema[]) : undefined;
  const vocabularies = getVocabularies(schema, root, ofForms);
  // These are schemas themselves, and are changed as one
  const isPart = (key: string) =>
    key === "additionalProperties" || (key === "oneOf" && branches !== undefined);

  return (
    <div className="min-w-0 space-y-1.5 text-ui">
      {items && (
        <Part {...props} label="Items" of={items} onChange={(next) => set("items", next)} />
      )}
      {schema.type === "object" && <Properties {...props} isStarting={startWith === PROPERTIES} />}
      {others !== undefined && (
        <Part
          {...props}
          label="Any other"
          of={others === true ? ANYTHING : (others as Schema)}
          withAnything
          onChange={(next) =>
            set("additionalProperties", next.type === ANYTHING.type ? true : next)
          }
          onRemove={() => set("additionalProperties", undefined)}
        />
      )}
      {branches?.map((branch, index) => (
        <Part
          key={index}
          {...props}
          label={index === 0 ? "One of" : "or"}
          of={branch}
          onChange={(next) =>
            set(
              "oneOf",
              changeAt(branches, [index], () => next),
            )
          }
          onRemove={
            branches.length > 1
              ? () => {
                  const left = branches.filter((_, position) => position !== index);
                  // One that is left is what it always is
                  onChange(
                    left.length > 1 || schema.type
                      ? { ...schema, oneOf: left }
                      : { ...omit(schema, "oneOf"), ...left[0] },
                  );
                }
              : undefined
          }
        />
      ))}
      {branches && (
        <div>
          <AddButton
            className="-ml-1.5"
            onClick={() => set("oneOf", [...branches, { type: getOtherType(schema, branches) }])}
          >
            Add another it can be
          </AddButton>
        </div>
      )}
      {vocabularies.map(
        ({ key, label }) =>
          isObject(schema[key]) && (
            <Part
              key={key}
              {...props}
              ofForms={false}
              label={label}
              of={schema[key]}
              onChange={(next) => set(key, next)}
              onRemove={() => set(key, undefined)}
            />
          ),
      )}
      {has
        .filter(({ key }) => !isPart(key))
        .map(({ key, label }) => (
          <RuleLine
            key={key}
            name={key}
            label={label}
            schema={schema}
            root={root}
            onChange={(value) => set(key, value)}
            read={read}
            autoFocus={added === key}
          />
        ))}
      <RuleMenu
        schema={schema}
        root={root}
        ofForms={ofForms}
        onAdd={(key, initial) => {
          setAdded(key);
          set(key, initial);
        }}
      />
    </div>
  );
}

const getVocabularies = (schema: Schema, root: Schema, ofForms: boolean) =>
  ofForms && schema === root ? VOCABULARIES : [];

type OnAdd = (key: string, initial: unknown) => void;

/** What a schema does not say of its values yet */
function getRuleActions(schema: Schema, root: Schema, ofForms: boolean, onAdd: OnAdd): Action[] {
  return [
    ...listRules(schema).could.filter((rule) => ofForms || !rule.ofForms),
    ...getVocabularies(schema, root, ofForms).filter(({ key }) => schema[key] === undefined),
  ].map(({ key, label, initial }) => ({ label, run: () => onAdd(key, initial) }));
}

const describeAdding = (schema: Schema, ofForms: boolean) =>
  ofForms
    ? "Add a rule or a text"
    : schema.type === "array"
      ? "Limit how many"
      : "Limit its values";

/** The same for an attribute, among the details its page offers */
export function getLimitActions(schema: Schema, onAdd: OnAdd): Action | false {
  if (getValueKind(schema) === "object") {
    return { label: "Properties", run: () => openAt(["structure"], PROPERTIES) };
  }
  const actions = getRuleActions(schema, schema, false, onAdd);
  return actions.length > 0 && { label: describeAdding(schema, false), actions };
}

/** For saying what a schema does not say of its values yet */
function RuleMenu(
  props: Pick<EditorProps, "schema" | "root" | "ofForms"> & {
    onAdd: OnAdd;
  },
) {
  const { schema, root, ofForms, onAdd } = props;
  const actions = getRuleActions(schema, root, ofForms, onAdd);
  if (actions.length === 0) return null;
  return (
    <ActionMenu label="Say more of its values" className={`-ml-1.5 ${ADD_CLASS}`} actions={actions}>
      <Icon name="plus" className="h-3.5 w-3.5" />
      {describeAdding(schema, ofForms)}
    </ActionMenu>
  );
}

function Line(props: {
  label: string;
  /** Beside its label, for what adds to a value with parts */
  adder?: React.ReactNode;
  onRemove?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      data-deep={props.adder ? true : undefined}
      className="group/row flex min-h-6 min-w-0 items-center gap-4"
    >
      <span className="caption flex w-20 shrink-0 self-start leading-6 sm:w-28">
        {props.label}
        {props.adder}
      </span>
      <span className="flex min-w-0 flex-1 items-center">{props.children}</span>
      {props.onRemove && (
        <RemoveButton
          className="self-start"
          label={`Remove “${props.label.toLowerCase()}”`}
          onClick={props.onRemove}
        />
      )}
    </div>
  );
}

function RuleLine(props: Omit<React.ComponentProps<typeof RuleInput>, "adder">) {
  const { name, label, schema, onChange } = props;
  const [adder, adderPlace] = useAdder();
  return (
    <Line
      label={label}
      adder={isObject(schema[name]) && adderPlace}
      onRemove={() => onChange(undefined)}
    >
      <RuleInput {...props} adder={adder} />
    </Line>
  );
}

const ANYTHING: Schema = { type: "any" };

/** What none of the branches takes yet, as two that take the same value rule each other out */
function getOtherType(schema: Schema, branches: Schema[]) {
  const taken = branches.map(({ type }) => type);
  const types = ["string", "integer", "boolean", "object"];
  return schema.type ?? types.find((type) => !taken.includes(type)) ?? "object";
}

/** A schema within another, such as that of a list's items: its type, and below it all else */
function Part(
  props: EditorProps & {
    label: string;
    of: Schema;
    withAnything?: boolean;
    onRemove?: () => void;
  },
) {
  const { of, onChange } = props;
  return (
    <div>
      <Line label={props.label} onRemove={props.onRemove}>
        <TypePicker
          schema={of}
          onChange={onChange}
          read={props.read}
          setKey={props.setKey}
          withAnything={props.withAnything}
          className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`}
        >
          {of.type === ANYTHING.type ? "anything" : describeType(of)}
          <Icon name="chevronDown" className="h-3 w-3 text-faint" />
        </TypePicker>
      </Line>
      <Nested {...props} of={of} onChange={onChange} />
    </div>
  );
}

function RuleInput(props: {
  name: string;
  label: string;
  schema: Schema;
  root: Schema;
  onChange: (value: unknown) => void;
  read: Read;
  autoFocus: boolean;
  adder: HTMLElement | null;
}) {
  const { name, label, schema, onChange, autoFocus } = props;
  const value = schema[name];
  if (name === "format") {
    return (
      <Picker
        label="Which format?"
        options={FORMATS}
        chosen={[String(value)]}
        onChoose={onChange}
        initiallyOpen={autoFocus}
        className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`}
      >
        {String(value)}
        <Icon name="chevronDown" className="h-3 w-3 text-faint" />
      </Picker>
    );
  }
  if (name === "pattern" && typeof value === "string") {
    return (
      <span className={INLINE_FIELD_CLASS}>
        <TypedText
          label={label}
          value={value}
          placeholder="^[a-z]+$"
          onChange={onChange}
          autoFocus={autoFocus}
          className="font-mono text-xs leading-6 text-text"
        />
      </span>
    );
  }
  return (
    <ValueInput
      isPart
      adder={props.adder}
      label={label}
      schema={getRuleSchema(name, schema, props.root, props.read)}
      value={value}
      onChange={onChange}
      read={props.read}
      autoFocus={autoFocus ? "all" : undefined}
    />
  );
}

const describeType = (schema: Schema) =>
  typeof schema.schema === "string" ? schema.schema : String(schema.type ?? "one of several");

/** What a property or an item has to say beyond its type, once there is any of it */
function Nested(props: EditorProps & { of: Schema }) {
  const { of, ofForms } = props;
  if (!canSayMore(of, ofForms)) return null;
  return (
    <div className="ml-1 mt-1 border-l border-edge pl-4">
      <SchemaEditor {...props} schema={of} />
    </div>
  );
}

/** Whether there is more to say of something than its type */
const canSayMore = (schema: Schema, ofForms: boolean) =>
  schema.type !== ANYTHING.type && (ofForms || Array.isArray(schema.oneOf) || hasRules(schema));

const hasRules = (schema: Schema) =>
  typeof schema.schema !== "string" && Boolean(schema.type) && schema.type !== "boolean";

function Properties(props: EditorProps & { isStarting: boolean }) {
  const { schema, onChange, read, ofForms } = props;
  const properties = (isObject(schema.properties) ? schema.properties : {}) as Record<
    string,
    Schema
  >;
  const names = Object.keys(properties);
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const [opened, setOpened] = React.useState<string>();
  const [naming, setNaming] = React.useState<string>();
  const [isAdding, setAdding] = React.useState(props.isStarting);
  const [added, setAdded] = React.useState<string>();

  const setRequired = (next: string[]) =>
    next.length > 0 ? { required: next } : { required: undefined };
  const put = (change: Partial<Schema>) =>
    onChange(
      Object.fromEntries(
        Object.entries({ ...schema, ...change }).filter(([, value]) => value !== undefined),
      ),
    );
  const setProperty = (name: string, next: Schema) =>
    put({ properties: { ...properties, [name]: next } });

  return (
    <div className="min-w-0 space-y-1">
      {names.map((name) => {
        const property = properties[name];
        const isRequired = required.includes(name);
        const isOpen = opened === name;
        return (
          <SortableRow
            key={name}
            label={name}
            canMove={names.length > 1}
            onMove={(from, to) => put({ properties: moveKey(properties, from, to) })}
            className="min-w-0"
          >
            <div className="group/row flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="min-w-0 font-mono text-xs leading-6 text-text">
                {naming === name ? (
                  <NameInput
                    label="Name of the property"
                    value={name}
                    taken={names}
                    onDone={(next) => {
                      setNaming(undefined);
                      if (!next) return;
                      put({
                        properties: Object.fromEntries(
                          names.map((each) => [each === name ? next : each, properties[each]]),
                        ),
                        ...setRequired(required.map((each) => (each === name ? next : each))),
                      });
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={`Rename ${name}`}
                    onClick={() => setNaming(name)}
                    className={INLINE_BUTTON_CLASS}
                  >
                    {name}
                  </button>
                )}
              </span>
              <TypePicker
                initiallyOpen={added === name}
                schema={property}
                onChange={(next) => setProperty(name, next)}
                read={read}
                setKey={props.setKey}
                className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-muted`}
              >
                {describeType(property)}
              </TypePicker>
              <button
                type="button"
                role="switch"
                aria-checked={isRequired}
                aria-label={`${name} is required`}
                onClick={() =>
                  put(
                    setRequired(
                      isRequired ? required.filter((each) => each !== name) : [...required, name],
                    ),
                  )
                }
                className={`${INLINE_BUTTON_CLASS} text-xs leading-6 text-faint`}
              >
                {isRequired ? "required" : "optional"}
              </button>
              {property.description !== undefined && (
                <span className={`${INLINE_FIELD_CLASS} text-xs leading-6 text-muted`}>
                  <TypedText
                    label={`Description of ${name}`}
                    value={String(property.description)}
                    placeholder="description"
                    autoFocus={property.description === ""}
                    onChange={(text) => setProperty(name, { ...property, description: text })}
                    onBlur={() => {
                      if (!property.description) setProperty(name, omit(property, "description"));
                    }}
                  />
                </span>
              )}
              {ofForms && listRules(property).has.length > 0 && (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={`What ${name} can be`}
                  onClick={() => setOpened(isOpen ? undefined : name)}
                  className={`${INLINE_BUTTON_CLASS} text-xs leading-6 text-faint`}
                >
                  <span className="min-w-0 truncate">{summarize(property)}</span>
                  <Icon
                    name="chevronDown"
                    className={`h-3 w-3 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
                  />
                </button>
              )}
              <span className="ml-auto flex">
                <ActionMenu
                  label={`More for ${name}`}
                  align="right"
                  actions={[
                    canSayMore(property, ofForms) && {
                      label: isOpen ? "Done with its values" : "Say what it can be",
                      run: () => setOpened(isOpen ? undefined : name),
                    },
                    property.description === undefined && {
                      label: "Add a description",
                      run: () => setProperty(name, { ...property, description: "" }),
                    },
                    {
                      label: "Delete",
                      tone: "danger",
                      run: () =>
                        put({
                          properties: omit(properties, name),
                          ...setRequired(required.filter((each) => each !== name)),
                        }),
                    },
                  ]}
                />
              </span>
            </div>
            {(isOpen || (!ofForms && saysMore(property))) && (
              <Nested {...props} of={property} onChange={(next) => setProperty(name, next)} />
            )}
          </SortableRow>
        );
      })}
      {isAdding ? (
        <span className="ml-1 font-mono text-xs leading-7 text-text">
          <NameInput
            label="Name of the property"
            value=""
            taken={names}
            onDone={(name) => {
              setAdding(false);
              if (!name) return;
              setAdded(name);
              setProperty(name, { type: "string" });
            }}
          />
        </span>
      ) : (
        <AddButton className="-ml-1.5" onClick={() => setAdding(true)}>
          Add a property
        </AddButton>
      )}
    </div>
  );
}

/** What there is to a property, by its title, or else by the names of its rules */
function summarize(schema: Schema) {
  const annotations = isObject(schema.annotations) ? schema.annotations : {};
  if (typeof annotations.title === "string" && annotations.title) return annotations.title;
  return listRules(schema)
    .has.map(({ label }) => label.toLowerCase())
    .join(", ");
}

/** Whether a property has more to it than a name and a type */
function saysMore(schema: Schema) {
  return ["object", "array"].includes(String(schema.type)) || listRules(schema).has.length > 0;
}
