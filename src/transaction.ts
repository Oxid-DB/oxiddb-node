import type { RequestOpts } from "./config.js";
import type { Transport } from "./transport.js";
import { paginate } from "./pagination.js";
import { OxidUsageError } from "./errors.js";
import type { JsonObject } from "./types/common.js";
import type { OxidDocument } from "./types/documents.js";
import type { CreateClassRequest, SubclassRequest, DisjointRequest } from "./types/mutation.js";
import type { RegisterMappingOpts, RegisterMappingRequest } from "./types/documents.js";
import type { ClassSchema, PutClassSchemaOpts, PutClassSchemaResponse } from "./types/classes.js";
import type {
  BulkInsertDocumentsResponse,
  BatchDeleteDocumentsResponse,
} from "./types/documents.js";
import type { QueryRequest, QueryResponse, QueryHit } from "./types/query.js";
import type { ExplainResponse, ExplainAnalyzeResponse } from "./types/explain.js";
import type { GeoSearchRequest, GeoSearchResponse } from "./types/geo.js";
import type {
  ConsistencyCheckRequest,
  ConsistencyCheckResponse,
  AssertTypedRequest,
  AddAxiomRequest,
  ActionResult,
} from "./types/governance.js";
import type { WhyRequest, WhyResponse } from "./types/why.js";
import type { PredictLinksRequest, PredictLinksResponse } from "./types/kge.js";
import type { EntityUpsertRequest, EntityUpsertResponse } from "./types/dx.js";
import type {
  TxnCommitResponse,
  TxnRollbackResponse,
  TxnSavepointResponse,
  TxnInspection,
  TxnObjectPropertyRequest,
  TxnAnnotationRequest,
  TxnUpsertVectorRequest,
  TxnInsertIntoCollectionRequest,
  TxnInsertRequest,
  TxnInsertDocumentRequest,
  TxnBulkInsertDocumentsRequest,
} from "./types/transaction.js";

function seg(value: string): string {
  return encodeURIComponent(value);
}

/**
 * An open explicit transaction. Obtain one with {@link OxidClient.begin}; drive it
 * with the mutators below, then {@link Transaction.commit} or
 * {@link Transaction.rollback}. Prefer {@link OxidClient.transaction}, which
 * commits on success and rolls back on a thrown error automatically.
 *
 * A transaction is strict-2PL and owned by the principal that opened it. It is
 * single-use: once committed or rolled back, any further call throws
 * {@link OxidUsageError} before hitting the network. Concurrent conflicts /
 * deadlock-victim aborts surface from the server as `OxidHttpError`.
 *
 * ## How this reaches the server (apidx-07)
 *
 * There is **no separate transactional route family** any more. Every method below
 * calls the SAME endpoint its autocommit twin calls, with `?txn={id}` appended —
 * `POST /insert?txn=7` is `insert()` running in your transaction instead of its
 * own. The fourteen `POST /txn/{id}/<verb>` mirrors this class used to wrap were
 * deleted; only the transaction **lifecycle** still names a transaction in its path.
 *
 * Three consequences worth knowing before you port code:
 *
 * 1. **Bodies are the autocommit bodies.** Where a mirror wrapped its payload
 *    (`{collection, document}`) or named a field differently (`iri` vs
 *    `individual`), the autocommit shape won. The signatures below reflect that.
 * 2. **No internal identifiers.** `insert()` and `insertDocument()` used to return
 *    a raw integer `Term`; the autocommit routes never exposed one, and neither do
 *    these. `insertDocument()` returns the document's IRI, which is what addresses
 *    it. `deleteDocument()` / `unregisterMapping()` return `void` (204) rather than
 *    an `existed` flag — a missing target is a `404`.
 * 3. **`setEmbedderConfig` is gone, deliberately.** `PUT /config/embedder` refuses
 *    `?txn=` (apidx-07 D38): applying an embedder config probes the provider over
 *    the network and reshapes an empty default collection before the config write,
 *    and a rollback can undo neither. Use {@link OxidClient.configEmbedder} outside
 *    a transaction. It is absent rather than throwing, so the mistake is a
 *    compile error instead of a runtime 400.
 *
 * ## Reads inside a transaction (apidx-11 Item A)
 *
 * `query()` and the five other read methods below return **the latest committed
 * state plus this transaction's own staged writes, and no other transaction's** —
 * read-your-own-writes. So the ordinary pattern works: write, read back what you
 * wrote, decide, write again, commit once. Nothing you read this way is visible to
 * any other caller until {@link Transaction.commit}.
 *
 * Two things that do not change:
 *
 * - **`AS OF <ts>` still means committed history.** A staged write has no commit
 *   timestamp, so it can never appear in an `AS OF` result, inside a transaction or
 *   out of it.
 * - **`GET` routes still refuse `?txn=`** (`400 TXN_READ_UNSUPPORTED`). That is why
 *   the read methods here are the seven `POST` ones and not, say, `individual()`. Use
 *   `query()` to read an individual you have just staged.
 */
