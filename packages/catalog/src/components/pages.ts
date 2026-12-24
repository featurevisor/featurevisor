import type { Kind } from "./icons";

/** A page of the Catalog, for the palette and for the shortcut that opens it */
export interface CatalogPage {
  kind: Kind;
  /** What follows the project's or the set's path */
  path: string;
  label: string;
  /** The key that opens it after "g" */
  key: string;
}

/** Every page, in the sidebar's order */
export const CATALOG_PAGES: CatalogPage[] = [
  { kind: "overview", path: "", label: "Overview", key: "o" },
  { kind: "feature", path: "features", label: "Features", key: "f" },
  { kind: "variable", path: "variables", label: "Variables", key: "v" },
  { kind: "attribute", path: "attributes", label: "Attributes", key: "a" },
  { kind: "segment", path: "segments", label: "Segments", key: "s" },
  { kind: "target", path: "targets", label: "Targets", key: "t" },
  { kind: "schema", path: "schemas", label: "Schemas", key: "c" },
  { kind: "test", path: "tests", label: "Tests", key: "e" },
  { kind: "rollouts", path: "rollouts", label: "Rollouts", key: "r" },
  { kind: "deadlines", path: "deadlines", label: "Deadlines", key: "d" },
  { kind: "query", path: "query", label: "Query", key: "q" },
  { kind: "history", path: "history", label: "History", key: "h" },
];

export function getPageRoute(basePath: string, page: CatalogPage) {
  return page.path ? `${basePath}/${page.path}` : basePath || "/";
}
