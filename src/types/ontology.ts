import type { RequestOpts } from "../config.js";

export interface OntologyIndividual {
  /** First asserted class IRI (may be empty if none asserted). */
  class: string;
  /** Every asserted class IRI. */
  classes: string[];
  /** Inferred classes from classification (owl:Thing/NamedIndividual filtered out). */
  inferred_classes: string[];
  has_vector: boolean;
  /** Vector collections the individual owns a vector in. */
  collections: string[];
  /** `skos:prefLabel` / `rdfs:label` when set; `""` otherwise. */
  label: string;
}

/** Per-call options for `ontology` — the `include_deprecated` query flag. */
export interface OntologyOpts extends RequestOpts {
  /** Keep deprecated classes in `classes`. Server default: `false`. */
  include_deprecated?: boolean;
}

/** Per-call options for `ontologySummary` — the `include_deprecated` query flag. */
export interface OntologySummaryOpts extends RequestOpts {
  /** Include deprecated classes in `classes` / `class_counts`. Server default: `false`. */
  include_deprecated?: boolean;
}

/**
 * `GET /ontology/summary?include_deprecated=` → the class backbone (classes,
 * subclass + disjoint edges) plus a per-class **full-extent** count and the
 * totals, with **no** individuals in the body (web-02; bounded by class count,
 * so it stays small at any individual count).
 */
export interface OntologySummaryResponse {
  classes: string[];
  /** `[sub, sup]` pairs. */
  subclass_of: Array<[string, string]>;
  /** `[a, b]` disjointness pairs. */
  disjoint_with: Array<[string, string]>;
  /** Full-extent member count per class IRI (same filtering as `classes`). */
  class_counts: Record<string, number>;
  total_individuals: number;
  /** Sum of every vector collection's live count. */
  total_vectors: number;
  /** Deprecated class IRIs (always listed, regardless of `include_deprecated`). */
  deprecated: string[];
  classified: boolean;
}

/** `GET /ontology` — full class hierarchy + axioms (including inferred). */
export interface OntologyResponse {
  classes: string[];
  /** `[sub, sup]` pairs. */
  subclass_of: Array<[string, string]>;
  /** `[a, b]` disjointness pairs. */
  disjoint_with: Array<[string, string]>;
  /** Individuals keyed by IRI. */
  individuals: Record<string, OntologyIndividual>;
  classified: boolean;
  /** Deprecated class IRIs (always listed, regardless of `include_deprecated`). */
  deprecated?: string[];
}
