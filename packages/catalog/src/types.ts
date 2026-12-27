import type { EntityType, Test } from "@featurevisor/types";
import type { RolloutState } from "./rolloutState";
import type { CatalogStorageDescriptor } from "./storage";

/** Entity types with pages of their own. Saved queries are listed on the Query page instead. */
export type CatalogEntityType = Exclude<EntityType, "scenario" | "query">;
export type EntityPath =
  | "features"
  | "segments"
  | "attributes"
  | "targets"
  | "schemas"
  | "variables"
  | "tests";
export type GitProvider = "github" | "gitlab" | "bitbucket";
export type DevEditorId = "cursor" | "vscode";

export interface DevEditor {
  id: DevEditorId;
  label: string;
}

export interface LastModified {
  commit: string;
  author: string;
  timestamp: string;
}

/**
 * How far a feature is rolled out in one environment, as `[everyone, highest]` percentages. The
 * first is the share of users no narrower rule decides for, so 0 when only some contexts can get
 * it. The second is the largest share any rule gives the users it matches. Both count what the
 * features it depends on let through.
 */
export type Rollout = readonly [everyone: number, highest: number];

export interface EntitySummary {
  key: string;
  description?: string;
  archived?: boolean;
  deprecated?: boolean;
  promotable?: boolean;
  /** "enabled" is used by projects without environments, where rules are a flat list. */
  environmentStatus?: "production" | "other" | "disabled" | "enabled";
  environmentStatusEnvironment?: string;
  tags?: string[];
  targets?: string[];
  /** Features that depend on it, directly or through other segments, features and variables. */
  usedInFeatureCount?: number;
  /** Global variables that depend on it, directly or through other entities. */
  usedInVariableCount?: number;
  /**
   * Segments, attributes and schemas: features and variables using it, directly or not. Zero
   * means no feature or variable reaches it, even when an unused segment still refers to it.
   */
  usedByCount?: number;
  /**
   * What it refers to itself, as "type:key" for features, variables, segments and attributes.
   * Pages rebuild the dependency graph from these, so indirect use is never exported twice.
   */
  references?: string[];
  /** It depends on a deprecated feature, directly or through other entities. */
  dependsOnDeprecated?: boolean;
  environments?: string[];
  /** Environments whose rules or overrides come from another, for `inherited:` */
  inheritedEnvironments?: string[];
  /**
   * Features only: how far it is rolled out in each of the project's environments, in the
   * project's order, or once in a project without environments.
   */
  rollouts?: Rollout[];
  /** Features only: what it buckets by, in words, such as `userId and deviceId` */
  bucketBy?: string;
  variationValues?: string[];
  variableKeys?: string[];
  hasVariations?: boolean;
  hasVariables?: boolean;
  variableType?: string;
  /** Variables only: the default value told in short, for `readPieces` */
  defaultValue?: string[];
  isComposed?: boolean;
  hasTests?: boolean;
  testKind?: "feature" | "segment" | "variable" | "schema" | "scenario";
  testSubject?: string;
  /** How many cases a test comes to, or how many checks a scenario has */
  caseCount?: number;
  childCount?: number;
  /** Whole spec outcome only when current results cover every exact case identity. */
  testPassed?: boolean;
  /** Case coverage and provenance, including partial or absent report results. */
  testReportStatus?: string;
  attributeType?: string;
  /** Attributes only: the string format, such as date-time or semver. */
  attributeFormat?: string;
  /** Features: rules, force or exposure differ between environments. Any type: `versions` do. */
  environmentsDiffer?: boolean;
  /**
   * Only where each environment has a set of its own and does not have the same definition as the
   * others: a number for each environment, in the project's order. Environments share a number
   * when theirs is the same, a feature's rules and a variable's overrides aside. It is 0 where
   * there is none, and -1 where there was one until it was taken out there alone.
   */
  versions?: number[];
  /** Of those, the ones whose definition, or a change in it, is still to reach the last one */
  underway?: string[];
  /** Of those, the ones with a change of their own that a promotion would undo, rules included */
  undone?: string[];
  /** `versions` differ, and there is too little history to tell which of them is newer */
  unsure?: boolean;
  /**
   * What the definitions of environments other than the one shown say differently, of all that
   * lists filter and search by, each with the `environments` that say so.
   */
  elsewhere?: Array<Partial<EntitySummary>>;
  /** Authored names and values for search, as "kind:value" strings. */
  searchTerms?: string[];
  /** Owners from the definition's metadata. */
  owners?: string[];
  /** Deadlines from its metadata, each read with `decodeDeadline` in metadata.ts. */
  deadlines?: string[];
  /** The rest of its metadata, as "path=value" strings for filters and search. */
  metadataTerms?: string[];
  lastModified?: LastModified;
  /** The commit that first added its file at its current path, for sorting lists by it */
  created?: LastModified;
  href: string;
}

/** A query kept in the project's queries directory, as the Query page lists and runs it */
export interface SavedQuery {
  key: string;
  description?: string;
  query: string;
  owners?: string[];
}

