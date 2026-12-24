import * as React from "react";
import { Link, useParams } from "react-router-dom";

import { EmptyState, EntityKey, MarkdownContent } from "../../components/ui";
import {
  ConditionTree,
  SharedConditionView,
  ConditionViewToggle,
  useConditionViews,
} from "../../components/trees";
import { isNode, mutateEntries, walkSchemaNodes } from "../../components/schemaNodes";
import type { Node } from "../../components/schemaNodes";
import { MutationEntry } from "../../components/mutations";
import { useOptionalCatalog } from "../../context/CatalogContext";
import { getEntityRoute } from "../../entityTypes";
import { getEmbeddedByEnvironment } from "../../environmentInheritance";
import { RulePermalink, slugifyFragment, useEntityDetail, useScrollToHash } from "./shared";
import {
  EnvironmentCount,
  EnvironmentPills,
  useInheritEnvironments,
  useSelectedEnvironment,
} from "./environments";
import { compareEnvironments } from "../../environmentOrder";

/**
 * For a schema that embeds, the schema an environment embeds: its key, the
 * environment its entry comes from when inherited, and its definition as
 * written, which the page's detail carries.
 */
function useEmbeddedSchema(
  detail: ReturnType<typeof useEntityDetail>["detail"],
  environment: string | undefined,
): { environment: string; key?: string; inheritedFrom?: string; schema?: Node } | undefined {
  const inherit = useInheritEnvironments();
  if (!environment) return undefined;
  const [entry] = getEmbeddedByEnvironment((detail.entity as Node).embed, [environment], inherit);
  if (!entry?.key) return { environment };
  return { ...entry, schema: detail.embeddedSchemas?.[entry.key] as Node | undefined };
}

/** Which schema the selected environment embeds, linked, and where its entry comes from. */
function EmbeddedSchemaLine(props: {
  embedded: ReturnType<typeof useEmbeddedSchema>;
  what: "mutations" | "issues";
  /** Whether the schema it embeds has none to show. */
  empty: boolean;
  setKey?: string;
}) {
  const { embedded, setKey } = props;
  if (!embedded) return null;
  if (!embedded.key)
    return <p className="text-sm text-muted">{embedded.environment} embeds no schema.</p>;
  return (
    <p className="text-sm text-muted">
      {embedded.environment} embeds{" "}
      <Link
        to={getEntityRoute("schema", embedded.key, setKey)}
        className="font-mono text-primary hover:underline"
      >
        {embedded.key}
      </Link>
      {embedded.inheritedFrom ? `, as ${embedded.inheritedFrom} does` : ""}
      {props.empty
        ? `, which has no ${props.what} in ${embedded.environment}.`
        : `. These are its ${props.what}.`}
    </p>
  );
}

/** A schema node with its mutations or issues, and where it sits, such as `address` or `items[]`. */
interface EntryNode {
  path: string;
  node: Node;
}

/** How many entries a list holds, those nested under them included. */
function countNested(list: unknown, nested: string): number {
  return Array.isArray(list)
    ? list.reduce<number>(
        (count, entry) => count + 1 + (isNode(entry) ? countNested(entry[nested], nested) : 0),
        0,
      )
    : 0;
}

/** How many mutations or issues a node lists: its list, or at a schema's root its list per environment. */
function countEntries(entries: unknown, nested: "mutations" | "issues"): number {
  if (Array.isArray(entries)) return countNested(entries, nested);
  return isNode(entries)
    ? Object.values(entries).reduce<number>((count, list) => count + countNested(list, nested), 0)
    : 0;
}

/** Every node with mutations or issues, the root first, in the order the file writes them. */
export function getSchemaEntryNodes(schema: unknown): EntryNode[] {
  const found: EntryNode[] = [];
  walkSchemaNodes(schema, (node, _fieldPath, path) => {
    if (countEntries(node.mutations, "mutations") > 0 || countEntries(node.issues, "issues") > 0)
      found.push({ path, node });
  });
  return found;
}

/**
 * A root's mutations or issues for the selected environment, when it lists them
 * by environment: its own list, or the one of the environment it inherits from,
 * as the builder resolves it.
 */
