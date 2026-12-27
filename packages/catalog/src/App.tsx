import * as React from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { CatalogProvider } from "./context/CatalogContext";
import { Editable, EditorialProvider, type Editorial } from "./editable";
import { prefetchEntityDetail } from "./api";
import { decodeRouteSegment, encodeRouteSegment, parseEntityPathname } from "./entityTypes";
import { onDemand, useOnDemand, type OnDemand } from "./onDemand";
import { whenIdle } from "./platform";
import type { CatalogManifest } from "./types";
import { AppShell } from "./components/shell";
import { PageSkeleton } from "./components/ui";
import { PageErrorBoundary } from "./components/errorBoundary";

// Pages load on demand, so the first visit only downloads the shell and the page in view.
const home = onDemand(() => import("./pages/HomePage"));
const list = onDemand(() => import("./pages/ListPage"));
const detail = onDemand(() => import("./pages/EntityDetailPage"));
const history = onDemand(() => import("./pages/HistoryPage"));
const rollouts = onDemand(() => import("./pages/RolloutsPage"));
const deadlines = onDemand(() => import("./pages/DeadlinesPage"));
// The SDK evaluates only on the Query page, so it loads with that page alone
const query = onDemand(() => import("./pages/QueryPage"));

function lazyPage<Name extends string>(
  code: OnDemand<Record<Name, unknown>>,
  name: Name,
): React.ComponentType {
  return function LazyPage() {
    const module = useOnDemand(code);
    if (!module) return <PageSkeleton label="Loading page" variant="list" />;
    const Page = module[name] as React.ComponentType;
    return <Page />;
  };
}

const HomePage = lazyPage(home, "HomePage");
const OverviewPage = lazyPage(home, "OverviewPage");
const ListPage = lazyPage(list, "ListPage");
const HistoryPage = lazyPage(history, "HistoryPage");
const RolloutsPage = lazyPage(rollouts, "RolloutsPage");
const DeadlinesPage = lazyPage(deadlines, "DeadlinesPage");
const QueryPage = lazyPage(query, "QueryPage");
const EntityDetailPage = lazyPage(detail, "EntityDetailPage");
const OverviewTab = lazyPage(detail, "OverviewTab");
const FeatureVariationsTab = lazyPage(detail, "FeatureVariationsTab");
const FeatureVariablesTab = lazyPage(detail, "FeatureVariablesTab");
const FeatureRulesTab = lazyPage(detail, "FeatureRulesTab");
const FeatureForceTab = lazyPage(detail, "FeatureForceTab");
const VariableOverridesTab = lazyPage(detail, "VariableOverridesTab");
const SchemaMutationsTab = lazyPage(detail, "SchemaMutationsTab");
const SchemaIssuesTab = lazyPage(detail, "SchemaIssuesTab");
const TestsTab = lazyPage(detail, "TestsTab");
const UsageTab = lazyPage(detail, "UsageTab");
const HistoryTab = lazyPage(detail, "HistoryTab");
const SourceTab = lazyPage(detail, "SourceTab");

function EntityRoutes(props: { prefix?: string } = {}) {
  const prefix = props.prefix || "";

  return (
    <Route path={`${prefix}:entityPath/:entityKey`} element={<EntityDetailPage />}>
      <Route index element={<OverviewTab />} />
      <Route path="variations" element={<FeatureVariationsTab />} />
      <Route path="variables" element={<FeatureVariablesTab />} />
      <Route path="rules" element={<FeatureRulesTab />} />
      <Route path="rules/:environmentKey" element={<FeatureRulesTab />} />
      <Route path="force" element={<FeatureForceTab />} />
      <Route path="force/:environmentKey" element={<FeatureForceTab />} />
      <Route path="overrides" element={<VariableOverridesTab />} />
      <Route path="overrides/:environmentKey" element={<VariableOverridesTab />} />
      <Route path="mutations" element={<SchemaMutationsTab />} />
      <Route path="mutations/:environmentKey" element={<SchemaMutationsTab />} />
      <Route path="issues" element={<SchemaIssuesTab />} />
      <Route path="issues/:environmentKey" element={<SchemaIssuesTab />} />
      <Route path="tests" element={<TestsTab />} />
      <Route path="usage" element={<UsageTab />} />
      <Route path="contents" element={<UsageTab />} />
      <Route path="history" element={<HistoryTab />} />
      <Route path="source" element={<SourceTab />} />
      {/* Unknown tabs go to the entity overview. React Router resolves relative paths in
          a splat route from the full URL, so ".." (not ".") leaves the unknown segment. */}
      <Route path="*" element={<Navigate to=".." replace />} />
    </Route>
  );
}

