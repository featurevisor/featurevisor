/**
 * What Featurevisor's own packages built on this one read, such as
 * `@featurevisor/schemas-react`. Not public API. Those packages take this one as
 * a peer from the release they were published with, so an application may hold a
 * newer one: within a major, add to what this exports, and change or remove none
 * of it.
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
export { matchesFormat } from "./formats.js";
export { BESIDE_REFERENCE, pastReference } from "./engine.js";
export { variantObjects, variantsOf } from "./variants.js";
export type { Variants } from "./variants.js";
export { isDefaultRead, isRead, READ_KEYWORDS } from "./keywords.js";
export { getInternals, onContext } from "./instance.js";
export type { SchemasInternals } from "./instance.js";
export { assignOwn } from "./paths.js";
export { FIRST_SDK_RELEASE } from "./store.js";
