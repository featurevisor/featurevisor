import * as React from "react";
import type { ComposeReference, Test } from "@featurevisor/types";
import { Link } from "react-router-dom";

import { entityLabels, entityTypeToPath, getBasePath, getEntityRoute } from "../../entityTypes";
import { Editable, useEditorial } from "../../editable";
import type { CatalogEntityType, EntityDetail } from "../../types";
import { useCatalog } from "../../context/CatalogContext";
import { useCatalogIndex } from "../../useCatalogIndex";
import { KindIcon } from "../../components/icons";
import {
  Badge,
  EntityKey,
  Meter,
  DescriptionField,
  OverviewChip,
  OverviewChipLink,
  OverviewMetaPanel,
  OverviewMetaRow,
  OverviewSection,
  useLead,
} from "../../components/ui";
import { ConditionTree } from "../../components/trees";
import { SchemaEmbedOverview, SchemaOverview } from "../../components/schemaFields";
import { AllowedValues, getTypeName } from "../../components/schemaRules";
import {
  SchemaTable,
  getStructure,
  slugifyFragment,
  usesSchemaStructureTable,
} from "../../components/variables";
import { ValueParts, ValueView } from "../../components/value";
import { AllocationBar } from "../../components/variations";
import { DECODED_JSON_DESCRIPTION, formatVariableType } from "../../components/valueFormat";
import { EntityTests } from "../../components/tests";
import {
  AttributeConditionValues,
  getRequiredBy,
  SchemaExample,
  countUsedBy,
} from "../../components/insights";
import {
  ReferenceChip,
  useEntityDependencies,
  useSummaryLookup,
} from "../../components/dependencies";
import type { EntityDependencies } from "../../dependencyIndex";
import { asStringArray, getEnvironmentMap, useEntityDetail } from "./shared";
import {
  DeadlineList,
  MetadataFields,
  OwnerChips,
  getDeadlineEntries,
  getMetadataEntries,
} from "../../components/metadata";
import { getDeadlineClock, getOwners } from "../../metadata";
import { DifferencesSection, UndoneSection } from "./differences";
import { RolloutOverview } from "./rollout";
import { FeaturesReached } from "./reach";
import { DefaultValue, ValuesOverview } from "./values";

export function OverviewTab() {
  const { detail, setKey } = useEntityDetail();
  const getLead = useLead();
  const { manifest } = useCatalog();
  const isEditorial = useEditorial();

  if (detail.type === "test") {
    const test = detail.report
      ? ({ ...detail.entity, report: detail.report } as unknown as Test)
      : (detail.entity as unknown as Test);
    return <EntityTests tests={[test]} setKey={setKey} reportSupplied={!!manifest.testReport} />;
  }
  const entity = detail.entity as Record<string, unknown>;

  return (
    <OverviewColumns
      facts={
        <>
          {detail.type === "target" && <TargetSelection entity={entity} setKey={setKey} />}
          <Editable kind="facts">
            <EntityOverviewMeta detail={detail} entity={entity} setKey={setKey} />
          </Editable>
          <DeadlinesSection metadata={entity.metadata} archived={entity.archived === true} />
        </>
      }
    >
      {(detail.type === "feature" || detail.type === "variable") &&
        entity.conditions !== undefined && (
          <OverviewSection title="Root conditions">
            <p className="mb-2 text-ui text-muted">{describeRootGate(detail.type, entity)}</p>
            <Editable kind="conditions" at={["conditions"]}>
              <ConditionTree conditions={entity.conditions as any} setKey={setKey} />
            </Editable>
            {detail.type === "variable" && entity.compose !== undefined && (
              <div className="mt-3">
                <p className="mb-1.5 text-ui text-muted">Returned when they are not met:</p>
                {"disabledValue" in entity ? (
                  <CompositionDisabledValue value={entity.disabledValue} />
                ) : (
                  <code className="font-mono text-ui text-text">null</code>
                )}
              </div>
            )}
          </OverviewSection>
        )}

      {/* Where there is none, the page's title has a way to write one */}
      {!getLead(["description"], entity.description) &&
        (Boolean(entity.description) || !isEditorial) && (
          <Editable kind="text" at={["description"]} label="description" block>
            <DescriptionField value={entity.description} showTopDivider={false} />
          </Editable>
        )}

      {detail.type === "feature" && (
        <>
          <RolloutOverview detail={detail} setKey={setKey} />
          <FeatureVariations variations={entity.variations} />
        </>
      )}

      {detail.type === "target" && (
        <TargetDefinition detail={detail} entity={entity} setKey={setKey} />
      )}

      {detail.type === "segment" && (
        <OverviewSection title="Conditions">
          <Editable kind="conditions" at={["conditions"]} everyone>
            <ConditionTree conditions={entity.conditions as any} setKey={setKey} />
          </Editable>
        </OverviewSection>
      )}

      {detail.type === "variable" && <ValuesOverview detail={detail} />}

      <UndoneSection detail={detail} setKey={setKey} />

      <DifferencesSection detail={detail} setKey={setKey} />

      {/* A schema reads as fields, or as choices, with its annotations beside its rules. One that
          embeds reads as the schemas it embeds, each under the environments that embed it. */}
      {detail.type === "schema" && entity.embed !== undefined ? (
        <SchemaEmbedOverview
          schema={entity}
          embedded={(detail.embeddedSchemas || {}) as Record<string, Record<string, unknown>>}
          environments={manifest.projectConfig.environments || []}
          inherit={manifest.projectConfig.inheritEnvironments}
          setKey={setKey}
        />
      ) : (
        detail.type === "schema" && (
          <>
            <Editable kind="structure" at={[]}>
              <SchemaOverview schema={entity} setKey={setKey} />
            </Editable>
            <SchemaExample schema={entity} setKey={setKey} />
          </>
        )
      )}

      {detail.type === "attribute" && <Structure entity={entity} setKey={setKey} />}

      {detail.type === "attribute" && (
        <AttributeConditionValues
          attribute={detail.key}
          values={detail.conditionValues}
          setKey={setKey}
        />
      )}

      {(detail.type === "segment" || detail.type === "attribute") && (
        <FeaturesReached detail={detail} setKey={setKey} />
      )}

      {detail.type === "variable" && entity.compose !== undefined && (
        <CompositionTable
          compose={entity.compose as string | Record<string, ComposeReference>}
          hasOverrides={getEnvironmentMap(entity.overrides).some(
            ([, rows]) => Array.isArray(rows) && rows.length > 0,
          )}
          composedSourceAliases={detail.composedSourceAliases}
          aliasSourceType={detail.aliasSourceType}
          setKey={setKey}
        />
      )}

      {detail.type === "variable" &&
        entity.compose !== undefined &&
        "disabledValue" in entity &&
        entity.conditions === undefined && (
          <OverviewSection title="Disabled value">
            <CompositionDisabledValue value={entity.disabledValue} />
          </OverviewSection>
        )}

      {detail.type === "variable" && entity.compose === undefined && (
        <>
          <DefaultValue key={detail.key} detail={detail} />
          {"disabledValue" in entity && (
            <OverviewSection title="Disabled value">
              <Editable kind="value" at={["disabledValue"]} label="disabled value">
                <ValueView value={entity.disabledValue} />
              </Editable>
            </OverviewSection>
          )}
          <Structure entity={entity} setKey={setKey} />
        </>
      )}
    </OverviewColumns>
  );
}

