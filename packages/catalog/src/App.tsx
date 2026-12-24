import * as React from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { CatalogProvider } from "./context/CatalogContext";
import { decodeRouteSegment, encodeRouteSegment } from "./entityTypes";
import type { CatalogManifest } from "./types";
import { AppShell } from "./components/shell";
import { PageSkeleton } from "./components/ui";
import { PageErrorBoundary } from "./components/errorBoundary";

// Pages load on demand, so the first visit only downloads the shell and the page in view.
function lazyPage<K extends string>(
  load: () => Promise<Record<K, unknown>>,
  name: K,
): React.ComponentType {
  const Component = React.lazy(() =>
    load().then((module) => ({ default: module[name] as React.ComponentType })),
  );

  return function LazyPage() {
    return <Component />;
  };
}

const loadHome = () => import("./pages/HomePage");
const loadList = () => import("./pages/ListPage");
const loadDetail = () => import("./pages/EntityDetailPage");
const loadHistory = () => import("./pages/HistoryPage");
const loadDeadlines = () => import("./pages/DeadlinesPage");
// The SDK evaluates only on the Query page, so it loads with that page alone
const loadQuery = () => import("./pages/QueryPage");

const HomePage = lazyPage(loadHome, "HomePage");
const OverviewPage = lazyPage(loadHome, "OverviewPage");
const ListPage = lazyPage(loadList, "ListPage");
const HistoryPage = lazyPage(loadHistory, "HistoryPage");
const DeadlinesPage = lazyPage(loadDeadlines, "DeadlinesPage");
const QueryPage = lazyPage(loadQuery, "QueryPage");
const EntityDetailPage = lazyPage(loadDetail, "EntityDetailPage");
const OverviewTab = lazyPage(loadDetail, "OverviewTab");
const FeatureVariationsTab = lazyPage(loadDetail, "FeatureVariationsTab");
const FeatureVariablesTab = lazyPage(loadDetail, "FeatureVariablesTab");
const FeatureRulesTab = lazyPage(loadDetail, "FeatureRulesTab");
const FeatureForceTab = lazyPage(loadDetail, "FeatureForceTab");
const VariableOverridesTab = lazyPage(loadDetail, "VariableOverridesTab");
const SchemaMutationsTab = lazyPage(loadDetail, "SchemaMutationsTab");
const SchemaIssuesTab = lazyPage(loadDetail, "SchemaIssuesTab");
const TestsTab = lazyPage(loadDetail, "TestsTab");
const UsageTab = lazyPage(loadDetail, "UsageTab");
const HistoryTab = lazyPage(loadDetail, "HistoryTab");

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
          <Route path="sets/:setKey/deadlines" element={<DeadlinesPage />} />
          <Route path="sets/:setKey/query" element={<QueryPage />} />
          <Route path=":page/*" element={<IntoSet setKey={setKeys[0]} />} />
        </>
      ) : (
        <>
          <Route path="deadlines" element={<DeadlinesPage />} />
          <Route path="query" element={<QueryPage />} />
          <Route path=":entityPath" element={<ListPage />} />
          {EntityRoutes()}
        </>
      )}
      <Route path="history" element={<HistoryPage />} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App(props: { manifest: CatalogManifest; live?: boolean; stopped?: boolean }) {
  return (
    <CatalogProvider manifest={props.manifest} live={props.live} stopped={props.stopped}>
      <AppShell>
        <PageErrorBoundary>
          <React.Suspense fallback={<PageSkeleton label="Loading page" variant="list" />}>
            <PageRoutes manifest={props.manifest} />
          </React.Suspense>
        </PageErrorBoundary>
      </AppShell>
    </CatalogProvider>
  );
}
