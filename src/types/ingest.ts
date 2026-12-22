/**
 * OWL serialization hint for `POST /import/owl?format=` (owl-expand-01, server
 * ≥ 0.9.7): `owx` | `owl` | `xml` (OWL/XML), `ofn` (functional syntax), `obo`,
 * `omn` (Manchester), `ttl` (Turtle), `nt` (N-Triples). Omit to content-sniff.
 * RDF/XML is **not** supported; an unknown value is a `400`.
 */
export type OwlFormat = "owx" | "owl" | "xml" | "ofn" | "obo" | "omn" | "ttl" | "nt";

import type { ViolationWitness } from "./ops.js";

/**
 * `?checkpoint=` for `POST /import/csv` and `POST /import/owl` (#490):
 * `immediate` (the default — the whole-world checkpoint lands inside the
 * request) or `defer` / `deferred` (apply in memory, leave the O(database)
 * checkpoint to the next one of any kind or to `adminCheckpoint`, so a batch
 * of N files pays it once). Until then the deferred imports are not on disk.
 *
 * `amortized` / `amortised` (server >= 0.9.22, #1635) is the mode for a
 * MULTI-FILE load: the rewrite is O(database size), so `immediate` makes an
 * N-file load quadratic in N (LUBM(100): 515 s over 100 rewrites against 127 s
 * over 7). It lands on the first import and thereafter only once the database
 * has DOUBLED, so the un-landed window is bounded by what is already landed —
 * never more than half the batch, where `defer`'s window is all of it. Either
 * way, close the batch with `adminCheckpoint()`. The values and their order
 * follow the server's enum (`openapi/paths/admin.yaml`); anything else is a 400.
 */
export type ImportCheckpoint = "immediate" | "amortized" | "amortised" | "defer" | "deferred";

/** Per-call options for `importCsv` — the `?checkpoint=` query param. */
export interface ImportCsvOpts {
  /** Server default: `"immediate"`. */
  checkpoint?: ImportCheckpoint;
}

/** Per-call options for `importOwl` — the `?format=`, `?base=` and `?checkpoint=` query params. */
export interface ImportOwlOpts {
  /** Force a serialization instead of content-sniffing. */
  format?: OwlFormat;
  /**
   * Base IRI used to resolve relative / bare references (bug-owl-01). The
   * document's own `xml:base` still takes precedence.
   */
  base?: string;
  /** Server default: `"immediate"`. See {@link ImportCheckpoint}. */
  checkpoint?: ImportCheckpoint;
}

/** Per-call options for `importOwlPreview` — `?format=`, `?base=`, `?diff=`, `?max_diff_pairs=`. */
export interface ImportOwlPreviewOpts {
  /** Force a serialization instead of content-sniffing. */
  format?: OwlFormat;
  /** Base IRI used to resolve relative / bare references. */
  base?: string;
  /** Also report the {@link SubsumptionDiff} the import would cause. Server default: `false`. */
  diff?: boolean;
  /** Cap on each diff list (server default 1000, at most 10 000); `diff.truncated` says when it bit. */
  max_diff_pairs?: number;
}

/**
 * `POST /import/csv` and `POST /import/owl` response. Both take a **raw body**
 * (CSV text / OWL bytes), not JSON — see the client methods. The four trust
 * counters after `axioms_added` are OWL-only and additive (server ≥ 0.9.7).
 */
export interface ImportResponse {
  ok: boolean;
  classes_added: number;
  individuals_added: number;
  axioms_added: number;
  /** Object-property edges added (OWL import, server ≥ 0.9.7). */
  edges_added?: number;
  /** Object-property edges dropped (anonymous endpoint / inverse property). */
  edges_skipped?: number;
  /** Individuals dropped (e.g. unresolvable IRI). */
  individuals_skipped?: number;
  /** Bare / relative IRIs that did not resolve against `base`. */
  iris_unresolved?: number;
  /** Data-property assertions added (OWL import). */
  data_properties_added?: number;
  /** Annotation assertions added (OWL import). */
  annotations_added?: number;
  /** Axiom annotations the importer dropped (it keeps none). */
  axiom_annotations_dropped?: number;
  /** Tagged literals (`"text"@lang`) stored without their language tag — the store keeps none (#1777). */
  language_tags_dropped?: number;
  /** Distinct namespaces seen across the imported IRIs (OWL import, server ≥ 0.9.16). */
  namespaces_distinct?: number;
  /** `"immediate"` | `"deferred"` — whether the checkpoint landed in the request (see {@link ImportCheckpoint}). */
  checkpoint?: string;
  warnings: string[];
}

