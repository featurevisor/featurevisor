import * as React from "react";

import { Icon } from "../components/icons";
import { readsAsFields } from "../components/schemaFields";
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
import { FieldsEditor } from "./fields";
import {
  ActionMenu,
  AddButton,
  EditArea,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  openInPlace,
  TypedText,
} from "./parts";
import { VOCABULARIES } from "./rules";
import { getValueKind, type Read, type Schema } from "./schemas";
import { Grip, useSortable } from "./sortable";
import { useField, useOpened, useReader, useShown } from "./state";
import {
  adding,
  ANYTHING,
  describeAdding,
  describeType,
  getFolded,
  getForms,
  getInside,
  getItemsPart,
  getOtherType,
  getPartActions,
  idOf,
  listOwnRules,
  listParts,
  lower,
  NAMING,
  PROPERTIES,
  RuleInput,
  RuleMenu,
  Rules,
  SharedContext,
  stayNaming,
  TypeCell,
  type Inner,
  type OnChange,
  type PartProps,
} from "./structureParts";
import { NameInput } from "./texts";
import { useAdder } from "./valueEditor";
import { ASIDE, RemoveButton } from "./valueInputs";
import { isObject, omit, stepOf } from "./values";
import { getItems, TypePicker, useSchemaChange } from "./variables";

/** What a schema's page has other places for */
const SAID_ELSEWHERE = ["description", "tags", "metadata", "mutations", "issues"];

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
  // It is changed as it was read for as long as it is open, whatever more is said of it by then
  const readAs = React.useRef(false);
  if (!open) readAs.current = ofForms && Boolean(schema) && readsAsFields(schema!);
  const isCard = readAs.current;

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
  const Editor = isCard ? FieldsEditor : StructureEditor;
  const editor = (
    <Editor
      schema={schema}
      was={field.original}
      ofForms={ofForms}
      startWith={opened}
      onChange={(next, reshape, follow) => {
        const all = follow ? follow(next) : next;
        change(all, reshape, stepOf(schema, all), follow);
      }}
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

/** Which columns there are: see `StructureEditor` */
interface Columns {
  hasRequired: boolean;
  hasRules: boolean;
  hasDescriptions: boolean;
}

const ColumnsContext = React.createContext<Columns>(undefined!);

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
  const addProperty = adding(items ? ["items"] : []);
  const [next, setNext] = React.useState(
    startWith === PROPERTIES ? addProperty : startWith && idOf([], startWith),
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
  const shared = { root: schema, was, ofForms, read, setKey, next, setNext };
  const vocabularies = ofForms ? VOCABULARIES.filter(({ key }) => isObject(schema[key])) : [];
  const own: PartProps = { at: [], schema, onChange };
  const isTable = parts.length > 0 || vocabularies.length > 0 || schema.type === "object";

  return (
    <SharedContext.Provider value={shared}>
      <ColumnsContext.Provider value={{ hasRequired, hasRules, hasDescriptions }}>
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
                  at={[key]}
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
                setNext(idOf([], key));
                onChange({ ...schema, [key]: initial });
              }}
            />
            <span className="ml-auto pl-2">{props.type}</span>
          </div>
        </div>
      </ColumnsContext.Provider>
    </SharedContext.Provider>
  );
}

/** What is inside a value: its properties, any others it takes, its forms, or what a list has */
function Parts(props: PartProps & { depth: number }) {
  const { at, schema, depth } = props;
  const { next, setNext } = React.useContext(SharedContext);
  const items = getItems(schema);
  if (items) {
    const own = getItemsPart(props, items);
    return at.length > 0 && getFolded(schema) ? (
      <Parts {...own} depth={depth} />
    ) : (
      <Part {...own} name="each item" depth={depth} />
    );
  }

  const { named, names, other, forms, add } = getInside(props);
  return (
    <>
      {named.length > 0 && (
        <div role="rowgroup" className={GROUP_CLASS}>
          {named.map((inner) => (
            <Part key={inner.name} {...inner} depth={depth} />
          ))}
        </div>
      )}
      {next === adding(at) && (
        <div role="row" className={STRUCTURE_ROW_CLASS}>
          <span role="cell" className={`${getCellClass(false)} font-mono`} style={getStep(depth)}>
            <NameInput
              label={NAMING}
              value=""
              taken={names}
              onDone={(name) => {
                setNext(name ? idOf([...at, "properties", name], "type") : undefined);
                if (name) add(name);
              }}
            />
          </span>
        </div>
      )}
      {other && <Part {...other} depth={depth} />}
      {forms.map((form, index) => (
        <Part key={index} {...form} depth={depth} />
      ))}
    </>
  );
}

const GROUP_CLASS = "col-span-full grid grid-cols-subgrid";

/** One part on its line, with what is inside it below */
function Part(props: Inner & { depth: number }) {
  const { at, schema, onChange, name, depth, onMove, onRename, onRequire, onRemove } = props;
  const { root, ofForms, next, setNext } = React.useContext(SharedContext);
  const { hasRequired, hasRules, hasDescriptions } = React.useContext(ColumnsContext);
  const [isNaming, setNaming] = React.useState(false);
  const { item, grip } = useSortable({ label: name, onMove: onMove ?? (() => undefined) });
  const own = { at, schema, onChange };
  const { type } = getFolded(schema) ?? schema;
  const isAnything = schema.type === ANYTHING.type;
  const forms = getForms(schema);
  const cell = getCellClass(false);
  // The type of one that was only just named, after which the next is named, as in a file
  const isChoosing = next === idOf(at, "type");
  const add = (key: string, initial: unknown, inItems?: boolean) => {
    setNext(idOf(inItems ? [...at, "items"] : at, key));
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
      ? ["Add a property", () => setNext(adding(getFolded(schema) ? [...at, "items"] : at))]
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
              if (chosen === "object") setNext(adding(getItems(schema) ? [...at, "items"] : at));
              else setNext(props.isNamed ? adding(at.slice(0, -2)) : undefined);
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

/** What it says that has parts of its own, such as its annotations and its messages */
function LongRules(props: PartProps & { depth?: number }) {
  const { depth } = props;
  const rules = listOwnRules(props, true);
  return rules.map(({ at, schema, rule, set, isOfItems }) => (
    <LongRule
      key={idOf(at, rule.key)}
      label={isOfItems ? `each item’s ${lower(rule.label)}` : lower(rule.label)}
      depth={depth}
      onRemove={() => set(undefined)}
    >
      {(adder) => (
        <RuleInput {...{ at, schema, rule, set }} value={schema[rule.key]} adder={adder} />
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