function rootListFor(
  byEnvironment: Node | undefined,
  selected: string | undefined,
  inherit: ReturnType<typeof useInheritEnvironments>,
): { listFrom?: string; list: unknown[] } {
  const lists = (environment: string | undefined) =>
    !!byEnvironment &&
    !!environment &&
    Object.prototype.hasOwnProperty.call(byEnvironment, environment);
  const inherited = selected ? inherit?.[selected]?.from : undefined;
  const listFrom = lists(selected) ? selected : lists(inherited) ? inherited : undefined;
  const list = byEnvironment && listFrom ? byEnvironment[listFrom] : undefined;
  return { listFrom, list: Array.isArray(list) ? list : [] };
}

/** Where the selected environment's root list comes from, when not its own, or that it lists none. */
function RootListNote(props: {
  selected?: string;
  listFrom?: string;
  empty: boolean;
  what: "mutations" | "issues";
}) {
  const { selected, listFrom, what } = props;
  if (!selected || (listFrom === selected && !props.empty)) return null;
  return (
    <p className="text-sm text-muted">
      {listFrom && listFrom !== selected
        ? `${selected} uses the ${what} of ${listFrom}.`
        : `${selected} lists no ${what} at the root.`}
    </p>
  );
}

/** How many mutations the Mutations tab shows: in every environment's list, nested ones included. */
export function countSchemaMutations(
  schema: unknown,
  /** For a schema that embeds, the schemas it embeds, whose mutations its tab shows. */
  embedded?: Record<string, unknown>,
): number {
  if (isNode(schema) && schema.embed !== undefined)
    return Object.values(embedded || {}).reduce<number>(
      (count, other) => count + countSchemaMutations(other),
      0,
    );
  return getSchemaEntryNodes(schema).reduce(
    (count, { node }) => count + countEntries(node.mutations, "mutations"),
    0,
  );
}

/** How many issue entries the Issues tab shows, nested ones included. */
export function countSchemaIssues(schema: unknown, embedded?: Record<string, unknown>): number {
  if (isNode(schema) && schema.embed !== undefined)
    return Object.values(embedded || {}).reduce<number>(
      (count, other) => count + countSchemaIssues(other),
      0,
    );
  return getSchemaEntryNodes(schema).reduce(
    (count, { node }) => count + countEntries(node.issues, "issues"),
    0,
  );
}

function Changes(props: { mutate: unknown }) {
  const changes = mutateEntries(props.mutate);
  if (changes.length === 0) return <p className="text-muted">Changes nothing.</p>;
  return (
    <ul className="space-y-1.5">
      {changes.map(([path, value], index) => (
        <li key={index}>
          <MutationEntry path={path} value={value} />
        </li>
      ))}
    </ul>
  );
}

function Where(props: { path: string }) {
  return props.path ? (
    <span className="text-xs text-muted">
      at <code className="font-mono text-text">{props.path}</code>
    </span>
  ) : null;
}

function EntryCard(props: {
  id: string;
  title: string;
  path: string;
  description?: unknown;
  children: React.ReactNode;
}) {
  return (
    <section id={props.id} className="card group @container p-4">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-mono text-ui font-medium leading-6 text-text">
          <EntityKey value={props.title} />
        </h3>
        <RulePermalink targetId={props.id} />
        <Where path={props.path} />
      </div>
      {typeof props.description === "string" && props.description && (
        <div className="mb-3">
          <MarkdownContent value={props.description} quiet />
        </div>
      )}
      <div className="space-y-2.5">{props.children}</div>
    </section>
  );
}

function Labelled(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-1 @lg:grid-cols-[6.5rem_minmax(0,1fr)]">
      <h4 className="caption leading-6">{props.label}</h4>
      <div className="flex min-h-6 min-w-0 flex-col justify-center text-ui">{props.children}</div>
    </div>
  );
}

type SetKey = ReturnType<typeof useEntityDetail>["setKey"];

/** What a tab's list is, with the one switch for how all its conditions show */
function ListIntro(props: { switchable: boolean; children: React.ReactNode }) {
  const views = useConditionViews();
  return (
    <div className="flex items-start justify-between gap-6">
      <p className="max-w-3xl text-ui leading-5 text-muted">{props.children}</p>
      {views && props.switchable && <ConditionViewToggle className="-my-0.5" />}
    </div>
  );
}

/** An entry's key, or its place in its list when it has none. */
function entryKey(record: Node, index: number): string {
  return typeof record.key === "string" ? record.key : `#${index + 1}`;
}

