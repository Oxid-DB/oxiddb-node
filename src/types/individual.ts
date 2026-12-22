import type { RequestOpts } from "../config.js";
import type { JsonValue, PropertyMap } from "./common.js";

/** `GET /individuals/{iri}` — entity detail with vectors and properties. */
export interface IndividualResponse {
  iri: string;
  /** First asserted class IRI (may be empty). */
  class: string;
  /** Every asserted class IRI. */
  classes: string[];
  inferred_classes: string[];
  /** `skos:prefLabel` / `rdfs:label` when set. */
  label?: string;
  /** Vectors per collection, keyed by collection name. */
  vectors: Record<string, number[]>;
  data_properties: PropertyMap;
  object_properties: PropertyMap;
  /**
   * #771 / #1026 — object-property edges classification DERIVED (CR7 super-role
   * mirrors, CR8 chain / transitivity) and nobody asserted. The role-edge mirror
   * of `inferred_classes`: always present, `{}` when the database is
   * unclassified or nothing was entailed for this individual.
   *
   * DISJOINT from `object_properties` (the reasoner subtracts every asserted
   * edge), so the two can be unioned without deduplicating. The same property
   * IRI may appear in both maps with different objects.
   */
  inferred_object_properties: PropertyMap;
  /** Annotation assertions (`rdfs:label`, `rdfs:comment`, …) keyed by property IRI. */
  annotations?: PropertyMap;
}

/** Per-call options for `individualSimilar` — the `k`, `collection`, `classes`, `inferred` query params. */
export interface SimilarOpts extends RequestOpts {
  /** Number of neighbors to return. Server default: 20. */
  k?: number;
  /** Collection to search. Server default: "default". */
  collection?: string;
  /** Server ≥ 0.9.16 — report each hit's asserted `classes` (and `classified` on the response). */
  classes?: boolean;
  /** Server ≥ 0.9.16 — with `classes`, also report `inferred_classes`. `inferred` without `classes` is a `400`. */
  inferred?: boolean;
}

export interface SimilarHit {
  iri: string;
  /**
   * Relevance: **higher is better**, comparable **within this response only**,
   * derived from the searched collection's own metric — `1 - distance` for
   * `cosine`/`ip` (so it may be negative), `1/(1 + distance)` for the unbounded
   * `l2`/`manhattan`. Rounded to 3 decimals. Results already arrive
   * nearest-first; there is no `[0, 1]` promise (#1078).
   */
  score: number;
  /** Asserted class IRIs — present only with `classes: true` (server ≥ 0.9.16). */
  classes?: string[];
  /** Inferred class IRIs — present only with `classes: true, inferred: true` (server ≥ 0.9.16). */
  inferred_classes?: string[];
}

/** `GET /individuals/{iri}/_similar` — nearest neighbors in a collection. */
export interface IndividualSimilarResponse {
  reference: string;
  collection: string;
  results: SimilarHit[];
  /** Present only with `classes: true` (server ≥ 0.9.16): whether the classification is current. */
  classified?: boolean;
}

/**
 * One individual as listed by `GET /individuals/_search` and
 * `GET /classes/{iri}/_individuals` (the server's member DTO).
 */
export interface IndividualSummary {
  iri: string;
  /** First asserted class IRI (sorted); `""` when none asserted. */
  class: string;
  has_vector: boolean;
  /** Vector collections the individual owns a vector in. */
  collections: string[];
  /** `skos:prefLabel` / `rdfs:label` when set; `""` otherwise. */
  label: string;
}

/** Per-call options for `searchIndividuals` — the `limit` query param. */
export interface SearchIndividualsOpts extends RequestOpts {
  /** Max results; server clamps to `[1, 200]`, default 50. */
  limit?: number;
}

/**
 * `GET /individuals/_search?q=&limit=` → a bounded, case-insensitive substring
 * scan over individual IRIs and labels (web-02). `total_matched` counts hits
 * within the scan window (capped at 100 000 scanned terms — honest, not a full
 * count). An empty `q` yields no results.
 */
export interface IndividualSearchResponse {
  /** The `q` as received. */
  query: string;
  total_matched: number;
  results: IndividualSummary[];
}

/** `PUT /individuals/{iri}` body — all fields optional; updates class and/or vector. */
export interface UpdateIndividualRequest {
  class?: string;
  vector?: number[];
  collection?: string;
}

/**
 * `POST | PUT /individuals/{iri}/_classes` body — the class-IRI set (must be
 * non-empty). POST is additive (set-union, idempotent); PUT is a full replace.
 */
export interface IndividualClassesRequest {
  classes: string[];
}

/** Whether a property assertion targets a data literal or an object (IRI) value. */
export type PropertyValueKind = "data" | "object";

/**
 * `POST | DELETE /individuals/{iri}/_property` body. For `kind: "object"`, `value`
 * must be an IRI string; for `kind: "data"`, a string / number / boolean literal
 * (null / array / object are rejected with 400).
 */
export interface PropertyAssertion {
  property: string;
  kind: PropertyValueKind;
  value: JsonValue;
}
