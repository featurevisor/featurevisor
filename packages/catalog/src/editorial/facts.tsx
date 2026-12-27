import * as React from "react";

import { Icon } from "../components/icons";
import { MetaRowContext, OverviewMetaRow } from "../components/ui";
import { getStructure } from "../components/variables";
import type { Fact, Places } from "../editable";
import { getDeadlineLabel, getOwners } from "../metadata";
import type { CatalogEntityType, CatalogIndex, EntitySummary } from "../types";
import { useCatalog } from "../context/CatalogContext";
import { useCatalogIndex } from "../useCatalogIndex";
import { EditIcon } from "./icons";
import { ChangeMark } from "./marks";
import {
  type Action,
  ActionMenu,
  ADD_CLASS,
  ICON_BUTTON_CLASS,
  isOnlySettled,
  type Option,
  Picker,
  Problems,
  REMOVE_KEYS,
  WITH_ROW_CLASS,
} from "./parts";
import { getMetadataFields, getOwnerSchema } from "./metadataFields";
import { getChoices, getFirstValue, type Schema } from "./schemas";
import { getDisabledActions } from "./settings";
import { NO_SUCH } from "./shapes";
import { getLimitActions } from "./structureParts";
import {
  openAt,
  useChange,
  useConfig,
  useCurrentFile,
  useField,
  useShown,
  useTargets,
  valueOf,
} from "./state";
import { getTargetsNow, goesByTags, isSelectable } from "./targets";
import { getFreeName } from "./names";
import { NameInput } from "./texts";
import { equal, has, isObject, omit, type Value } from "./values";
import { DateInput } from "./valueInputs";

/** Which of its facts is being given for the first time */
const AddingContext = React.createContext<{
  adding?: Fact;
  start: (fact: Fact) => void;
  stop: () => void;
}>({ start: () => undefined, stop: () => undefined });

/** Metadata with a place of its own on the page */
const SHOWN_APART = ["owner", "deadlines"];

/** Facts each kind of definition can have, besides those it always has */
const TAGGED: CatalogEntityType[] = ["feature", "variable", "schema"];

const DAY = 24 * 60 * 60 * 1000;
/** Far enough from now to plan with, in the morning of a day */
const inDays = (days: number) =>
  `${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T09:00:00Z`;

