import * as React from "react";
import { compile } from "@featurevisor/expressions";
import type { Operator } from "@featurevisor/types";

import { Icon, KindIcon } from "../components/icons";
import { ConditionViewToggle, toExpression } from "../components/trees";
import { Message } from "../components/ui";
import { formatComparisonOperator } from "../components/valueFormat";
import { useConditionView, type ConditionView } from "../conditionView";
import { getLastKey, isMac } from "../platform";
import { useComparedValues } from "../query/useComparedValues";
import type { CatalogIndex } from "../types";
import { useCatalogIndex } from "../useCatalogIndex";
import { moveItem } from "./arrange";
import { checkExpression, tellFinding, type Finding } from "./checkExpression";
import {
  addTo,
  changeNode,
  createGroup,
  createLeaf,
  isComplete,
  isFinished,
  moveOut,
  negate,
  readConditions,
  replaceNode,
  writeConditions,
  type ConditionNode,
  type GroupNode,
  type LeafNode,
  type WriteSettings,
} from "./conditionModel";
import { ExpressionEditor, fromText, getPressedAt } from "./expressionEditor";
import { NewContext } from "./marks";
import {
  ActionMenu,
  AddButton,
  EditArea,
  focusFirst,
  ICON_BUTTON_CLASS,
  INLINE_BUTTON_CLASS,
  Picker,
  TypedText,
  WITH_ROW_CLASS,
  type Option,
} from "./parts";
import {
  adaptOperand,
  getOperandSchema,
  getOperators,
  getPropertySchema,
  getValueKind,
  listProperties,
  OPERATOR_HINTS,
  takesList,
  takesNothing,
  takesPattern,
  type Read,
  type Schema,
} from "./schemas";
import { Grip, useSortable } from "./sortable";
import {
  openAt,
  openNext,
  useConfig,
  useField,
  useLocate,
  useOpened,
  useRead,
  useReader,
  useShown,
  useWhose,
  useWriting,
  type Field,
} from "./state";
import { equal, expandTree, isObject, omit, type Path, type Value } from "./values";
import { ValueInput } from "./valueEditor";
import { PlainList } from "./valueInputs";
import { isExpression } from "./names";
import { openCreate } from "./wanted";

/** What every part of an editor needs to know of the project */
interface Project {
  index: CatalogIndex | null;
  read: Read;
  disallowed?: string[];
  inputs?: Inputs;
  /** What the project's conditions compare each attribute with already */
  values?: Record<string, unknown[]>;
  /** The definition that they are of */
  self?: { type: string; key: string };
}

/** What a schema's own conditions can read besides: the fields of the value it is about */
export type Inputs = Record<string, Schema>;

/** The fields that conditions at a place can read, which only those within a schema can */
export function useInputs(at: Path): Inputs | undefined {
  const { detail } = useShown();
  const read = useRead();
  const readOther = useReader(useLocate()(at).definition.set);
  if (detail.type !== "schema") return undefined;
  const end = at.findIndex((part) => part === "mutations" || part === "issues");
  const schema = read(at.slice(0, end)) as Schema | undefined;
  return Object.fromEntries(
    listProperties(schema, readOther).map((path) => [
      path,
      getPropertySchema(schema, path.split("."), readOther) || {},
    ]),
  );
}

export interface ConditionsPlace {
  at: Path;
  /** Whether it has to say who, so that without any condition it is everyone */
  everyone?: boolean;
  label?: string;
  children?: React.ReactNode;
}

