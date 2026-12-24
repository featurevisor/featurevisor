import * as React from "react";
import { Link } from "react-router-dom";

import { RolloutTable } from "../../components/rolloutTable";
import { OverviewSection } from "../../components/ui";
import { useCatalog } from "../../context/CatalogContext";
import type { EntityDetail } from "../../types";
import { useCatalogIndex } from "../../useCatalogIndex";

/** Features shown before the rest are left to the Usage tab */
const FEATURE_LIMIT = 6;

/**
 * The features a segment or an attribute has a say in, with how far each is rolled out, so what a
 * change to it could reach is seen before the Usage tab says where. Those that refer to it
 * themselves come first.
 */
export function FeaturesReached(props: { detail: EntityDetail; setKey?: string }) {
  const { detail, setKey } = props;
  const { manifest } = useCatalog();
  const { index } = useCatalogIndex(setKey);
  const features = React.useMemo(() => {
    const reached = new Set(detail.relationships?.features || []);
    const direct = new Set(
      (detail.usedBy || []).filter(({ type }) => type === "feature").map(({ key }) => key),
    );
    return (index?.entities.feature || [])
      .filter((feature) => reached.has(feature.key) && !feature.archived)
      .sort((left, right) => Number(direct.has(right.key)) - Number(direct.has(left.key)));
  }, [detail, index]);

  if (features.length === 0) return null;

  return (
    <OverviewSection
      title="Features that use it"
      count={features.length}
      action={
        <Link to="usage" className="text-[13px] text-primary hover:underline">
          All usage
        </Link>
      }
    >
      <RolloutTable
        features={features.slice(0, FEATURE_LIMIT)}
        environments={manifest.projectConfig.environments}
        setKey={setKey}
      />
    </OverviewSection>
  );
}
