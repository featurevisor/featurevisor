import * as React from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { decodeRouteSegment, getBasePath } from "../entityTypes";
import {
  getDeadlineClock,
  getDeadlineLabel,
  getProjectDeadlines,
  matchesDeadlineStatus,
  type DeadlineStatus,
  type ProjectDeadline,
} from "../metadata";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { ProjectDeadlineList } from "../components/metadata";
import { DeadlineRuler } from "../components/deadlineRuler";
import { SelectMenu } from "../components/menu";
import {
  BUTTON_CLASS,
  EmptyState,
  OverviewSection,
  PageHeader,
  PageSkeleton,
  SEGMENTS_CLASS,
  segmentClass,
} from "../components/ui";

const FILTERS = [
  { value: "open", label: "Open" },
  { value: "overdue", label: "Overdue" },
  { value: "upcoming", label: "Due in 30 days" },
  { value: "later", label: "Later" },
  { value: "done", label: "Done" },
  { value: "all", label: "All" },
] as const;

type Filter = (typeof FILTERS)[number]["value"];

const GROUPS: Array<{ status: DeadlineStatus; title: string }> = [
  { status: "overdue", title: "Overdue" },
  { status: "today", title: "Due today" },
  { status: "upcoming", title: "Due in the next 30 days" },
  { status: "later", title: "Later" },
  { status: "done", title: "Done" },
];

function Pill(props: { active: boolean; to: string; children: React.ReactNode; count?: number }) {
  return (
    <Link
      to={props.to}
      replace
      aria-current={props.active ? "true" : undefined}
      className={segmentClass(props.active)}
    >
      {props.children}
      {typeof props.count === "number" && (
        <span className={props.active ? undefined : "text-faint"}>{props.count}</span>
      )}
    </Link>
  );
}

/** Every deadline in the project or a Set, grouped by how it stands */
export function DeadlinesPage() {
  const { setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey ? decodeRouteSegment(encodedSetKey) : undefined;
  const { index, error } = useCatalogIndex(setKey);
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const clock = React.useMemo(() => getDeadlineClock(), []);
  useDocumentTitle("Deadlines", setKey);

  if (error) return <EmptyState title="The Catalog could not be loaded" description={error} />;
  if (!index) return <PageSkeleton label="Loading deadlines" variant="list" />;

  const all = getProjectDeadlines(index, clock);
  const requested = searchParams.get("status") as Filter | null;
  const filter: Filter = FILTERS.some((item) => item.value === requested) ? requested! : "open";
  const type = searchParams.get("type") || undefined;
  const ofType = type ? all.filter((item) => item.deadline.type === type) : all;
  const matches = (item: ProjectDeadline, value: Filter) =>
    value === "all" || matchesDeadlineStatus(item.status, value);
  const shown = ofType.filter((item) => matches(item, filter));
  const types = [...new Set(all.map((item) => item.deadline.type))].sort();
  const link = (next: { status?: string; type?: string }) => {
    const params = new URLSearchParams();
    const status = "status" in next ? next.status : filter;
    const nextType = "type" in next ? next.type : type;
    if (status && status !== "open") params.set("status", status);
    if (nextType) params.set("type", nextType);
    const query = params.toString();
    return `${getBasePath(setKey)}/deadlines${query ? `?${query}` : ""}`;
  };

  const count = (value: Filter) => ofType.filter((item) => matches(item, value)).length;
  const statuses = FILTERS.filter((item) => item.value === filter || count(item.value) > 0);
  // Statuses that all list the same deadlines are no choice
  const differ = statuses.some((item) => count(item.value) !== count(filter));

  return (
    <div>
      <PageHeader
        title="Deadlines"
        count={all.length}
        description="What definitions plan by a date, in their metadata. Nothing happens on its own when one passes."
      />
      <div className="page-x pb-10">
        {all.length === 0 ? (
          <EmptyState
            kind="deadlines"
            title="No deadlines"
            description="A definition's metadata can plan work by a date, such as a review or a removal, and this page keeps track of it all."
            action={
              <a
                href="https://featurevisor.com/docs/metadata/"
                target="_blank"
                rel="noreferrer"
                className={BUTTON_CLASS}
              >
                Read about metadata
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            }
          />
        ) : (
          <>
            <DeadlineRuler items={shown} clock={clock} setKey={setKey} />
            <div className="mb-7 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 first:mt-0">
              {differ && (
                <div role="group" aria-label="Status" className={`${SEGMENTS_CLASS} !flex-wrap`}>
                  {statuses.map((item) => (
                    <Pill
                      key={item.value}
                      active={filter === item.value}
                      to={link({ status: item.value })}
                      count={count(item.value)}
                    >
                      {item.label}
                    </Pill>
                  ))}
                </div>
              )}
              {types.length > 1 && (
                <SelectMenu
                  label="Type"
                  containerClassName={differ ? undefined : "-ml-2"}
                  value={type || ""}
                  options={[
                    { value: "", label: "Any type" },
                    ...types.map((name) => ({ value: name, label: getDeadlineLabel(name) })),
                  ]}
                  onChange={(value) =>
                    navigate(link({ type: value || undefined }), { replace: true })
                  }
                />
              )}
            </div>

            {shown.length === 0 ? (
              <EmptyState
                kind="deadlines"
                title={filter === "open" ? "Nothing is due" : "No deadlines match these filters"}
                description={filter === "open" ? "Every deadline so far is done." : undefined}
                action={
                  <Link to={link({ status: "all", type: undefined })} className={BUTTON_CLASS}>
                    Show all {all.length}
                  </Link>
                }
              />
            ) : (
              <div className="space-y-8">
                {GROUPS.map(({ status, title }) => {
                  const items = shown.filter((item) => item.status === status);
                  if (items.length === 0) return null;
                  return (
                    <OverviewSection key={status} title={title} count={items.length}>
                      <ProjectDeadlineList items={items} clock={clock} setKey={setKey} />
                    </OverviewSection>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