// --- import preview (`POST /import/owl/_preview`) + the shared subsumption diff ---

/** How far a speculative saturation ran. */
export interface ReasonerReached {
  derived_facts: number;
  saturation_nodes: number;
  classes: number;
}

/** The budget a speculative run was given; `null` = unbounded. */
export interface ReasonerBudget {
  max_derived_facts: number | null;
  max_millis: number | null;
}

/**
 * prod-05 — the entailment diff between the current closure and a proposed
 * one. Carried by `POST /import/owl/_preview?diff=true` and by
 * `POST /consistency/check` with `diff: true`. Each list is capped at
 * `max_diff_pairs`; the `*_total` counters are uncapped and `truncated` says
 * when a cap bit.
 */
export interface SubsumptionDiff {
  /** `[sub, sup]` subsumptions newly entailed. */
  added: [string, string][];
  /** `[sub, sup]` subsumptions no longer entailed. */
  removed: [string, string][];
  added_total: number;
  removed_total: number;
  individuals_gaining: number;
  individuals_losing: number;
  truncated: boolean;
  max_diff_pairs: number;
  /** `[individual, class]` memberships newly entailed. */
  memberships_added: [string, string][];
  memberships_removed: [string, string][];
  memberships_added_total: number;
  memberships_removed_total: number;
  /** `[subject, property, object]` role edges newly entailed. */
  edges_added: [string, string, string][];
  edges_removed: [string, string, string][];
  edges_added_total: number;
  edges_removed_total: number;
  /**
   * `true` — the change entails nothing new between names that already exist;
   * `false` — it does (`non_conservative_reason` says what); `null` — unknown,
   * e.g. because the diff was truncated (`unknown_reason`).
   */
  conservative: boolean | null;
  non_conservative_reason?: string;
  unknown_reason?: string;
}

/** The `counts` block of an import preview — what the import WOULD add. */
export interface ImportOwlPreviewCounts {
  classes_added: number;
  individuals_added: number;
  axioms_added: number;
  edges_added: number;
  data_properties_added: number;
  annotations_added: number;
  individuals_skipped: number;
  edges_skipped: number;
  iris_unresolved: number;
  axiom_annotations_dropped: number;
  language_tags_dropped: number;
  namespaces_distinct: number;
}

/**
 * `POST /import/owl/_preview` → a dry run: the ontology is parsed and applied
 * speculatively, classified, and discarded. `consistent` / `coherent` are
 * `null` when the saturation budget was exhausted before a verdict
 * (`post_state_budget_exceeded`). Never mutates. A `507` is a memory refusal.
 */
export interface ImportOwlPreviewResponse {
  ok: boolean;
  /** Always `true`. */
  dry_run: boolean;
  consistent: boolean | null;
  coherent: boolean | null;
  violations: ViolationWitness[];
  violations_truncated: boolean;
  unsatisfiable: string[];
  reached: ReasonerReached;
  budget: ReasonerBudget;
  rl_rules: boolean;
  /** `0` = EL⊥ only, `1` = EL⊥ + the OWL 2 RL/RDF Horn rule tail (sound; incomplete w.r.t. the RL profile). */
  rule_set: 0 | 1;
  counts: ImportOwlPreviewCounts;
  warnings: string[];
  /** Only with `diff: true`. */
  diff?: SubsumptionDiff;
  post_state_budget_exceeded?: string;
}
