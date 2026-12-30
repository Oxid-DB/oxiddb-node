/**
 * Justifications (`GET /individuals/{iri}/_why`, `POST /why`): which asserted
 * axioms entail a conclusion, and by which steps.
 *
 * Request kinds are snake_case (`"role_edge"`); kinds in the response are
 * PascalCase (`"RoleEdge"`). An IRI in the response is `null` when the term is
 * internal to the reasoner and has no name.
 */

/** `POST /why` body: the conclusion to explain. **Tagged** union on `kind`. */
export type WhyRequest =
  /** Why is `individual` a member of `class`? */
  | { kind: "membership"; individual: string; class: string }
  /** Why is `sub` a subclass of `sup`? */
  | { kind: "subsumption"; sub: string; sup: string }
  /** Why does `property(subject, object)` hold? */
  | { kind: "role_edge"; subject: string; property: string; object: string }
  /** Why is the database inconsistent? Answers under `violations`. */
  | { kind: "inconsistency" };

/** A class expression, as it appears in a `Complex` axiom. */
export type WhyClassExpr =
  | { kind: "Named"; iri: string | null }
  | { kind: "Top" }
  | { kind: "Bottom" }
  | { kind: "And"; left: WhyClassExpr; right: WhyClassExpr }
  | { kind: "Some" | "All" | "MaxCardinality"; property: string | null; filler: WhyClassExpr }
  | { kind: "Nominal"; individual: string | null };

/** An asserted axiom that a justification cites. */
export type WhyAxiom =
  | { kind: "SubClassOf"; sub: string | null; sup: string | null }
  | { kind: "EquivalentClasses" | "Disjoint"; a: string | null; b: string | null }
  | { kind: "ClassAssertion"; individual: string | null; class: string | null }
  /** A subclass axiom with a class expression on at least one side. */
  | { kind: "Complex"; sub: WhyClassExpr; sup: WhyClassExpr }
  | {
      kind: "ObjectPropertyAssertion";
      subject: string | null;
      property: string | null;
      object: string | null;
    }
  /** `sub` holds one property for a hierarchy axiom, two for a role chain. */
  | { kind: "SubObjectPropertyOf"; sub: (string | null)[]; sup: string | null };

/** The clash behind an `Inconsistent` conclusion. Tagged on `kind`, unlike `ViolationWitness`. */
export type WhyWitness =
  | {
      kind: "DisjointClasses";
      individual: string | null;
      class_a: string | null;
      class_b: string | null;
    }
  | { kind: "IndividualInBottom"; individual: string | null; class: string | null }
  | { kind: "UnsatisfiableClass"; class: string | null }
  | { kind: "Edge"; subject: string | null; property: string | null; object: string | null }
  | { kind: "SelfEdge"; individual: string | null; property: string | null }
  | { kind: "DataEdge"; subject: string | null; property: string | null };

/** What a justification, or one step of it, concludes. */
export type WhyConclusion =
  | { kind: "Subsumption"; sub: string | null; sup: string | null }
  | { kind: "Membership"; individual: string | null; class: string | null }
  | { kind: "RoleEdge"; subject: string | null; property: string | null; object: string | null }
  | { kind: "Inconsistent"; witness: WhyWitness };

/** The rule a step applied. */
export type WhyRule =
  | { kind: "AssertedType" }
  | { kind: "SubsumptionEdge" }
  /** An EL⊥ completion rule; `value` is its number. */
  | { kind: "Cr"; value: number }
  /** An RL/RDF Horn rule; `value` is its id, e.g. `"prp-symp"`. */
  | { kind: "Rl"; value: string };

/** One derivation step. */
export interface WhyStep {
  conclusion: WhyConclusion;
  rule: WhyRule;
  premises: WhyAxiom[];
}

/** An axiom family the justification depends on but cannot cite as an axiom. */
export interface WhyUncitable {
  family: string;
}

/** The justification of one contradiction (`kind: "inconsistency"`). */
export interface WhyViolation {
  conclusion: WhyConclusion;
  axioms: WhyAxiom[];
  steps: WhyStep[];
  minimal: boolean;
  complete_set: boolean;
  uncitable: WhyUncitable[];
}

/**
 * `GET /individuals/{iri}/_why` and `POST /why` response. Read `classified`
 * first, then `entailed`, then `explainable`. The other fields are present only
 * when they apply.
 */
export interface WhyResponse {
  /** Whether the conclusion holds under the current classification. */
  entailed: boolean;
  /**
   * `false` with `entailed: true`: the conclusion holds, but the server has no
   * proof to show; `reason` says why.
   */
  explainable: boolean;
  /**
   * `false`: nothing has been classified since the last change, so `entailed` is
   * `false` too. Call `classify()` first; these routes never do it for you.
   */
  classified: boolean;
  /** The conclusion asked about. Absent for `kind: "inconsistency"`. */
  conclusion?: WhyConclusion;
  /** How the justification was found. */
  tier?: "subclass_path" | "role_edge" | "minimal_axioms";
  /** Why there is no justification, e.g. `"budget"`. */
  reason?: string;
  /** The asserted axioms the conclusion follows from. */
  axioms?: WhyAxiom[];
  /** The derivation, from `axioms` to `conclusion`. */
  steps?: WhyStep[];
  /** `true`: no axiom can be dropped. `false`: sufficient, maybe not minimal. */
  minimal?: boolean;
  /** Whether every justification is listed. Always `false` today: the server gives one. */
  complete_set?: boolean;
  uncitable?: WhyUncitable[];
  /** `kind: "inconsistency"` only: one justification per reported contradiction. */
  violations?: WhyViolation[];
  /** `kind: "inconsistency"` only: `true` when `violations` was capped. */
  violations_truncated?: boolean;
  /** `kind: "inconsistency"` only: the number of contradictions, uncapped. */
  violations_total?: number;
}