export interface CatalogIndex {
  set: string;
  counts: Record<CatalogEntityType, number>;
  entities: Record<CatalogEntityType, EntitySummary[]>;
  /** The set's saved queries, in key order, when it keeps any */
  queries?: SavedQuery[];
}

/** What one of the project's sets comes to, so the page about them all reads no index of theirs */
export interface SetOverview {
  /** How many features are in each state where they end up, leaving archived ones out */
  rollouts: Record<RolloutState, number>;
  /** The last commit that changed the set */
  lastModified?: Pick<LastModified, "timestamp" | "author">;
}

/** What a Catalog is made of, in the order watch mode has it ready */
export type CatalogPart = "definitions" | "history" | "targets" | "datafiles";

export interface CatalogManifest {
  schemaVersion: string;
  generatedAt: string;
  router?: "hash" | "browser";
  storage?: CatalogStorageDescriptor;
  sets: boolean;
  setKeys: string[];
  projectConfig: {
    tags: string[];
    environments?: string[];
    /**
     * Each environment is a set of its own in the project, listed as promotions lead through them,
     * and the project asks for them to be shown as one with `catalogSetsAsEnvironments`.
     */
    environmentSets?: boolean;
    /** Environments that use another environment's lists where a definition leaves theirs out */
    inheritEnvironments?: Record<string, { from: string }>;
    /** Whether the project writes conditions as expressions, which offers that view of them */
    conditionExpressions?: boolean;
    /** Deadline types the project's metadataSchema declares, with what each one means */
    deadlineTypes?: Record<string, { description?: string }>;
    namespaceCharacter?: string;
  };
  /** Watch mode, where the Catalog is made again on every change to the project */
  dev?: {
    editors: DevEditor[];
    /** What it was made with. A later session shows it at once only when it would do the same. */
    signature?: string;
    /** What is still being read, which pages wait for rather than say there is none */
    pending?: CatalogPart[];
    /** A newer one is being made, and takes its place when it is done */
    updating?: boolean;
    /** Why making a newer one failed. This is the last that did not. */
    error?: string;
  };
  /** Present when the Catalog was exported with a `featurevisor test --json` report. */
  testReport?: {
    verification?: "current" | "stale" | "unverified";
    runner: string;
    passed: boolean;
    summary: Record<string, { passed: number; failed: number }>;
    hasCoverage: boolean;
    /** Authored cases across every set, and how many of them the report contains. */
    cases?: { executed: number; total: number };
  };
  links?: {
    provider?: GitProvider;
    repository?: string;
    source: string;
    /** Opens the provider's web editor on `branch`, where changes can be proposed. */
    edit?: string;
    /** Branch the source and edit links use. Absent when links point at the exported commit. */
    branch?: string;
    /** How the branch was found: an explicit option, origin's default or the checked out branch. */
    branchKind?: "configured" | "default" | "checkout";
    commit: string;
  };
  paths: {
    projectHistory: string;
    root?: string;
    sets?: Record<string, string>;
  };
  counts: Record<string, Record<CatalogEntityType, number>>;
  /** For a project that keeps sets apart, by set */
  setOverviews?: Record<string, SetOverview>;
}

export interface HistoryEntity {
  type: EntityType;
  key: string;
  set?: string;
  /** Where each environment has a set of its own, those a commit changed it in, unless in all */
  environments?: string[];
}

export interface HistoryEntry {
  commit: string;
  author: string;
  timestamp: string;
  subject?: string;
  entities: HistoryEntity[];
}

export interface HistoryPage {
  page: number;
  pageSize: number;
  totalPages: number;
  entries: HistoryEntry[];
  /** First page of a project's or a set's history only: every day with commits, oldest first */
  activity?: ActivityDay[];
}

/** A day of the whole history, so a chart of it needs no other page */
export type ActivityDay = [day: string, commits: number, definitions: number];

export interface TestReportResult {
  /** Where each environment has a set of its own, the one these results are from */
  environment?: string;
  verification?: "current" | "stale" | "unverified";
  passed: boolean;
  cases: Array<{
    id?: string;
    assertionKey?: string;
    assertionIndex?: number;
    caseIndex?: number;
    passed: boolean;
    errors: Array<{
      message: string;
      path?: Array<string | number>;
      expected?: unknown;
      actual?: unknown;
    }>;
  }>;
}

export interface EntityReference {
  type: CatalogEntityType;
  key: string;
}

/**
 * What one reference reads from a feature or global variable. Conditions keep their authored
 * leaf, so it renders exactly like the conditions themselves. Compositions read a value.
 */
export interface DependencyCheck {
  /** Same text as the matching entry in `locations`. */
  location: string;
  condition?: Record<string, unknown>;
  /** Set when the entity is what the condition's `valueFrom` reads, its other side. */
  side?: "other";
  compose?: { variable?: string; variation?: boolean };
}

