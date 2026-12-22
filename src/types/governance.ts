/**
 * Governed OAG surface (oag-01 / oag-02, `lib.rs`): a read-only speculative
 * consistency check plus two **gated** typed actions. The gated actions return
 * **HTTP 200 whether or not the commit succeeded** — always branch on the
 * `committed` boolean, never on the status code.
 */

import type { ViolationWitness } from "./ops.js";
import type { ReasonerReached, SubsumptionDiff } from "./ingest.js";

/**
 * A speculative assertion to test in `checkConsistency`. **Tagged** union on
 * `kind` (`AssertionInput`, `#[serde(tag = "kind", rename_all = "snake_case")]`).
 */
export type AssertionInput =
  | { kind: "class_assertion"; individual: string; class: string }
  | { kind: "subclass"; sub: string; sup: string }
  | { kind: "disjoint"; a: string; b: string }
  /** prod-05 — retract an asserted `sub ⊑ sup`, so a REMOVAL can be previewed (the diff's `removed` half). */
  | { kind: "retract_subclass"; sub: string; sup: string };

/**
 * One inconsistency witness (`SpeculativeViolation`, `oxd-storage`) — the same
 * object `POST /classify` lists under `violation_witnesses`. Discriminate on
 * `witness` (absent ⇒ the legacy disjoint-pair row; rl-04 added
 * `"individual_in_bottom"` and `"unsatisfiable_class"`).
 */
export type SpeculativeViolation = ViolationWitness;

/**
 * `POST /consistency/check` body. `assertions` defaults to `[]` — an empty check
 * reports the consistency of the current committed state.
 */
export interface ConsistencyCheckRequest {
  assertions?: AssertionInput[];
  /**
   * prod-05 — also report the {@link SubsumptionDiff} between the current
   * closure and the proposed one. Off by default (the diff can be as large as
   * the closure).
   */
  diff?: boolean;
  /** Cap on each diff list (server default 1000, at most 10 000); `diff.truncated` says when it bit. */
  max_diff_pairs?: number;
}

/** `POST /consistency/check` → read-only verdict (never mutates). */
export interface ConsistencyCheckResponse {
  ok: boolean;
  consistent: boolean;
  coherent: boolean;
  violations: SpeculativeViolation[];
  /** `true` when `violations` was capped (rl-04 W3). */
  violations_truncated?: boolean;
  /** IRIs of classes proven unsatisfiable. */
  unsatisfiable: string[];
  /** How far the speculative saturation ran. */
  reached?: ReasonerReached;
  /** Whether the OWL 2 RL rule tail ran. */
  rl_rules?: boolean;
  /** `0` = EL⊥ only, `1` = EL⊥ + RL rules. */
  rule_set?: 0 | 1;
  /** Only with `diff: true`. */
  diff?: SubsumptionDiff;
}

/** `POST /actions/assert-typed` body — a gated class assertion. */
export interface AssertTypedRequest {
  individual: string;
  class: string;
  /** Optional client-supplied txn id, echoed back in `provenance`. */
  client_txn?: string;
}

/** Axiom kinds accepted by `POST /actions/add-axiom`. */
export type AxiomKind =
  | "subclass"
  | "disjoint"
  | "equivalent"
  | "subproperty"
  | "chain"
  | "transitive";

/**
 * `POST /actions/add-axiom` body. `kind` selects which fields are required:
 * `"subclass"` and `"subproperty"` (role hierarchy `sub ⊑ sup`, reasoner-09)
 * need `sub` + `sup`; `"disjoint"` and `"equivalent"` need `a` + `b`;
 * `"chain"` (the length-2 role chain `r₁ ∘ r₂ ⊑ sup`, reasoner-09 chain
 * family) needs `chain: [r₁, r₂]` (exactly two — the server answers 400 for
 * any other length) + `sup`; `"transitive"` (`Trans(r)`, stored as the
 * self-chain `r ∘ r ⊑ r`) needs `property`. The server rejects unknown keys.
 */
export interface AddAxiomRequest {
  kind: AxiomKind;
  sub?: string;
  sup?: string;
  a?: string;
  b?: string;
  /** `kind: "chain"` only — the two chained property IRIs `[r₁, r₂]`. */
  chain?: string[];
  /** `kind: "transitive"` only — the property made transitive. */
  property?: string;
  client_txn?: string;
}

/** Provenance echoed by the gated `/actions/*` endpoints. */
export interface ActionProvenance {
  client_txn: string | null;
  /** `"assert_typed"` | `"add_axiom"`. */
  action: string;
}

/**
 * Result of a gated action. **All outcomes are HTTP 200** — discriminate on `committed`,
 * and then on whether the verdict fields are present.
 *
 * ⚠️ apidx-11b — there are THREE shapes, not two, and `committed: false` means two
 * different things. This type previously required the verdict fields on every
 * `committed: false`, so a caller narrowing the documented way got a type promising
 * `violations: SpeculativeViolation[]` where the runtime value is `undefined` — for every
 * staged action inside a transaction. Observed shapes, verbatim:
 *
 * 1. autocommit, accepted → `{"committed":true,"provenance":{…}}`
 * 2. autocommit, REJECTED → `{"committed":false,"consistent":false,"coherent":true,
 *    "violations":[…],"unsatisfiable":[],"provenance":{…}}`
 * 3. inside `?txn=`, STAGED → `{"committed":false,"provenance":{…}}` — and nothing else
 *
 * (3) is not a rejection: apidx-11 Item B defers the gate to `POST /txn/{id}/_commit`, so
 * the verdict does not exist yet — and a staged CLASH answers exactly (3) as well. "Did
 * the gate refuse me?" is therefore `committed === false && consistent !== undefined`,
 * never `committed === false` alone, which is the distinction a caller most needs and the
 * one the old type erased.
 */
export type ActionResult =
  | { committed: true; provenance: ActionProvenance }
  /** Staged inside `?txn=`; the gate runs at the explicit commit, so there is no verdict. */
  | {
      committed: false;
      provenance: ActionProvenance;
      consistent?: undefined;
      coherent?: undefined;
      violations?: undefined;
      unsatisfiable?: undefined;
    }
  /** Refused by the gate on the autocommit path — the verdict says why. */
  | {
      committed: false;
      provenance: ActionProvenance;
      consistent: boolean;
      coherent: boolean;
      violations: SpeculativeViolation[];
      unsatisfiable: string[];
    };