export class Transaction {
  /** The server-assigned transaction id. */
  readonly id: number;
  readonly #transport: Transport;
  #settled = false;

  /** @internal — construct via {@link OxidClient.begin}. */
  constructor(transport: Transport, id: number) {
    this.#transport = transport;
    this.id = id;
  }

  /** Whether this transaction has already committed or rolled back. */
  get settled(): boolean {
    return this.#settled;
  }

  #assertActive(): void {
    if (this.#settled) {
      throw new OxidUsageError(
        `transaction ${this.id} is already settled (committed or rolled back)`,
      );
    }
  }

  /** `/txn/{id}{suffix}` — the transaction lifecycle, which names the txn in its path. */
  #lifecycle(suffix: string): string {
    return `/txn/${this.id}${suffix}`;
  }

  /**
   * An autocommit route with `?txn={id}` appended — the one place this class
   * differs from {@link OxidClient}.
   */
  #inTxn(path: string): string {
    return `${path}${path.includes("?") ? "&" : "?"}txn=${this.id}`;
  }

  // --- lifecycle ------------------------------------------------------------

  /**
   * `POST /txn/{id}/_commit` — the durable commit point.
   *
   * Settles the transaction **only if it actually committed.** A commit that the
   * EL⊥ consistency gate refuses (apidx-11 Item B) answers `200` with
   * `ok: false`, `state: "active"` and the clash detail, and the server
   * deliberately leaves the transaction OPEN — a policy refusal is not an abort.
   * So this handle stays usable: retract the offending axiom and call `commit()`
   * again. Settling here unconditionally would make that documented loop
   * unreachable while the server still held every lock the transaction took.
   *
   * ⚠️ Branch on `ok` (or `state`), not on the absence of a thrown error. A
   * refusal is not an HTTP error and will not throw.
   */
  async commit(opts?: RequestOpts): Promise<TxnCommitResponse> {
    this.#assertActive();
    const res = await this.#transport.requestJson<TxnCommitResponse>(
      "POST",
      this.#lifecycle("/_commit"),
      { opts },
    );
    if (res.state !== "active") {
      this.#settled = true;
    }
    return res;
  }

  /** `POST /txn/{id}/_rollback` — undo every mutation, release locks. Settles the txn. */
  async rollback(opts?: RequestOpts): Promise<TxnRollbackResponse> {
    this.#assertActive();
    const res = await this.#transport.requestJson<TxnRollbackResponse>(
      "POST",
      this.#lifecycle("/_rollback"),
      { opts },
    );
    this.#settled = true;
    return res;
  }

  /** `POST /txn/{id}/_savepoint` — create a savepoint; returns its id. */
  async savepoint(opts?: RequestOpts): Promise<number> {
    this.#assertActive();
    const res = await this.#transport.requestJson<TxnSavepointResponse>(
      "POST",
      this.#lifecycle("/_savepoint"),
      { opts },
    );
    return res.savepoint;
  }

  /** `POST /txn/{id}/_rollback-to/{savepoint}` — partial rollback to a savepoint. */
  async rollbackTo(savepoint: number, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson<{ ok: boolean; rolled_back_to: number }>(
      "POST",
      this.#lifecycle(`/_rollback-to/${savepoint}`),
      { opts },
    );
  }

  /**
   * `GET /txn/{id}` — what this transaction has staged (apidx-08).
   *
   * Before this route existed a transaction was a write-only object: your only
   * moves were to commit it and find out, or roll it back and destroy the
   * evidence. Safe to call on a settled transaction — it answers
   * `404 TXN_NOT_FOUND`, because the server reaps a transaction on commit or
   * rollback and cannot tell "finished" from "never existed".
   */
  async inspect(opts?: RequestOpts): Promise<TxnInspection> {
    return this.#transport.requestJson<TxnInspection>("GET", this.#lifecycle(""), { opts });
  }

  // --- ontology mutators ----------------------------------------------------

  /**
   * `POST /classes?txn={id}` — stage a class creation (optionally under a
   * parent). The autocommit body, `{ class, parent? }`; lands at commit.
   */
  async createClass(req: CreateClassRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid("POST", this.#inTxn("/classes"), { json: req, opts });
  }

  /** `POST /subclass?txn={id}`. */
  async addSubclass(req: SubclassRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson("POST", this.#inTxn("/subclass"), { json: req, opts });
  }

  /** `POST /disjoint?txn={id}`. */
  async addDisjoint(req: DisjointRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson("POST", this.#inTxn("/disjoint"), { json: req, opts });
  }

  /**
   * `PUT /classes/{iri}/_schema?assert_reasoned=&txn={id}` — stage a class
   * schema replace (schema-03). Validation is immediate (`422 SCHEMA_INVALID`
   * with `issues`); the write lands at commit.
   */
  async putClassSchema(
    iri: string,
    schema: ClassSchema,
    opts?: PutClassSchemaOpts,
  ): Promise<PutClassSchemaResponse> {
    this.#assertActive();
    const base = `/classes/${seg(iri)}/_schema`;
    const path = opts?.assert_reasoned === undefined ? base : `${base}?assert_reasoned=${opts.assert_reasoned}`;
    return this.#transport.requestJson<PutClassSchemaResponse>("PUT", this.#inTxn(path), {
      json: schema,
      opts,
    });
  }

  /** `DELETE /classes/{iri}/_schema?txn={id}` — stage dropping a class's declared schema (204; 404 if none). */
  async deleteClassSchema(iri: string, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid("DELETE", this.#inTxn(`/classes/${seg(iri)}/_schema`), { opts });
  }

  /**
   * `POST /individuals/{subject}/_property?txn={id}` — an object-property assertion.
   *
   * The subject moved from the body into the path, and `kind` is now explicit: the
   * autocommit route serves data and object properties through one endpoint, so the
   * discriminator is what tells them apart.
   */
  async addObjectProperty(req: TxnObjectPropertyRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson(
      "POST",
      this.#inTxn(`/individuals/${seg(req.subject)}/_property`),
      { json: { property: req.property, kind: "object", value: req.object }, opts },
    );
  }

  /**
   * `POST /individuals/{subject}/_annotation?txn={id}`.
   *
   * This capability had **no** autocommit route at all before apidx-07 — asserting
   * an annotation required opening a transaction. Now both exist, and the subject is
   * in the path like `_property` next door.
   */
  async addAnnotation(req: TxnAnnotationRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "POST",
      this.#inTxn(`/individuals/${seg(req.subject)}/_annotation`),
      { json: { property: req.property, value: req.value }, opts },
    );
  }

  /** `DELETE /individuals/{subject}/_annotation?txn={id}` — retract one annotation. */
  async retractAnnotation(req: TxnAnnotationRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "DELETE",
      this.#inTxn(`/individuals/${seg(req.subject)}/_annotation`),
      { json: { property: req.property, value: req.value }, opts },
    );
  }

  // --- individual + vector mutators -----------------------------------------

  /**
   * `POST /insert?txn={id}` — insert an individual.
   *
   * Returns `void`: the deleted mirror answered `{term}`, a raw internal `Term` id
   * that was on the wire by accident. Address the individual by its IRI.
   */
  async insert(req: TxnInsertRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson("POST", this.#inTxn("/insert"), {
      json: { individual: req.iri, class: req.class, text: req.text, vector: req.vector, collection: req.collection },
      opts,
    });
  }

  /**
   * `POST /collections/{collection}/_vectors?txn={id}` — create an `owl:Thing`
   * individual for `iri` with this vector (201). `400` if the IRI is already a
   * **live individual** (widen its vector set with {@link upsertVector}) or a
   * **live class** (typing it would pun the name, #704). A **deleted** identifier
   * CAN be re-created: the constraint is liveness, not dictionary presence, so the
   * IRI need not be new to the database.
   *
   * ⚠️ Through server 0.9.19 an already-interned IRI was refused outright, which the
   * append-only dictionary made permanent (#1363).
   */
  async insertIntoCollection(
    req: TxnInsertIntoCollectionRequest,
    opts?: RequestOpts,
  ): Promise<void> {
    this.#assertActive();
    await this.#transport.requestJson(
      "POST",
      this.#inTxn(`/collections/${seg(req.collection)}/_vectors`),
      { json: { iri: req.iri, vector: req.vector }, opts },
    );
  }

  /**
   * `PUT /collections/{collection}/_vectors/{iri}?txn={id}` — replace a **live**
   * term's vector (204). `404` unless the IRI resolves to something live — an
   * individual, a class, a class with direct members, or a stored document, i.e.
   * exactly the complement of what `GET /collections/{name}/_orphans` lists. Being
   * interned is NOT enough: the dictionary is append-only, so a **deleted**
   * individual is still interned and `404`s here too. This route creates nothing —
   * re-create a deleted identifier with {@link insertIntoCollection}.
   *
   * ⚠️ Through server 0.9.19 the test was dictionary presence, so a `PUT` on a
   * deleted IRI answered `204` and wrote a vector no read surface could return
   * (#1363).
   */
  async upsertVector(req: TxnUpsertVectorRequest, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "PUT",
      this.#inTxn(`/collections/${seg(req.collection)}/_vectors/${seg(req.iri)}`),
      { json: { vector: req.vector }, opts },
    );
  }

  // --- document mutators ----------------------------------------------------

  /**
   * `POST /documents/{collection}?txn={id}` — insert a document. Returns its IRI.
   *
   * The mirror wrapped the document in `{collection, document, iri?}`; the
   * collection is in the path and the body IS the document, exactly as the
   * autocommit route has always taken it.
   */
  async insertDocument(req: TxnInsertDocumentRequest, opts?: RequestOpts): Promise<string> {
    this.#assertActive();
    const body: JsonObject = { ...(req.document as JsonObject) };
    if (req.iri !== undefined) body["_iri"] = req.iri;
    const res = await this.#transport.requestJson<{ iri: string }>(
      "POST",
      this.#inTxn(`/documents/${seg(req.collection)}`),
      { json: body, opts },
    );
    return res.iri;
  }

  /**
   * `PUT /documents/{collection}/{iri}?txn={id}` — full-replace a document (204).
   *
   * Addressed by IRI. The mirror accepted a raw `u32` `Term` **or** a `target_iri`,
   * exactly one of the two; that selector is gone with the term id.
   */
  async updateDocument(
    collection: string,
    iri: string,
    document: OxidDocument | JsonObject,
    opts?: RequestOpts,
  ): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "PUT",
      this.#inTxn(`/documents/${seg(collection)}/${seg(iri)}`),
      { json: document, opts },
    );
  }

  /**
   * `DELETE /documents/{collection}/{iri}?txn={id}` (204).
   *
   * A document that is not there is a `404`, not a `200 {existed: false}`.
   */
  async deleteDocument(collection: string, iri: string, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "DELETE",
      this.#inTxn(`/documents/${seg(collection)}/${seg(iri)}`),
      { opts },
    );
  }

  /**
   * `POST /documents/{collection}/_delete?txn={id}` — the batch delete (#982),
   * staged in this transaction.
   *
   * One apply with one undo group per deleted id, so it commits and rolls back
   * atomically like the single-id delete above; nothing about it chunks or
   * self-commits.
   */
  async batchDeleteDocuments(
    collection: string,
    ids: string[],
    opts?: RequestOpts,
  ): Promise<BatchDeleteDocumentsResponse> {
    this.#assertActive();
    return this.#transport.requestJson<BatchDeleteDocumentsResponse>(
      "POST",
      this.#inTxn(`/documents/${seg(collection)}/_delete`),
      { json: { ids }, opts },
    );
  }

  /**
   * `POST /documents/{collection}/_bulk?txn={id}`.
   *
   * The response is the autocommit shape (`inserted` / `upserts`), not the mirror's
   * `inserted_count` / `upsert_count`. `config.validate_consistency` — ING-5's
   * clash-at-close gate — came along with the collapse, so it is still reachable.
   */
  async bulkInsertDocuments(
    req: TxnBulkInsertDocumentsRequest,
    opts?: RequestOpts,
  ): Promise<BulkInsertDocumentsResponse> {
    this.#assertActive();
    return this.#transport.requestJson<BulkInsertDocumentsResponse>(
      "POST",
      this.#inTxn(`/documents/${seg(req.collection)}/_bulk`),
      { json: { documents: req.documents, config: req.config }, opts },
    );
  }

  // --- registry mutators ----------------------------------------------------

  /**
   * `POST /collections/_map?replace=&txn={id}` — register a bridge mapping.
   *
   * The bare DTO, not the mirror's `{"mapping": {…}}` wrapper. `replace: true`
   * overwrites a collection that is already mapped differently instead of a
   * `409 COLLECTION_ALREADY_MAPPED_DIFFERENT`.
   */
  async registerMapping(
    mapping: RegisterMappingRequest,
    opts?: RegisterMappingOpts & RequestOpts,
  ): Promise<void> {
    this.#assertActive();
    const path = opts?.replace === undefined ? "/collections/_map" : `/collections/_map?replace=${opts.replace}`;
    await this.#transport.requestJson("POST", this.#inTxn(path), {
      json: mapping,
      opts,
    });
  }

  /**
   * `DELETE /collections/_map/{collection}?txn={id}` (204). A collection with no
   * mapping is a `404`.
   */
  async unregisterMapping(collection: string, opts?: RequestOpts): Promise<void> {
    this.#assertActive();
    await this.#transport.requestVoid(
      "DELETE",
      this.#inTxn(`/collections/_map/${seg(collection)}`),
      { opts },
    );
  }

  // --- reads (apidx-11 Item A) -----------------------------------------------

  /**
   * `POST /query?txn={id}` — run OxQL inside this transaction.
   *
   * Sees the latest committed state **plus this transaction's own staged writes**.
   * A write made through this `Transaction` is readable here immediately; the same
   * query on {@link OxidClient} does not see it until {@link Transaction.commit}.
   *
   * `AS OF <ts>` is unaffected: it means committed history, and a staged write has
   * no commit timestamp.
   */
  async query(req: QueryRequest, opts?: RequestOpts): Promise<QueryResponse> {
    this.#assertActive();
    return this.#transport.requestJson<QueryResponse>("POST", this.#inTxn("/query"), {
      json: req,
      opts,
    });
  }

  /**
   * Stream every hit across all pages inside this transaction — {@link OxidClient.queryAll}'s
   * transactional twin. Walks the cursor and terminates on `has_more`; see
   * {@link paginate} for the ordering and cursor-stability caveats.
   */
  queryAll(req: QueryRequest, opts?: RequestOpts): AsyncIterable<QueryHit> {
    this.#assertActive();
    return paginate(this, req, opts);
  }

  /** `POST /explain?txn={id}` — the plan, against what this transaction can see. */
  async explain(req: QueryRequest, opts?: RequestOpts): Promise<ExplainResponse> {
    this.#assertActive();
    return this.#transport.requestJson<ExplainResponse>("POST", this.#inTxn("/explain"), {
      json: req,
      opts,
    });
  }

  /** `POST /explain/analyze?txn={id}` — plan + actual results + per-stage timing. */
  async explainAnalyze(
    req: QueryRequest,
    opts?: RequestOpts,
  ): Promise<ExplainAnalyzeResponse> {
    this.#assertActive();
    return this.#transport.requestJson<ExplainAnalyzeResponse>(
      "POST",
      this.#inTxn("/explain/analyze"),
      { json: req, opts },
    );
  }

  /**
   * `POST /consistency/check?txn={id}` — would `assertions` clash, **given what
   * this transaction has staged**?
   *
   * The distinction matters: the same assertions can be consistent against
   * committed state and inconsistent against your staged axioms, and it is the
   * second answer you want before you commit.
   */
  async checkConsistency(
    req?: ConsistencyCheckRequest,
    opts?: RequestOpts,
  ): Promise<ConsistencyCheckResponse> {
    this.#assertActive();
    return this.#transport.requestJson<ConsistencyCheckResponse>(
      "POST",
      this.#inTxn("/consistency/check"),
      { json: req ?? {}, opts },
    );
  }

  /**
   * `POST /why?txn={id}` — justify a conclusion **given what this transaction has
   * staged**. The same call as the client's `why()`; read-only.
   *
   * A staged write drops the classification, and `why()` does not rebuild it: it
   * answers `classified: false` until a `query()` on this transaction that uses
   * inference (e.g. `IS-A`) has run.
   */
  async why(req: WhyRequest, opts?: RequestOpts): Promise<WhyResponse> {
    this.#assertActive();
    return this.#transport.requestJson<WhyResponse>("POST", this.#inTxn("/why"), {
      json: req,
      opts,
    });
  }

  /** `POST /predict-links?txn={id}` — KGE link prediction, vetted against this
   * transaction's view of the ontology. */
  async predictLinks(
    req: PredictLinksRequest,
    opts?: RequestOpts,
  ): Promise<PredictLinksResponse> {
    this.#assertActive();
    return this.#transport.requestJson<PredictLinksResponse>(
      "POST",
      this.#inTxn("/predict-links"),
      { json: req, opts },
    );
  }

  /** `POST /documents/{collection}/_search/geo?txn={id}` — radius / nearest search
   * including documents this transaction has staged. */
  async geoSearch(
    collection: string,
    req: GeoSearchRequest,
    opts?: RequestOpts,
  ): Promise<GeoSearchResponse> {
    this.#assertActive();
    return this.#transport.requestJson<GeoSearchResponse>(
      "POST",
      this.#inTxn(`/documents/${seg(collection)}/_search/geo`),
      { json: req, opts },
    );
  }

  // --- EL⊥-gated writes (apidx-11 Item B) ------------------------------------
  //
  // These three run a consistency gate. Inside a transaction the gate is DEFERRED,
  // not skipped: staging work through any of them marks the transaction, so
  // `commit()` must classify before it publishes — whether or not you ask for it.
  // A refused commit leaves the transaction ACTIVE (a policy refusal is not an
  // abort) and `commit()` resolves with `ok: false` and the clash detail rather
  // than throwing.
  //
  // `upsertEntities` (`POST /entities/batch`) is deliberately absent: it commits in
  // chunks, so it cannot run inside one transaction, and the route refuses `?txn=`.
  // Absent rather than throwing, so the mistake is a compile error.

  /**
   * `POST /entities?txn={id}` — upsert one entity. Gate deferred to `commit()`.
   *
   * ⚠️ MERGE, not replace (#1232) — see {@link OxidClient.upsertEntity}. With
   * `resulting_classes: true` the reply carries THIS transaction's own staged
   * class set, so a rollback takes it back.
   *
   * schema-06 (#1465) — the full body is forwarded, so `vectors` (N vector
   * collections in one write) and `embed` (`"declared"` | `"off"`) are
   * reachable here exactly as on the autocommit sibling.
   */
  async upsertEntity(
    req: EntityUpsertRequest,
    opts?: RequestOpts,
  ): Promise<EntityUpsertResponse> {
    this.#assertActive();
    return this.#transport.requestJson<EntityUpsertResponse>(
      "POST",
      this.#inTxn("/entities"),
      { json: req, opts },
    );
  }

  /** `POST /actions/assert-typed?txn={id}` — a gated class assertion. Gate deferred. */
  async assertTyped(req: AssertTypedRequest, opts?: RequestOpts): Promise<ActionResult> {
    this.#assertActive();
    return this.#transport.requestJson<ActionResult>(
      "POST",
      this.#inTxn("/actions/assert-typed"),
      { json: req, opts },
    );
  }

  /** `POST /actions/add-axiom?txn={id}` — a gated axiom add. Gate deferred. */
  async addAxiom(req: AddAxiomRequest, opts?: RequestOpts): Promise<ActionResult> {
    this.#assertActive();
    return this.#transport.requestJson<ActionResult>(
      "POST",
      this.#inTxn("/actions/add-axiom"),
      { json: req, opts },
    );
  }

  /** `POST /actions/add-axiom?txn={id}` with `kind: "equivalent"`. */
  async addEquivalent(a: string, b: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "equivalent", a, b }, opts);
  }

  /** `POST /actions/add-axiom?txn={id}` with `kind: "subproperty"`. */
  async addSubproperty(sub: string, sup: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "subproperty", sub, sup }, opts);
  }

  /** `POST /actions/add-axiom?txn={id}` with `kind: "chain"` — `r1 ∘ r2 ⊑ sup`. */
  async addChain(r1: string, r2: string, sup: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "chain", chain: [r1, r2], sup }, opts);
  }

  /** `POST /actions/add-axiom?txn={id}` with `kind: "transitive"` — `Trans(property)`. */
  async addTransitive(property: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "transitive", property }, opts);
  }
}
