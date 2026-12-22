import type { JsonObject } from "./common.js";
import type { OxidDocument } from "./documents.js";
import type { SpeculativeViolation } from "./governance.js";

/**
 * Explicit multi-statement transactions (acid-02), the `/txn/*` family. A
 * transaction is strict-2PL and owned by the principal that opened it; every
 * mutator additionally requires txn ownership. The transaction handle (`Transaction`
 * in @oxiddb/node, `OxidWebTxn` in @oxiddb/web) is the ergonomic wrapper over these
 * wire shapes.
 *
 * ⚠️ These modules are diffed BYTE-FOR-BYTE between the two SDKs
 * (`sdk/oxiddb-web-sdk/scripts/type-diff.mjs`), so nothing below may name the handle
 * class — one copy would always carry a dangling `@link`. Name the METHOD only.
 */

/** `POST /txn` → the new transaction's id. */
export interface TxnBeginResponse {
  txn_id: number;
}

/** `POST /txn/{id}/_commit` → the durable commit marker. */
export interface TxnCommitResponse {
  ok: boolean;
  txn_id: number;
  /**
   * `"committed"` on success. **`"active"` when the EL⊥ consistency gate REFUSED
   * the commit** (apidx-11 Item B) — the server answers `200` and deliberately
   * leaves the transaction open, because a policy refusal is not an abort: retract
   * the offending axiom and commit again on the same handle.
   *
   * Branch on this (or on `ok`), never on the status code.
   */
  state: "committed" | "active";
  /** The logical timestamp the transaction became visible at. Absent on a refusal. */
  commit_ts?: number;
  /** Mirrors `ok`. Present on the gate-refusal shape. */
  committed?: boolean;
  /**
   * Why the gate ran: `"validate=true"` (you asked) or a note that a
   * consistency-gated route staged work into this transaction (it was unskippable).
   * They differ next time — the second means you cannot opt out.
   */
  gated_because?: string;
  /** Gate verdict: is the staged ontology consistent? Absent unless the gate ran. */
  consistent?: boolean;
  /** Gate verdict: is every class satisfiable? Absent unless the gate ran. */
  coherent?: boolean;
  /**
   * Every disjointness clash the gate found, IRI-resolved so a caller can repair it.
   * Absent unless the gate ran.
   *
   * Objects, not strings: the server sends `SpeculativeViolation`
   * (`{individual, class_a, class_b, reason}`), which is what `ConsistencyCheckResponse`
   * and `ActionResult` already model for this same field.
   */
  violations?: SpeculativeViolation[];
  /** Classes the staged ontology makes unsatisfiable. Absent unless the gate ran. */
  unsatisfiable?: string[];
}

/** `POST /txn/{id}/_rollback` → every mutation undone, locks released. */
export interface TxnRollbackResponse {
  ok: boolean;
  txn_id: number;
  state: "aborted";
}

/** `POST /txn/{id}/_savepoint` → `{ ok, savepoint }`. */
export interface TxnSavepointResponse {
  ok: boolean;
  savepoint: number;
}

/**
 * `GET /txn/{id}` → what a transaction has staged (apidx-08).
 *
 * `owner` is the numeric user id recorded when the transaction was opened, not a
 * username: resolving one would be a guess for a user renamed or deleted mid
 * transaction. `null` when the server runs with auth disabled.
 *
 * `opened_at` is wall-clock milliseconds and answers "how long has this been open".
 * It is a diagnostic, never an ordering token — `commit_ts` from
 * {@link TxnCommitResponse} is the only version a client should order on.
 */
export interface TxnInspection {
  txn_id: number;
  state: "active" | "committed" | "aborted";
  owner: number | null;
  opened_at: number;
  savepoints: number[];
  staged: {
    /**
     * Staged inverse operations — the size of what a rollback would undo. NOT a
     * count of user-visible rows, and not presented as one.
     */
    undo_entries: number;
    documents: number;
    vectors: number;
    /**
     * A boolean, not a count: per-axiom counts are not tracked per transaction, so
     * a number here would be invented.
     */
    ontology_touched: boolean;
  };
  work: number;
}

