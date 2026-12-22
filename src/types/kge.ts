/**
 * Knowledge-graph-embedding link prediction (oag-04, `lib.rs`). Scores candidate
 * tails for a `(head, relation, ?)` query against a trained model, each tagged
 * with the reasoner's consistency verdict — the KGE "veto" differentiator.
 */

/** `POST /predict-links` body. */
export interface PredictLinksRequest {
  /** Head entity IRI (required). */
  head: string;
  /** Relation IRI. Server default: `rdf:type`. */
  relation?: string;
  /** Trained model/collection name. Server default: the train collection. */
  model?: string;
  /** Number of candidates to return. Server default: 10 (clamped to 1..=1000). */
  top_k?: number;
  /** Drop reasoner-vetoed (inconsistent) candidates. Server default: `false`. */
  only_consistent?: boolean;
}

/** A single predicted `(h, r, t)` triple with score, rank, and reasoner verdict. */
export interface LinkCandidate {
  h: string;
  r: string;
  t: string;
  score: number;
  rank: number;
  /** Whether asserting this triple keeps the ontology consistent. */
  consistent: boolean;
  verdict: string;
}

/** One persisted KGE model as reported by `GET /train/status`. */
export interface TrainedModelStatus {
  /** Model / collection name (the `/train` target). */
  name: string;
  /** `"transe"` | `"rotate"`. */
  kind: string;
  dim: number;
  /** Unix timestamp (seconds) of the training run. */
  trained_at: number;
  final_loss: number;
  trained_abox_triples: number;
  /** Mutations committed since training (best-effort gauge; `stale` is authoritative). */
  changes_since_train: number;
  /** True when the live A-box fingerprint differs from the trained one. */
  stale: boolean;
  /** True when `policy.mode === "auto"` and `changes_since_train >= policy.retrain_after`. */
  retrain_pending: boolean;
}

/** `GET /train/status` → every persisted model + the retrain policy. */
export interface TrainStatusResponse {
  policy: {
    /** `"auto"` | `"manual"`. */
    mode: string;
    retrain_after: number;
  };
  /** Sorted by `name`. */
  models: TrainedModelStatus[];
}

/** `POST /predict-links` → ranked candidates with model provenance. */
export interface PredictLinksResponse {
  /** Fixed literal `"deterministic-inferential"`. */
  tier: string;
  provenance: string;
  model: string;
  kind: string;
  /** Whether the model is stale relative to the current A-box. */
  stale: boolean;
  trained_abox_triples: number;
  candidates: LinkCandidate[];
}