/** A direct reference, with every place it is authored. */
export interface DirectDependency extends EntityReference {
  locations: string[];
  checks?: DependencyCheck[];
}

/** An entity reached only through others, with the shortest chain between the two. */
export interface IndirectDependency extends EntityReference {
  /** Entities between the two, ordered from the one that depends towards the one depended on. */
  via: EntityReference[];
}

/** One place in a definition that a promotion would change in the set it goes to */
export interface PromotionChange {
  /** Names on the way there, such as `["rules", "everyone", "percentage"]`, none for all of it */
  path: string[];
  /** What the set it goes to has there, and what it would have */
  current?: unknown;
  next?: unknown;
  /** The same entries in another order, which `current` and `next` name */
  order?: boolean;
  /** Whether it would undo what was changed there alone. Left out when history does not tell. */
  undoes?: boolean;
}

/** What a promotion from one set to the next would change in one definition */
export interface EntityPromotion {
  from: string;
  to: string;
  changes: PromotionChange[];
}

/** A definition in one environment, where each has a set of its own */
export interface EnvironmentDefinition {
  /**
   * What it says there, without what the Catalog shows for every environment at once, such as a
   * feature's rules. Left out when it is the same as in the environment shown.
   */
  entity?: Record<string, unknown>;
  sourcePath?: string;
  editLinks?: Partial<Record<DevEditorId, string>>;
  /** Tests only: the results from there */
  report?: TestReportResult;
}

export interface EntityDetail<T = Record<string, unknown>> {
  type: CatalogEntityType;
  key: string;
  entity: T;
  sourcePath?: string;
  editLinks?: Partial<Record<DevEditorId, string>>;
  lastModified?: LastModified;
  /**
   * Flat lists of related keys. Dependency lists include everything reached directly or
   * through other segments, features and variables, in both directions.
   */
  relationships?: Record<string, string[]>;
  /** Map properties whose source is a composed global variable, including string aliases. */
  composedSourceAliases?: string[];
  /** Effective getter type of a string composition source. */
  aliasSourceType?: string;
  tests?: Test[];
  /** Results from an optional test report, for test entities. */
  report?: TestReportResult;
  /** Rule keys observed during tests with `--coverage`, for features. */
  observedRules?: Array<{ environment: string | null; ruleKey: string }>;
  /** Override paths observed during tests with `--coverage`, for global variables. */
  observedOverrides?: Array<{ environment: string | null; path: string[] }>;
  /** Value after each global override when every selector matches, keyed by environment. */
  accumulationPreview?: Record<
    string,
    Array<{
      path: string[];
      value?: unknown;
      continues: boolean;
      skipped?: boolean;
      error?: string;
    }>
  >;
  /** Entities referring to this one directly, with every place they do. */
  usedBy?: DirectDependency[];
  /** Schemas only: for one that embeds, each schema it embeds, as written. */
  embeddedSchemas?: Record<string, Record<string, unknown>>;
  /** Attributes only: the conditions reading this attribute, by path and operator. */
  conditionValues?: Array<{
    path: string;
    operator: string;
    uses: number;
    values: unknown[];
    /**
     * What the attribute is compared with when the other side is read, not written: another
     * attribute, a variable or a feature's variable, in `valueFrom`'s shape.
     */
    reads?: unknown[];
    /** Entities comparing with each value, in the same order as values. */
    users?: Array<Array<{ type: "segment" | "feature" | "variable"; key: string }>>;
    /** Users left out of each value's list, in the same order as values. */
    moreUsers?: number[];
    moreValues?: number;
  }>;
  /**
   * Segments only: scenarios testing features or variables that use it, and segment specs of
   * segments that use it, each with the entities it is reached through.
   */
  relatedScenarios?: Array<{
    key: string;
    via: Array<{ type: "feature" | "variable" | "segment"; key: string }>;
  }>;
  environments?: string[];
  /** Where each environment has a set of its own: which one this is from, and what others have. */
  perEnvironment?: {
    /** The last environment that has the definition, which the rest of this detail is from */
    shown: string;
    /** As `versions` of its summary, also when every environment has the same one */
    versions: number[];
    others: Record<string, EnvironmentDefinition>;
    /** Changes an environment made for itself that a promotion would undo, by where it leads */
    undone?: EntityPromotion[];
  };
  historyPath?: string;
  /** Targets only: size of each environment's built datafile. */
  datafiles?: Array<{ environment: string | null; bytes: number; gzipBytes: number }>;
  /**
   * Targets only: features and variables in the datafile that require an entity in it, directly
   * or through segments, keyed "type:key".
   */
  contentRequiredBy?: Record<string, Array<{ type: "feature" | "variable"; key: string }>>;
  /**
   * Targets only: entities the Target holds only because something it selected depends on them,
   * keyed "type:key", with the chain from the selected entity that pulled each one in.
   */
  contentPulledIn?: Record<string, EntityReference[]>;
  /** While it is edited: what is saved of the entity, which is newer than all the rest here */
  saved?: EntityDetail["entity"];
}
