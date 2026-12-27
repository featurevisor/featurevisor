import { getBasePath, getEntityListRoute, getEntityRoute } from "../entityTypes";
import { savedQueryHref } from "../query/link";
import type { CatalogEntityType } from "../types";
import type { Definition } from "./client";

/** Scenarios have their pages among the tests */
const typeOf = (kind: Definition["kind"]) =>
  (kind === "scenario" ? "test" : kind) as CatalogEntityType;

/** Where a definition is shown, which for a saved query is the page that runs it */
export function getRoute(kind: Definition["kind"], key: string, setKey?: string) {
  return kind === "query"
    ? savedQueryHref(getBasePath(setKey), key)
    : getEntityRoute(typeOf(kind), key, setKey);
}

export function getListRoute(kind: Definition["kind"], setKey?: string) {
  return kind === "query"
    ? `${getBasePath(setKey)}/query`
    : getEntityListRoute(typeOf(kind), setKey);
}

/** What is not committed, of all sets there are */
export const CHANGES_ROUTE = "/changes";

/** What a definition is called in the middle of a sentence */
export const getNoun = (kind: Definition["kind"]) => (kind === "query" ? "saved query" : kind);
