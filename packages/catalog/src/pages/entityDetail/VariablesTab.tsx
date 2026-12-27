import * as React from "react";
import { Navigate } from "react-router-dom";

import { getBasePath, encodeRouteSegment } from "../../entityTypes";
import { EmptyState } from "../../components/ui";
import { FeatureVariablesList, type VariableSetter } from "../../components/variables";
import { getSettings } from "../../components/changes";
import { getSettingId } from "../../components/settings";
import { getVariationSlug } from "../../components/variations";
import { ReferenceChips, getFeatureReaders } from "../../components/dependencies";
import { getEnvironmentMap, slugifyFragment, useEntityDetail } from "./shared";
import { Editable } from "../../editable";

/**
 * Every place in a feature that sets each variable: variations, rules and force entries, in
 * every environment. Changes of a part of one, such as "methods:appendUnique", count for it.
 */
export function getVariableSetters(
  entity: Record<string, any>,
  basePath: string,
  featureKey: string,
): Record<string, VariableSetter[]> {
  const setters: Record<string, VariableSetter[]> = Object.create(null);
  const featureRoute = `${basePath}/features/${encodeRouteSegment(featureKey)}`;
  const add = (row: any, setter: Omit<VariableSetter, "to">, route: string, idPrefix: string) => {
    for (const { name, entries } of getSettings(entity, row)) {
      const isForSome = entries.length === 0;
      (setters[name] ||= []).push({
        ...setter,
        detail: [setter.detail, isForSome && "for some"].filter(Boolean).join(", ") || undefined,
        to: `${route}#${getSettingId(idPrefix, name)}`,
      });
    }
  };
  for (const variation of Array.isArray(entity.variations) ? entity.variations : []) {
    const setter = { kind: "variation", name: String(variation.value) };
    add(variation, setter, `${featureRoute}/variations`, getVariationSlug(variation));
  }
  for (const [environment, rules] of getEnvironmentMap(entity.rules)) {
    for (const [index, rule] of (Array.isArray(rules) ? rules : []).entries()) {
      const name = String(rule?.key || `#${index + 1}`);
      add(
        rule,
        { kind: "rule", name, detail: environment && `in ${environment}` },
        `${featureRoute}/rules${environment ? `/${environment}` : ""}`,
        slugifyFragment(["rules", environment, name].filter(Boolean).join("-")),
      );
    }
  }
  for (const [environment, entries] of getEnvironmentMap(entity.force)) {
    for (const [index, entry] of (Array.isArray(entries) ? entries : []).entries()) {
      const name = String(entry?.key || `#${index + 1}`);
      add(
        entry,
        { kind: "force", name, detail: environment && `in ${environment}` },
        `${featureRoute}/force${environment ? `/${environment}` : ""}`,
        slugifyFragment(["force", environment, name].filter(Boolean).join("-")),
      );
    }
  }
  return setters;
}

export function FeatureVariablesTab() {
  const { detail, setKey } = useEntityDetail();
  const entity = detail.entity as Record<string, any>;
  const variablesSchema = entity.variablesSchema || {};

  if (detail.type !== "feature") return <Navigate to=".." replace />;

  if (Object.keys(variablesSchema).length === 0) {
    return (
      <EmptyState
        title="No variables"
        description="A feature’s variables are values that change with it, such as a label or a limit, without a new release of the application."
        action={<Editable kind="add" at={["variablesSchema"]} what="variable" first />}
      />
    );
  }

  const readBy = new Map<string, React.ReactNode>();
  for (const [variable, owners] of getFeatureReaders(detail).variables) {
    readBy.set(variable, <ReferenceChips references={owners} setKey={setKey} />);
  }

  return (
    <div className="space-y-3">
      <FeatureVariablesList
        variablesSchema={variablesSchema}
        setKey={setKey}
        setBy={getVariableSetters(entity, getBasePath(setKey), detail.key)}
        readBy={readBy}
      />
      <Editable kind="add" at={["variablesSchema"]} what="variable" />
    </div>
  );
}
