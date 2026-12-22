/**
 * Reasoner diagnostics: `GET /reasoner/fragment` (reasoner-07, server ≥ 0.9.6)
 * — what the EL⊥ reasoner silently drops or the OWL importer collapsed /
 * skipped, so a caller can tell whether the loaded ontology is fully within the
 * supported fragment. Read-only.
 */

/**
 * A class-axiom shape dropped at normalization, keyed by its stable D-row `id`
 * (`"D1"`…). HISTORICAL: always empty since reasoner-04 closed the
 * normalization boundary, except stored role-chain rows (`Other`).
 */
export interface DroppedShapeCount {
  /** Stable contract key, e.g. `"D3"`. */
  id: string;
  /** Human label, e.g. `"complex/definitional equivalence (A ≡ ∃r.B / B⊓C)"`. */
  label: string;
  count: number;
  /** A rendered example of the first axiom of this shape. */
  example: string;
}

/**
 * An OWL class expression the importer collapsed to ⊤ (boundary A), e.g.
 * `"ObjectAllValuesFrom"` or `"ObjectSomeValuesFrom(inverse)"`.
 */
export interface CollapsedConstruct {
  kind: string;
  count: number;
}

/**
 * An OWL axiom kind the importer skipped entirely (boundary B) because the
 * reasoner does not model it, e.g. `"HasKey"`, `"SameIndividual"`.
 */
export interface SkippedAxiom {
  kind: string;
  count: number;
}

/**
 * A `stored_not_reasoned` row (rl-02 §2 / rl-06 §3): the same `{kind, count}`
 * shape as `SkippedAxiom`, plus `owner` — the plan card whose decision holds
 * that axiom family's reasoning (e.g. `"rl-03"`). The server annotates
 * `owner` onto THESE rows only, never onto `skipped_at_import`, so this is
 * its own interface rather than a reuse of `SkippedAxiom`.
 */
export interface StoredNotReasonedFamily {
  kind: string;
  count: number;
  owner: string;
}

/**
 * One way an ontology leaves the OWL 2 RL grammar (W3C *OWL 2
 * Profiles* §4.2.3): the axiom kind, the grammar position, the construct
 * that position does not admit, and how many times.
 */
export interface RlProfileViolation {
  axiom: string;
  position: string;
  construct: string;
  count: number;
}

/**
 * rl-06 §3 — the B2 syntactic OWL 2 RL profile verdict. `in_rl_profile` is
 * `true` iff `violations` is empty. Profile membership is not rule coverage:
 * read this beside `FragmentReport.reasoned_rules`, never alone — a `false`
 * verdict does not mean the engine cannot help.
 */
export interface RlProfileVerdict {
  in_rl_profile: boolean;
  violations: RlProfileViolation[];
}

/**
 * An IRI that appears bare on one side and absolute on the other (an
 * assertion naming `knows` where the axiom says `http://ex/knows`, or vice
 * versa), so the two never join — the rule tail reasons over neither.
 */
export interface IriMismatch {
  kind: "role" | "class";
  /** Which side carries the bare form. */
  side: "assertion" | "axiom";
  bare: string;
  absolute: string;
  /** How many assertions are affected. */
  assertions: number;
}

/**
 * `GET /reasoner/fragment` → the fragment report. The load-bearing verdict is
 * `fully_supported` (no normalization drop, nothing collapsed at import, and no
 * *reasoning-relevant* axiom skipped); `in_fragment` covers normalization only
 * and is always `true` since reasoner-04. The two `*_gap_present` flags are
 * historical (always `false`; kept for wire compatibility).
 */
export interface FragmentReport {
  in_fragment: boolean;
  /** Total axioms in the ontology's TBox + ABox. */
  axioms_total: number;
  axioms_in_fragment: number;
  axioms_unsupported: number;
  dropped_at_normalization: DroppedShapeCount[];
  collapsed_at_import: CollapsedConstruct[];
  skipped_at_import: SkippedAxiom[];
  /**
   * Server >= 0.9.15 (rl-02): axiom families the store keeps but no rule
   * reasons over yet (OWL 2 RL tail pending). Same `{kind, count}` shape as
   * `skipped_at_import`; non-empty forces `fully_supported` to `false`.
   */
  stored_not_reasoned: StoredNotReasonedFamily[];
  realization_gap_present: boolean;
  conjunction_realization_gap_present: boolean;
  /** Bare-vs-absolute IRI splits between assertions and axioms (server ≥ 0.9.16). */
  iri_mismatches: IriMismatch[];
  /** The overall verdict across all three boundaries. */
  fully_supported: boolean;
  /** One-line human summary of the report. */
  summary: string;
  /**
   * rl-06 §3 (lane W2-4/W2-wire) — additive. `rl_rules` is the switch state
   * the classification honoured; `rl_profile` is the syntactic verdict;
   * `reasoned_rules` is what actually ran; `rl_union_incompleteness` is the
   * standing incompleteness boundary statement (the rule tail joins only over
   * edges between named individuals, so `coherent` can under-report).
   */
  rl_rules: boolean;
  rl_profile: RlProfileVerdict;
  reasoned_rules: string[];
  rl_union_incompleteness: string;
}
