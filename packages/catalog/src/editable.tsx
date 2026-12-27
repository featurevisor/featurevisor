import * as React from "react";
import type { DatafileContent } from "@featurevisor/types";

import type { PartOf } from "./components/assertionParts";
import type { Command } from "./components/search";
import type { Base } from "./components/value";
import type { CatalogEntityType, EntityDetail } from "./types";

/** Where something stands in a definition, such as `["rules", "production", 0, "percentage"]` */
export type Path = readonly (string | number)[];

/** What stands in a list that has more to do with it than changing what it says */
export type Listed =
  | "rule"
  | "force"
  | "override"
  | "variation"
  | "variable"
  | "variableOverride"
  | "assertion"
  | "check"
  | "child"
  | "mutation"
  | "issue";

/** What a definition says about itself, a row each beside what it does */
export type Fact = "owner" | "tags" | "bucketBy" | "type" | "schema";

/**
 * Every place where editing joins the pages, with what it is told there. A place says what it
 * shows and where that is written. What changes it is only known to `editorial/`.
 */
export interface Places {
  /** Around the page that is open, for what floats over it */
  page: object;
  /** In the top bar, what of the project is not committed, and its page */
  uncommitted: object;
  changes: object;
  /** Around everything a definition's page shows, or a spec of its own on that page */
  definition: { detail: EntityDetail; setKey?: string };
  /** The definitions viewed last, among which those that are unsaved are kept */
  recent: { setKey?: string };
  /** After a list of definitions' other actions, for one more of them, or the one of a `name` */
  create: {
    type: CatalogEntityType;
    setKey?: string;
    subject?: { type: string; key: string };
    name?: string;
  };

  /** A definition's own key */
  key: object;
  /** After what can be done with a definition anyway */
  actions: object;
  /** Its file, as it is written */
  source: object;
  /** Beside a commit of its history, for having it as it was after that again */
  version: { commit: string };
  /** Around the facts, for one that is not there yet */
  facts: object;
  fact: { name: Fact; label: string };
  /**
   * The targets it is in, drawn again as what they select by is changed, with an `offer` of a way
   * into one where it is in none
   */
  targets: {
    targets: string[];
    draw: (targets: string[], offer?: React.ReactNode) => React.ReactNode;
  };
  /** Around its deadlines, and around one of them */
  deadline: { at: Path };
  /**
   * After the environments of a list, for all of the list in the one that is chosen. One `inRow` is
   * beside its name, where several are read one after another.
   */
  environment: { at: Path; inRow?: boolean };
  /** Beside the name of what is a press away, for whether anything there is unsaved */
  unsavedIn: { at: Path };

  /**
   * Words, such as a description. Where there are none, `offer` is a way to write some, which a row
   * can have come and go with it. Of something new, the place that is `next` is opened after it.
   */
  text: {
    at: Path;
    label: string;
    offer?: boolean | "with-row";
    block?: boolean;
    next?: Path;
  };
  /** What one of a list is called there, or is called `again` beside the place it has of its own */
  name: { at: Path; what: Listed; again?: boolean };
  /** Around one of a list, for its place in it and all that is to be done with it */
  row: { at: Path; what: Listed };
  /** Where a list ends, for one more, with what it is `to` where there are other lists */
  add: { at: Path; what: Listed; first?: boolean; to?: string };

  /** What the message of an issue has for its names */
  issueValues: { at: Path };
  /** Who something is for. With `everyone`, that is what having no condition means. */
  conditions: { at: Path; everyone?: boolean; label?: string };
  /** A rule's share of the users it matches */
  percentage: { at: Path; size?: "sm" | "md" };
  /** Whether a force entry gives the feature, by the place of that entry */
  enabled: { at: Path };
  /** The one variation a rule or a force entry gives, by the place of that rule or entry */
  variation: { at: Path };
  /**
   * How variations split people: a feature's own, or those of a rule. A `bare` one is the bar alone,
   * over rows that say the rest.
   */
  weights: { at: Path; bare?: boolean };
  /** The share of one variation, by its place in the list */
  weight: { at: Path };
  /**
   * What a variable is, or is set to, which `base` is what there is without. In a `cell` there is
   * only room for a short one.
   */
  value: { at: Path; label: string; cell?: boolean; base?: Base };
  /** The changes made to a value, one after another */
  mutation: { at: Path; base?: Base };
  /**
   * What some get of a value that others get their `base` of, by the place of the override that says
   * so, or of the row of a feature that says it `of` a variable. It is written whole or as changes,
   * and may be shown whole either way.
   */
  given: {
    at: Path;
    of?: string;
    label: string;
    value: unknown;
    base?: Base;
    isWhole: boolean;
    onWhole: (isWhole: boolean) => void;
    /** What stands in its corner, open or not */
    corner: React.ReactNode;
  };
  /**
   * Around all that a variation, a rule or a force entry says of one variable, by the place of that
   * row: its value there, and what some get instead
   */
  setting: { at: Path; name: string; defaultValue: unknown };
  /** What kind of values something takes, and all that it asks of them */
  type: { at: Path };
  structure: { at: Path };
  /**
   * A part `of` one situation of a spec, or of what is expected of it, by the place of its
   * assertion. A short one is `inLine` with others.
   */
  assertion: { at: Path; of: PartOf; label: string; inLine?: boolean };
  /** What else a part of it may say, beside its title */
  more: { at: Path; of: PartOf };
  /** What one check of an assertion says, where one that names no variable is of `ownerVariable` */
  check: { at: Path; ownerVariable?: string };
  /** What a target selects, and whom its datafiles are for */
  selection: object;
  /** Which schema each environment uses, for a schema that says so instead of rules */
  embed: object;
  /** What a variable is made of, for one that takes its value from others */
  composition: object;
  /** On the Query page, by the key of the saved query that is open there, if one is */
  query: { saved?: string; text: string; setKey?: string };
}

