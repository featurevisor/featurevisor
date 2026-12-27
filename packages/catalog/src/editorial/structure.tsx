import * as React from "react";

import { Icon } from "../components/icons";
import { getTypeName } from "../components/schemaRules";
import { OverviewSection } from "../components/ui";
import { getCellClass, getStep } from "../components/value";
import {
  getStructureColumns,
  PartLabel,
  STRUCTURE_CLASS,
  STRUCTURE_ROW_CLASS,
  StructureFrame,
} from "../components/variables";
import type { Places } from "../editable";
import { moveKey } from "./arrange";
import {
  ADD_CLASS,
  ActionMenu,
  AddButton,
  EditArea,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  openInPlace,
  Picker,
  TypedText,
  type Action,
} from "./parts";
import {
  inItems,
  inOthers,
  inProperty,
  renameProperty,
  toItem,
  toItemOf,
  type Reshape,
} from "./reshape";
import { getRuleSchema, getWords, listRules, VOCABULARIES, type Rule } from "./rules";
import { getChoices, getValueKind, type Read, type Schema } from "./schemas";
import { Grip, useSortable } from "./sortable";
import { openAt, useField, useOpened, useReader, useShown } from "./state";
import { NameInput } from "./texts";
import { useAdder, ValueInput } from "./valueEditor";
import { ASIDE, RemoveButton } from "./valueInputs";
import { changeAt, isObject, omit, stepOf } from "./values";
import { getItems, KEEP, TypePicker, useSchemaChange } from "./variables";

/** What a schema's page has other places for */
const SAID_ELSEWHERE = ["description", "tags", "metadata", "mutations", "issues"];

/** Not a rule, but as much something to begin with */
const PROPERTIES = "properties";

