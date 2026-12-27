import { Navigate } from "react-router-dom";

import * as React from "react";

import { EmptyState } from "../../components/ui";
import {
  FeatureVariationsList,
  VariableValuesTable,
  VariationRows,
} from "../../components/variations";
import { ReferenceChips, getFeatureReaders } from "../../components/dependencies";
import { useEntityDetail } from "./shared";
import { Editable } from "../../editable";

export function FeatureVariationsTab() {
  const { detail, setKey } = useEntityDetail();
  const entity = detail.entity as Record<string, any>;
  const variations = entity.variations || [];

  if (detail.type !== "feature") return <Navigate to=".." replace />;

  if (variations.length === 0) {
    return (
      <EmptyState
        title="No variations"
        description="Everyone who gets this feature gets the same version of it. Variations split them between several, as an experiment does."
        action={<Editable kind="add" at={["variations"]} what="variation" first />}
      />
    );
  }

  const variablesSchema = (entity.variablesSchema || {}) as Record<string, unknown>;
  const checkedBy = new Map<string, React.ReactNode>();
  for (const [variation, owners] of getFeatureReaders(detail).variations) {
    checkedBy.set(variation, <ReferenceChips references={owners} setKey={setKey} />);
  }
  return (
    <div className="space-y-8">
      <div>
        <VariationRows variations={variations} whenDisabled={entity.disabledVariationValue} />
        <Editable kind="add" at={["variations"]} what="variation" />
      </div>
      <VariableValuesTable
        variations={variations}
        variablesSchema={variablesSchema}
        checkedBy={checkedBy}
      />
      <FeatureVariationsList variations={variations} setKey={setKey} />
    </div>
  );
}
