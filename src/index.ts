/**
 * `@oxiddb/node` — a typed HTTP client for a running `oxd-server`.
 *
 * Transport-only: every public server endpoint has a method on {@link OxidClient};
 * there is no embedded DB or reasoning. See the README for the golden path.
 */
export { OxidClient } from "./client.js";
export { Transaction } from "./transaction.js";
export {
  QueryBuilder,
  queryBuilder,
  type OxqlValue,
  type DistanceUnit,
} from "./query-builder.js";
export {
  DEFAULT_CONFIG,
  SDK_VERSION,
  resolveConfig,
  type OxidConfig,
  type RequestOpts,
  type DebugRecord,
} from "./config.js";
export {
  OxidError,
  OxidNetworkError,
  OxidHttpError,
  OxidDecodeError,
  OxidUsageError,
  OxidCommitRefusedError,
  type OxidErrorBody,
  type OxidErrorCode,
} from "./errors.js";
export { paginate } from "./pagination.js";
// The `$geo` document-value helper (geo-01): `geo(lat, lon)` → `{ $geo: { lat, lon } }`.
export { geo } from "./types/geo.js";

// All wire-contract types.
export type * from "./types/index.js";