/**
 * An address of a set in a project that has none, or shows its sets as environments, leads to the
 * same page of the project. The environment stays, for what differs from one to the next.
 */
function OutOfSet() {
  const { pathname, search, hash } = useLocation();
  const [, , setKey, ...rest] = pathname.split("/");
  const params = new URLSearchParams(search);
  if (rest.length >= 2 && !params.has("in")) params.set("in", decodeRouteSegment(setKey));
  return <Navigate to={{ pathname: `/${rest.join("/")}`, search: `${params}`, hash }} replace />;
}

/** In a project of separate sets a page without one, as shortcuts may ask for, is its first set's */
function IntoSet(props: { setKey?: string }) {
  const location = useLocation();
  return (
    <Navigate
      to={
        props.setKey
          ? {
              ...location,
              pathname: `/sets/${encodeRouteSegment(props.setKey)}${location.pathname}`,
            }
          : "/"
      }
      replace
    />
  );
}

function PageRoutes(props: { manifest: CatalogManifest }) {
  const { sets, setKeys } = props.manifest;
  const { pathname } = useLocation();
  // Decided here, as a route for it would rank no higher than a definition's "type/key"
  if (!sets && /^\/sets(\/|$)/.test(pathname)) return <OutOfSet />;

  return (
    <Routes>
      <Route index element={<HomePage />} />

      {sets ? (
        <>
          <Route path="sets/:setKey" element={<OverviewPage />} />
          <Route path="sets/:setKey/:entityPath" element={<ListPage />} />
          {EntityRoutes({ prefix: "sets/:setKey/" })}
          <Route path="sets/:setKey/history" element={<HistoryPage />} />
          <Route path="sets/:setKey/rollouts" element={<RolloutsPage />} />
          <Route path="sets/:setKey/deadlines" element={<DeadlinesPage />} />
          <Route path="sets/:setKey/query" element={<QueryPage />} />
          <Route path=":page/*" element={<IntoSet setKey={setKeys[0]} />} />
        </>
      ) : (
        <>
          <Route path="rollouts" element={<RolloutsPage />} />
          <Route path="deadlines" element={<DeadlinesPage />} />
          <Route path="query" element={<QueryPage />} />
          <Route path=":entityPath" element={<ListPage />} />
          {EntityRoutes()}
        </>
      )}
      <Route path="history" element={<HistoryPage />} />
      <Route
        path="changes"
        element={
          <Editable kind="changes">
            <Navigate to="/" replace />
          </Editable>
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

/**
 * Asks for what is certain to be needed before the page that needs it can: the definition in the
 * address while that page's code still loads, and, once the browser is idle, the code of the other
 * pages, so that opening one does not wait for it.
 */
function useHeadStart() {
  const { pathname } = useLocation();
  const [first] = React.useState(pathname);

  React.useEffect(() => {
    const entity = parseEntityPathname(first);
    if (entity) prefetchEntityDetail(entity.type, entity.key, entity.setKey);
    const { connection } = navigator as { connection?: { saveData?: boolean } };
    if (connection?.saveData) return;
    // Query brings the SDK along, so it waits to be opened
    const load = () =>
      Promise.all(
        [home, list, detail, history, rollouts, deadlines].map((page) => page.load()),
      ).catch(() => undefined);
    let cancel: (() => void) | undefined;
    // After the page itself has what it needs
    const timer = window.setTimeout(() => (cancel = whenIdle(load)), 1000);
    return () => {
      window.clearTimeout(timer);
      cancel?.();
    };
  }, [first]);
}

export function App(props: {
  manifest: CatalogManifest;
  live?: boolean;
  stopped?: boolean;
  /** Only from the server of `featurevisor editor` */
  editorial?: Editorial;
}) {
  useHeadStart();

  return (
    <CatalogProvider manifest={props.manifest} live={props.live} stopped={props.stopped}>
      <EditorialProvider editorial={props.editorial}>
        <AppShell>
          <Editable kind="page">
            <PageErrorBoundary>
              <PageRoutes manifest={props.manifest} />
            </PageErrorBoundary>
          </Editable>
        </AppShell>
      </EditorialProvider>
    </CatalogProvider>
  );
}
