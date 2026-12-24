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
 * Why an environment is without a definition: "yet" when one before it has it, as it is on its
 * way, "gone" when only later ones do, and "removed" when it was taken out there alone.
 */
export type Absence = "yet" | "gone" | "removed";

export function getAbsence(
  versions: number[] | undefined,
  environments: string[] | undefined,
  environment: string | undefined,
): Absence | undefined {
  const position = environment ? (environments || []).indexOf(environment) : -1;
  if (!versions || position === -1 || versions[position] > 0) return undefined;
  if (versions[position] < 0) return "removed";
  return versions.slice(0, position).some((version) => version > 0) ? "yet" : "gone";
}

/** Where a definition is when it is not everywhere, by whichever is shorter to name */
export function describePresence(versions: number[] | undefined, environments: string[] = []) {
  if (!versions?.some((version) => version <= 0)) return undefined;
  const present = environments.filter((_, position) => versions[position] > 0);
  const absent = environments.filter((_, position) => versions[position] <= 0);
  if (absent.every((environment) => versions[environments.indexOf(environment)] < 0)) {
    return `removed from ${joinWords(absent)}`;
  }
  return present.length <= absent.length
    ? `only in ${joinWords(present)}`
    : `not in ${joinWords(absent)}`;
}

/**
 * How a definition differs between the environments that have it: where it was changed, when that
 * is known, and otherwise only where it is not the same as in the last one.
 */
export function describeDifference(
  { versions = [], underway = [], undone = [] }: Partial<EntitySummary>,
  environments: string[] = [],
) {
  const differing = getDifferingEnvironments(versions, environments);
  if (differing.length === 0) return undefined;
  // Its own version, rather than one an environment before it has as well
  const own = undone.filter((environment) => {
    const position = environments.indexOf(environment);
    return versions[position] > 0 && versions.indexOf(versions[position]) === position;
  });
  const changed = environments.filter(
    (environment) =>
      own.includes(environment) ||
      (underway.includes(environment) && differing.includes(environment)),
  );
  return changed.length > 0
    ? `changed in ${joinWords(changed)}`
    : `differs in ${joinWords(differing)}`;
}

const versionsOf = new WeakMap<EntitySummary, EntitySummary[]>();

/**
 * A summary as every environment has it, the one shown first, so a filter finds a definition by
 * what any of them says. Where it exists stays the same in all of them.
 */
export function getSummaryVersions(entity: EntitySummary): EntitySummary[] {
  if (!entity.elsewhere) return [entity];
  let versions = versionsOf.get(entity);
  if (!versions) {
    versions = [
      entity,
      ...entity.elsewhere.map((other) => ({
        ...entity,
        ...other,
        environments: entity.environments,
      })),
    ];
    versionsOf.set(entity, versions);
  }
  return versions;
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
      undone: perEnvironment.undone,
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

/** A definition with what its summary says of its versions */
export interface VersionedEntity {
  type: CatalogEntityType;
  entity: EntitySummary;
}

const byLastModified = (a: VersionedEntity, b: VersionedEntity) =>
  (b.entity.lastModified?.timestamp || "").localeCompare(a.entity.lastModified?.timestamp || "");

/**
 * What is on its way to the last environment, last changed first, and what differs without
 * enough history to tell which way it goes. Each environment has tests of its own.
 */
export function getMovement(entities: VersionedEntity[]) {
  const definitions = entities.filter(({ type }) => type !== "test");
  return {
    underway: definitions.filter(({ entity }) => entity.underway).sort(byLastModified),
    unsure: definitions.filter(({ entity }) => entity.unsure).sort(byLastModified),
  };
}
