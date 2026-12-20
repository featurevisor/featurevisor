/**
 * What Featurevisor's own packages built on this one read, such as
 * `@featurevisor/schemas-react`. Not public API: it changes with any release,
 * so those packages depend on this one at exactly their own version.
 */
export { EMPTY_LIST } from "./derived.js";
export {
  isNeverAborted,
  isPromise,
  parseResult,
  readValues,
  standardProps,
  validity,
} from "./handle.js";
export type { CheckWrapper, SchemaHandleImpl } from "./handle.js";
export { getInternals } from "./instance.js";
export type { SchemasInternals } from "./instance.js";
export { assignOwn } from "./paths.js";
export { FIRST_RELEASE } from "./store.js";
