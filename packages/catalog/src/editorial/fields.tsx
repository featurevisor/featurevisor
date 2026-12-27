import * as React from "react";

import { Breakable } from "../components/breaks";
import { Icon } from "../components/icons";
import {
  AddedFields,
  ChangesContext,
  collectChanges,
  AnyOf,
  FIELD_NAME_CLASS,
  FIELD_SIDE_CLASS,
  FIELD_TITLE_CLASS,
  FIELD_TYPE_CLASS,
  FieldChanges,
  getFieldClass,
  GROUP_LABEL_CLASS,
  linksOf,
  listAdded,
  listFieldPaths,
  NESTED_CLASS,
  SAID_APART,
  SaidFrame,
} from "../components/schemaFields";
import { nullableOf, variantsOf } from "../components/schemaRules";
import { ChoicesInput } from "./choices";
import { listChoices } from "./choiceModel";
import {
  ActionMenu,
  AddButton,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  INLINE_FIELD_CLASS,
  Picker,
  TypedText,
  type Action,
} from "./parts";
import { getReadActions } from "./reads";
import { getRuleSchema, listRules, MESSAGES, VOCABULARIES } from "./rules";
import type { Read, Schema } from "./schemas";
import { Grip, useSortable } from "./sortable";
import {
  adding,
  ANYTHING,
  getFolded,
  getForms,
  getInside,
  getItemsPart,
  getOtherType,
  getPartActions,
  getRuleActions,
  idOf,
  listOwnRules,
  lower,
  NAMING,
  PROPERTIES,
  RuleInput,
  Rules,
  SharedContext,
  stayNaming,
  toReadId,
  TypeCell,
  type Inner,
  type OnChange,
  type PartProps,
} from "./structureParts";
import { NameInput } from "./texts";
import { ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";
import { changeAt, equal, getAt, isObject, omit, type Path, type Value } from "./values";
import { getItems } from "./variables";

/**
 * A schema that forms go by, changed as the card of fields it is read as: every field on its line
 * with its title first, and all that is said of it, in words, where a page says it.
 */
export function FieldsEditor(props: {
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
  const isObjects = (items ?? schema).type === "object";
  const addProperty = adding(items ? ["items"] : []);
  const [next, setNext] = React.useState(
    startWith === PROPERTIES ? addProperty : startWith && idOf([], startWith),
  );
  const shared = { root: schema, was, ofForms, read, setKey, next, setNext };
  const changes = React.useMemo(() => collectChanges(schema), [schema]);
  const own: PartProps = { at: [], schema, onChange };
  const holder = items && isObjects ? getItemsPart(own, items) : own;
  // What a root says goes for each of its fields too, and is said there
  const scopes: Path[] = [["messages"]];

  return (
    <SharedContext.Provider value={shared}>
      <ChangesContext.Provider value={changes}>
        <div className="card">
          <Head {...own} />
          {isObjects ? (
            <Fields {...holder} scopes={items ? [["messages", "[]"]] : scopes} />
          ) : items ? (
            <Field {...getItemsPart(own, items)} name="each item" scopes={[]} />
          ) : (
            <Alone {...own} />
          )}
          <div className="flex flex-wrap items-center gap-x-1 border-t border-border px-2.5 py-1.5">
            {isObjects && (
              <AddButton onMouseDown={stayNaming} onClick={() => setNext(addProperty)}>
                Add a property
              </AddButton>
            )}
            <SayMenu {...own} isRoot scopes={scopes} label="Say more of its values" hasWords />
            {(isObjects || items) && <span className="ml-auto pr-1.5">{props.type}</span>}
          </div>
        </div>
      </ChangesContext.Provider>
    </SharedContext.Provider>
  );
}

/** What is said of all of it, above its fields */
function Head(own: PartProps) {
  const { schema, onChange } = own;
  const changes = React.useContext(ChangesContext);
  const { annotations } = schema;
  const order = isObject(annotations) ? annotations.order : undefined;
  const vocabularies = VOCABULARIES.filter(({ key }) => isObject(schema[key]));
  const rules = listOwnRules(own, false).filter(({ rule }) => rule.key !== "enum");
  const hasFields = schema.type === "object" || schema.type === "array";
  return (
    <>
      <div
        data-part="item"
        className={`space-y-2 px-4 py-3.5 empty:hidden ${hasFields ? "border-b border-border" : ""}`}
      >
        <Title {...own} className="section-title" />
        <Annotations own={own} />
        {order !== undefined && (
          <p data-own="" className="flex items-center gap-1 text-xs text-faint">
            <span>
              Fields in the order its <code className="font-mono">order</code> annotation lists.
            </span>
            <RemoveButton
              ofPart
              label="Go by the order they are written in"
              onClick={() => onChange(withAnnotations(schema, omit(annotations as Value, "order")))}
              className="-my-1"
            />
          </p>
        )}
        {vocabularies.map(({ key, label }) => (
          <VocabularyLine key={key} {...own} rule={key} label={label} />
        ))}
        <Messages {...own} scopes={[["messages"]]} />
        <FieldChanges links={changes.get("") || []} />
        {hasFields && <AddedFields added={listAdded(changes, listFieldPaths(schema))} />}
      </div>
      {hasFields && rules.length > 0 && (
        <div className="border-b border-border px-4 py-3">
          <Rules {...own} isAlone />
        </div>
      )}
    </>
  );
}

/** What annotations or choices can say, which is a schema of the project or one written there */
function VocabularyLine(props: PartProps & { rule: string; label: string }) {
  const { at, schema, onChange, rule, label } = props;
  if (!isObject(schema[rule])) return null;
  return (
    <div data-own="" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="text-xs text-faint">{label}</span>
      <span className="inline-flex text-xs">
        <TypeCell
          at={[...at, rule]}
          label={lower(label)}
          schema={schema[rule] as Schema}
          onChange={(changed) => onChange({ ...schema, [rule]: changed })}
        />
      </span>
      <RemoveButton
        ofPart
        label={`Remove “${lower(label)}”`}
        onClick={() => onChange(omit(schema, rule))}
        className="-my-1 -ml-1 self-center"
      />
    </div>
  );
}

/** One value rather than fields, with its type on the left and what it may be beside it */
function Alone(own: PartProps) {
  return (
    <div data-part="item" className={getFieldClass()}>
      <div className="min-w-0">
        <span className="inline-flex max-w-full text-xs">
          <TypeCell {...own} label="What it is" />
        </span>
      </div>
      <div className="min-w-0 space-y-2">
        <Allowed {...own} />
      </div>
    </div>
  );
}

const withAnnotations = (schema: Schema, annotations: Value): Schema =>
  Object.keys(annotations).length > 0 ? { ...schema, annotations } : omit(schema, "annotations");

const getAnnotations = (schema: Schema): Value =>
  isObject(schema.annotations) ? schema.annotations : {};

/** What it is called, which leads all else that is said of it. There is none until a letter of it is typed. */
function Title(props: PartProps & { className?: string }) {
  const { at, schema, onChange } = props;
  const { next, setNext } = React.useContext(SharedContext);
  const [isCleared, setCleared] = React.useState(false);
  const said = getAnnotations(schema);
  const isNew = next === idOf(at, "title");
  if (said.title === undefined && !isNew && !isCleared) return null;
  return (
    <p className={`flex ${props.className ?? FIELD_TITLE_CLASS}`}>
      <span className={INLINE_FIELD_CLASS}>
        <TypedText
          label="Title"
          value={String(said.title ?? "")}
          placeholder="title"
          autoFocus={isNew || undefined}
          onChange={(title) => {
            setCleared(title === "");
            const rest = omit(said, "title");
            const isFirst = said.title === undefined;
            onChange(
              withAnnotations(
                schema,
                title === "" ? rest : isFirst ? { title, ...rest } : { ...said, title },
              ),
            );
          }}
          onBlur={() => {
            if (said.title !== undefined) return;
            setCleared(false);
            if (isNew) setNext(undefined);
          }}
        />
      </span>
    </p>
  );
}

/** Its rules in words, then its choices, each with what it is called */
function Allowed(own: PartProps) {
  const { root, read, next } = React.useContext(SharedContext);
  const { at, schema, onChange } = own;
  const items = getFolded(schema);
  // About to be read from elsewhere, they are a sentence already
  const isRead = (each: Path) => next === toReadId(each, "enum");
  const [holder, inner] =
    items && listChoices(items) && !isRead([...at, "items"])
      ? [getItemsPart(own, items), items]
      : [own, listChoices(schema) && !isRead(at) ? schema : undefined];
  return (
    <>
      <Rules {...own} isAlone without={inner && "enum"} />
      {/* Of a form that an object takes, its own fields are said below */}
      {inner && (
        <ChoicesInput
          label="Choices"
          schema={inner}
          root={root}
          read={read}
          onChange={(changed) => holder.onChange(changed)}
          autoFocus={next === idOf(holder.at, "enum")}
        />
      )}
      {listOwnRules({ at, schema, onChange }, true)
        .filter(({ rule }) => !["annotations", "messages", "oneOf"].includes(rule.key))
        .map((rule) => (
          <SaidFrame key={idOf(rule.at, rule.rule.key)} label={lower(rule.rule.label)}>
            <RuleInput {...rule} value={rule.schema[rule.rule.key]} />
          </SaidFrame>
        ))}
    </>
  );
}

/** What is there of these names, which is nothing for one that has no word yet */
const withoutEmpty = (value: Value, name: string | undefined): Value =>
  name !== undefined && value[name] === "" ? omit(value, name) : value;

/** The one of these that was just added, by what `next` says of it */
function getAdded(next: string | undefined, at: Path, key: string): string | undefined {
  const start = idOf(at, `${key}/`);
  return next?.startsWith(start) ? next.slice(start.length) : undefined;
}

/**
 * Names and values, where one that was just added has the keyboard. It is said once there is a word
 * for it, and gone again where it is left without one.
 */
function Said(props: {
  label: string;
  caption?: string;
  added?: string;
  isEmpty: boolean;
  children: React.ReactNode;
}) {
  const { label, added } = props;
  const { setNext } = React.useContext(SharedContext);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const latest = React.useRef(props);
  React.useEffect(() => {
    latest.current = props;
  });
  React.useEffect(() => {
    const line =
      added && ref.current?.querySelector(`[data-name="${CSS.escape(`${label} › ${added}`)}"]`);
    if (line) focusFirst(line);
  }, [label, added]);
  return (
    <div
      ref={ref}
      onBlur={() =>
        setTimeout(() => {
          const { added: name, isEmpty } = latest.current;
          if (name === undefined || !isEmpty) return;
          if (!ref.current?.contains(document.activeElement)) setNext(undefined);
        })
      }
    >
      <SaidFrame label={props.caption}>{props.children}</SaidFrame>
    </div>
  );
}

/** Annotations with some of them changed, where those that are told elsewhere stay in their place */
function putAnnotations(said: Value, changed: Value): Value {
  const left = Object.keys(changed);
  const names = Object.keys(said).flatMap((name) =>
    SAID_APART.includes(name) ? [name] : left.splice(0, 1),
  );
  return Object.fromEntries(
    [...names, ...left].map((name) => [
      name,
      SAID_APART.includes(name) ? said[name] : changed[name],
    ]),
  );
}

/**
 * What a form needs to know of it besides, each by its name. A list tells those of what is in it
 * along with its own, and each is changed where it is said.
 */
function Annotations(props: { own: PartProps; inner?: PartProps }) {
  const { own, inner } = props;
  const { at, schema, onChange } = own;
  const { root, read, next, setNext } = React.useContext(SharedContext);
  const said = getAnnotations(schema);
  const ofItems = inner ? omit(getAnnotations(inner.schema), ...Object.keys(said)) : {};
  const all = { ...ofItems, ...said };
  const added = getAdded(next, at, "annotations");
  const isEmpty = added !== undefined && all[added] === undefined;
  const rest = { ...omit(all, ...SAID_APART), ...(isEmpty ? { [added]: "" } : {}) };
  const isNaming = next === idOf(at, "annotation");
  if (Object.keys(rest).length === 0 && !isNaming) return null;
  const schemas = getRuleSchema("annotations", schema, root, read)?.properties as Value;
  const known = Object.keys(rest).filter((name) => name in schemas);
  const change = (next: Value) => {
    const changed = withoutEmpty(next, added);
    const isOfItems = (name: string) => name in ofItems;
    const names = Object.keys(changed);
    const pick = (keep: (name: string) => boolean) =>
      Object.fromEntries(names.filter(keep).map((name) => [name, changed[name]]));
    const innerNext = pick(isOfItems);
    if (inner && !equal(innerNext, omit(ofItems, ...SAID_APART))) {
      const { schema: items } = inner;
      inner.onChange(withAnnotations(items, putAnnotations(getAnnotations(items), innerNext)));
    } else {
      onChange(
        withAnnotations(
          schema,
          putAnnotations(
            said,
            pick((name) => !isOfItems(name)),
          ),
        ),
      );
    }
  };
  return (
    <Said label="Annotations" added={added} isEmpty={isEmpty}>
      <ValueInput
        isPart
        label="Annotations"
        // Only what is there, as the rest is offered along with all else that can be said of it
        schema={{
          type: "object",
          properties: Object.fromEntries(known.map((name) => [name, schemas[name]])),
        }}
        value={rest}
        onChange={(changed) => change(changed as Value)}
        read={read}
      />
      {isNaming && (
        <span className="font-mono text-xs leading-6">
          <NameInput
            label="Name of the annotation"
            value=""
            taken={Object.keys(all)}
            onDone={(name) => setNext(name && idOf(at, `annotations/${name}`))}
          />
        </span>
      )}
    </Said>
  );
}

interface Scoped extends PartProps {
  /** Where messages for it are, from what is around all of it to itself. The first one that has one wins. */
  scopes: Path[];
}

/** What is said as it fails, each with where it is said, which may be around the field */
function listMessages(root: Schema, scopes: Path[]) {
  const found = new Map<string, { at: Path; text: string }>();
  for (const scope of [...scopes].reverse()) {
    const messages = getAt(root, scope);
    if (!isObject(messages)) continue;
    for (const [code, text] of Object.entries(messages)) {
      if (typeof text === "string") found.set(code, { at: [...scope, code], text });
    }
  }
  return found;
}

const inRoot = (at: Path, text: unknown) => (root: Schema) =>
  changeAt(root, at, () => text, true) as Schema;

function Messages(props: Scoped) {
  const { at, schema, onChange, scopes } = props;
  const { root, read, next } = React.useContext(SharedContext);
  const found = listMessages(root, scopes);
  const added = getAdded(next, at, "messages");
  const isEmpty = added !== undefined && !found.has(added);
  if (found.size === 0 && !isEmpty) return null;
  const said: Value = {
    ...Object.fromEntries([...found].map(([code, { text }]) => [code, text])),
    ...(isEmpty ? { [added]: "" } : {}),
  };
  return (
    <Said label="Messages" caption="When it fails" added={added} isEmpty={isEmpty}>
      <ValueInput
        isPart
        label="Messages"
        schema={{
          type: "object",
          properties: Object.fromEntries(Object.keys(said).map((code) => [code, TEXT])),
        }}
        value={said}
        onChange={(next) => {
          const changed = next as Value;
          const code = Object.keys(said).find((each) => changed[each] !== said[each]);
          if (code === undefined) return;
          const place = found.get(code)?.at ?? [...scopes[scopes.length - 1], code];
          onChange(schema, undefined, inRoot(place, withoutEmpty(changed, added)[code]));
        }}
        read={read}
      />
    </Said>
  );
}

const TEXT: Schema = { type: "string" };

/** Everything that can still be said of a field, or of all of it, in one menu */
function SayMenu(
  props: Scoped & {
    label: string;
    /** All of the schema, which has its own ways of adding a property */
    isRoot?: boolean;
    hasWords?: boolean;
    actions?: Array<Action | false | undefined>;
  },
) {
  const { at, schema, onChange, scopes, isRoot = false } = props;
  const { root, read, setNext } = React.useContext(SharedContext);
  const said = getAnnotations(schema);
  const details = nullableOf(schema) ?? schema;
  const isAnything = schema.type === ANYTHING.type;
  const add = (key: string, initial: unknown, inItems?: boolean) => {
    setNext(idOf(inItems ? [...at, "items"] : at, key));
    onChange(
      inItems
        ? { ...schema, items: { ...(schema.items as Schema), [key]: initial } }
        : { ...schema, [key]: initial },
    );
  };
  const annotate = (name: string, initial: unknown) => {
    setNext(idOf(at, name === "title" ? name : `annotations/${name}`));
    // Words are waited for, and anything else is something to begin with
    if (initial !== "") onChange(withAnnotations(schema, { ...said, [name]: initial }));
  };
  const isSaidApart = ({ label }: Action) => !/^(Each item: )?(annotations|messages)$/i.test(label);
  const rules = isAnything
    ? []
    : (isRoot
        ? getRuleActions(schema, root, true, add)
        : getPartActions(schema, root, true, add)
      ).filter(isSaidApart);
  const all = (getRuleSchema("annotations", schema, root, read)?.properties ?? {}) as Record<
    string,
    Schema
  >;
  const annotations = Object.entries(all)
    .filter(([name]) => said[name] === undefined && !SAID_APART.includes(name))
    .map(
      ([name, { description, type, enum: choices }]): Action => ({
        label: name,
        detail: typeof description === "string" ? description : undefined,
        run: () =>
          annotate(name, Array.isArray(choices) ? choices[0] : type === "boolean" ? true : ""),
      }),
    );
  const isListed = isObject(root.annotationsSchema);
  const messages = listMessages(root, scopes);
  const codes = [
    ...(isRoot ? [] : ["required", "type"]),
    ...listRules(details).has.map(({ key }) => key),
  ].filter((code) => code in MESSAGES && !messages.has(code));
  const actions = [
    ...(props.actions ?? []),
    said.title === undefined && !isAnything && { label: "Title", run: () => annotate("title", "") },
    ...rules,
    (annotations.length > 0 || !isListed) &&
      !isAnything && {
        label: "Annotation",
        actions: [
          ...annotations,
          ...(isListed
            ? []
            : [{ label: "By another name", run: () => setNext(idOf(at, "annotation")) }]),
        ],
      },
    scopes.length > 0 &&
      codes.length > 0 && {
        label: "Message for when it fails",
        actions: codes.map(
          (code): Action => ({
            label: MESSAGES[code],
            detail: code,
            run: () => setNext(idOf(at, `messages/${code}`)),
          }),
        ),
      },
  ];
  if (actions.filter(Boolean).length === 0) return null;
  return props.hasWords ? (
    <ActionMenu label={props.label} className={SAY_CLASS} actions={actions}>
      <Icon name="plus" className="h-3.5 w-3.5" />
      Add a rule or a text
    </ActionMenu>
  ) : (
    <ActionMenu
      isIcon
      label={props.label}
      className={`with-part ${ICON_BUTTON_CLASS}`}
      actions={actions}
    >
      <Icon name="plus" className="h-3.5 w-3.5" />
    </ActionMenu>
  );
}

const SAY_CLASS =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text pointer-coarse:h-10";

/** The fields of an object, and those that each of its forms has besides */
function Fields(props: Scoped & { isNested?: boolean }) {
  const { at, schema, onChange, scopes, isNested } = props;
  const { next, setNext } = React.useContext(SharedContext);
  const { named, names, other, forms, add } = getInside(props);
  const variants = variantsOf(schema);
  const key = variants?.key;
  // What tells its forms apart is chosen by a field of its own, whether or not that says more
  const inner = key === undefined ? named : putFirst(named, key, props);
  const scopesOf = (name: string): Path[] => [
    ...scopes.map((scope) => [...scope, name]),
    [...at, "properties", name, "messages"],
  ];
  const isAdding = next === adding(at);
  return (
    <>
      <div className={isNested ? NESTED_CLASS : "divide-y divide-border"}>
        {inner.map((each) => (
          <Field
            key={each.name}
            {...each}
            isNested={isNested}
            scopes={scopesOf(each.name)}
            chooses={each.name === key ? { at, schema, onChange } : undefined}
          />
        ))}
        {isAdding && (
          <div className={`${getFieldClass(isNested)} font-mono text-ui`}>
            <NameInput
              label={NAMING}
              value=""
              taken={names}
              onDone={(name) => {
                setNext(name ? idOf([...at, "properties", name], "type") : undefined);
                if (name) add(name);
              }}
            />
          </div>
        )}
        {other && <Field {...other} isNested={isNested} scopes={scopesOf("*").slice(0, -1)} />}
        {!variants &&
          forms.map((form, index) => (
            <Field key={index} {...form} isNested={isNested} scopes={[]} />
          ))}
      </div>
      {variants &&
        forms.map((form, index) => (
          <React.Fragment key={index}>
            <FormLabel
              {...form}
              isNested={isNested}
              scopes={[...scopes, [...form.at, "messages"]]}
            />
            <Fields
              at={form.at}
              schema={{
                ...form.schema,
                properties: omit(form.schema.properties as Value, key!),
              }}
              onChange={(changed, reshape, follow) =>
                form.onChange(
                  {
                    ...changed,
                    properties: {
                      [key!]: (form.schema.properties as Value)[key!],
                      ...(changed.properties as Value),
                    },
                  },
                  reshape,
                  follow,
                )
              }
              scopes={scopes}
              isNested={isNested}
            />
          </React.Fragment>
        ))}
    </>
  );
}

/** The field that tells an object's forms apart, before the others unless they have an order */
function putFirst(named: Inner[], key: string, { at, schema, onChange }: PartProps): Inner[] {
  const own = named.find(({ name }) => name === key) ?? {
    at: [...at, "properties", key],
    name: key,
    schema: { type: "string" },
    onChange: (changed: Schema) =>
      onChange({ ...schema, properties: { [key]: changed, ...(schema.properties as Value) } }),
  };
  const isFirst = !Array.isArray(getAnnotations(schema).order);
  const others = named.filter((each) => each !== own);
  // It is a part of every form, so it is neither left out nor called something else here
  const fixed: Inner = {
    ...own,
    isRequired: true,
    onRequire: undefined,
    onRename: undefined,
    onRemove: undefined,
    onMove: undefined,
  };
  return isFirst || !named.includes(own as Inner)
    ? [fixed, ...others]
    : named.map((each) => (each === own ? fixed : each));
}

/** What a form of an object is, above the fields that it has by itself */
function FormLabel(props: Inner & Scoped & { isNested?: boolean }) {
  const { at, name, schema, onRemove } = props;
  const { setNext } = React.useContext(SharedContext);
  return (
    <div
      data-part="item"
      className={`relative ${props.isNested ? "caption mb-1.5 mt-3" : GROUP_LABEL_CLASS}`}
    >
      {name[0].toUpperCase() + name.slice(1)}
      <span data-own="" className="absolute inset-y-0 right-3 flex items-center">
        <SayMenu
          at={at}
          schema={schema}
          onChange={props.onChange}
          scopes={[]}
          label={`Add to “${name}”`}
          actions={[{ label: "Property", run: () => setNext(adding(at)) }]}
        />
        <ActionMenu
          label={`More for “${name}”`}
          align="right"
          className={`with-part ${ICON_BUTTON_CLASS}`}
          actions={[onRemove && { label: "Delete", tone: "danger", run: onRemove }]}
        />
      </span>
    </div>
  );
}

/** Where a field is as mutations and issues have it, which go through lists and forms without a word */
const toFieldPath = (at: Path) =>
  at
    .flatMap((part, index) =>
      at[index - 1] === "properties" ? [part] : part === "additionalProperties" ? ["*"] : [],
    )
    .join(".");

/** One field, with all that is said of it where it is read */
function Field(
  props: Inner &
    Scoped & {
      isNested?: boolean;
      /** The object whose forms are told apart by it, so that its choices are those */
      chooses?: PartProps;
    },
) {
  const { at, schema, onChange, name, scopes, isNested, chooses } = props;
  const { onMove, onRename, onRequire, onRemove, onRequireWith, requiredWith = [] } = props;
  const siblings = (props.taken ?? []).filter((each) => each !== name);
  const { next, setNext } = React.useContext(SharedContext);
  const changes = React.useContext(ChangesContext);
  const [isNaming, setNaming] = React.useState(false);
  // Only once another is there, unless it always is
  const isWith = !props.isRequired && (requiredWith.length > 0 || next === idOf(at, "with"));
  const { item, grip } = useSortable({ label: name, onMove: onMove ?? (() => undefined) });
  const own: PartProps = { at, schema, onChange };
  const isChoosing = next === idOf(at, "type");
  const isAnything = schema.type === ANYTHING.type;
  const folded = getFolded(schema);
  const holder = folded ? getItemsPart(own, folded) : own;
  const isObjects = holder.schema.type === "object";
  const isTitledByItems =
    getAnnotations(schema).title === undefined && getAnnotations(holder.schema).title !== undefined;
  // One that may be nothing at all is a form beside `null`, and what is said of it is said of that
  const nullable = nullableOf(schema);
  const details: PartProps = nullable
    ? {
        at: [...at, "oneOf", (schema.oneOf as Schema[]).indexOf(nullable)],
        schema: nullable,
        onChange: (changed, reshape, follow) =>
          onChange(
            {
              ...schema,
              oneOf: (schema.oneOf as Schema[]).map((form) => (form === nullable ? changed : form)),
            },
            reshape,
            follow,
          ),
      }
    : own;
  const forms = nullable || variantsOf(schema) ? undefined : getForms(schema);
  const isReference = [details.schema, folded].some((each) => typeof each?.schema === "string");
  const links = linksOf(toFieldPath(at), isReference, changes);

  return (
    <div
      {...(onMove ? item : {})}
      data-part="item"
      className={`${getFieldClass(isNested)} ${isNested ? "[--top:0.75rem] first:[--top:0rem]" : "[--top:0.875rem]"}`}
    >
      {onMove && (
        <Grip
          {...grip}
          className={isNested ? "-left-4" : "left-0"}
          dotsClassName="mt-[calc(var(--top)-0.125rem)]"
        />
      )}
      <div data-own="" className={`relative pointer-coarse:static ${FIELD_SIDE_CLASS}`}>
        <span
          className={`${FIELD_NAME_CLASS} pointer-coarse:max-sm:pr-18 ${onRename ? "" : "!font-sans"}`}
        >
          {isNaming ? (
            <NameInput
              label={NAMING}
              value={name}
              taken={props.taken}
              onDone={(to) => {
                setNaming(false);
                if (to) onRename!(to);
              }}
            />
          ) : onRename ? (
            <button
              type="button"
              data-set=""
              data-renames=""
              aria-label={`Rename ${name}`}
              onClick={() => setNaming(true)}
              className={INLINE_BUTTON_CLASS}
            >
              <span>
                <Breakable name={name} />
              </span>
            </button>
          ) : (
            name
          )}
        </span>
        <span data-line="" className={FIELD_TYPE_CLASS}>
          <span className="inline-flex text-xs">
            <TypeCell
              {...details}
              label={name}
              withAnything={props.withAnything}
              initiallyOpen={isChoosing}
              onChosen={(chosen) => {
                // Of a list there is still to say what is in it, and of a field what it is called
                if (!isChoosing || chosen === "array") return;
                if (chosen === "object") setNext(adding(folded ? [...at, "items"] : at));
                else setNext(idOf(at, "title"));
              }}
            />
          </span>
          {nullable && (
            <button
              type="button"
              data-tip="Always there, once it is said"
              aria-label={`${name} may no longer be null`}
              onClick={() => onChange({ ...nullable, ...omit(schema, "oneOf") })}
              className={`${INLINE_BUTTON_CLASS} text-xs text-faint`}
            >
              or null
            </button>
          )}
          {isWith ? (
            <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1 text-xs text-faint">
              required with
              <Picker
                several
                label={`Which fields ask for ${name}?`}
                options={siblings.map((value) => ({ value }))}
                chosen={requiredWith}
                initiallyOpen={next === idOf(at, "with")}
                onChoose={(chosen) =>
                  onRequireWith!(
                    requiredWith.includes(chosen)
                      ? requiredWith.filter((each) => each !== chosen)
                      : [...requiredWith, chosen],
                  )
                }
                className={`${INLINE_BUTTON_CLASS} font-mono text-muted`}
              >
                {requiredWith.length > 0 ? <AnyOf names={requiredWith} /> : "choose"}
              </Picker>
            </span>
          ) : onRequire ? (
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(props.isRequired)}
              aria-label={`${name} is required`}
              onClick={() => onRequire(!props.isRequired)}
              className={`${INLINE_BUTTON_CLASS} text-xs text-faint ${props.isRequired ? "" : "with-part"}`}
            >
              {props.isRequired ? "required" : "optional"}
            </button>
          ) : (
            props.isRequired && <span className="text-xs text-faint">required</span>
          )}
        </span>
        <span
          data-line=""
          // Over the end of a long name while it is pointed at, or for a finger, which has them
          // there all the time, in a place of their own
          className={`with-part absolute z-10 flex bg-elevated ${isNested ? "right-0" : "right-2"} top-[calc(var(--top)-0.125rem)] pointer-fine:-right-1 pointer-fine:-top-1`}
        >
          <SayMenu
            {...own}
            scopes={scopes}
            label={`Add to ${name}`}
            actions={[
              isObjects && {
                label: "Property",
                run: () => setNext(adding(holder.at)),
              },
              forms && {
                label: "Another form",
                run: () =>
                  onChange({ ...schema, oneOf: [...forms, { type: getOtherType(schema, forms) }] }),
              },
            ]}
          />
          <ActionMenu
            label={`More for ${name}`}
            className={`with-part ${ICON_BUTTON_CLASS}`}
            actions={[
              onRename && { label: "Rename", run: () => setNaming(true) },
              schema.description === undefined &&
                !isAnything && {
                  label: "Add a description",
                  run: () => onChange({ ...schema, description: "" }),
                },
              onRequire && {
                label: props.isRequired ? "Make it optional" : "Make it required",
                run: () => onRequire(!props.isRequired),
              },
              onRequireWith &&
                !props.isRequired &&
                requiredWith.length === 0 &&
                siblings.length > 0 && {
                  label: "Make it required with another field",
                  run: () => setNext(idOf(at, "with")),
                },
              ...(isAnything
                ? []
                : getReadActions(listOwnRules(details, false), (place, key) =>
                    setNext(toReadId(place, key)),
                  )),
              onRemove && { label: "Delete", tone: "danger", run: onRemove },
            ]}
          />
        </span>
      </div>
      <div className="min-w-0 space-y-2 pointer-coarse:sm:[&>:first-child]:pr-18">
        <Title {...(isTitledByItems ? holder : own)} />
        {!isAnything && <Allowed {...(chooses ?? details)} />}
        {[details, ...(folded ? [holder] : [])].map((part, index) => (
          <VocabularyLine key={index} {...part} rule="optionSchema" label="Choices follow" />
        ))}
        <Annotations own={own} inner={folded && holder} />
        <Messages {...own} scopes={scopes} />
        <FieldChanges links={links} />
        {schema.description !== undefined && (
          <p className="flex text-ui text-muted">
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
              />
            </span>
          </p>
        )}
        {(isObjects || forms) && !isAnything && (
          <div>
            {folded && <p className="caption mb-1.5">Each item</p>}
            <Fields
              {...holder}
              isNested
              scopes={folded ? scopes.map((scope) => [...scope, "[]"]) : scopes}
            />
          </div>
        )}
      </div>
    </div>
  );
}