/**
 * `addObjectProperty` input.
 *
 * Kept as a named shape even though the wire body changed (subject → path,
 * `object` → `value` under `kind: "object"`), because the ergonomic triple is what
 * a caller thinks in; the method does the translation.
 */
export interface TxnObjectPropertyRequest {
  subject: string;
  property: string;
  object: string;
}

/** `addAnnotation` / `retractAnnotation` input. */
export interface TxnAnnotationRequest {
  subject: string;
  property: string;
  /** Literal annotation value (e.g. an `rdfs:label` string). */
  value: string;
}

/**
 * `upsertVector` input. The `iri` must resolve to something **live** — being
 * interned is not enough, so a deleted individual `404`s too (#1363). To vector a
 * brand-new individual, or to re-create a deleted one, use
 * {@link TxnInsertIntoCollectionRequest}.
 */
export interface TxnUpsertVectorRequest {
  collection: string;
  iri: string;
  vector: number[];
}

/**
 * `insertIntoCollection` input. The `iri` must not already be a **live individual**
 * or a **live class**; a deleted one CAN be re-created (#1363).
 */
export interface TxnInsertIntoCollectionRequest {
  iri: string;
  collection: string;
  vector: number[];
}

/**
 * `insert` input.
 *
 * ⚠️ The wire field is `individual`, not `iri` — the autocommit shape won when
 * apidx-07 collapsed the two. This interface keeps `iri` because that is what the
 * SDK has always called it; the method renames it on the way out.
 */
export interface TxnInsertRequest {
  iri: string;
  class: string;
  /** Text to auto-embed (requires a server-side embedder). */
  text?: string;
  /** Explicit vector (mutually exclusive with `text`). */
  vector?: number[];
  collection?: string;
}

/**
 * `insertDocument` input. When `iri` is omitted the document's
 * top-level `$id` / `_iri` is lifted; otherwise an IRI is synthesized.
 */
export interface TxnInsertDocumentRequest {
  collection: string;
  document: OxidDocument | JsonObject;
  iri?: string;
}

/** Bulk-insert tuning knobs (server `BulkInsertConfigDto`). All optional. */
export interface BulkInsertConfig {
  batch_size?: number;
  defer_indexing?: boolean;
  defer_classification?: boolean;
  defer_embedding?: boolean;
  /**
   * ING-5 clash-at-close gate: run the consistency check when the batch closes and
   * reject the **whole batch atomically** on a clash.
   *
   * Reachable on `POST /documents/{c}/_bulk` with or without `?txn=` since
   * apidx-07 — it used to be transaction-only, and the collapse carried it over
   * rather than dropping it.
   */
  validate_consistency?: boolean;
}

/** `bulkInsertDocuments` input. */
export interface TxnBulkInsertDocumentsRequest {
  collection: string;
  documents: (OxidDocument | JsonObject)[];
  config?: BulkInsertConfig;
}

// ⚠️ REMOVED by apidx-07, deliberately:
//
// * `TxnUpdateDocumentRequest` / `TxnDeleteDocumentRequest` — both addressed a
//   document by a raw `u32` `Term` (or a `target_iri`, exactly one of the two). The
//   term id was an internal identifier on the wire by accident; the surviving routes
//   take the IRI in the path, so the handle's `updateDocument` / `deleteDocument` take
//   `(collection, iri, …)` positionally and need no body type.
// * `TxnBulkInsertResult` — the autocommit response shape won
//   (`BulkInsertDocumentsResponse`: `inserted` / `upserts`, not `inserted_count` /
//   `upsert_count`).
// * `TxnEmbedderConfig` — the externally-tagged storage enum. `PUT /config/embedder`
//   refuses `?txn=` (D38) and takes the flat `{provider, model?}` shape, so the
//   internal enum is off the wire entirely. Use `EmbedderConfigRequest`.
