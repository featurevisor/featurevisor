import * as React from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { useCatalog } from "../context/CatalogContext";
import { decodeRouteSegment, getBasePath } from "../entityTypes";
import {
  countRolloutStates,
  getRolloutFeatures,
  orderEnvironments,
  rolloutSearch,
  type RolloutState,
} from "../rolloutState";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { FilterMenus } from "../components/filterMenus";
import { SelectMenu } from "../components/menu";
import { getGroupings, GROUPING_LABELS, RolloutMap, type Grouping } from "../components/rolloutMap";
import { RolloutLegend } from "../components/rolloutStates";
import { RolloutTable } from "../components/rolloutTable";
import {
  BUTTON_CLASS,
  EmptyState,
  PageHeader,
  PageSkeleton,
  RowsSkeleton,
  Segments,
} from "../components/ui";
import { asksForTargets, createQueryMatcher, getFilterChips } from "./ListPage";

/** The filters of the list of features that say whose they are. The map itself says the rest. */
const FILTER_GROUPS = new Set(["Targets", "Tags", "Owner"]);

/** Every feature of the project or a set side by side, by how far each is rolled out */
export function RolloutsPage() {
  const { manifest } = useCatalog();
  const { setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey ? decodeRouteSegment(encodedSetKey) : undefined;
  const { index, error } = useCatalogIndex(setKey);
  const [searchParams, setSearchParams] = useSearchParams();
  const [picked, setPicked] = React.useState<RolloutState>();
  const { environments, namespaceCharacter } = manifest.projectConfig;
  const query = searchParams.get("q") || "";
  const context = React.useMemo(
    () => index && { index, type: "feature" as const, environments },
    [index, environments],
  );
  const all = React.useMemo(() => (index ? getRolloutFeatures(index) : undefined), [index]);
  const chips = React.useMemo(
    () =>
      index
        ? getFilterChips(index, "features", environments).filter((chip) =>
            FILTER_GROUPS.has(chip.group),
          )
        : [],
    [index, environments],
  );
  const find = React.useCallback(
    (search: string) =>
      all && context ? all.features.filter(createQueryMatcher(search, context)) : [],
    [all, context],
  );
  const features = React.useMemo(() => find(query), [find, query]);
  // What each Target delivers is worked out last, and until then none would seem to deliver any
  const isReadingTargets = Boolean(manifest.dev?.pending?.includes("targets"));
  const isWaiting = isReadingTargets && asksForTargets(query);
  const groupings = React.useMemo(
    () => getGroupings(features, namespaceCharacter),
    [features, namespaceCharacter],
  );
  useDocumentTitle("Rollouts", setKey);

  if (error) return <EmptyState title="The Catalog could not be loaded" description={error} />;
  if (!index || !all) return <PageSkeleton label="Loading rollouts" variant="list" />;

  const ordered = orderEnvironments(environments);
  const last = ordered[ordered.length - 1];
  const environment = ordered.find((name) => name === searchParams.get("in")) || last;
  const grouping = groupings.find((name) => name === searchParams.get("by")) || groupings[0];
  // What the page shows without being asked stays out of its address
  const choose = (key: string, value: string, usual?: string) => {
    const next = new URLSearchParams(searchParams);
    if (value && value !== usual) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  };
  const options = ordered.map((value) => ({ value, label: value }));
  const total = all.features.length;
  const hasArchived = total < (index.entities.feature || []).length;

  return (
    <div>
      <PageHeader
        title="Rollouts"
        count={
          isWaiting || features.length === total ? undefined : `${features.length} of ${total}`
        }
        description={`${
          all.isTable
            ? "How far each feature is rolled out."
            : "Each square is a feature, filled by how far it is rolled out."
        }${hasArchived ? " Archived ones are left out." : ""}`}
      />
      <div className="page-x pb-10">
        {total === 0 ? (
          <EmptyState kind="rollouts" title="No features" />
        ) : all.isTable ? (
          <RolloutTable features={all.features} environments={environments} setKey={setKey} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
              {/* Buttons without an edge line up with the page by their text */}
              <div className="-mx-2 flex max-w-[calc(100%+1rem)] flex-wrap items-center gap-y-1 sm:gap-x-2">
                <FilterMenus
                  query={query}
                  chips={chips}
                  onChange={(value) => choose("q", value)}
                  countMatches={(search) =>
                    isReadingTargets && asksForTargets(search) ? undefined : find(search).length
                  }
                />
              </div>
              <div className="flex min-h-8 items-center gap-2">
                {groupings.length > 1 && (
                  <SelectMenu
                    label="Group features"
                    containerClassName="-ml-2"
                    value={grouping}
                    options={groupings.map((value) => ({ value, label: GROUPING_LABELS[value] }))}
                    onChange={(value: Grouping) => choose("by", value, groupings[0])}
                  />
                )}
                {ordered.length > 3 ? (
                  <SelectMenu
                    label="Environment"
                    align="right"
                    value={environment}
                    options={options}
                    onChange={(value) => choose("in", value, last)}
                    className="border border-border px-2.5 text-text hover:border-edge"
                  />
                ) : (
                  ordered.length > 1 && (
                    <Segments
                      label="Environment"
                      value={environment}
                      options={options}
                      onChange={(value) => choose("in", value, last)}
                    />
                  )
                )}
              </div>
            </div>

            {isWaiting ? (
              <RowsSkeleton label="Loading rollouts" />
            ) : features.length === 0 ? (
              <EmptyState
                kind="rollouts"
                title="No features match these filters"
                action={
                  <Link
                    to={`${getBasePath(setKey)}/rollouts`}
                    className={BUTTON_CLASS}
                  >{`Show all ${total}`}</Link>
                }
              />
            ) : (
              <>
                {/* Counts each state, and picks one out of the picture on hover or focus */}
                <RolloutLegend
                  marks="squares"
                  className="mb-6 mt-5"
                  counts={countRolloutStates(features, environments, environment)}
                  linkTo={(state) =>
                    `${getBasePath(setKey)}/features?q=${encodeURIComponent(
                      [rolloutSearch(state, environment, index), query].filter(Boolean).join(" "),
                    )}`
                  }
                  onPick={setPicked}
                />
                <RolloutMap
                  features={features}
                  environments={environments}
                  environment={environment}
                  grouping={grouping}
                  namespaceCharacter={namespaceCharacter}
                  setKey={setKey}
                  picked={picked}
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
