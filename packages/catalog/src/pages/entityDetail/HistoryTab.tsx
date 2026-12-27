import * as React from "react";
import { useSearchParams } from "react-router-dom";

import { useCatalog } from "../../context/CatalogContext";
import { Editable } from "../../editable";
import { encodeRouteSegment, entityLabels } from "../../entityTypes";
import type { CatalogIndex, EntityDetail, HistoryEntry } from "../../types";
import { EmptyState, Segments } from "../../components/ui";
import { useEntityDependencies } from "../../components/dependencies";
import type { EntityDependencies } from "../../dependencyIndex";
import { HistoryTimeline, useHistory } from "../HistoryPage";
import { useCatalogIndex } from "../../useCatalogIndex";
import { useEntityDetail } from "./shared";

const DEPENDENCIES_PARAM = "dependencies";

/** This entity and everything it depends on, as "type:key", including schemas it reads. */
function getHistoryScope(detail: EntityDetail, dependencies: EntityDependencies) {
  const scope = new Set<string>([`${detail.type}:${detail.key}`]);
  for (const entry of [...dependencies.uses, ...dependencies.usesIndirectly]) {
    scope.add(`${entry.type}:${entry.key}`);
  }
  for (const schema of detail.relationships?.schemas || []) scope.add(`schema:${schema}`);
  return scope;
}

/** Whether more than one person works on the project, by who last changed its definitions */
export function hasSeveralAuthors(index: CatalogIndex | null) {
  let first: string | undefined;
  for (const entities of Object.values(index?.entities || {})) {
    for (const { lastModified } of entities) {
      first ??= lastModified?.author;
      if (lastModified && lastModified.author !== first) return true;
    }
  }
  return false;
}

function ScopeToggle(props: { label: string; dependencies: number; withDependencies: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const choose = (value: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(DEPENDENCIES_PARAM, "1");
    else next.delete(DEPENDENCIES_PARAM);
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="mb-5 flex flex-wrap items-center gap-3">
      <Segments
        label="History scope"
        value={props.withDependencies ? "all" : "own"}
        options={[
          { value: "own", label: `This ${props.label}` },
          {
            value: "all",
            label: `With its ${props.dependencies} ${props.dependencies === 1 ? "dependency" : "dependencies"}`,
          },
        ]}
        onChange={(value) => choose(value === "all")}
      />
      {props.withDependencies && (
        <p className="text-xs text-muted">
          Commits that changed it or anything it depends on, which can change its result too.
        </p>
      )}
    </div>
  );
}

export function HistoryTab() {
  const { detail, setKey } = useEntityDetail();
  const { manifest } = useCatalog();
  const [searchParams] = useSearchParams();
  const entityDependencies = useEntityDependencies(detail, setKey);
  const scope = React.useMemo(
    () => getHistoryScope(detail, entityDependencies),
    [detail, entityDependencies],
  );
  const dependencies = scope.size - 1;
  const withDependencies = dependencies > 0 && searchParams.get(DEPENDENCIES_PARAM) === "1";
  const matches = React.useCallback(
    (entry: HistoryEntry) =>
      entry.entities.some(
        (entity) =>
          scope.has(`${entity.type}:${entity.key}`) &&
          (!setKey || !entity.set || entity.set === setKey),
      ),
    [scope, setKey],
  );

  if (!detail.historyPath) {
    return (
      <EmptyState
        title="No history yet"
        description="Commits that change it show here, read from the project’s Git history."
      />
    );
  }

  const label = entityLabels[detail.type].singular.toLowerCase();

  return (
    <>
      {dependencies > 0 && (
        <ScopeToggle
          label={label}
          dependencies={dependencies}
          withDependencies={withDependencies}
        />
      )}
      {withDependencies ? (
        // Project history lists every entity a commit touched, so it can be filtered by scope.
        <EntityTimeline
          path={
            setKey ? `/data/sets/${encodeRouteSegment(setKey)}/history` : "/data/project/history"
          }
          setKey={setKey}
          commitUrl={manifest.links?.commit}
          matches={matches}
        />
      ) : (
        <EntityTimeline
          path={detail.historyPath}
          setKey={setKey}
          commitUrl={manifest.links?.commit}
          showEntities={false}
          environmentsOf={(entry) =>
            entry.entities.find(({ type, key }) => type === detail.type && key === detail.key)
              ?.environments
          }
          // The latest is how it is
          actionOf={(entry, index) =>
            index > 0 && <Editable kind="version" commit={entry.commit} />
          }
        />
      )}
    </>
  );
}

function EntityTimeline(
  props: { path: string } & Omit<React.ComponentProps<typeof HistoryTimeline>, "history">,
) {
  const { path, ...rest } = props;
  // One person often makes every change to a definition, and in a team it matters who
  const { index } = useCatalogIndex(props.setKey);
  const isShared = React.useMemo(() => hasSeveralAuthors(index), [index]);
  return <HistoryTimeline history={useHistory(path)} showAuthor={isShared} {...rest} />;
}