/** Conditions, changed as they are read: as an expression, or as rows where that is chosen */
export function ConditionsControl(props: ConditionsPlace) {
  const { label = "conditions" } = props;
  const whose = useWhose(props.at);
  const field = useField(props.at);
  const [open, setOpen] = React.useState(false);
  // What the first condition is about, where that was chosen already
  const [subject, setSubject] = React.useState<string>();
  const [caret, setCaret] = React.useState<number>();
  // What is typed has yet to become conditions, so what is known of them is about earlier ones
  const [isAhead, setAhead] = React.useState(false);
  const { index } = useCatalogIndex(useShown().setKey);
  const { settings, inputs } = useConditionSettings(props.at);
  const read = useRead();
  const rowAt = props.at.slice(0, -1);
  const isInNew = React.useContext(NewContext);
  useOpened(props.at, (hint) => {
    setSubject(hint);
    setOpen(true);
  });

  // Said in the words of whoever wrote it, and not at all while they are still at it
  const unfinished =
    typeof field.value === "string"
      ? tellFinding(checkExpression(field.value, { index, inputs }, settings)[0])
      : isFinished(readConditions(field.value, {}))
        ? undefined
        : "What to compare it with is not said yet.";
  const isWriting = open && (isAhead || unfinished !== undefined);
  useWriting(isWriting);

  if (field.value === undefined && !props.children && !open) {
    return (
      <AddButton className="-ml-1.5" onClick={() => setOpen(true)}>
        Add {label}
      </AddButton>
    );
  }

  return (
    <EditArea
      label={`Edit ${label}${whose}`}
      // In a row there is little beside them, and a definition's own have a box to press
      hasPencil={props.at.length > 1}
      field={{
        ...field,
        // Its frame marks it for as long as it is open
        changed: field.changed && !open,
        problems: isWriting
          ? []
          : unfinished && field.changed
            ? [{ code: "unfinished", message: unfinished }]
            : field.problems,
      }}
      open={open}
      setOpen={(next, event) => {
        setOpen(next);
        setSubject(undefined);
        setCaret(event && getPressedAt(event));
      }}
      onDone={isInNew ? () => openNext(rowAt, (read(rowAt) || {}) as Value) : undefined}
      editor={() => (
        <ConditionsEditor
          at={props.at}
          field={field}
          everyone={props.everyone}
          subject={subject}
          caret={caret}
          setAhead={setAhead}
        />
      )}
    >
      {props.children}
    </EditArea>
  );
}

/** How a project writes conditions, and within a schema, what they can read besides */
function useConditionSettings(at: Path) {
  const config = useConfig();
  const inputs = useInputs(at);
  const isOfSchema = inputs !== undefined;
  const settings = React.useMemo(
    (): WriteSettings => ({
      namespaceCharacter: config?.namespaceCharacter,
      input: isOfSchema,
      conditionExpressions: config?.conditionExpressions,
    }),
    [config, isOfSchema],
  );
  return { config, inputs, settings };
}

export function ConditionsEditor(props: {
  at: Path;
  field: Field;
  everyone?: boolean;
  subject?: string;
  caret?: number;
  setAhead?: (isAhead: boolean) => void;
}) {
  const { field, everyone, subject } = props;
  const { setKey, detail: self } = useShown();
  const { index } = useCatalogIndex(setKey);
  const read = useReader(field.definition.set);
  const { config, inputs, settings } = useConditionSettings(props.at);
  const [view] = useConditionView();
  const values = useComparedValues(true, config?.environments || [], setKey);
  const project = { index, read, inputs, values, self, disallowed: config?.disallowOperators };
  const write = (value: unknown, step?: string) =>
    field.set(value ?? (everyone ? "*" : undefined), step);
  // How it was written to begin with, whatever it has become since
  const origin = field.original ?? undefined;
  const hasText = hasExpression(field.value, settings);
  // Text that cannot be read has no parts to show as rows
  const isUnread = typeof field.value === "string" && isBroken(field.value, settings);

  const foot = (finding?: Finding, fix?: () => void) => (
    <div className="edit-foot flex min-h-8 items-center justify-between gap-3 text-xs leading-4">
      {finding ? (
        <p
          role="alert"
          data-problem=""
          className="min-w-0 py-1.5 text-danger [overflow-wrap:anywhere]"
        >
          <Message>{tellFinding(finding)!}</Message>
          {finding.fix && (
            <>
              {" Did you mean "}
              <button type="button" onClick={fix} className={`font-mono ${FIX_CLASS}`}>
                {finding.fix.name}
              </button>
              ?
            </>
          )}
          {finding.missing && (
            <>
              {" "}
              <button
                type="button"
                onClick={() =>
                  openCreate({
                    type: finding.missing!.type,
                    name: finding.missing!.key,
                    setKey,
                    onCreated: () => openAt(props.at),
                  })
                }
                className={FIX_CLASS}
              >
                Create it
              </button>
            </>
          )}
        </p>
      ) : view === "expression" && !hasText ? (
        <p className="py-1.5 text-faint">These have no expression form.</p>
      ) : (
        <p className="text-faint pointer-coarse:invisible">
          <kbd className="font-sans">{isMac() ? "⌘↵" : "Ctrl ↵"}</kbd> when done
        </p>
      )}
      <ConditionViewToggle />
    </div>
  );
  if (isUnread || (view === "expression" && hasText)) {
    return (
      <ExpressionEditor
        value={field.value}
        origin={origin}
        empty={everyone ? "*" : undefined}
        write={write}
        names={project}
        settings={settings}
        start={subject && describeStart(subject)}
        caret={props.caret}
        setAhead={props.setAhead}
        placeholder={inputs ? "Always, until you say when" : "Everyone, until you say who"}
        foot={foot}
      />
    );
  }
  return (
    <div className="edit-frame">
      <TreeEditor
        value={field.value}
        origin={origin ?? field.value}
        write={write}
        everyone={everyone}
        project={project}
        settings={settings}
        subject={subject}
      />
      {foot()}
    </div>
  );
}

