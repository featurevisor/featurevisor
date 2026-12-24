import type { CatalogEntityType, EntityDetail, EntitySummary } from "./types";

/**
 * For a project that keeps each environment in a set of its own, which the exporter shows as one
 * project: what each environment has of a definition, and how to say where it is or differs.
 */

/** What a definition says for each environment, which each set says for its own */
export const ENVIRONMENT_FIELDS: Partial<Record<CatalogEntityType, string[]>> = {
  feature: ["rules", "force", "expose"],
  variable: ["overrides"],
};

type Definition = Record<string, unknown>;

/** "dev, staging and qa" */
export function joinWords(words: string[]) {
  return words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
    : words.join("");
}

/**
 * Whether an environment is without the definition: "yet" when one before it has it, as it is on
 * its way, and "gone" when only later ones do.
 */
export function getAbsence(
  versions: number[] | undefined,
  environments: string[] | undefined,
  environment: string | undefined,
): "yet" | "gone" | undefined {
  const position = environment ? (environments || []).indexOf(environment) : -1;
  if (!versions || versions[position] !== 0) return undefined;
  return versions.slice(0, position).some((version) => version > 0) ? "yet" : "gone";
}

/** Where a definition is when it is not everywhere, by whichever is shorter to name */
export function describePresence(versions: number[] | undefined, environments: string[] = []) {
  if (!versions?.includes(0)) return undefined;
  const present = environments.filter((_, position) => versions[position] > 0);
  const absent = environments.filter((_, position) => versions[position] === 0);
  return present.length <= absent.length
    ? `only in ${joinWords(present)}`
    : `not in ${joinWords(absent)}`;
}

/** Environments whose definition is not the one shown, which is the last environment's */
export function getDifferingEnvironments(
  versions: number[] | undefined,
  environments: string[] = [],
) {
  const last = [...(versions || [])].reverse().find((version) => version > 0);
  return environments.filter(
    (_, position) => versions && versions[position] > 0 && versions[position] !== last,
  );
}

/** A definition as an environment's own set has it, without what every environment shows at once */
export function getDefinitionIn(detail: EntityDetail, environment: string | undefined) {
  const { perEnvironment } = detail;
  if (!perEnvironment || !environment || environment === perEnvironment.shown) return detail.entity;
  const other = perEnvironment.others[environment];
  return other && (other.entity || detail.entity);
}

/** Environments to choose between where definitions, or a test's results, are not all the same */
export function getEnvironmentChoices(detail: EntityDetail) {
  const { perEnvironment, environments = [] } = detail;
  if (!perEnvironment) return [];
  const others = Object.values(perEnvironment.others);
  if (!others.some((other) => other.entity || other.report)) return [];
  return environments.filter((_, position) => perEnvironment.versions[position] > 0);
}

/**
 * The detail as another environment has it. Rules, force entries and overrides stay every
 * environment's, as they are shown side by side.
 */
export function getDetailIn(detail: EntityDetail, environment: string | undefined): EntityDetail {
  const { perEnvironment } = detail;
  const other = environment ? perEnvironment?.others[environment] : undefined;
  if (!perEnvironment || !environment || !other) return detail;

  const own: Definition = { ...detail.entity };
  const shared: Definition = {};
  for (const field of ENVIRONMENT_FIELDS[detail.type] || []) {
    if (own[field] !== undefined) shared[field] = own[field];
    delete own[field];
  }
  return {
    ...detail,
    entity: { ...(other.entity || own), ...shared },
    sourcePath: other.sourcePath,
    editLinks: other.editLinks,
    report: other.report,
    perEnvironment: {
      shown: environment,
      versions: perEnvironment.versions,
      others: {
        ...Object.fromEntries(
          Object.entries(perEnvironment.others)
            .filter(([key]) => key !== environment)
            .map(([key, item]) => [key, { ...item, entity: item.entity || own }]),
        ),
        [perEnvironment.shown]: {
          entity: own,
          sourcePath: detail.sourcePath,
          editLinks: detail.editLinks,
          report: detail.report,
        },
      },
    },
  };
}

/** A definition the last environment is still to get, or to get a change of */
export interface Underway {
  type: CatalogEntityType;
  entity: EntitySummary;
  versions: number[];
}

/**
 * What is on its way to the last environment, last changed first. One only later environments
 * have is not, as promotions add and change definitions but never remove them.
 */
export function getUnderway(
  entities: Array<{ type: CatalogEntityType; entity: EntitySummary }>,
): Underway[] {
  return entities
    .flatMap(({ type, entity }) => {
      const { versions } = entity;
      // One that is never promoted is meant to differ, and each environment has its own tests
      if (!versions || type === "test" || entity.promotable === false) return [];
      const isNew = versions[versions.length - 1] === 0;
      return isNew || !versions.includes(0) ? [{ type, entity, versions }] : [];
    })
    .sort((a, b) =>
      (b.entity.lastModified?.timestamp || "").localeCompare(
        a.entity.lastModified?.timestamp || "",
      ),
    );
}
