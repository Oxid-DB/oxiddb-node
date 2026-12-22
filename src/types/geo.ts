import type { JsonValue } from "./common.js";
import { OxidUsageError } from "../errors.js";

/**
 * Geospatial surface (geo-01..04, server ≥ 0.9.7): the `GeoPoint` document
 * value, the `$geo` ingest helper, and the typed
 * `POST /documents/{name}/_search/geo` call. The OxQL forms (`WITHIN … OF`,
 * `SORT DISTANCE(...)`) go through the ordinary `query` / `queryAll` methods
 * (or the {@link QueryBuilder} `within` / `sortDistance` stages) and surface
 * `distance_m` on each `QueryHit`.
 */

/**
 * A geographic point in degrees: `lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`.
 *
 * A type ALIAS, not an `interface`, and that is load-bearing: TypeScript infers
 * an implicit index signature for an object type alias but never for an
 * interface, so as an interface this was not assignable to `JsonValue`'s
 * `{ [key: string]: JsonValue }` arm — which made `geo(...)` unusable with
 * `insertDocument()`, the one method it exists to feed. The documented
 * quickstart in README.md did not compile.
 */
export type GeoPoint = {
  lat: number;
  lon: number;
};

/**
 * The on-the-wire encoding of a `GeoPoint` document field: `{"$geo":{lat,lon}}`.
 * The server validates the ranges on ingest (400 `BAD_REQUEST` "invalid $geo
 * point"). Note the two read shapes:
 *   - `GET /documents/{c}/{id}` echoes the field **verbatim** (`{ $geo: {lat, lon} }`);
 *   - `POST /query` `PROJECT <field>` projects it as a plain `{ lat, lon }` (no `$geo`).
 */
export type GeoValue = { $geo: GeoPoint };

/**
 * Compile-time proof that a `GeoValue` can actually be stored in an
 * `OxidDocument` — i.e. that `insertDocument(c, { location: geo(...) })`
 * TYPECHECKS. Emits nothing.
 *
 * This is not ceremony. `GeoPoint` was an `interface`, and TypeScript infers an
 * implicit index signature for an object type ALIAS but never for an interface,
 * so `GeoValue` was not assignable to `JsonValue`'s `{ [key: string]: JsonValue }`
 * arm and the documented quickstart in README.md did not compile. The test
 * suites could not catch it: `tsconfig.test.json` excludes `test/**` (#1275),
 * and `examples/` is excluded from every config — so this assertion lives in
 * `src/`, which `npm run typecheck` does cover, and fails the build the moment
 * the alias is turned back into an interface.
 */
type AssertJsonValue<T extends JsonValue> = T;
type _GeoValueIsStorable = AssertJsonValue<GeoValue>;

/**
 * Build a `GeoPoint` document value: `geo(52.37, 4.9)` → `{ $geo: { lat: 52.37, lon: 4.9 } }`.
 * Range-checks client-side (mirrors the server's 400) and throws
 * `OxidUsageError` on an out-of-range or non-finite coordinate.
 */
export function geo(lat: number, lon: number): GeoValue {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new OxidUsageError(`invalid $geo point: lat ${lat} must be a finite number in [-90, 90]`);
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new OxidUsageError(
      `invalid $geo point: lon ${lon} must be a finite number in [-180, 180]`,
    );
  }
  return { $geo: { lat, lon } };
}

/**
 * Request for `POST /documents/{name}/_search/geo` (geo-03) — typed
 * radius/nearest search over a document collection's `GeoPoint` field.
 */
export interface GeoSearchRequest {
  /** Document field holding the geographic point (e.g. `"location"`). */
  field: string;
  /** Origin latitude in degrees, `[-90, 90]`. */
  lat: number;
  /** Origin longitude in degrees, `[-180, 180]`. */
  lon: number;
  /** Radius in metres — keep documents within this great-circle distance. */
  radius_m: number;
  /** When set, order nearest-first and return only the `k` closest. */
  nearest?: number;
  /** Optional `IS-A <class>` pre-filter (needs the collection ontology-mapped). */
  class?: string;
}

/** One geo-search hit: its IRI, exact great-circle distance, and point. */
export interface GeoSearchHit {
  iri: string;
  /** Great-circle distance from the origin, in metres. */
  distance_m?: number;
  /** The hit's point as `{ lat, lon }`. */
  location?: GeoPoint | JsonValue;
}

export interface GeoSearchResponse {
  hits: GeoSearchHit[];
  count: number;
}