const FIX_CLASS =
  "cursor-pointer rounded-sm text-text underline decoration-line underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent";

const isBroken = (value: string, settings: WriteSettings) =>
  checkExpression(value, { index: null }, settings).length > 0;

interface EditorProps {
  value: unknown;
  origin: unknown;
  write: (value: unknown, step?: string) => void;
  everyone?: boolean;
  project: Project;
  settings: WriteSettings;
  subject?: string;
}

function hasExpression(value: unknown, settings: EditorProps["settings"]) {
  return (
    value === undefined ||
    toExpression(expandTree(value, settings), settings.namespaceCharacter) !== undefined
  );
}

/** Changes a node by its id, or takes it out */
type Change = (id: number, change: (node: ConditionNode) => ConditionNode | undefined) => void;

function TreeEditor(props: EditorProps) {
  const { value, origin, settings, project } = props;
  const [state, setState] = React.useState(() => ({
    root: props.subject
      ? addTo(
          readConditions(value, settings),
          undefined,
          createLeaf(getFirstCondition(props.subject, project)),
        )
      : readConditions(value, settings),
    value,
  }));
  // Changed from elsewhere, as by taking a step back
  if (!equal(state.value, value)) setState({ root: readConditions(value, settings), value });
  const [adding, setAdding] = React.useState<number>();
  const { root } = state;

  function put(next: ConditionNode | undefined, step?: string) {
    const written = writeConditions(next, origin, settings) ?? (props.everyone ? "*" : undefined);
    setState({ root: next, value: written });
    props.write(written, step);
  }
  const change: Change = (id, update) => root && put(replaceNode(root, id, update), `node ${id}`);
  const lift = (id: number) => root && put(moveOut(root, id));
  const add = (group: number | undefined, subject: string) => {
    setAdding(undefined);
    put(addTo(root, group, createLeaf(getFirstCondition(subject, project))));
  };
  const parts = { change, lift, add, project, adding, setAdding };

  return (
    <div className="min-w-0 space-y-1.5 text-ui">
      {!root ? (
        <p className="leading-6 text-text">{project.inputs ? "Always" : "Everyone"}</p>
      ) : (
        <Item node={root} parts={parts} isRoot />
      )}
      {!(root?.type === "group" && root.operator !== "not") && (
        <AddCondition project={project} onAdd={(subject) => add(undefined, subject)}>
          {root ? "Add condition" : project.inputs ? "Only when" : "Only for some"}
        </AddCondition>
      )}
    </div>
  );
}

interface Parts {
  change: Change;
  /** Puts a node beside the group it is in */
  lift: (id: number) => void;
  add: (group: number, subject: string) => void;
  project: Project;
  /** The group whose next condition is being chosen */
  adding?: number;
  setAdding: (group: number | undefined) => void;
}