/**
 * What `featurevisor editor` adds. All of it is in `editorial/`, which a page loads
 * only from that command's server. Any other Catalog comes without the code, and shows what is
 * inside each place as it is.
 */
export interface Editorial {
  Provider: React.ComponentType<{ children: React.ReactNode }>;
  /** What the palette can do besides, or with something that was typed and is `missing` */
  getCommands: (setKey?: string, missing?: string) => Command[];
  /** The keys that only editing has, for the list of all of them */
  getShortcuts: () => Array<{ label: string; keys: string[] }>;
  controls: { [Kind in keyof Places]: React.ComponentType<Places[Kind] & Children> };
  /** A definition as its file has it now, with what the reader changed and has not saved */
  useDraft: (
    detail: EntityDetail | null,
    address: { type?: CatalogEntityType; key?: string; setKey?: string },
  ) => EntityDetail | null;
  /**
   * The same for a saved query, and what keeps more that is typed over it. Without a text for as
   * long as its file is still being read.
   */
  useQueryDraft: (
    key: string | null,
    setKey?: string,
  ) => { text?: string; change: (text: string) => void } | undefined;
  /**
   * Tells what was at a place before somebody began to type over it, for as long as they do, and
   * otherwise what is there
   */
  useSettled: () => <Value>(at: Path, value: Value) => Value;
  /** What a query evaluates with once what is unsaved is saved, where anything is */
  useUnsaved: (environments: Array<string | null>, setKey?: string) => Unsaved | undefined;
}

interface Named {
  type: CatalogEntityType;
  key: string;
}

export interface Unsaved {
  /**
   * By environment as they are asked for, and nothing where there is a problem with them. The last
   * ones stay until the next are here.
   */
  datafiles?: Map<string | null, DatafileContent>;
  /** Whether they are of what is unsaved right now */
  isReady: boolean;
  /** What is unsaved in them */
  definitions: Named[];
  /** What there is a problem with */
  wrong?: Named;
  /** What is unsaved and not in them, as its file changed as well */
  undecided: Named[];
}

interface Children {
  children?: React.ReactNode;
}

const EditorialContext = React.createContext<Editorial | undefined>(undefined);
/** Whether what is shown has been read, as nothing can be changed before that */
const ReadyContext = React.createContext(true);

export function EditorialProvider(props: { editorial?: Editorial; children: React.ReactNode }) {
  const { editorial, children } = props;
  if (!editorial) return children;
  return (
    <EditorialContext.Provider value={editorial}>
      <editorial.Provider>{children}</editorial.Provider>
    </EditorialContext.Provider>
  );
}

/** Whether definitions can be changed here, for what is shown only then */
export function useEditorial() {
  const isReady = React.useContext(ReadyContext);
  return useIsEditorial() && isReady;
}

/** The same, though it may have yet to be read */
export function useIsEditorial() {
  return React.useContext(EditorialContext) !== undefined;
}

const none: Editorial["getCommands"] = () => [];

/** Commands that only editing has, for the palette */
export const useEditorialCommands = () => React.useContext(EditorialContext)?.getCommands ?? none;

/** Keys that only editing has, for the list of them all */
export const useEditorialShortcuts = () => React.useContext(EditorialContext)?.getShortcuts() ?? [];

/** What is inside, or what changes it in its place. With nothing inside it is there only to edit. */
export function Editable<Kind extends keyof Places>(
  props: { kind: Kind } & Places[Kind] & Children,
) {
  const editorial = React.useContext(EditorialContext);
  const isReady = React.useContext(ReadyContext);
  const { kind, ...place } = props;
  // A file that cannot be read is put right in its source
  if (!editorial || (!isReady && kind !== "source")) return props.children;
  const Control = editorial.controls[kind] as React.ComponentType<object>;
  return <Control {...place} />;
}

/** Around what belongs to another definition, which is shown here and changed on its own page */
export function AsItIs(props: { children: React.ReactNode }) {
  return <EditorialContext.Provider value={undefined}>{props.children}</EditorialContext.Provider>;
}

/** Around what is only for reading until it is ready, and stays in place as it becomes so */
export function EditableWhen(props: { ready: boolean; children?: React.ReactNode }) {
  const isReady = React.useContext(ReadyContext) && props.ready;
  return <ReadyContext.Provider value={isReady}>{props.children}</ReadyContext.Provider>;
}

const asItIs: Editorial["useDraft"] = (detail) => detail;

/** The definition a page shows, which is a draft of it while it is edited */
export const useDraft: Editorial["useDraft"] = (detail, address) =>
  (React.useContext(EditorialContext)?.useDraft ?? asItIs)(detail, address);

const onlyRuns: Editorial["useQueryDraft"] = () => undefined;

/** The saved query that is open on the Query page, where what is typed there can be kept */
export const useQueryDraft: Editorial["useQueryDraft"] = (key, setKey) =>
  (React.useContext(EditorialContext)?.useQueryDraft ?? onlyRuns)(key, setKey);

const settled = <Value,>(_at: Path, value: Value) => value;
const alwaysSettled: Editorial["useSettled"] = () => settled;

/** For what goes by a text and has its field in it, which would be gone with what was typed */
export const useSettled: Editorial["useSettled"] = () =>
  (React.useContext(EditorialContext)?.useSettled ?? alwaysSettled)();

const nothingUnsaved: Editorial["useUnsaved"] = () => undefined;

/** The datafiles that a query of the Query page reads, with what is unsaved in them */
export const useUnsaved: Editorial["useUnsaved"] = (environments, setKey) =>
  (React.useContext(EditorialContext)?.useUnsaved ?? nothingUnsaved)(environments, setKey);