/** The entries nested under a card, each checked once it matches. */
function NestedEntries(props: {
  entries: unknown;
  render: (child: unknown, index: number) => React.ReactNode;
}) {
  if (!Array.isArray(props.entries) || props.entries.length === 0) return null;
  return (
    <div className="pt-1">
      <h4 className="caption mb-2">Then, when these also match</h4>
      <div className="space-y-4 border-l border-edge pl-4 [&>.card]:border-0 [&>.card]:p-0">
        {props.entries.map(props.render)}
      </div>
    </div>
  );
}

/** A mutation's card, with the mutations nested under it inside, each checked once it matches. */
function MutationCard(props: { mutation: unknown; path: string; index: number; setKey: SetKey }) {
  const record = isNode(props.mutation) ? props.mutation : {};
  const key = entryKey(record, props.index);
  return (
    <EntryCard
      id={`mutation-${slugifyFragment(`${props.path} ${key}`)}`}
      title={key}
      path={props.path}
      description={record.description}
    >
      <Labelled label="When">
        <ConditionTree conditions={record.conditions as never} setKey={props.setKey} />
      </Labelled>
      {record.mutate !== undefined && (
        <Labelled label="Changes">
          <Changes mutate={record.mutate} />
        </Labelled>
      )}
      <NestedEntries
        entries={record.mutations}
        render={(child, index) => (
          <MutationCard
            key={index}
            mutation={child}
            path={props.path}
            index={index}
            setKey={props.setKey}
          />
        )}
      />
    </EntryCard>
  );
}

/** An issue entry's card, with the entries nested under it inside, each checked once it matches. */
function IssueCard(props: { issue: unknown; path: string; index: number; setKey: SetKey }) {
  const record = isNode(props.issue) ? props.issue : {};
  const key = entryKey(record, props.index);
  return (
    <EntryCard
      id={`issue-${slugifyFragment(`${props.path} ${key}`)}`}
      title={key}
      path={props.path}
      description={record.description}
    >
      <Labelled label={typeof record.message === "string" ? "Reported when" : "When"}>
        <ConditionTree conditions={record.conditions as never} setKey={props.setKey} />
      </Labelled>
      {typeof record.message === "string" && (
        <>
          <Labelled label="Reported on">
            <code className="font-mono text-xs text-text">
              {typeof record.path === "string" ? record.path : "the object itself"}
            </code>
          </Labelled>
          <Labelled label="Message">
            <p className="leading-5 text-text">{record.message}</p>
          </Labelled>
        </>
      )}
      <NestedEntries
        entries={record.issues}
        render={(child, index) => (
          <IssueCard
            key={index}
            issue={child}
            path={props.path}
            index={index}
            setKey={props.setKey}
          />
        )}
      />
    </EntryCard>
  );
}

/**
 * A schema's mutations: at the root listed per environment in a project with
 * environments, and at any node, each changing the rules when its conditions
 * match a value being validated.
 */
export function SchemaMutationsTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const root = detail.entity as Node;
  const configured = useOptionalCatalog()?.manifest.projectConfig.environments;
  const inherit = useInheritEnvironments();
  const embeds = root.embed !== undefined;
  const rootByEnvironment = isNode(root.mutations) ? root.mutations : undefined;
  // A schema that embeds shows the mutations of the schema each environment embeds.
  const environments =
    embeds || rootByEnvironment
      ? [...(configured || Object.keys(rootByEnvironment || {}))].sort(
          compareEnvironments(configured),
        )
      : [];
  const selected = useSelectedEnvironment(environments, environmentKey, rootByEnvironment);
  useScrollToHash([detail.key]);
  const embedded = useEmbeddedSchema(detail, embeds ? selected : undefined);
  const schema = embeds ? embedded?.schema || {} : root;
  const byEnvironment = isNode(schema.mutations) ? schema.mutations : undefined;
  const { listFrom, list: rootList } = rootListFor(byEnvironment, selected, inherit);

  const mutations = [
    ...rootList.map((mutation) => ({ path: "", mutation })),
    ...getSchemaEntryNodes(schema).flatMap(({ path, node }) =>
      (Array.isArray(node.mutations) ? node.mutations : []).map((mutation) => ({
        path,
        mutation,
      })),
    ),
  ];

  if (!embeds && !byEnvironment && mutations.length === 0) {
    return (
      <EmptyState
        title="No mutations"
        description="This schema’s rules are the same in every environment and for every value."
      />
    );
  }

  return (
    <SharedConditionView.Provider value>
      <section className="space-y-4">
        <ListIntro switchable={mutations.length > 0}>
          Every mutation whose conditions match changes the schema’s rules, in order, when a value
          is validated. Those that always apply, before any others, are applied when the datafile is
          built.
        </ListIntro>
        {(embeds || byEnvironment) && (
          <>
            <EnvironmentPills
              base="mutations"
              environments={environments}
              selectedEnvironment={selected}
              detailOf={
                embeds
                  ? undefined
                  : (environment) => (
                      <EnvironmentCount
                        rows={rootListFor(byEnvironment, environment, inherit).list}
                      />
                    )
              }
            />
            {embeds && (
              <EmbeddedSchemaLine
                embedded={embedded}
                what="mutations"
                empty={mutations.length === 0}
                setKey={setKey}
              />
            )}
            {byEnvironment && (
              <RootListNote
                selected={selected}
                listFrom={listFrom}
                empty={rootList.length === 0}
                what="mutations"
              />
            )}
          </>
        )}
        {mutations.map(({ path, mutation }, index) => (
          <MutationCard
            key={`${path}:${index}`}
            mutation={mutation}
            path={path}
            index={index}
            setKey={setKey}
          />
        ))}
      </section>
    </SharedConditionView.Provider>
  );
}