/** Around what a definition says of itself, for whatever it does not say yet */
export function FactsControl(props: { children?: React.ReactNode }) {
  const { detail } = useShown();
  const { manifest } = useCatalog();
  const change = useChange();
  const { fields, isOpen } = getMetadataFields(useConfig());
  // Redrawn with each change, as it offers what is not there yet
  const { value: entity } = useField<Value>([]);
  const [adding, setAdding] = React.useState<Fact>();
  const [isNaming, setNaming] = React.useState(false);
  const context = React.useMemo(
    () => ({ adding, start: setAdding, stop: () => setAdding(undefined) }),
    [adding],
  );
  if (!entity) return props.children;

  const metadata = (isObject(entity.metadata) ? entity.metadata : {}) as Value;
  const deadlines = (isObject(metadata.deadlines) ? metadata.deadlines : {}) as Value;
  const types = Object.entries(manifest.projectConfig.deadlineTypes || {}).filter(
    ([type]) => !(type in deadlines),
  );
  const addDeadline = (type: string) => {
    change(["metadata", "deadlines", type], () => ({ by: inDays(30) }));
    openAt(["metadata", "deadlines", type, "by"]);
  };
  // Those the project names, and any other where it takes one
  const named = Object.keys(fields)
    .filter((name) => !SHOWN_APART.includes(name) && !has(metadata, name))
    .map(
      (name): Action => ({
        label: name,
        detail: fields[name].description as string | undefined,
        run: () => {
          change(["metadata", name], () => getFirstValue(fields[name], () => undefined));
          openAt(["metadata", name]);
        },
      }),
    );
  const addMetadata = {
    label: named.length > 0 ? "Something else" : "Metadata",
    run: () => setNaming(true),
  };
  const isGated = detail.type === "feature" || detail.type === "variable";

  const actions: Array<Action | false> = [
    detail.type === "attribute" &&
      !getStructure(entity) &&
      getLimitActions(entity as Schema, (key, initial) => {
        change([], (now) => ({ ...(now as Value), [key]: initial }));
        openAt(["structure"], key);
      }),
    getOwners(metadata).length === 0 && { label: "Owner", run: () => setAdding("owner") },
    TAGGED.includes(detail.type) &&
      !(entity.tags as unknown[] | undefined)?.length && {
        label: "Tags",
        run: () => setAdding("tags"),
      },
    types.length > 0
      ? {
          label: "Deadline",
          actions: types.map(([type, { description }]) => ({
            label: getDeadlineLabel(type),
            detail: description,
            run: () => addDeadline(type),
          })),
        }
      : !manifest.projectConfig.deadlineTypes && {
          label: "Deadline",
          run: () => addDeadline(getFreeName("review", Object.keys(deadlines))),
        },
    isGated &&
      entity.conditions === undefined && {
        label: "Root conditions",
        detail:
          detail.type === "feature"
            ? "What it needs before any rule counts, such as another feature"
            : "What it needs before any override counts, such as a feature",
        run: () => {
          change(["conditions"], () => "*");
          openAt(["conditions"]);
        },
      },
    ...(detail.type === "variable" && entity.conditions !== undefined
      ? getDisabledActions(entity, {
          label: "While its conditions are not met",
          update: (next) => change([], (now) => next(now as Value)),
          edit: () => openAt(["disabledValue"]),
        })
      : []),
    ...(detail.type === "test" ? [] : named),
    detail.type !== "test" && isOpen && addMetadata,
  ];

  return (
    <AddingContext.Provider value={context}>
      {/* With nothing said yet, it goes on where what a target selects ends */}
      <div className="has-[dl:empty]:not-first:-mt-5">
        {props.children}
        {isNaming ? (
          <span className="mt-2 flex pl-1 font-mono text-xs leading-6 text-text">
            <NameInput
              label="Name of the metadata"
              value=""
              taken={[...SHOWN_APART, ...Object.keys(metadata)]}
              onDone={(name) => {
                setNaming(false);
                if (!name) return;
                change(["metadata", name], () => "");
                openAt(["metadata", name]);
              }}
            />
          </span>
        ) : (
          <ActionMenu
            label="What it can say besides"
            actions={actions}
            className={`-ml-1.5 mt-2 ${ADD_CLASS}`}
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            Add a detail
          </ActionMenu>
        )}
      </div>
    </AddingContext.Provider>
  );
}

const AT: Record<Exclude<Fact, "type">, string[]> = {
  owner: ["metadata", "owner"],
  tags: ["tags"],
  bucketBy: ["bucketBy"],
  schema: ["schema"],
};

const ANY = "\u0000any";
const SEVERAL = "\u0000several";

/** Everything any definition of these kinds says of something, most said first */
function collect(
  index: CatalogIndex | null,
  types: CatalogEntityType[],
  pick: (entity: EntitySummary) => string[] | undefined,
): Option[] {
  const counts = new Map<string, number>();
  for (const type of types) {
    for (const entity of index?.entities[type] || []) {
      for (const each of pick(entity) || []) counts.set(each, (counts.get(each) || 0) + 1);
    }
  }
  return [...counts]
    .sort(([left, a], [right, b]) => b - a || left.localeCompare(right))
    .map(([value, count]) => ({
      value,
      detail: `${count} definition${count === 1 ? "" : "s"}`,
    }));
}

/** What a fact says, as the names in it, and how it is written with others in their place */
const VALUES: Record<
  Exclude<Fact, "type">,
  { read: (value: unknown) => string[]; write: (names: string[], before: unknown) => unknown }
> = {
  tags: {
    read: (value) => (Array.isArray(value) ? value.map(String) : []),
    write: (names) => (names.length > 0 ? names : undefined),
  },
  owner: {
    read: (value) => getOwners({ owner: value }),
    write: (names, before) =>
      names.length === 0
        ? undefined
        : names.length === 1 && !Array.isArray(before)
          ? names[0]
          : names,
  },
  bucketBy: {
    read: (value) =>
      isObject(value)
        ? (value.or as unknown[]).map(String)
        : Array.isArray(value)
          ? value.map(String)
          : value
            ? [String(value)]
            : [],
    write: (names, before) =>
      isObject(before) && names.length > 1
        ? { or: names }
        : names.length === 1
          ? names[0]
          : names.length === 0
            ? before
            : names,
  },
  schema: {
    read: (value) => (value ? [String(value)] : []),
    write: (names) => names[names.length - 1],
  },
};

