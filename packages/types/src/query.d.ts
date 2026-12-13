import type { Metadata } from "./metadata";

export type QueryKey = string;

/**
 * A query kept in the project, run by key from the CLI and listed in the Catalog's Query page.
 * It configures tools only, so it never reaches a datafile, a target or state.
 */
export interface Query {
  description: string;
  metadata?: Metadata;
  /** The report, in FQL, as the Query page and `featurevisor query` run it */
  query: string;
}