/** What values look like, beyond their type: their choices, their limits and their properties */
export function StructureControl({ at, children }: Places["structure"] & React.PropsWithChildren) {
  const { detail, setKey } = useShown();
  const field = useField<Schema>(at);
  const read = useReader(field.definition.set);
  const change = useSchemaChange(at, read);
  const ofForms = detail.type === "schema";
  // With what is said first in it, where that is known as it opens
  const [opened, setOpened] = React.useState<string>();
  const open = opened !== undefined;
  useOpened([...at, "structure"], (first = "") => setOpened(first));
  const schema = field.value;
  const isAtRoot = at.length === 0;

  // An attribute's page offers them among its details, as few attributes say more than their type
  const isOffered = isAtRoot && detail.type !== "attribute";
  if (!schema || (!children && !open && !isOffered)) return null;
  if (!children && !open) {
    // Only an object without properties and the like has nothing to show and all to say
    return getValueKind(getItems(schema) ?? schema) === "object" ? (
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
    <StructureEditor
      schema={schema}
      was={field.original}
      ofForms={ofForms}
      startWith={opened}
      onChange={(next, reshape) => change(next, reshape, stepOf(schema, next))}
      read={read}
      setKey={setKey}
      // Elsewhere its name has its type beside it
      type={
        (ofForms || isAtRoot) && (
          <span className="flex items-baseline gap-2">
            <span className="caption">Type</span>
            <TypePicker
              schema={schema}
              was={field.original}
              onChange={(next, reshape) => change(next, reshape)}
              read={read}
              setKey={setKey}
              withJson={detail.type === "variable"}
              withSchemas={detail.type !== "attribute"}
              className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 text-text`}
            >
              {describeType(schema)}
              <Icon name="chevronDown" className="h-3 w-3 text-faint" />
            </TypePicker>
          </span>
        )
      }
    />
  );
  const problems = ofForms
    ? field.problems.filter(({ path = "" }) => !SAID_ELSEWHERE.includes(path.split("/")[1]))
    : [];
  const shown = { changed: false, added: false, problems };
  return (
    <EditArea
      label="Edit its structure"
      field={shown}
      open={open}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpened(""));
        else setOpened(next ? "" : undefined);
      }}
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

interface Shared {
  /** The whole schema, whose words for annotations go for every part */
  root: Schema;
  /** The same as its file has it */
  was: Schema | undefined;
  /** A schema of the project, which says more than a type does, as forms go by it */
  ofForms: boolean;
  read: Read;
  setKey?: string;
  /** Which columns there are: see `StructureEditor` */
  hasRequired: boolean;
  hasRules: boolean;
  hasDescriptions: boolean;
  /** What was only just added, by where it is, which has the keyboard next */
  next?: string;
  setNext: (next: string | undefined) => void;
}

const SharedContext = React.createContext<Shared>(undefined!);

/** A place in the structure, and what may be done with what is there */
interface PartProps {
  path: string;
  schema: Schema;
  /** With what becomes of the values there, where they do not stay as they are */
  onChange: OnChange;
}

type OnChange = (schema: Schema, reshape?: Reshape) => void;

/** Each part of a value on a line of its own, as it is read, and all that is said of it there */
function StructureEditor(props: {
  schema: Schema;
  was: Schema | undefined;
  onChange: OnChange;
  ofForms: boolean;
  read: Read;
  setKey?: string;
  /** The rule that was only just added, or `properties` for naming the first one */
  startWith?: string;
  /** Picks the type of all of it */
  type: React.ReactNode;
}) {
  const { schema, was, onChange, ofForms, read, setKey, startWith } = props;
  const items = getItems(schema);
  const addProperty = adding(items ? "/items" : "");
  const [next, setNext] = React.useState(
    startWith === PROPERTIES ? addProperty : startWith || undefined,
  );
  const parts = listParts(schema);
  // Those that it is read with, and any that something is said for, for as long as it is open
  const columns = React.useRef({ hasRequired: false, hasRules: false, hasDescriptions: false });
  const now = getStructureColumns(schema);
  columns.current = {
    hasRequired: columns.current.hasRequired || now.hasRequired,
    hasRules: columns.current.hasRules || now.hasRules,
    hasDescriptions:
      columns.current.hasDescriptions || parts.some(({ description }) => description !== undefined),
  };
  const { hasRequired, hasDescriptions } = columns.current;
  // The last one there is takes nothing from the others
  const hasRules = columns.current.hasRules || !hasDescriptions;
  const isObjects = (items ?? schema).type === "object";
  const shared = {
    root: schema,
    was,
    ofForms,
    read,
    setKey,
    hasRequired,
    hasRules,
    hasDescriptions,
    next,
    setNext,
  };
  const vocabularies = ofForms ? VOCABULARIES.filter(({ key }) => isObject(schema[key])) : [];
  const own = { path: "", schema, onChange };
  const isTable = parts.length > 0 || vocabularies.length > 0 || schema.type === "object";

  return (
    <SharedContext.Provider value={shared}>
      {/* By touch every word has its sign for taking it out, and is in no need of a second line */}
      <div className={`${STRUCTURE_CLASS} pointer-coarse:[--structure:38rem]`}>
        <div className={`space-y-1.5 empty:hidden ${isTable ? "pb-4" : ""}`}>
          <Rules {...own} isAlone />
          <LongRules {...own} />
        </div>
        {isTable && (
          <StructureFrame
            hasRequired={hasRequired}
            hasRules={hasRules}
            hasDescriptions={hasDescriptions}
          >
            <Parts {...own} depth={0} />
            {vocabularies.map(({ key, label }) => (
              <Part
                key={key}
                path={`/${key}`}
                name={label.toLowerCase()}
                schema={schema[key] as Schema}
                onChange={(changed) => onChange({ ...schema, [key]: changed })}
                onRemove={() => onChange(omit(schema, key))}
                depth={0}
              />
            ))}
          </StructureFrame>
        )}
        <div
          className={`-ml-1.5 flex flex-wrap items-center gap-x-1 ${isTable ? "-mb-1 mt-4 [.card_&]:mt-1" : ""}`}
        >
          {isObjects && (
            <AddButton onMouseDown={stayNaming} onClick={() => setNext(addProperty)}>
              Add a property
            </AddButton>
          )}
          <RuleMenu
            schema={schema}
            root={schema}
            ofForms={ofForms}
            onAdd={(key, initial) => {
              setNext(key);
              onChange({ ...schema, [key]: initial });
            }}
          />
          <span className="ml-auto pl-2">{props.type}</span>
        </div>
      </div>
    </SharedContext.Provider>
  );
}

/** A name that is waited for is what a press on its button asks for, rather than the end of it */
function stayNaming(event: React.MouseEvent) {
  const active = document.activeElement;
  if (active?.getAttribute("aria-label") === NAMING && !(active as HTMLTextAreaElement).value) {
    event.preventDefault();
  }
}

const NAMING = "Name of the property";

/** Where the name of another property is typed */
const adding = (path: string) => `${path}/+`;

/** What a schema says of a part of it, by its path here */
function getPart(schema: Schema | undefined, path: string): Schema | undefined {
  const [, ...names] = path.split("/");
  return names.reduce<unknown>((current, name) => {
    if (Array.isArray(current)) return current[Number(name)];
    if (!isObject(current)) return undefined;
    if (name === "*") return current.additionalProperties;
    if (current.type === "array" && name === "items") return current.items;
    return isObject(current.properties) && name in current.properties
      ? current.properties[name]
      : current[name];
  }, schema) as Schema | undefined;
}

/** What a list is told as one with, such as `object[]`, unless it is a list of lists */
function getFolded(schema: Schema) {
  const items = getItems(schema);
  return items && !getItems(items) ? items : undefined;
}

/** Which properties ask for which others, by the names they go by now */
const renameDependent = (dependent: unknown, rename: (name: string) => string) =>
  isObject(dependent)
    ? Object.fromEntries(
        Object.entries(dependent).map(([name, others]) => [
          rename(name),
          Array.isArray(others) ? others.map((each) => rename(String(each))) : others,
        ]),
      )
    : dependent;

const getForms = (schema: Schema) =>
  Array.isArray(schema.oneOf) && !getChoices(schema) ? (schema.oneOf as Schema[]) : undefined;

/** Every schema there is within one */
function listParts(schema: Schema): Schema[] {
  const properties = isObject(schema.properties) ? Object.values(schema.properties) : [];
  return [schema.items, schema.additionalProperties, ...properties, ...(getForms(schema) || [])]
    .filter((part) => isObject(part) || part === true)
    .flatMap((part) =>
      part === true ? [ANYTHING] : [part as Schema, ...listParts(part as Schema)],
    );
}

const ANYTHING: Schema = { type: "any" };

const describeType = (schema: Schema) =>
  schema.type === ANYTHING.type
    ? "anything"
    : String(schema.schema ?? getTypeName(schema) ?? "any");

/** What is inside a value: its properties, any others it takes, its forms, or what a list has */
function Parts(props: PartProps & { depth: number }) {
  const { path, schema, onChange, depth } = props;
  const { next, setNext } = React.useContext(SharedContext);
  const items = getItems(schema);
  if (items) {
    const own = {
      path: `${path}/items`,
      schema: items,
      onChange: ((changed, reshape) =>
        onChange({ ...schema, items: changed }, reshape && inItems(reshape))) as OnChange,
    };
    return path !== "" && getFolded(schema) ? (
      <Parts {...own} depth={depth} />
    ) : (
      <Part {...own} name="each item" depth={depth} />
    );
  }

  const properties = (isObject(schema.properties) ? schema.properties : {}) as Record<
    string,
    Schema
  >;
  const names = Object.keys(properties);
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const forms = getForms(schema);
  const others = schema.additionalProperties;
  const put = (change: Schema, reshape?: Reshape) =>
    onChange(
      Object.fromEntries(
        Object.entries({ ...schema, ...change }).filter(([, value]) => value !== undefined),
      ),
      reshape,
    );
  const withRequired = (list: string[]) => ({ required: list.length > 0 ? list : undefined });
  const isAdding = next === adding(path);

  return (
    <>
      {names.length > 0 && (
        <div role="rowgroup" className={GROUP_CLASS}>
          {names.map((name) => (
            <Part
              key={name}
              path={`${path}/${name}`}
              name={name}
              isNamed
              depth={depth}
              schema={properties[name]}
              onChange={(changed, reshape) =>
                put(
                  { properties: { ...properties, [name]: changed } },
                  reshape && inProperty(name, reshape),
                )
              }
              taken={names}
              onRename={(to) => {
                const rename = (each: string) => (each === name ? to : each);
                put(
                  {
                    properties: Object.fromEntries(
                      names.map((each) => [rename(each), properties[each]]),
                    ),
                    ...withRequired(required.map(rename)),
                    dependentRequired: renameDependent(schema.dependentRequired, rename),
                  },
                  renameProperty(name, to),
                );
              }}
              isRequired={required.includes(name)}
              onRequire={(isRequired) =>
                put(
                  withRequired(
                    isRequired ? [...required, name] : required.filter((each) => each !== name),
                  ),
                  KEEP,
                )
              }
              onMove={
                names.length > 1
                  ? (from, to) => put({ properties: moveKey(properties, from, to) })
                  : undefined
              }
              onRemove={() =>
                put(
                  {
                    properties: omit(properties, name),
                    ...withRequired(required.filter((each) => each !== name)),
                  },
                  renameProperty(name, undefined),
                )
              }
            />
          ))}
        </div>
      )}
      {isAdding && (
        <div role="row" className={STRUCTURE_ROW_CLASS}>
          <span role="cell" className={`${getCellClass(false)} font-mono`} style={getStep(depth)}>
            <NameInput
              label={NAMING}
              value=""
              taken={names}
              onDone={(name) => {
                setNext(name ? `${path}/${name}:type` : undefined);
                if (name) put({ properties: { ...properties, [name]: { type: "string" } } });
              }}
            />
          </span>
        </div>
      )}
      {others !== undefined && others !== false && (
        <Part
          path={`${path}/*`}
          name={names.length > 0 ? "any other name" : "any name"}
          depth={depth}
          schema={others === true ? ANYTHING : (others as Schema)}
          withAnything
          onChange={(changed, reshape) =>
            put(
              { additionalProperties: changed.type === ANYTHING.type ? true : changed },
              reshape && inOthers(names, reshape),
            )
          }
          onRemove={() => put({ additionalProperties: undefined })}
        />
      )}
      {forms?.map((form, index) => (
        <Part
          key={index}
          path={`${path}/oneOf/${index}`}
          name={`form ${index + 1}`}
          depth={depth}
          schema={form}
          // Which values are of this form is not known, so they are left as they are
          onChange={(changed) => put({ oneOf: changeAt(forms, [index], () => changed) })}
          onRemove={() => {
            const left = forms.filter((_, position) => position !== index);
            // One that is left is what it always is
            if (left.length > 1 || schema.type) put({ oneOf: left });
            else onChange({ ...omit(schema, "oneOf"), ...left[0] });
          }}
        />
      ))}
    </>
  );
}

const GROUP_CLASS = "col-span-full grid grid-cols-subgrid";

/** One part on its line, with what is inside it below */
function Part(
  props: PartProps & {
    name: string;
    /** By a name that can be another, rather than by what it is */
    isNamed?: boolean;
    depth: number;
    taken?: string[];
    onRename?: (name: string) => void;
    isRequired?: boolean;
    onRequire?: (isRequired: boolean) => void;
    onMove?: (from: number, to: number) => void;
    onRemove?: () => void;
    withAnything?: boolean;
  },
) {
  const { path, schema, onChange, name, depth, onMove, onRename, onRequire, onRemove } = props;
  const shared = React.useContext(SharedContext);
  const { root, ofForms, hasRequired, hasRules, hasDescriptions, next, setNext } = shared;
  const [isNaming, setNaming] = React.useState(false);
  const { item, grip } = useSortable({ label: name, onMove: onMove ?? (() => undefined) });
  const own = { path, schema, onChange };
  const { type } = getFolded(schema) ?? schema;
  const isAnything = schema.type === ANYTHING.type;
  const forms = getForms(schema);
  const cell = getCellClass(false);
  // The type of one that was only just named, after which the next is named, as in a file
  const isChoosing = next === `${path}:type`;
  const add = (key: string, initial: unknown, inItems?: boolean) => {
    setNext(`${inItems ? `${path}/items` : path}:${key}`);
    onChange(
      inItems
        ? { ...schema, items: { ...(schema.items as Schema), [key]: initial } }
        : { ...schema, [key]: initial },
    );
  };
  const rules = isAnything ? [] : getPartActions(schema, root, ofForms, add);
  // What is most likely to come next is one press away, and anything else is in the menu
  const [hint, plus] =
    type === "object"
      ? ["Add a property", () => setNext(adding(getFolded(schema) ? `${path}/items` : path))]
      : forms
        ? [
            "Add another form",
            () => onChange({ ...schema, oneOf: [...forms, { type: getOtherType(schema, forms) }] }),
          ]
        : [];

  return (
    <div {...(onMove ? item : {})} className={`relative ${GROUP_CLASS}`}>
      {onMove && <Grip {...grip} className="in-table" dotsClassName="mt-1.5 [.card_&]:mt-0" />}
      <div role="row" data-part="row" className={STRUCTURE_ROW_CLASS}>
        <span role="cell" className={`${cell} flex items-start`} style={getStep(depth)}>
          {isNaming ? (
            <span className="font-mono text-text">
              <NameInput
                label="Name of the property"
                value={name}
                taken={props.taken}
                onDone={(to) => {
                  setNaming(false);
                  if (to) onRename!(to);
                }}
              />
            </span>
          ) : onRename ? (
            <button
              type="button"
              data-set=""
              data-renames=""
              aria-label={`Rename ${name}`}
              onClick={() => setNaming(true)}
              className={INLINE_BUTTON_CLASS}
            >
              <PartLabel name={name} isNamed />
            </button>
          ) : (
            <PartLabel name={name} isNamed={false} />
          )}
        </span>
        <span role="cell" data-own="" className={`${cell} flex items-start`}>
          <TypeCell
            {...own}
            label={name}
            withAnything={props.withAnything}
            initiallyOpen={isChoosing}
            onChosen={(chosen) => {
              // Of a list there is still to say what is in it
              if (!isChoosing || chosen === "array") return;
              if (chosen === "object") setNext(adding(getItems(schema) ? `${path}/items` : path));
              else setNext(props.isNamed ? adding(path.slice(0, -name.length - 1)) : undefined);
            }}
          />
        </span>
        {hasRequired && (
          <span role="cell" data-own="" className={`${cell} flex items-start`}>
            {onRequire && (
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(props.isRequired)}
                aria-label={`${name} is required`}
                onClick={() => onRequire(!props.isRequired)}
                className={`${INLINE_BUTTON_CLASS} text-faint ${props.isRequired ? "" : "with-part"}`}
              >
                {props.isRequired ? "required" : "optional"}
              </button>
            )}
          </span>
        )}
        <span
          role="cell"
          data-own=""
          // Only words have a line that they stand on with the others
          className={`${cell} flex flex-wrap items-center pointer-coarse:pr-20 ${listOwnRules(own, false).length > 0 ? "" : "self-start"}`}
        >
          <Rules {...own} />
          {/* As wide as nothing, so that it never takes a line of its own */}
          <span className="-ml-1.5 -mr-10 flex">
            {hasRules && plus ? (
              <button
                type="button"
                aria-label={`${hint} to ${name}`}
                {...ASIDE}
                data-tip={hint}
                onMouseDown={stayNaming}
                onClick={plus}
                className={`with-part -my-0.5 ${ICON_BUTTON_CLASS}`}
              >
                <Icon name="plus" className="h-3.5 w-3.5" />
              </button>
            ) : (
              hasRules &&
              rules.length > 0 && (
                <ActionMenu
                  isIcon
                  label={`Limit ${name}`}
                  className={`with-part -my-0.5 ${ICON_BUTTON_CLASS}`}
                  actions={rules}
                >
                  <Icon name="plus" className="h-3.5 w-3.5" />
                </ActionMenu>
              )
            )}
          </span>
        </span>
        {hasDescriptions && (
          <span role="cell" className="min-w-0 pr-7 text-ui text-muted">
            {schema.description !== undefined && (
              <span className={INLINE_FIELD_CLASS}>
                <TypedText
                  multiline
                  label={`Description of ${name}`}
                  value={String(schema.description)}
                  placeholder="description"
                  autoFocus={schema.description === ""}
                  onChange={(text) => onChange({ ...schema, description: text })}
                  onBlur={() => {
                    if (!schema.description) onChange(omit(schema, "description"));
                  }}
                  className="leading-6"
                />
              </span>
            )}
          </span>
        )}
        <span
          data-own=""
          className="absolute right-0 top-1.5 flex rounded-md bg-elevated [[data-outer]_&]:right-2 [.card_&]:!right-0 [.card_&]:top-0"
        >
          <ActionMenu
            label={`More for ${name}`}
            align="right"
            className={`with-part ${ICON_BUTTON_CLASS}`}
            actions={[
              onRename && { label: "Rename", run: () => setNaming(true) },
              schema.description === undefined &&
                !isAnything && {
                  label: "Add a description",
                  run: () => onChange({ ...schema, description: "" }),
                },
              !hasRules && plus && { label: hint!, run: plus },
              onRequire && {
                label: props.isRequired ? "Make it optional" : "Make it required",
                run: () => onRequire(!props.isRequired),
              },
              rules.length > 0 && {
                label: describeAdding(schema, ofForms),
                actions: rules,
              },
              onRemove && { label: "Delete", tone: "danger", run: onRemove },
            ]}
          />
        </span>
      </div>
      <LongRules {...own} depth={depth + 1} />
      {!isAnything && <Parts {...own} depth={depth + 1} />}
    </div>
  );
}

/** A list says what it is a list of, and is one for as long as it has its brackets */
function TypeCell(
  props: PartProps & {
    label: string;
    was?: Schema;
    withAnything?: boolean;
    initiallyOpen?: boolean;
    onChosen?: (type: string) => void;
  },
) {
  const { schema, onChange } = props;
  const { read, setKey, was: root } = React.useContext(SharedContext);
  const was = props.was ?? getPart(root, props.path);
  const items = getItems(schema);
  if (items) {
    return (
      <>
        <TypeCell
          {...props}
          schema={items}
          was={was && (getItems(was) ?? was)}
          onChange={(changed, reshape) =>
            onChange({ ...schema, items: changed }, reshape && inItems(reshape))
          }
          withAnything={false}
        />
        <button
          type="button"
          aria-label={`${props.label} is no list`}
          data-tip="No list, but one of them"
          onClick={() => onChange(toItem(schema), toItemOf(items, read))}
          className={`${INLINE_BUTTON_CLASS} !mx-0 !px-0 font-mono text-muted`}
        >
          []
        </button>
      </>
    );
  }
  return (
    <TypePicker
      schema={schema}
      was={was}
      onChange={onChange}
      read={read}
      setKey={setKey}
      withAnything={props.withAnything}
      initiallyOpen={props.initiallyOpen}
      onChosen={props.onChosen}
      className={`${INLINE_BUTTON_CLASS} font-mono ${typeof schema.schema === "string" ? "text-primary" : "text-muted"}`}
    >
      {describeType(schema)}
    </TypePicker>
  );
}

type OnAdd = (key: string, initial: unknown) => void;

/** What a schema does not say of its values yet */
function getRuleActions(schema: Schema, root: Schema, ofForms: boolean, onAdd: OnAdd): Action[] {
  return [
    ...listRules(schema).could.filter((rule) => ofForms || !rule.ofForms),
    ...(ofForms && schema === root
      ? VOCABULARIES.filter(({ key }) => schema[key] === undefined)
      : []),
  ].map(({ key, label, initial }) => ({ label, run: () => onAdd(key, initial) }));
}

/** The same for a part, where a list and what is in it are on one line */
function getPartActions(
  schema: Schema,
  root: Schema,
  ofForms: boolean,
  onAdd: (key: string, initial: unknown, inItems?: boolean) => void,
): Action[] {
  const items = getFolded(schema);
  return [
    ...(items
      ? getRuleActions(items, root, ofForms, (key, initial) => onAdd(key, initial, true)).map(
          (action) => ({ ...action, label: `Each item: ${lower(action.label)}` }),
        )
      : []),
    ...getRuleActions(schema, root, ofForms, onAdd),
  ];
}

const lower = (text: string) => text[0].toLowerCase() + text.slice(1);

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
function RuleMenu(props: { schema: Schema; root: Schema; ofForms: boolean; onAdd: OnAdd }) {
  const { schema, root, ofForms, onAdd } = props;
  const actions = getRuleActions(schema, root, ofForms, onAdd);
  if (actions.length === 0) return null;
  return (
    <ActionMenu label="Say more of its values" className={ADD_CLASS} actions={actions}>
      <Icon name="plus" className="h-3.5 w-3.5" />
      {describeAdding(schema, ofForms)}
    </ActionMenu>
  );
}

/** What none of the forms takes yet, as two that take the same value rule each other out */
function getOtherType(schema: Schema, forms: Schema[]) {
  const taken = forms.map(({ type }) => type);
  const types = ["string", "integer", "boolean", "object"];
  return schema.type ?? types.find((type) => !taken.includes(type)) ?? "object";
}

/** These are schemas themselves, and have lines of their own */
const isPart = (key: string, schema: Schema) =>
  key === "additionalProperties" || (key === "oneOf" && getForms(schema) !== undefined);

/** Whether a rule has parts of its own, rather than being told in a few words */
const isLong = (key: string, value: unknown) => key === "oneOf" || isObject(value);

/** What is said of a value, and where it is a list on the same line, of what is in it */
function listOwnRules({ path, schema, onChange }: PartProps, areLong: boolean) {
  const items = path === "" ? undefined : getFolded(schema);
  const subjects = [
    { path, schema, onChange, isOfItems: false },
    ...(items
      ? [
          {
            path: `${path}/items`,
            schema: items,
            onChange: (changed: Schema) => onChange({ ...schema, items: changed }),
            isOfItems: true,
          },
        ]
      : []),
  ];
  return subjects.flatMap((subject) =>
    listRules(subject.schema)
      .has.filter(
        ({ key }) => !isPart(key, subject.schema) && isLong(key, subject.schema[key]) === areLong,
      )
      .map((rule) => ({
        ...subject,
        rule,
        set: (value: unknown) =>
          subject.onChange(
            value === undefined
              ? omit(subject.schema, rule.key)
              : { ...subject.schema, [rule.key]: value },
          ),
      })),
  );
}

const isNothing = (value: unknown) => value === "" || (Array.isArray(value) && value.length === 0);

/** Its limits, in the words that its page has for them */
function Rules(props: PartProps & { isAlone?: boolean }) {
  // As its page has them, where choices come last
  const rules = listOwnRules(props, false).sort(
    (a, b) => Number(a.rule.key === "enum") - Number(b.rule.key === "enum"),
  );
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const latest = React.useRef(rules);
  React.useEffect(() => {
    latest.current = rules;
  });
  // One that was added and left without a word says nothing, and is none
  const leave = () =>
    setTimeout(() => {
      const active = document.activeElement;
      const layer = active?.closest("[role=dialog]");
      const hasLeft = !ref.current?.contains(active) && !(layer && !layer.contains(ref.current));
      const empty = latest.current.find(({ schema, rule }) => isNothing(schema[rule.key]));
      if (hasLeft) empty?.set(undefined);
    });
  if (rules.length === 0) return null;
  return (
    <span
      ref={ref}
      onBlur={leave}
      className={`flex min-w-0 flex-wrap items-baseline gap-y-0.5 text-ui leading-5 text-muted ${props.isAlone ? "" : "mr-4"}`}
    >
      {rules.map(({ path, schema, rule, set, isOfItems }) => {
        const [before, after] = getWords(rule, schema);
        const value = schema[rule.key];
        return (
          <span
            key={`${path}:${rule.key}`}
            data-cell=""
            className={`relative inline-flex min-w-0 max-w-full items-baseline gap-1 ${
              // The first of a range, which goes on with the other
              before || rule.key === "enum" || rule.options ? "[&:not(:last-child)]:mr-4" : "mr-1"
            }`}
          >
            {before && `${isOfItems ? "each " : ""}${before}`}
            {/* That it is so goes without saying, where that is all it can be */}
            {(value !== true || rule.key === "const") && (
              <RuleInput {...{ path, schema, rule, set }} value={value} />
            )}
            {after}
            <button
              type="button"
              aria-label={`Remove “${lower(rule.label)}”`}
              data-tip="Remove"
              onClick={() => set(undefined)}
              className="with-cell in-hand absolute left-full top-0.5 z-10 inline-flex h-5 w-4 cursor-pointer items-center justify-center rounded text-faint outline-none hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Icon name="close" className="h-3 w-3" />
            </button>
          </span>
        );
      })}
    </span>
  );
}

/** What it says that has parts of its own, such as its annotations and its messages */
function LongRules(props: PartProps & { depth?: number }) {
  const { depth } = props;
  const rules = listOwnRules(props, true);
  return rules.map(({ path, schema, rule, set, isOfItems }) => (
    <LongRule
      key={`${path}:${rule.key}`}
      label={isOfItems ? `each item’s ${lower(rule.label)}` : lower(rule.label)}
      depth={depth}
      onRemove={() => set(undefined)}
    >
      {(adder) => (
        <RuleInput {...{ path, schema, rule, set }} value={schema[rule.key]} adder={adder} />
      )}
    </LongRule>
  ));
}

function LongRule(props: {
  label: string;
  depth?: number;
  onRemove: () => void;
  children: (adder: HTMLElement | null) => React.ReactNode;
}) {
  const { label, depth } = props;
  const [adder, adderPlace] = useAdder();
  const name = (
    <span data-own="" className="caption flex min-w-0 items-center leading-6">
      {label}
      {adderPlace}
      <RemoveButton ofPart label={`Remove “${label}”`} onClick={props.onRemove} />
    </span>
  );
  if (depth === undefined) {
    return (
      <div data-part="rule" className="flex min-w-0 flex-col gap-x-4 sm:flex-row">
        <span className="flex w-36 shrink-0 items-start">{name}</span>
        <div className="min-w-0 flex-1 text-xs leading-6">{props.children(adder)}</div>
      </div>
    );
  }
  return (
    <div role="row" data-part="rule" className={`${STRUCTURE_ROW_CLASS} !border-t-0 !pt-0`}>
      <span role="rowheader" className={getCellClass(false)} style={getStep(depth)}>
        {name}
      </span>
      <div role="cell" className="col-[2/-1] min-w-0">
        {props.children(adder)}
      </div>
    </div>
  );
}

function RuleInput(props: {
  path: string;
  schema: Schema;
  rule: Rule;
  value: unknown;
  set: (value: unknown) => void;
  adder?: HTMLElement | null;
}) {
  const { path, schema, rule, value } = props;
  const { root, read, next } = React.useContext(SharedContext);
  const isNew = next === `${path}:${rule.key}` || (path === "" && next === rule.key);
  if (rule.options) {
    return (
      <Picker
        label={rule.label}
        options={rule.options}
        chosen={[String(value)]}
        onChoose={props.set}
        initiallyOpen={isNew}
        className={INLINE_BUTTON_CLASS}
      >
        {rule.options.find((option) => option.value === value)?.label ?? String(value)}
      </Picker>
    );
  }
  return (
    <ValueInput
      isPart
      adder={props.adder}
      label={rule.label}
      schema={getRuleSchema(rule.key, schema, root, read)}
      value={value}
      onChange={props.set}
      read={read}
      autoFocus={isNew ? "all" : undefined}
    />
  );
}