/** What the values of an attribute or a variable look like, where its type does not say it all */
function Structure(props: { entity: Record<string, unknown>; setKey?: string }) {
  const structure = getStructure(props.entity);
  return (
    <Editable kind="structure" at={[]}>
      {structure && (
        <OverviewSection title={structure === "words" ? "Allowed values" : "Structure"}>
          {structure === "words" ? (
            <AllowedValues node={props.entity} setKey={props.setKey} />
          ) : (
            <SchemaTable schema={props.entity} setKey={props.setKey} />
          )}
        </OverviewSection>
      )}
    </Editable>
  );
}

/**
 * What a definition says takes the wide column, with the facts about it in a rail beside it.
 * Where there is no room for both, or one of them is empty, they are one column, facts last.
 */
function OverviewColumns(props: { facts: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="@container">
      <div className="space-y-8 @4xl:has-[>[data-main]:not(:empty)+[data-facts]:not(:empty)]:grid @4xl:grid-cols-[minmax(0,1fr)_minmax(17rem,21rem)] @4xl:gap-10 @4xl:space-y-0">
        <div data-main className="min-w-0 space-y-8 empty:hidden">
          {props.children}
        </div>
        <div
          data-facts
          className="space-y-7 empty:hidden @4xl:[[data-main]:not(:empty)+&]:border-l @4xl:[[data-main]:not(:empty)+&]:border-border @4xl:[[data-main]:not(:empty)+&]:pl-8"
        >
          {props.facts}
        </div>
      </div>
    </div>
  );
}

/** What a definition's metadata plans, open deadlines first */
function DeadlinesSection(props: { metadata: unknown; archived: boolean }) {
  const { manifest } = useCatalog();
  // Worked out when the page is viewed, so an export never shows a stale status
  const clock = React.useMemo(() => getDeadlineClock(), []);
  const deadlines = getDeadlineEntries(props.metadata);
  if (deadlines.length === 0) return null;

  return (
    <OverviewSection title="Deadlines">
      <DeadlineList
        deadlines={deadlines}
        clock={clock}
        types={manifest.projectConfig.deadlineTypes}
        archived={props.archived}
      />
    </OverviewSection>
  );
}

/** What the root gate is checked against, and what an unmet gate returns. */
function describeRootGate(type: string, entity: Record<string, unknown>) {
  if (type === "feature") {
    return "Checked after force entries and before rules. When they are not met, the feature is disabled.";
  }
  if (entity.compose !== undefined) {
    return "Checked before composition sources and overrides. When they are not met, neither runs.";
  }
  const fallback =
    entity.useDefaultWhenDisabled === true
      ? "the default value below"
      : "disabledValue" in entity
        ? "the disabled value below"
        : "null";
  return `Checked before overrides. When they are not met, overrides are skipped and the variable returns ${fallback}.`;
}

