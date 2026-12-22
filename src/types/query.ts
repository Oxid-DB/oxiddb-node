import type { JsonValue, PropertyMap } from "./common.js";

/**
 * Result hydration spec (sdk-00 §4.4). The server models this as an untagged
 * union (`HydrateSpec`, `lib.rs:426-429`), so TypeScript mirrors it flat:
 *   - absent / `false` — IRI-only hits (default).
 *   - `true` — every interned data + object property the individual has.
 *   - `["abv", "origin"]` — only the named properties.
 */
export type HydrateSpec = boolean | string[];

export interface QueryRequest {
  /** OxQL query string (opaque in v0.1 — no typed builder). */
  query: string;
  /** Opaque base64 cursor from a prior page's `next_cursor`. */
  cursor?: string;
  hydrate?: HydrateSpec;
  /**
   * apidx-04 — values for the `$name` placeholders in `query`.
   *
   * Bind values instead of concatenating them into the query text. A bound value is
   * never parsed as OxQL, so a name containing a quote, a bracket or the word `LIMIT`
   * is a value rather than a syntax error or a different query:
   *
   * ```ts
   * await db.query({
   *   query: 'FIND ?x WHERE ?x IS-A Beer AND ?x.brewery = $b LIMIT $n',
   *   params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
   * });
   * ```
   *
   * Names are bare (`b`, not `$b`). An unbound placeholder is `400`, and so is a
   * param the query never mentions — neither silently does nothing.
   */
  params?: Record<string, JsonValue>;
  /**
   * Server-side time budget in milliseconds; `408 QUERY_TIMEOUT` when exceeded.
   * `null` / absent ⇒ NO per-query budget — there is no server-side default for
   * this; only the operator's transport timeout (`[security.limits]
   * request_timeout_secs`) applies. `0` is accepted and means the same thing: the
   * server keeps only positive values (`max_millis.filter(|&ms| ms > 0)`). A budget
   * can shorten the transport deadline, never extend it.
   */
  max_millis?: number | null;
  /**
   * Server ≥ 0.9.16 — report each hit's asserted `classes` (and `classified`
   * on the response). Top-level, NOT a `hydrate` member.
   */
  classes?: boolean;
  /**
   * Server ≥ 0.9.16 — with `classes: true`, also report each hit's
   * `inferred_classes`. `inferred` without `classes` is a `400`: it refines
   * which classes are reported, it does not request them on its own.
   */
  inferred?: boolean;
}

export interface QueryHit {
  iri: string;
  /**
   * Relevance: **higher is better**, comparable **within one response only**.
   * Present only for NEAR/hybrid queries.
   *
   * There is deliberately no range. One `NEAR` stage publishes a per-metric
   * similarity — `1 - distance` for `cosine`/`ip` (which may be NEGATIVE for an
   * anti-correlation), `1/(1 + distance)` for the unbounded `l2`/`manhattan` —
   * rounded to 3 decimals. Two or more `NEAR` stages publish the Reciprocal
   * Rank Fusion score itself, unrounded, so magnitudes are `O(1/60)`.
   *
   * Rows already arrive best-first. Do not threshold on an absolute value and
   * do not compare a score against one from a different response. (#1078 — this
   * field previously carried a raw distance on one path and a raw RRF score on
   * another, so the best row of a fused response had the lowest number.)
   */
  score?: number;
  /** Projected document fields — present only when a PROJECT clause populated them. */
  fields?: Record<string, JsonValue>;
  /**
   * Great-circle distance from the query origin, in metres (geo-02, server
   * ≥ 0.9.7). Present **only** for `WITHIN … OF (lat, lon)` /
   * `SORT DISTANCE(...)` queries; absent otherwise.
   */
  distance_m?: number;
  /** Asserted class IRIs — present only when the request set `classes: true` (server ≥ 0.9.16). */
  classes?: string[];
  /** Inferred class IRIs — present only with `classes: true, inferred: true` (server ≥ 0.9.16). */
  inferred_classes?: string[];
  /** Hydrated data properties — present only when `hydrate` was set. */
  data_properties?: PropertyMap;
  /** Hydrated object properties — present only when `hydrate` was set. */
  object_properties?: PropertyMap;
  /**
   * #771 / #1026 — hydrated object properties the reasoner DERIVED rather than
   * the ABox asserting. Present on exactly the same condition as the two above:
   * `hydrate` was set. Disjoint from `object_properties`.
   */
  inferred_object_properties?: PropertyMap;
}

export interface QueryResponse {
  results: QueryHit[];
  /** Opaque continuation token; `null` on the last page. Never parse it. */
  next_cursor: string | null;
  /**
   * Total matched **before** pagination — or `null` (apidx-02 D22).
   *
   * ⚠️ `null` means *the engine does not know*, not zero. It is `null` on HNSW top-k
   * paths, where a total would have to be invented or bought with a second full scan.
   * Treating `null` as `0` reports "no matches" for a query that matched plenty, so
   * this is `number | null` rather than `number` and callers must branch.
   *
   * (It also used to be the PAGE size — `LIMIT 2` over 100 rows reported `2`. It is
   * the pre-window count now.)
   */
  total_count: number | null;
  /**
   * apidx-02 — the authoritative "is there another page" answer, on every page.
   *
   * Prefer this over inferring from a full page, which is wrong exactly when the last
   * page happens to be full, and over `next_cursor != null`, which is the token rather
   * than the question.
   */
  has_more: boolean;
  /**
   * Whether the cursor survives concurrent writes.
   *
   * `stable` — a keyset page is unaffected by them. `best_effort` — an offset page over
   * a mutating HNSW ranking may shift its boundary, so a walk can repeat or miss a row.
   * Stated rather than promised, because the index cannot keep the stronger guarantee.
   */
  cursor_stability: "stable" | "best_effort";
  /** Present only for AGGREGATE queries (document-06). Shape depends on the pipeline. */
  aggregation?: JsonValue;
  /** Server-side execution time in microseconds (oxql-ext-04; additive). */
  elapsed_micros?: number;
  /**
   * Present only when the request set `classes: true` (server ≥ 0.9.16):
   * whether the classification the `inferred_classes` came from is current.
   */
  classified?: boolean;
}