function Item(props: {
  node: ConditionNode;
  parts: Parts;
  isRoot?: boolean;
  /** In a group that is itself in another one */
  isNested?: boolean;
}) {
  const { node, parts, isRoot, isNested } = props;
  if (node.type === "leaf") return <Row node={node} parts={parts} isNested={isNested} />;
  if (node.operator !== "not") return <Group node={node} parts={parts} isRoot={isRoot} />;

  // What it negates holds together, so more than one of them reads as a group of its own
  return (
    <div className="flex min-w-0 items-start gap-2">
      <button
        type="button"
        data-tip="Remove “not”"
        onClick={() => parts.change(node.id, negate)}
        className={CONNECTOR_CLASS}
      >
        not
      </button>
      <div className="min-w-0 flex-1">
        {node.children.length === 1 ? (
          <Item node={node.children[0]} parts={parts} />
        ) : (
          <Group node={node} parts={parts} />
        )}
      </div>
    </div>
  );
}

const CONNECTOR_CLASS =
  "caption -mx-1 cursor-pointer rounded px-1 leading-6 outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent";

/** One row for each condition, joined by a word that a press turns into the other one */
function Group(props: { node: GroupNode; parts: Parts; isRoot?: boolean }) {
  const { node, parts, isRoot } = props;
  const isAny = node.operator === "or";
  // One by itself is joined to nothing, and stands where it is read
  const isAlone = node.children.length === 1;
  const toggle = () =>
    parts.change(node.id, (group) => {
      const { operator, children } = group as GroupNode;
      return operator === "not"
        ? changeNode(group as GroupNode, { children: [createGroup("or", children)] })
        : changeNode(group as GroupNode, { operator: operator === "or" ? "and" : "or" });
    });

  return (
    <div className={isRoot ? "min-w-0" : "min-w-0 border-l border-edge pl-2.5 sm:pl-3"}>
      <ol className="min-w-0 space-y-1.5">
        {node.children.map((child, index) => (
          <GroupItem
            key={child.id}
            canMove={!isAlone}
            onMove={(from, to) =>
              parts.change(node.id, (group) =>
                changeNode(group as GroupNode, {
                  children: moveItem((group as GroupNode).children, from, to),
                }),
              )
            }
          >
            <span className={isAlone ? "hidden" : "w-7 shrink-0"}>
              {index > 0 && (
                <button
                  type="button"
                  data-tip={isAny ? "Ask for all of them" : "Ask for any of them"}
                  onClick={toggle}
                  className={CONNECTOR_CLASS}
                >
                  {isAny ? "or" : "and"}
                </button>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <Item node={child} parts={parts} isNested={!isRoot} />
            </div>
          </GroupItem>
        ))}
      </ol>
      <AddCondition
        key={String(parts.adding === node.id)}
        initiallyOpen={parts.adding === node.id}
        project={parts.project}
        onAdd={(subject) => parts.add(node.id, subject)}
        className={`mt-1 ${isAlone ? "" : "sm:ml-9"}`}
      >
        {isRoot ? "Add condition" : isAny ? "Or" : "And"}
      </AddCondition>
    </div>
  );
}

/** One of a group, taken between the word that joins it and what it says */
function GroupItem(props: {
  canMove: boolean;
  onMove: (from: number, to: number) => void;
  children: React.ReactNode;
}) {
  const { item, grip } = useSortable({
    label: "this condition",
    onMove: props.onMove,
    look: "loose",
  });
  return (
    <li {...item} className="relative flex min-w-0 items-start gap-1.5 rounded sm:gap-2">
      {props.canMove && <Grip {...grip} className="left-5 sm:left-[1.375rem]" />}
      {props.children}
    </li>
  );
}

function AddCondition(props: {
  project: Project;
  onAdd: (subject: string) => void;
  initiallyOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={props.className}>
      <Picker
        label="Find an attribute, segment or feature"
        options={listSubjects(props.project)}
        onChoose={props.onAdd}
        initiallyOpen={props.initiallyOpen}
        className="-ml-1.5 inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text pointer-coarse:h-10"
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        {props.children}
      </Picker>
    </div>
  );
}

const SUBJECT_KINDS = ["attribute", "segment", "feature", "variable"] as const;
type SubjectKind = (typeof SUBJECT_KINDS)[number] | "input";

const subjectLists = new WeakMap<CatalogIndex, Option[]>();
const segmentsFirst = new WeakMap<Option[], Option[]>();

/** The same for whoever a rule is for, which is mostly said by a segment */
export function getAudiences(index: CatalogIndex | null): Option[] {
  const subjects = getSubjects(index);
  let audiences = segmentsFirst.get(subjects);
  if (!audiences) {
    const rank = ({ kind }: Option) => (kind === "segment" ? 0 : 1);
    audiences = [...subjects].sort((left, right) => rank(left) - rank(right));
    segmentsFirst.set(subjects, audiences);
  }
  return audiences;
}

/** Everything that conditions of a definition can be about, which is not itself */
function listSubjects({ index, inputs, self }: Project): Option[] {
  const subjects = getSubjects(index, inputs);
  const own = `${self?.type}:${self?.key}`;
  return subjects.some(({ value }) => value === own)
    ? subjects.filter(({ value }) => value !== own)
    : subjects;
}

/** Everything a condition can be about, named by its kind and key */
export function getSubjects(index: CatalogIndex | null, inputs?: Inputs): Option[] {
  if (inputs) {
    // What the value has itself comes before anything around it
    return [
      ...Object.entries(inputs).map(
        ([path, schema]): Option => ({
          value: `input:${path}`,
          label: path,
          detail: getTitle(schema) ?? "field",
          kind: "schema",
        }),
      ),
      ...getSubjects(index),
    ];
  }
  if (!index) return [];
  let options = subjectLists.get(index);
  if (!options) {
    options = SUBJECT_KINDS.flatMap((kind) =>
      index.entities[kind]
        .filter((entity) => !entity.archived)
        .map(({ key, description }) => ({
          value: `${kind}:${key}`,
          label: key,
          detail: description,
          kind,
        })),
    );
    subjectLists.set(index, options);
  }
  return options;
}

function getTitle(schema: Schema) {
  const title = isObject(schema.annotations) ? schema.annotations.title : undefined;
  return typeof title === "string" && title ? `field, ${title}` : undefined;
}

function splitSubject(subject: string): [SubjectKind, string] {
  const at = subject.indexOf(":");
  return [subject.slice(0, at) as SubjectKind, subject.slice(at + 1)];
}

/** What is known of a subject's type, before its definition is here */
function getKnownSchema({ index, inputs }: Project, kind: SubjectKind, key: string) {
  if (kind === "input") return inputs?.[key];
  const entity = index?.entities[kind].find((each) => each.key === key);
  return (
    entity && { type: entity.attributeType ?? entity.variableType, format: entity.attributeFormat }
  );
}

/** A condition about a subject with as much of it said as is likely meant */
function getFirstCondition(subject: string, project: Project): string | Value {
  const [kind, key] = splitSubject(subject);
  if (kind === "segment") return key;
  if (kind === "feature") return { feature: key };
  const valueKind = getValueKind(getKnownSchema(project, kind, key));
  const [operator] = getOperators(valueKind, project.disallowed);
  return {
    [kind]: key,
    operator,
    ...(valueKind === "boolean" ? { value: true } : takesList(operator) ? { value: [] } : {}),
  };
}

/**
 * The conditions of a rule that is about a subject, as far as choosing it says them. Without what
 * to compare it with they are a problem until that is said, rather than everyone in the meantime.
 */
export function startConditions(
  subject: string,
  index: CatalogIndex | null,
  { view, inputs, ...settings }: WriteSettings & { view: ConditionView; inputs?: Inputs },
) {
  if (subject === "*") return { conditions: "*", isWhole: true };
  const leaf = createLeaf(getFirstCondition(subject, { index, inputs, read: () => undefined }));
  const isWhole = isComplete(leaf);
  return {
    conditions: isWhole
      ? writeConditions(leaf, undefined, settings)
      : view === "expression"
        ? describeStart(subject)
        : leaf.value,
    isWhole,
  };
}

/** The conditions of a rule that was typed right away, which it goes on from while unfinished */
export function startTyped(typed: string, settings: WriteSettings) {
  return {
    conditions: fromText(typed, undefined, settings),
    isWhole: compile(typed, settings).errors.length === 0,
  };
}

/** What an expression about a subject starts with */
function describeStart(subject: string) {
  // Typed as one, as far as it goes
  if (isExpression(subject)) return subject;
  const [kind, key] = splitSubject(subject);
  return kind === "attribute" || kind === "segment" ? key : `${kind}('${key}')`;
}

/** What a comparison is about: its kind, its definition, and the schema of what it reads there */
function describeSubject(value: string | Value, project: Project) {
  const { read } = project;
  if (typeof value === "string") return { kind: "segment" as const, key: value, name: value };
  if (typeof value.attribute === "string") {
    const [key, ...path] = value.attribute.split(".");
    const own = (read("attribute", key) ?? getKnownSchema(project, "attribute", key)) as Schema;
    return {
      kind: "attribute" as const,
      key,
      name: value.attribute,
      root: own,
      schema: getPropertySchema(own, path, read),
      path: path.join("."),
    };
  }
  if (typeof value.variable === "string") {
    const path = Array.isArray(value.path) ? value.path.map(String) : toParts(value.path);
    const feature = typeof value.feature === "string" ? value.feature : undefined;
    const root = feature
      ? (read("feature", feature)?.variablesSchema as Record<string, Schema>)?.[value.variable]
      : ((read("variable", value.variable) ??
          getKnownSchema(project, "variable", value.variable)) as Schema);
    return {
      kind: feature ? ("feature" as const) : ("variable" as const),
      key: feature ?? value.variable,
      name: feature ? `${feature} › ${value.variable}` : value.variable,
      root,
      schema: getPropertySchema(root, path, read),
      path: path.join("."),
    };
  }
  if (typeof value.feature === "string") {
    return { kind: "feature" as const, key: value.feature, name: value.feature };
  }
  const input = String(value.input ?? "");
  const schema = getKnownSchema(project, "input", input);
  return { kind: "input" as const, key: input, name: input, root: undefined, schema, path: "" };
}

const toParts = (path: unknown) => (typeof path === "string" && path ? path.split(".") : []);

const SUBJECT_CLASS =
  "inline-flex max-w-full cursor-pointer items-center rounded bg-raised px-1.5 py-0.5 font-mono text-xs leading-5 text-text outline-none transition-colors hover:bg-accent-surface hover:text-primary focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-accent-surface";

/** Which kind of thing a name is of. A field of the value itself says so, as it does when read. */
function SubjectMark(props: { kind: SubjectKind }) {
  return props.kind === "input" ? (
    <span className="mr-1 font-sans text-faint">field</span>
  ) : (
    <KindIcon kind={props.kind} className="mr-1.5 h-3.5 w-3.5 shrink-0 text-faint" />
  );
}

/** One condition: what it is about, how that is compared, and with what */
function Row(props: { node: LeafNode; parts: Parts; isNested?: boolean }) {
  const { node, parts } = props;
  const { project, change } = parts;
  const { value } = node;
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const subject = describeSubject(value, project);
  const put = (next: string | Value) =>
    change(node.id, (leaf) => changeNode(leaf as LeafNode, { value: next }));
  const comparison = typeof value === "string" ? undefined : value;
  const isState = subject.kind === "feature" && comparison?.variable === undefined;
  const canReadOther =
    comparison?.operator !== undefined &&
    !takesNothing(String(comparison.operator)) &&
    !takesPattern(String(comparison.operator));
  const readsOther = isObject(comparison?.valueFrom);

  return (
    <div className="group/row flex min-w-0 items-start gap-1">
      <span
        ref={ref}
        className="inline-flex min-h-6 min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1"
      >
        <Picker
          label="Find an attribute, segment or feature"
          options={listSubjects(project)}
          chosen={[`${subject.kind}:${subject.key}`]}
          onChoose={(next) => {
            if (next !== `${subject.kind}:${subject.key}`) put(getFirstCondition(next, project));
          }}
          className={SUBJECT_CLASS}
        >
          <SubjectMark kind={comparison?.variable !== undefined ? "variable" : subject.kind} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{subject.name}</span>
        </Picker>
        {subject.kind === "feature" && (
          <FeatureState value={comparison!} project={project} onChange={put} />
        )}
        {comparison && !isState && (
          <>
            {getValueKind(subject.root) === "object" && (
              <PropertyPicker
                path={subject.path || ""}
                options={listProperties(subject.root, project.read)}
                onChoose={(path) =>
                  put(
                    comparison.attribute !== undefined
                      ? { ...comparison, attribute: `${subject.key}.${path}`, value: undefined }
                      : { ...comparison, path, value: undefined },
                  )
                }
              />
            )}
            <OperatorPicker
              value={comparison}
              schema={subject.schema}
              project={project}
              onChange={(next) => {
                put(next);
                goOnToOperand(ref);
              }}
            />
            <span data-operand="" className="contents">
              {readsOther ? (
                <OtherSide value={comparison} project={project} onChange={put} />
              ) : (
                <Operand
                  value={comparison}
                  schema={subject.schema}
                  project={project}
                  onChange={put}
                  autoFocus={node.isNew || !isComplete(node)}
                />
              )}
            </span>
          </>
        )}
      </span>
      {/* The menu is last, as it comes up where the pencil was pressed */}
      <span className="ml-auto flex shrink-0">
        <button
          type="button"
          aria-label="Remove this condition"
          data-tip="Remove"
          onClick={() => change(node.id, () => undefined)}
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
        <ActionMenu
          label="More for this condition"
          align="right"
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
          actions={[
            { label: "Say the opposite", run: () => change(node.id, negate) },
            {
              label: "Or something else",
              detail: "Asks for this or another condition",
              run: () => {
                const group = createGroup("or", [node]);
                parts.setAdding(group.id);
                change(node.id, () => group);
              },
            },
            props.isNested && {
              label: "Move out of its group",
              run: () => parts.lift(node.id),
            },
            canReadOther && {
              label: readsOther
                ? "Compare with a value"
                : `Compare with ${project.inputs ? "another field" : "an attribute"}`,
              run: () => {
                const rest = omit(comparison!, "value", "valueFrom");
                put(readsOther ? rest : { ...rest, valueFrom: { attribute: "" } });
              },
            },
          ]}
        />
      </span>
    </div>
  );
}

/** From how it is compared to what with, which is said next, where that was chosen with a key */
function goOnToOperand(row: React.RefObject<HTMLElement | null>) {
  if (getLastKey() === undefined) return;
  window.setTimeout(() => focusFirst(row.current?.querySelector("[data-operand]")));
}

function PropertyPicker(props: {
  path: string;
  options: string[];
  onChoose: (path: string) => void;
}) {
  return (
    <Picker
      label="Find a property"
      options={props.options.map((value) => ({ value }))}
      chosen={[props.path]}
      create={(typed) => `Use ${typed}`}
      onChoose={props.onChoose}
      className={`${INLINE_BUTTON_CLASS} font-mono text-xs leading-6 ${props.path ? "text-text" : "text-faint"}`}
    >
      {props.path || "property"}
    </Picker>
  );
}

/** Whether a feature is on, which variation it gives, or one of its variables */
function FeatureState(props: { value: Value; project: Project; onChange: (value: Value) => void }) {
  const { value, project, onChange } = props;
  const feature = String(value.feature);
  const summary = project.index?.entities.feature.find(({ key }) => key === feature);
  if (value.variable !== undefined) return null;

  const chosen =
    value.variation !== undefined
      ? `variation:${String(value.variation)}`
      : value.enabled === false
        ? "disabled"
        : "enabled";
  const options: Option[] = [
    { value: "enabled", label: "is enabled" },
    { value: "disabled", label: "is disabled" },
    ...(summary?.variationValues || []).map((variation) => ({
      value: `variation:${variation}`,
      label: variation,
      detail: "has this variation",
    })),
    ...(summary?.variableKeys || []).map((variable) => ({
      value: `variable:${variable}`,
      label: variable,
      detail: "compare its variable",
    })),
  ];

  return (
    <Picker
      label="What to ask of it"
      options={options}
      chosen={[chosen]}
      onChoose={(next) => {
        const [what, ...rest] = next.split(":");
        const name = rest.join(":");
        if (what === "variation") onChange({ feature, variation: name });
        else if (what === "variable") onChange({ feature, variable: name, operator: "equals" });
        else onChange(what === "disabled" ? { feature, enabled: false } : { feature });
      }}
      className={`${INLINE_BUTTON_CLASS} text-xs leading-6 text-muted`}
    >
      {value.variation !== undefined ? (
        <>
          {value.enabled === false ? "is disabled with variation" : "has variation"}
          <code className="font-mono text-text">{String(value.variation)}</code>
        </>
      ) : value.enabled === false ? (
        "is disabled"
      ) : (
        "is enabled"
      )}
    </Picker>
  );
}

function OperatorPicker(props: {
  value: Value;
  schema: Schema | undefined;
  project: Project;
  onChange: (value: Value) => void;
}) {
  const { value, schema, project } = props;
  const operator = String(value.operator ?? "");
  const operators = getOperators(getValueKind(schema), project.disallowed);
  return (
    <Picker
      label="How to compare it"
      options={operators.map((each) => ({
        value: each,
        label: formatComparisonOperator(each),
        detail: OPERATOR_HINTS[each],
      }))}
      chosen={[operator]}
      onChoose={(next) => {
        const { value: operand, regexFlags, valueFrom, ...rest } = value;
        const adapted = adaptOperand(operand, operator, next);
        const isValueless = takesNothing(next);
        props.onChange({
          ...rest,
          operator: next as Operator,
          ...(valueFrom !== undefined && !isValueless && !takesPattern(next) ? { valueFrom } : {}),
          ...(adapted === undefined ? {} : { value: adapted }),
          ...(regexFlags !== undefined && takesPattern(next) ? { regexFlags } : {}),
        });
      }}
      className={`${INLINE_BUTTON_CLASS} text-xs leading-6 text-muted hover:text-text`}
    >
      {formatComparisonOperator(operator) || "compare"}
    </Picker>
  );
}

/** The value something is compared with, where its operator takes one */
function Operand(props: {
  value: Value;
  schema: Schema | undefined;
  project: Project;
  onChange: (value: Value) => void;
  autoFocus?: boolean;
}) {
  const { value, project, onChange, autoFocus } = props;
  const operator = String(value.operator ?? "");
  const schema = getOperandSchema(props.schema, operator, project.read);
  const put = (next: unknown) => onChange({ ...value, value: next });
  if (takesNothing(operator)) return null;

  if (takesPattern(operator)) {
    const flags = typeof value.regexFlags === "string" ? value.regexFlags : "";
    return (
      <span className="inline-flex min-w-0 max-w-full cursor-text rounded font-mono text-xs leading-6 text-emerald-700 focus-within:bg-surface focus-within:ring-1 focus-within:ring-accent">
        /
        <TypedText
          label="Pattern"
          placeholder="pattern"
          value={typeof value.value === "string" ? value.value : ""}
          onChange={put}
          autoFocus={autoFocus}
        />
        /
        <TypedText
          label="Flags of the pattern"
          value={flags}
          className="min-w-3"
          onChange={(next) => {
            const rest = omit(value, "regexFlags");
            const kept = next.replace(/[^a-z]/g, "");
            onChange(kept ? { ...rest, regexFlags: kept } : rest);
          }}
        />
      </span>
    );
  }
  if (takesList(operator)) {
    return (
      <PlainList
        label="values"
        schema={schema}
        items={Array.isArray(value.value) ? value.value : []}
        onChange={put}
        read={project.read}
        autoFocus={autoFocus}
      />
    );
  }
  return (
    <ValueInput
      label="Value"
      schema={schema}
      value={value.value}
      onChange={put}
      read={project.read}
      autoFocus={autoFocus && value.value === undefined}
    />
  );
}

/** Another attribute or variable that something is compared with, in place of a value */
function OtherSide(props: { value: Value; project: Project; onChange: (value: Value) => void }) {
  const { value, project, onChange } = props;
  const from = value.valueFrom as Value;
  const kind =
    from.variable !== undefined ? "variable" : from.input !== undefined ? "input" : "attribute";
  const key = String(from[kind] ?? "");
  return (
    <Picker
      label="Find what to compare it with"
      options={listSubjects(project).filter(({ kind }) => kind !== "segment" && kind !== "feature")}
      chosen={[`${kind}:${key}`]}
      initiallyOpen={!key}
      onChoose={(next) => {
        const [nextKind, nextKey] = splitSubject(next);
        onChange({ ...value, valueFrom: { [nextKind]: nextKey } });
      }}
      className={SUBJECT_CLASS}
    >
      <SubjectMark kind={kind} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {from.feature ? `${String(from.feature)} › ` : ""}
        {key || "choose"}
      </span>
    </Picker>
  );
}
