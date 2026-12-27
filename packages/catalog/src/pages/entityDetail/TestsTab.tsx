import { Navigate } from "react-router-dom";

import { useCatalog } from "../../context/CatalogContext";
import { EmptyState } from "../../components/ui";
import { EntityTests } from "../../components/tests";
import { Editable } from "../../editable";
import { RelatedScenarios } from "../../components/testNavigation";
import { entityLabels } from "../../entityTypes";
import { groupEntityTests } from "../../testReferences";
import { useEntityDetail } from "./shared";

export function TestsTab() {
  const { detail, setKey } = useEntityDetail();
  const { manifest } = useCatalog();

  if (
    detail.type !== "feature" &&
    detail.type !== "segment" &&
    detail.type !== "variable" &&
    detail.type !== "schema"
  ) {
    return <Navigate to=".." replace />;
  }

  const groups = groupEntityTests(detail.tests || [], detail);
  return (
    <div className="space-y-10">
      {!groups.length && (
        <EmptyState
          title="No tests"
          description={`A test spec lists contexts and what this ${entityLabels[detail.type].singular.toLowerCase()} should come to in each, and runs before a change is merged.`}
          action={<Editable kind="create" type="test" setKey={setKey} subject={detail} />}
        />
      )}
      {groups.map((group) => (
        <section key={group.title} className="space-y-5">
          <h2 className="section-title">
            {group.title}{" "}
            <span className="ml-1 font-sans text-ui font-normal tabular-nums text-faint">
              {group.tests.length}
            </span>
          </h2>
          <EntityTests
            tests={group.tests}
            allTests={detail.tests}
            reportSupplied={!!manifest.testReport}
            entity={detail}
            setKey={setKey}
          />
        </section>
      ))}
      <RelatedScenarios scenarios={detail.relatedScenarios || []} setKey={setKey} />
    </div>
  );
}