/**
 * A schema's issues: entries on its objects, each reporting an issue when its
 * conditions match, after the object's own rules, at the root listed per
 * environment when it chooses to.
 */
export function SchemaIssuesTab() {
  const { detail, setKey } = useEntityDetail();
  const { environmentKey } = useParams();
  const root = detail.entity as Node;
  const configured = useOptionalCatalog()?.manifest.projectConfig.environments;
  const inherit = useInheritEnvironments();
  const embeds = root.embed !== undefined;
  const rootByEnvironment = isNode(root.issues) ? root.issues : undefined;
  // A schema that embeds shows the issues of the schema each environment embeds.
  const environments =
    embeds || rootByEnvironment
      ? [...(configured || Object.keys(rootByEnvironment || {}))].sort(
          compareEnvironments(configured),
        )
      : [];
  const selected = useSelectedEnvironment(environments, environmentKey, rootByEnvironment);
  useScrollToHash([detail.key]);
  const embedded = useEmbeddedSchema(detail, embeds ? selected : undefined);
  const schema = embeds ? embedded?.schema || {} : root;
  const byEnvironment = isNode(schema.issues) ? schema.issues : undefined;
  const { listFrom, list: rootList } = rootListFor(byEnvironment, selected, inherit);
  const issues = [
    ...rootList.map((issue) => ({ path: "", issue })),
    ...getSchemaEntryNodes(schema).flatMap(({ path, node }) =>
      (Array.isArray(node.issues) ? node.issues : []).map((issue) => ({ path, issue })),
    ),
  ];

  if (!embeds && !byEnvironment && issues.length === 0) {
    return (
      <EmptyState
        title="No issues"
        description="Nothing checks this schema’s fields against each other."
      />
    );
  }

  return (
    <SharedConditionView.Provider value>
      <section className="space-y-4">
        <ListIntro switchable={issues.length > 0}>
          Each issue is reported when its conditions match, after the object’s own rules, so its
          conditions say when a value fails.
        </ListIntro>
        {(embeds || byEnvironment) && (
          <>
            <EnvironmentPills
              base="issues"
              environments={environments}
              selectedEnvironment={selected}
              detailOf={
                embeds
                  ? undefined
                  : (environment) => (
                      <EnvironmentCount
                        rows={rootListFor(byEnvironment, environment, inherit).list}
                      />
                    )
              }
            />
            {embeds && (
              <EmbeddedSchemaLine
                embedded={embedded}
                what="issues"
                empty={issues.length === 0}
                setKey={setKey}
              />
            )}
            {byEnvironment && (
              <RootListNote
                selected={selected}
                listFrom={listFrom}
                empty={rootList.length === 0}
                what="issues"
              />
            )}
          </>
        )}
        {issues.map(({ path, issue }, index) => (
          <IssueCard
            key={`${path}:${index}`}
            issue={issue}
            path={path}
            index={index}
            setKey={setKey}
          />
        ))}
      </section>
    </SharedConditionView.Provider>
  );
}