function CompositionDisabledValue(props: { value: unknown }) {
  return (
    <Editable kind="value" at={["disabledValue"]} label="disabled value">
      {props.value === null ? (
        <code className="font-mono text-ui text-text">null</code>
      ) : (
        <ValueView value={props.value} />
      )}
    </Editable>
  );
}

export function CompositionTable(props: {
  compose: string | Record<string, ComposeReference>;
  hasOverrides?: boolean;
  composedSourceAliases?: string[];
  aliasSourceType?: string;
  setKey?: string;
}) {
  if (typeof props.compose === "string") {
    return (
      <OverviewSection title="Alias">
        <p className="mb-3 text-ui text-muted">
          {props.hasOverrides
            ? "The source variable is evaluated first. Overrides then run in order and can change its value."
            : "Returns the source variable value, including null."}
        </p>
        {props.aliasSourceType === "json" && (
          <p className="mb-3 text-ui text-muted">{DECODED_JSON_DESCRIPTION}</p>
        )}
        <OverviewMetaRow label="Source">
          <Editable kind="composition">
            <Link
              to={getEntityRoute("variable", props.compose, props.setKey)}
              className="font-mono text-xs text-primary hover:underline"
            >
              <EntityKey value={props.compose} />
            </Link>
          </Editable>
        </OverviewMetaRow>
      </OverviewSection>
    );
  }
  return (
    <OverviewSection title="Composition">
      <p className="mb-3 text-ui text-muted">
        {props.hasOverrides
          ? "Each property starts with its source value. Overrides then run in order and can change it."
          : "Each property contains its source value."}{" "}
        False and null values do not gate other members.
      </p>
      <Editable kind="composition">
        <div className="card scrolls-aside">
          <table className="w-full text-left text-ui [overflow-wrap:anywhere]">
            <thead className="caption border-b border-border">
              <tr>
                <th className="w-1/3 py-2 pl-4 pr-3 font-normal">Property</th>
                <th className="px-3 py-2 font-normal">Source</th>
                <th className="py-2 pl-3 pr-4 text-right font-normal">Kind</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {Object.entries(props.compose)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([alias, source]) => {
                  const feature = source.feature !== undefined;
                  const key = feature ? source.feature! : source.variable!;
                  const kind = !feature
                    ? props.composedSourceAliases?.includes(alias)
                      ? "Composed variable"
                      : "Global variable"
                    : source.variable !== undefined
                      ? "Feature variable"
                      : source.variation
                        ? "Variation"
                        : "Flag";
                  return (
                    <tr key={alias}>
                      <td className="py-2 pl-4 pr-3 align-top font-mono text-xs leading-5 text-text">
                        <EntityKey value={alias} />
                      </td>
                      <td className="px-3 py-2 align-top font-mono text-xs leading-5">
                        <Link
                          className="text-primary hover:underline"
                          to={
                            getEntityRoute(feature ? "feature" : "variable", key, props.setKey) +
                            (feature && source.variable !== undefined
                              ? `/variables#${slugifyFragment(source.variable)}`
                              : "")
                          }
                        >
                          {key}
                          {feature && source.variable !== undefined && (
                            <>
                              {" "}
                              / <EntityKey value={source.variable} />
                            </>
                          )}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap py-2 pl-3 pr-4 text-right align-top text-muted">
                        {kind}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </Editable>
    </OverviewSection>
  );
}

/** How a feature splits those who get it, when it has variations */
function FeatureVariations(props: { variations: unknown }) {
  const variations = Array.isArray(props.variations)
    ? (props.variations as Array<{ value?: unknown; weight?: unknown }>)
    : [];
  if (variations.length === 0) return null;

  return (
    <OverviewSection
      title="Variations"
      action={
        <Link to="variations" className="text-ui text-primary hover:underline">
          What each sets
        </Link>
      }
    >
      <div className="card p-4">
        <Editable kind="weights" at={["variations"]}>
          <AllocationBar
            items={variations.map((variation) => ({
              label: <span className="font-mono text-xs">{String(variation.value)}</span>,
              weight: Number(variation.weight) || 0,
            }))}
          />
        </Editable>
      </div>
    </OverviewSection>
  );
}

function TargetPatternChips(props: {
  type: "feature" | "variable" | "schema";
  value: unknown;
  setKey?: string;
}) {
  const icon = <KindIcon kind={props.type} className="mr-1.5 h-3.5 w-3.5 shrink-0 text-faint" />;
  if (props.value === "*") {
    return (
      <OverviewChip>
        {icon}
        all {entityLabels[props.type].plural.toLowerCase()}
      </OverviewChip>
    );
  }

  const patterns = asStringArray(props.value) || [];

  return (
    <>
      {patterns.map((pattern) =>
        pattern.includes("*") ? (
          <OverviewChip key={pattern} className="font-mono">
            {icon}
            {pattern}
          </OverviewChip>
        ) : (
          <OverviewChipLink key={pattern} to={getEntityRoute(props.type, pattern, props.setKey)}>
            {icon}
            <span className="min-w-0">
              <EntityKey value={pattern} />
            </span>
          </OverviewChipLink>
        ),
      )}
    </>
  );
}

/** A tag that opens the list it filters, such as features tagged "checkout". */
function TagChip(props: {
  tag: string;
  list: "features" | "variables" | "schemas";
  setKey?: string;
}) {
  return (
    <OverviewChipLink
      to={`${getBasePath(props.setKey)}/${props.list}?q=${encodeURIComponent(`tag:${props.tag}`)}`}
    >
      <span className="text-faint">#</span>
      {props.tag}
    </OverviewChipLink>
  );
}

function TargetTags(props: { entity: Record<string, unknown>; setKey?: string }) {
  const tags = props.entity.tags;
  const tag = typeof props.entity.tag === "string" ? props.entity.tag : undefined;
  let operator: "and" | "or" | undefined;
  let values: string[] = [];

  if (Array.isArray(tags)) {
    // Any of them is enough, which only `and` says otherwise
    operator = "or";
    values = tags.map(String);
  } else if (tags && typeof tags === "object") {
    operator = "and" in tags ? "and" : "or";
    values = asStringArray((tags as Record<string, unknown>)[operator]) || [];
  }

  if (tag) {
    values = [tag, ...values];
  }

  if (values.length === 0) {
    return null;
  }

  return (
    <OverviewMetaRow label="Tags">
      {values.map((value, index) => (
        <React.Fragment key={`${value}-${index}`}>
          {index > 0 && operator && (
            <span className="text-2xs font-medium text-faint">{operator}</span>
          )}
          <TagChip tag={value} list="features" setKey={props.setKey} />
        </React.Fragment>
      ))}
    </OverviewMetaRow>
  );
}

/** Matches the CLI's info output, which divides bytes by 1024. */
function formatKilobytes(bytes: number) {
  return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} kB`;
}

/** What a target selects by, for the rail beside what that comes to */
function TargetSelection(props: { entity: Record<string, unknown>; setKey?: string }) {
  const { entity, setKey } = props;
  const patterns = (action: "include" | "exclude") =>
    (["feature", "variable", "schema"] as const)
      .map((type) => ({ type, value: entity[`${action}${entityLabels[type].plural}`] }))
      .filter(({ value }) => value !== undefined);
  const engines = (entity.engines as { featurevisor?: unknown } | undefined)?.featurevisor;
  const selects =
    Boolean(entity.tag || entity.tags) ||
    patterns("include").length > 0 ||
    patterns("exclude").length > 0;

  return (
    <OverviewSection title="Selection">
      <Editable kind="selection">
        {!selects && <p className="mb-2 text-ui text-muted">Every feature and variable</p>}
        <OverviewMetaPanel>
          <TargetTags entity={entity} setKey={setKey} />
          {(["include", "exclude"] as const).map((action) => {
            const listed = patterns(action);
            return listed.length === 0 ? null : (
              <OverviewMetaRow key={action} label={action === "include" ? "Includes" : "Excludes"}>
                {listed.map(({ type, value }) => (
                  <TargetPatternChips key={type} type={type} value={value} setKey={setKey} />
                ))}
              </OverviewMetaRow>
            );
          })}
          {entity.includeAnnotations === false && (
            <OverviewMetaRow label="Annotations">
              <span className="text-muted">left out of its schemas</span>
            </OverviewMetaRow>
          )}
          {engines !== undefined && (
            <OverviewMetaRow label="Engines">
              <OverviewChip>{`featurevisor ${String(engines)}`}</OverviewChip>
            </OverviewMetaRow>
          )}
          {entity.schemaVersion !== undefined ? (
            <OverviewMetaRow label="Schema version">
              <OverviewChip>{String(entity.schemaVersion)}</OverviewChip>
              {entity.schemaVersion === "2" ? (
                <span className="text-xs text-muted">
                  Converted for <code>@featurevisor/sdk</code> v3
                </span>
              ) : null}
            </OverviewMetaRow>
          ) : null}
        </OverviewMetaPanel>
      </Editable>
    </OverviewSection>
  );
}

/** What a target comes to: how much of the project it carries, and the datafiles built from it */
function TargetDefinition(props: {
  detail: EntityDetail;
  entity: Record<string, unknown>;
  setKey?: string;
}) {
  const { entity } = props;
  const { index } = useCatalogIndex(props.setKey);
  const pulledIn = Object.keys(props.detail.contentPulledIn || {}).length;
  const hasContext =
    entity.context && typeof entity.context === "object" && Object.keys(entity.context).length > 0;
  const contents = (["feature", "variable", "segment"] as const).map((type) => ({
    type,
    count: props.detail.relationships?.[`${type}s`]?.length || 0,
    // Archived ones too, as the sidebar and the lists count them
    total: index?.entities[type]?.length || 0,
  }));
  const datafiles = props.detail.datafiles || [];
  const largest = Math.max(...datafiles.map((datafile) => datafile.bytes), 1);

  return (
    <>
      <OverviewSection
        title="Contents"
        action={
          <Link to="contents" className="text-ui text-primary hover:underline">
            Everything in it
          </Link>
        }
      >
        <ul className="card divide-y divide-border">
          {contents
            .filter(({ count, total }) => count > 0 || total > 0)
            .map(({ type, count, total }) => (
              <MeterRow
                key={type}
                label={
                  <>
                    <KindIcon kind={type} className="h-4 w-4 text-faint" />
                    {entityLabels[type].plural}
                  </>
                }
                share={total > 0 ? (count / total) * 100 : 100}
                value={count}
                note={total > count ? `of ${total}` : total > 0 ? "all" : undefined}
              />
            ))}
          {pulledIn > 0 && (
            <li
              className="px-4 py-2.5 text-xs text-muted"
              data-tip="The Target does not select them, but entities it selects depend on them."
            >
              {pulledIn} pulled in as {pulledIn === 1 ? "a dependency" : "dependencies"}
            </li>
          )}
        </ul>
      </OverviewSection>
      {datafiles.length > 0 && (
        <OverviewSection title={datafiles.length === 1 ? "Datafile" : "Datafiles"}>
          {/* A bar compares datafiles, so one of them is only its size */}
          {datafiles.length === 1 ? (
            <DatafileSize datafile={datafiles[0]} />
          ) : (
            <ul className="card divide-y divide-border">
              {datafiles.map((datafile) => (
                <MeterRow
                  key={datafile.environment ?? ""}
                  label={<span className="font-mono">{datafile.environment}</span>}
                  share={(datafile.bytes / largest) * 100}
                  value={formatKilobytes(datafile.bytes)}
                  note={`${formatKilobytes(datafile.gzipBytes)} gzipped`}
                />
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-faint">
            Estimated. The revision is a placeholder, and your host may compress differently.
          </p>
        </OverviewSection>
      )}
      {hasContext ? (
        <OverviewSection title="Context">
          <p className="mb-2 text-ui text-muted">
            Known when the datafile is built, so conditions on it are settled then.
          </p>
          <ValueView value={entity.context} />
        </OverviewSection>
      ) : null}
    </>
  );
}

function DatafileSize(props: { datafile: NonNullable<EntityDetail["datafiles"]>[number] }) {
  const { environment, bytes, gzipBytes } = props.datafile;
  return (
    <p className="text-ui tabular-nums text-muted">
      {environment && <span className="mr-3 font-mono text-xs text-text">{environment}</span>}
      <span className="text-text">{formatKilobytes(bytes)}</span>, {formatKilobytes(gzipBytes)}{" "}
      gzipped
    </p>
  );
}

/**
 * A name, how much of the whole it is, and the amount, in three lanes that line up. On a phone the
 * bar has a line of its own below the two.
 */
function MeterRow(props: {
  label: React.ReactNode;
  share: number;
  value: React.ReactNode;
  note?: React.ReactNode;
}) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-2.5 text-ui leading-5 sm:grid-cols-[8rem_minmax(0,1fr)_9rem]">
      <span className="flex min-w-0 items-center gap-2 text-text">{props.label}</span>
      <Meter value={props.share} className="max-sm:order-last max-sm:col-span-2" />
      <span className="whitespace-nowrap tabular-nums text-text">
        {props.value}
        {props.note && <span className="ml-1.5 text-muted">{props.note}</span>}
      </span>
    </li>
  );
}

function EntityStatusBadges(props: { entity: Record<string, unknown> }) {
  const hasBadges =
    props.entity.archived === true ||
    props.entity.deprecated === true ||
    props.entity.promotable === false;

  if (!hasBadges) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {props.entity.archived === true && <Badge>archived</Badge>}
      {props.entity.deprecated === true && <Badge tone="warning">deprecated</Badge>}
      {props.entity.promotable === false && <Badge>not promotable</Badge>}
    </div>
  );
}

function LinkedEntityChips(props: { type: CatalogEntityType; values?: string[]; setKey?: string }) {
  if (!props.values?.length) {
    return null;
  }

  return (
    <>
      {props.values.map((value) => (
        <OverviewChipLink key={value} to={getEntityRoute(props.type, value, props.setKey)}>
          {value}
        </OverviewChipLink>
      ))}
    </>
  );
}

function hasBucketBy(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return false;
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  return true;
}

function getAttributeEntityKey(attributePath: string) {
  return attributePath.split(".")[0];
}

function BucketByDisplay(props: { value: unknown; setKey?: string }) {
  const value = props.value;

  if (!hasBucketBy(value)) {
    return null;
  }

  if (typeof value === "string") {
    return (
      <OverviewChipLink
        to={getEntityRoute("attribute", getAttributeEntityKey(value), props.setKey)}
      >
        <EntityKey value={value} className="font-mono" />
      </OverviewChipLink>
    );
  }

  if (Array.isArray(value)) {
    return (
      <>
        {value.map((item, index) => (
          <React.Fragment key={index}>
            {index > 0 && <span className="text-xs text-faint">and</span>}
            <BucketByDisplay setKey={props.setKey} value={item} />
          </React.Fragment>
        ))}
      </>
    );
  }

  if (typeof value === "object" && value !== null && "or" in value) {
    const orValue = (value as { or: unknown }).or;
    const orItems = Array.isArray(orValue) ? orValue : [orValue];

    return (
      <>
        {orItems.map((item, index) => (
          <React.Fragment key={index}>
            {index > 0 && <span className="text-xs text-faint">or</span>}
            <BucketByDisplay setKey={props.setKey} value={item} />
          </React.Fragment>
        ))}
      </>
    );
  }

  return (
    <OverviewChip>
      <ValueParts value={value} />
    </OverviewChip>
  );
}

/** Attributes an entity reads from context, directly or through segments. */
function getContextAttributes(dependencies: EntityDependencies) {
  return [...dependencies.uses, ...dependencies.usesIndirectly]
    .filter((entry) => entry.type === "attribute")
    .map((entry) => entry.key)
    .sort((left, right) => left.localeCompare(right));
}

function MoreThroughLink(props: { count: number; alone?: boolean }) {
  if (!props.count) return null;
  return (
    <Link to="usage" className="text-xs font-medium text-primary hover:underline">
      {props.alone
        ? `${props.count} through other entities`
        : `and ${props.count} more through them`}
    </Link>
  );
}

/**
 * What uses this entity and what it uses, as linked chips naming their types. Indirect ones are
 * counted and linked to the Usage tab, which shows each chain.
 */
function DependencyRows(props: {
  detail: EntityDetail;
  dependencies: EntityDependencies;
  setKey?: string;
}) {
  const { detail, dependencies, setKey } = props;
  const summaryOf = useSummaryLookup(setKey);
  const requiredBy = getRequiredBy(detail);
  const composedBy = (detail.usedBy || [])
    .filter(
      (owner) =>
        owner.type === "variable" &&
        owner.locations.some(
          (location) => location.startsWith("compose ") || location.startsWith("alias of "),
        ),
    )
    .map((owner) => ({ type: "variable" as const, key: owner.key }));
  const dependsOn = dependencies.uses.filter((entry) => entry.type !== "attribute");
  const indirectUsers = dependencies.usedIndirectlyBy.length;
  const indirectDependencies = dependencies.usesIndirectly.filter(
    (entry) => entry.type !== "attribute",
  ).length;
  const context = getContextAttributes(dependencies);
  const chips = (nodes: Array<{ type: CatalogEntityType; key: string }>) =>
    nodes.map((node) => (
      <ReferenceChip
        key={`${node.type}:${node.key}`}
        reference={node}
        summary={summaryOf(node)}
        setKey={setKey}
      />
    ));

  return (
    <>
      {/* Segments and schemas summarise their users in a count row of their own, and a schema
          lists the schemas that embed it in an Embedded by row. */}
      {detail.type !== "segment" &&
        detail.type !== "schema" &&
        (requiredBy.length > 0 || indirectUsers > 0) && (
          <OverviewMetaRow label="Used by">
            {chips(requiredBy)}
            <MoreThroughLink count={indirectUsers} alone={requiredBy.length === 0} />
          </OverviewMetaRow>
        )}
      {composedBy.length > 0 && (
        <OverviewMetaRow label="Composed by">{chips(composedBy)}</OverviewMetaRow>
      )}
      {(dependsOn.length > 0 || indirectDependencies > 0) && (
        <OverviewMetaRow label="Depends on">
          {chips(dependsOn)}
          <MoreThroughLink count={indirectDependencies} alone={dependsOn.length === 0} />
        </OverviewMetaRow>
      )}
      {context.length > 0 && (
        <OverviewMetaRow label="Context">
          {context.map((key) => (
            <OverviewChipLink key={key} to={getEntityRoute("attribute", key, setKey)}>
              <span className="font-mono">{key}</span>
            </OverviewChipLink>
          ))}
        </OverviewMetaRow>
      )}
    </>
  );
}

function hasDependencies(detail: EntityDetail, dependencies: EntityDependencies) {
  return Boolean(
    detail.usedBy?.length ||
    dependencies.usedIndirectlyBy.length ||
    dependencies.uses.length ||
    dependencies.usesIndirectly.length,
  );
}

/** The targets a feature or a variable is in, or that it is in none, so that nothing gets it */
function TargetsRow(props: { detail: EntityDetail; setKey?: string }) {
  const { detail, setKey } = props;
  const { manifest } = useCatalog();
  const { index } = useCatalogIndex(setKey);
  const targets = detail.relationships?.targets || [];
  // Not while they are still being read, nor for what is archived or a project without any
  const isInNone =
    !manifest.dev?.pending?.includes("targets") &&
    detail.entity.archived !== true &&
    Boolean(index?.entities.target?.length);
  const draw = (keys: string[], offer?: React.ReactNode) =>
    keys.length > 0 ? (
      <OverviewMetaRow label="Targets">
        <LinkedEntityChips type="target" values={keys} setKey={setKey} />
      </OverviewMetaRow>
    ) : isInNone ? (
      <OverviewMetaRow label="Targets">
        <Badge>none</Badge>
        <span className="text-xs text-muted">so no application gets it</span>
        {offer}
      </OverviewMetaRow>
    ) : null;
  return (
    <Editable kind="targets" targets={targets} draw={draw}>
      {draw(targets)}
    </Editable>
  );
}

function EntityOverviewMeta(props: {
  detail: EntityDetail;
  entity: Record<string, unknown>;
  setKey?: string;
}) {
  const { detail, entity, setKey } = props;
  const isEditorial = useEditorial();
  const dependencies = useEntityDependencies(detail, setKey);
  const tags = asStringArray(entity.tags);
  const targets = detail.relationships?.targets;
  const targetsRow = <TargetsRow detail={detail} setKey={setKey} />;
  const hasStatus =
    entity.archived === true || entity.deprecated === true || entity.promotable === false;
  const owners = getOwners(entity.metadata);
  const ownerRow =
    owners.length || isEditorial ? (
      <Editable kind="fact" name="owner" label="Owner">
        {owners.length > 0 && (
          <OverviewMetaRow label={owners.length === 1 ? "Owner" : "Owners"}>
            <OwnerChips owners={owners} type={detail.type} setKey={setKey} />
          </OverviewMetaRow>
        )}
      </Editable>
    ) : null;
  const tagsRow =
    tags?.length || isEditorial ? (
      <Editable kind="fact" name="tags" label="Tags">
        {tags && tags.length > 0 && (
          <OverviewMetaRow label="Tags">
            {tags.map((tag) => (
              <TagChip
                key={tag}
                tag={tag}
                list={entityTypeToPath[detail.type] as "features" | "variables" | "schemas"}
                setKey={setKey}
              />
            ))}
          </OverviewMetaRow>
        )}
      </Editable>
    ) : null;
  // The rest of the metadata closes the panel, below a rule
  const metadataEntries = getMetadataEntries(entity.metadata);
  const metadata = metadataEntries.length ? <MetadataFields entries={metadataEntries} /> : null;

  if (detail.type === "feature") {
    const showBucketBy = hasBucketBy(entity.bucketBy);
    const hasFacts = showBucketBy;
    const hasRelations =
      Boolean(tags?.length) || Boolean(targets?.length) || hasDependencies(detail, dependencies);

    if (!hasStatus && !ownerRow && !hasFacts && !hasRelations && !metadata) {
      return null;
    }

    return (
      <OverviewMetaPanel footer={metadata} footerLabel="Metadata">
        {hasStatus && (
          <OverviewMetaRow label="Status">
            <EntityStatusBadges entity={entity} />
          </OverviewMetaRow>
        )}
        {ownerRow}
        {showBucketBy && (
          <Editable kind="fact" name="bucketBy" label="Bucket by">
            <OverviewMetaRow label="Bucket by">
              <BucketByDisplay value={entity.bucketBy} setKey={setKey} />
            </OverviewMetaRow>
          </Editable>
        )}
        {tagsRow}
        {targetsRow}
        <DependencyRows detail={detail} dependencies={dependencies} setKey={setKey} />
      </OverviewMetaPanel>
    );
  }

  if (detail.type === "variable") {
    // The Structure table below already names the type of objects and arrays.
    const hasType =
      getStructure(entity) !== "parts" &&
      (entity.compose !== undefined ||
        Boolean(entity.type) ||
        (Array.isArray(entity.oneOf) && entity.oneOf.length > 0));
    const typeLabel =
      typeof entity.compose === "string"
        ? formatVariableType(detail.aliasSourceType || "unknown", true)
        : entity.compose !== undefined
          ? "object"
          : getTypeName(entity);
    const schemaKey = typeof entity.schema === "string" ? entity.schema : undefined;
    const hasFacts = hasType || Boolean(schemaKey);
    const hasRelations =
      Boolean(tags?.length) || Boolean(targets?.length) || hasDependencies(detail, dependencies);

    if (!hasStatus && !ownerRow && !hasFacts && !hasRelations && !metadata) {
      return null;
    }

    return (
      <OverviewMetaPanel footer={metadata} footerLabel="Metadata">
        {hasStatus && (
          <OverviewMetaRow label="Status">
            <EntityStatusBadges entity={entity} />
          </OverviewMetaRow>
        )}
        {ownerRow}
        {hasType ? (
          <OverviewMetaRow label="Type">
            <Editable kind="type" at={[]}>
              <OverviewChip>{typeLabel}</OverviewChip>
              {entity.compose !== undefined && <Badge>composed</Badge>}
            </Editable>
          </OverviewMetaRow>
        ) : null}
        {schemaKey ? (
          <Editable kind="fact" name="schema" label="Schema">
            <OverviewMetaRow label="Schema">
              <OverviewChipLink to={getEntityRoute("schema", schemaKey, setKey)}>
                {schemaKey}
              </OverviewChipLink>
            </OverviewMetaRow>
          </Editable>
        ) : null}
        {tagsRow}
        {targetsRow}
        <DependencyRows detail={detail} dependencies={dependencies} setKey={setKey} />
      </OverviewMetaPanel>
    );
  }

  const typeShownInStructure =
    detail.type === "schema" &&
    usesSchemaStructureTable(entity) &&
    getStructure(entity) === "parts";
  const showType =
    (detail.type === "attribute" || detail.type === "schema") &&
    !typeShownInStructure &&
    Boolean(entity.type || (Array.isArray(entity.oneOf) && entity.oneOf.length > 0));
  const usedBy = <UsedByRow detail={detail} dependencies={dependencies} />;
  const hasUsage =
    detail.type === "segment" || detail.type === "attribute" || detail.type === "schema";
  // Segments come along with what uses them, and a schema reaches an application through its Targets.
  const listedTargets = detail.type === "segment" || detail.type === "schema" ? targets : undefined;

  if (!hasStatus && !ownerRow && !showType && !hasUsage && !metadata) {
    return null;
  }

  return (
    <OverviewMetaPanel footer={metadata} footerLabel="Metadata">
      {hasStatus && (
        <OverviewMetaRow label="Status">
          <EntityStatusBadges entity={entity} />
        </OverviewMetaRow>
      )}
      {ownerRow}
      {showType && (
        <OverviewMetaRow label="Type">
          <Editable kind="type" at={[]}>
            <OverviewChip>{getTypeName(entity)}</OverviewChip>
          </Editable>
        </OverviewMetaRow>
      )}
      {detail.type === "schema" && tagsRow}
      {listedTargets?.length ? (
        <OverviewMetaRow label="Targets">
          <LinkedEntityChips type="target" values={listedTargets} setKey={setKey} />
        </OverviewMetaRow>
      ) : null}
      {detail.type === "schema" && detail.relationships?.embeddedBy?.length ? (
        <OverviewMetaRow label="Embedded by">
          <LinkedEntityChips
            type="schema"
            values={detail.relationships.embeddedBy}
            setKey={setKey}
          />
        </OverviewMetaRow>
      ) : null}
      {hasUsage && usedBy}
      {(detail.type === "segment" || detail.type === "schema") && (
        <DependencyRows detail={detail} dependencies={dependencies} setKey={setKey} />
      )}
    </OverviewMetaPanel>
  );
}

function formatCounts(counts: Array<[CatalogEntityType, number]>) {
  const parts = counts
    .filter(([, count]) => count > 0)
    .map(
      ([type, count]) =>
        `${count} ${(count === 1 ? entityLabels[type].singular : entityLabels[type].plural).toLowerCase()}`,
    );
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
    : parts[0] || "";
}

/**
 * How many features and variables use a segment, attribute or schema, directly or through
 * other entities. When that differs from what refers to it directly, the direct count follows.
 */
function UsedByRow(props: { detail: EntityDetail; dependencies: EntityDependencies }) {
  const { detail } = props;
  const reach = [
    ["feature", detail.relationships?.features?.length || 0],
    ["variable", detail.relationships?.variables?.length || 0],
    // Schemas whose conditions read a segment or an attribute, once something uses the schema.
    ...(detail.type === "schema"
      ? []
      : [["schema", detail.relationships?.schemas?.length || 0] as [CatalogEntityType, number]]),
  ] as Array<[CatalogEntityType, number]>;
  const direct = countUsedBy(detail);
  const directText = formatCounts(
    (["feature", "variable", "segment", "schema"] as const).map((type) => [
      type,
      direct[type] || 0,
    ]),
  );
  const reachText = reach
    .filter(([, count]) => count > 0)
    .map(
      ([type, count]) =>
        `${count} ${(count === 1 ? entityLabels[type].singular : entityLabels[type].plural).toLowerCase()}`,
    )
    .join(" · ");
  // Applications validate with a schema its Targets deliver, which no feature or variable shows,
  // and with one a schema that embeds it carries.
  const delivered =
    detail.type === "schema" && !reachText && Boolean(detail.relationships?.targets?.length);
  const embedded =
    detail.type === "schema" &&
    !reachText &&
    !delivered &&
    Boolean(detail.relationships?.usedThroughEmbed?.length);
  const showDirect =
    detail.type !== "schema" &&
    Boolean(directText) &&
    (props.dependencies.usedIndirectlyBy.length > 0 ||
      Boolean(direct.segment) ||
      Boolean(direct.schema));

  return (
    <OverviewMetaRow label="Used by">
      {reachText ? (
        <Link to="usage" className="beside-caption text-ui leading-6 text-primary hover:underline">
          {reachText}
        </Link>
      ) : delivered ? (
        <span className="beside-caption text-ui leading-6 text-text">
          Applications, through its Targets
        </span>
      ) : embedded ? (
        <span className="beside-caption text-ui leading-6 text-text">
          Applications, through the schemas that embed it
        </span>
      ) : (
        <Badge>unused</Badge>
      )}
      {showDirect && (
        <span className="basis-full text-xs leading-5 text-muted">
          {reachText
            ? `directly by ${directText}`
            : `only referred to by ${directText} that no feature or variable uses`}
        </span>
      )}
    </OverviewMetaRow>
  );
}