/** A fact as it is read, with a list to choose from at the end of its line */
export function FactControl({ name, label, children }: Places["fact"] & React.PropsWithChildren) {
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const config = useConfig();
  const { adding, stop } = React.useContext(AddingContext);
  const isAdding = adding === name;
  const at = name === "type" ? ["type"] : AT[name];
  const field = useField(at);
  const [wantsSeveral, setWantsSeveral] = React.useState(false);
  React.useEffect(() => {
    if (children && isAdding) stop();
  });
  if (name === "type" || (!children && !isAdding)) return children;

  const { read, write } = VALUES[name];
  const names = read(field.value);
  const isAny = isObject(field.value);
  const metadataFields = getMetadataFields(config);
  const ownerSchema = getOwnerSchema(metadataFields, []);
  // One or several of them, where the project says which there are
  const namedOwners =
    getChoices(ownerSchema) ?? getChoices(ownerSchema.items as Schema | undefined);
  const options: Option[] =
    name === "tags"
      ? withUnused(
          config?.tags || [],
          collect(index, TAGGED, ({ tags }) => tags),
        )
      : name === "owner"
        ? withUnused(
            namedOwners?.map(String),
            collect(
              index,
              Object.keys(index?.entities || {}) as CatalogEntityType[],
              ({ owners }) => owners,
            ),
          )
        : name === "bucketBy"
          ? [
              ...(names.length > 1
                ? [
                    {
                      value: ANY,
                      label: isAny ? "all of them together" : "the first one there is",
                      detail: isAny ? "a bucket for each combination" : "of these, in their order",
                    },
                  ]
                : []),
              ...(index?.entities.attribute || [])
                .filter(({ archived }) => !archived)
                .map(({ key, description }) => ({ value: key, detail: description })),
            ]
          : (index?.entities.schema || []).map(({ key, description }) => ({
              value: key,
              detail: description,
            }));

  // Most have one owner, and one attribute that they are bucketed by. Another then takes its place,
  // rather than being there as well without anyone having meant that.
  const ownerType = name === "owner" && metadataFields.fields.owner && ownerSchema.type;
  const isList = name === "tags" || ownerType === "array";
  const canBeSeveral = name !== "schema" && ownerType !== "string";
  const isSeveral = canBeSeveral && (isList || wantsSeveral || names.length > 1);
  if (canBeSeveral && !isList && names.length === 1) {
    options.unshift({
      value: SEVERAL,
      label: "more than one",
      detail: "each that is chosen is added",
      isMode: true,
    });
  }

  function toggle(chosen: string) {
    if (chosen === ANY) return field.set(isAny ? names : { or: names });
    if (chosen === SEVERAL) return setWantsSeveral(!wantsSeveral);
    const next = !canBeSeveral
      ? [chosen]
      : names.includes(chosen)
        ? names.filter((each) => each !== chosen)
        : isSeveral
          ? [...names, chosen]
          : [chosen];
    // Where the project has a list of owners, one of them is a list as well
    field.set(ownerType === "array" && next.length > 0 ? next : write(next, field.value));
  }

  const end = (
    <>
      <ChangeMark
        field={field}
        was={read(field.original).join(isObject(field.original) ? " or " : ", ")}
      />
      <Picker
        label={PROMPTS[name]}
        tip={`Edit ${label.toLowerCase()}`}
        align="right"
        several={isSeveral}
        initiallyOpen={isAdding}
        options={options}
        chosen={wantsSeveral ? [...names, SEVERAL] : names}
        missing={
          name === "tags"
            ? NO_SUCH.tags
            : name === "owner" && namedOwners
              ? NO_SUCH.owners
              : undefined
        }
        onChoose={toggle}
        create={
          name === "owner" && !namedOwners
            ? (typed) => `Add ${typed}`
            : name === "bucketBy"
              ? (typed) => `Use ${typed}`
              : undefined
        }
        className={`!absolute right-0 top-0 bg-surface ${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
      >
        <EditIcon name="pencil" className="h-3.5 w-3.5" />
      </Picker>
      <div className="basis-full empty:hidden">
        <Problems field={field} />
      </div>
    </>
  );
  return (
    // With room at the end for the pencil, which what is chosen would be under otherwise
    <MetaRowContext.Provider value={{ className: "group/row relative pr-7", end }}>
      {children || (
        <OverviewMetaRow label={label}>
          <span className="text-faint">choose</span>
        </OverviewMetaRow>
      )}
    </MetaRowContext.Provider>
  );
}

const PROMPTS: Record<Exclude<Fact, "type">, string> = {
  tags: "Find a tag",
  owner: "Whose is it?",
  bucketBy: "Which attributes tell people apart?",
  schema: "Which schema says what it is?",
};

/** Those the project names, with the used ones first and none besides, or else all that are used */
function withUnused(named: string[] | undefined, used: Option[]): Option[] {
  if (!named) return used;
  return [
    ...used.filter(({ value }) => named.includes(value)),
    ...named
      .filter((name) => !used.some(({ value }) => value === name))
      .map((value) => ({ value })),
  ];
}

/** The targets it is in, going by its tags as they are now, and a way into one if it is in none */
export function TargetsControl(props: Places["targets"] & React.PropsWithChildren) {
  const { targets, draw } = props;
  const { detail } = useShown();
  const { definition, entry } = useCurrentFile();
  const selections = useTargets(definition.set);
  const { start } = React.useContext(AddingContext);
  const before = entry?.draft?.base.value ?? entry?.file?.value;
  const now = valueOf(entry);
  const { type, key } = detail;
  if (!selections || !before || !now || !isSelectable(type)) return props.children;

  const next = getTargetsNow(targets, selections, { type, key, before, now });
  if (next.length > 0 && equal(next, targets)) return props.children;
  const isTagged = Boolean((now.tags as unknown[] | undefined)?.length);
  return draw(
    next,
    goesByTags(selections) && !isTagged && (
      <button type="button" onClick={() => start("tags")} className={`-ml-1.5 ${ADD_CLASS}`}>
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a tag
      </button>
    ),
  );
}

/** A deadline, with its date and whether it was met a press away */
export function DeadlineControl({ at, children }: Places["deadline"] & React.PropsWithChildren) {
  const field = useField<Value>(at);
  const by = useField<string>([...at, "by"]);
  const [isDating, setDating] = React.useState(false);
  const deadline = field.value || {};
  const isDone = Boolean(deadline.done);
  const description = useField<string>([...at, "description"]);
  const [isDescribing, setDescribing] = React.useState(false);
  React.useEffect(() => {
    if (field.added) setDating(true);
  }, [field.added]);

  return (
    <div className="group/row relative">
      <ChangeMark field={field} className="!left-0" />
      {children}
      {isDating && (
        <p className="flex items-center gap-2 px-4 pb-3 text-xs text-muted">
          Due
          <DateInput
            label="When it is due"
            value={by.value}
            onChange={(next) => by.set(next, "date")}
          />
        </p>
      )}
      {isDescribing && (
        <textarea
          autoFocus
          rows={3}
          aria-label="Description of the deadline"
          value={description.value ?? ""}
          onChange={(event) => description.set(event.target.value || undefined, "text")}
          onBlur={() => !isOnlySettled() && setDescribing(false)}
          className="mx-4 mb-3 block w-[calc(100%-2rem)] resize-none rounded-md bg-surface p-2 text-ui leading-5 text-text outline-none ring-1 ring-accent max-sm:text-base"
        />
      )}
      <div className="absolute bottom-2 right-2 rounded-md bg-elevated">
        <ActionMenu
          label="More for this deadline"
          align="right"
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
          actions={[
            {
              label: isDone ? "Not done yet" : "Mark as done",
              run: () =>
                field.update((now) =>
                  isDone
                    ? omit(now || {}, "done")
                    : { ...now, done: `${new Date().toISOString().slice(0, 19)}Z` },
                ),
            },
            {
              label: isDating ? "Done with the date" : "Change the date",
              run: () => setDating(!isDating),
            },
            { label: "Describe it", run: () => setDescribing(true) },
            {
              label: "Delete",
              tone: "danger",
              keys: REMOVE_KEYS,
              run: () => field.set(undefined),
            },
          ]}
        />
      </div>
      <Problems field={field} />
    </div>
  );
}
