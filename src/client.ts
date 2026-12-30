import { Readable } from "node:stream";
import { resolveConfig, type OxidConfig, type RequestOpts } from "./config.js";
import { Transport } from "./transport.js";
import { paginate } from "./pagination.js";
import { OxidCommitRefusedError } from "./errors.js";
import type { HealthResponse, HealthProbeResponse, ReadyResponse } from "./types/health.js";
import type { SchemaOpts, SchemaResponse } from "./types/schema.js";
import type { PropertiesResponse } from "./types/properties.js";
import type {
  OntologyOpts,
  OntologyResponse,
  OntologySummaryOpts,
  OntologySummaryResponse,
} from "./types/ontology.js";
import type { QueryRequest, QueryResponse, QueryHit } from "./types/query.js";
import type { GeoSearchRequest, GeoSearchResponse } from "./types/geo.js";
import type { ExplainResponse, ExplainAnalyzeResponse } from "./types/explain.js";
import type {
  IndividualResponse,
  IndividualSimilarResponse,
  SimilarOpts,
  UpdateIndividualRequest,
  IndividualClassesRequest,
  PropertyAssertion,
  SearchIndividualsOpts,
  IndividualSearchResponse,
} from "./types/individual.js";
import type {
  CollectionsResponse,
  CreateCollectionRequest,
  CreateCollectionResponse,
  DropCollectionResponse,
  PatchCollectionRequest,
  PatchCollectionResponse,
  SetDefaultCollectionResponse,
  CollectionIndexesResponse,
  CreateIndexRequest,
  CreateIndexResponse,
  CollectionSchemaResponse,
  CollectionStatsResponse,
  CollectionEntitiesOpts,
  CollectionEntitiesResponse,
  CollectionInfo,
  CollectionOrphansOpts,
  CollectionOrphansResponse,
  DeleteCollectionOrphansOpts,
  DeleteCollectionOrphansResponse,
} from "./types/collections.js";
import type {
  OkResponse,
  InsertRequest,
  InsertResponse,
  InsertBatchRequest,
  InsertBatchResponse,
  CreateClassRequest,
  SubclassRequest,
  DisjointRequest,
} from "./types/mutation.js";
import type {
  DeleteClassOpts,
  DeleteClassResponse,
  PreviewDeleteClassRequest,
  PreviewDeleteClassResponse,
  DeprecateClassRequest,
  DeprecateClassResponse,
  UndeprecateClassResponse,
  DeleteSubclassRequest,
  DeleteSubclassResponse,
  ClassIndividualsOpts,
  ClassIndividualsResponse,
  ListClassesOpts,
  ListClassesResponse,
  ClassDetailResponse,
  ClassSchema,
  ClassSchemaOpts,
  ClassSchemaResponse,
  EffectiveClassSchemaResponse,
  ListClassSchemasOpts,
  ListClassSchemasResponse,
  PutClassSchemaOpts,
  PutClassSchemaResponse,
  ClassDriftOpts,
  ClassDrift,
} from "./types/classes.js";
import type {
  ConsistencyCheckRequest,
  ConsistencyCheckResponse,
  AssertTypedRequest,
  AddAxiomRequest,
  ActionResult,
} from "./types/governance.js";
import type { WhyRequest, WhyResponse } from "./types/why.js";
import type {
  PredictLinksRequest,
  PredictLinksResponse,
  TrainStatusResponse,
} from "./types/kge.js";
import type { FragmentReport } from "./types/reasoner.js";
import type {
  SnapshotResponse,
  MemoryReport,
  BackupRequest,
  BackupResponse,
  AdminCompactResponse,
  AdminResetRequest,
  AdminResetResponse,
  AdminImportOpts,
  AdminImportResponse,
  AdminCheckpointResponse,
  LicenseInfo,
  LicenseResponse,
  AdminMemoryReclaimOpts,
  AdminMemoryReclaimResponse,
  QueryStatsOpts,
  QueryStatsResponse,
  QueryStatsResetResponse,
  ConfigResponse,
  ConfigChangesRequest,
  ConfigPlanResponse,
  ConfigApplyResponse,
  ConfigHistoryOpts,
  ConfigHistoryResponse,
  ConfigRollbackRequest,
  ConfigRollbackResponse,
} from "./types/admin.js";
import type {
  ImportResponse,
  ImportCsvOpts,
  ImportOwlOpts,
  ImportOwlPreviewOpts,
  ImportOwlPreviewResponse,
  OwlFormat,
} from "./types/ingest.js";
import type { JsonObject } from "./types/common.js";
import { Transaction } from "./transaction.js";
import type { TxnBeginResponse } from "./types/transaction.js";
import type {
  ClassifyResponse,
  EmbedderConfigRequest,
  EmbedderConfigStatus,
  EmbedderProbeRequest,
  EmbedderProbeResponse,
  ExportOkfOpts,
  ExportOwlOpts,
  TrainRequest,
  TrainResponse,
} from "./types/ops.js";
import type {
  MappingsResponse,
  RegisterMappingOpts,
  RegisterMappingRequest,
  RegisterMappingResponse,
  OxidDocument,
  InsertDocumentResponse,
  BulkInsertDocumentsResponse,
  BatchDeleteDocumentsResponse,
  ImportNdjsonResponse,
  DocumentCollectionsResponse,
} from "./types/documents.js";
import type {
  EntityUpsertRequest,
  EntityUpsertResponse,
  EntitiesUpsertRequest,
  EntitiesUpsertResponse,
  ProvisionCollectionRequest,
  ProvisionCollectionResponse,
} from "./types/dx.js";

/** Percent-encode a single path segment (IRIs, collection names, document ids). */
function seg(value: string): string {
  return encodeURIComponent(value);
}

/** Append `?k=v&…` (skipping `undefined`) to a path. */
function withQuery(path: string, params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

/**
 * Request `Content-Type` for an OWL body by `?format=`. The server ignores it
 * (it sniffs / honours `format`), so this is purely descriptive.
 */
function owlContentType(format?: OwlFormat): string {
  switch (format) {
    case "ttl":
      return "text/turtle; charset=utf-8";
    case "nt":
      return "application/n-triples; charset=utf-8";
    case "ofn":
    case "obo":
    case "omn":
      return "text/plain; charset=utf-8";
    case "owx":
    case "owl":
    case "xml":
    default:
      return "application/rdf+xml";
  }
}

/** Collect a `Readable` (or pass bytes through) into a single `Buffer`. */
async function toBuffer(body: Buffer | Uint8Array | Readable): Promise<Uint8Array> {
  if (body instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }
  return body;
}

/**
 * A typed HTTP client for a running `oxd-server`. Every public endpoint has a
 * method; higher-level helpers (`queryAll`) are additive on top of the raw
 * single-call methods (sdk-00 §1.2).
 *
 * Transport-only: no DB logic, no reasoning, no local state beyond config.
 */
export class OxidClient {
  // Named `options` (not `config`) so the field does not shadow the public
  // `config()` method (`GET /config`, server ≥ 0.9.16 SDK).
  private readonly options: OxidConfig;
  private readonly transport: Transport;

  constructor(config?: Partial<OxidConfig>) {
    this.options = resolveConfig(config);
    this.transport = new Transport(this.options);
  }

  // --- transactions (acid-02, /txn/*) --------------------------------------

  /**
   * `POST /txn` — open an explicit multi-statement transaction. Returns a
   * {@link Transaction} you drive with mutators, then `commit()` / `rollback()`.
   * For most callers {@link OxidClient.transaction} is safer (auto commit/rollback).
   */
  async begin(opts?: RequestOpts): Promise<Transaction> {
    const res = await this.transport.requestJson<TxnBeginResponse>("POST", "/txn", { opts });
    return new Transaction(this.transport, res.txn_id);
  }

  /**
   * Open a transaction, run `fn`, then **commit** if it resolves or **roll back**
   * if it throws — re-raising the original error. The callback must not commit or
   * roll back the transaction itself. Returns whatever `fn` returns.
   *
   * ```ts
   * await db.transaction(async (txn) => {
   *   await txn.insert({ iri: "Alice", class: "Person" });
   *   await txn.addObjectProperty({ subject: "Alice", property: "knows", object: "Bob" });
   * });
   * ```
   */
  async transaction<T>(fn: (txn: Transaction) => Promise<T>, opts?: RequestOpts): Promise<T> {
    const txn = await this.begin(opts);
    let result: T;
    try {
      result = await fn(txn);
    } catch (err) {
      // Best-effort rollback; surface the original error regardless.
      if (!txn.settled) {
        await txn.rollback(opts).catch(() => undefined);
      }
      throw err;
    }
    if (!txn.settled) {
      const res = await txn.commit(opts);
      // apidx-11 Item B — a gate-refused commit answers `200` with `state: "active"`
      // and leaves the transaction OPEN. Returning `result` here would report success
      // for work that never committed, and `txn` is unreachable to the caller once
      // this returns, so nobody could roll it back and its locks would be held until
      // the lock timeout. Roll back and throw the verdict instead.
      //
      // The retract-and-retry loop the refusal contract describes needs the handle, so
      // it belongs to `begin()` + `commit()` rather than to this helper — a refused
      // `commit()` deliberately does NOT settle the handle there.
      if (res.state === "active") {
        await txn.rollback(opts).catch(() => undefined);
        throw new OxidCommitRefusedError(res);
      }
    }
    return result;
  }

  // --- health --------------------------------------------------------------

  /** `GET /health` — liveness (always 200). */
  health(opts?: RequestOpts): Promise<HealthResponse> {
    return this.transport.requestJson("GET", "/health", { opts });
  }

  /**
   * `GET /ready` — readiness with subsystem checks. Returns the body for both
   * 200 (ready) and 503 (not yet classified) rather than throwing on 503.
   */
  ready(opts?: RequestOpts): Promise<ReadyResponse> {
    return this.transport.requestJson("GET", "/ready", { opts, acceptStatuses: [503] });
  }

  /**
   * `GET /health/live` — can the database be reached (read lock acquirable)
   * within the probe's own 2 s bound? Returns `{ healthy }` for both 200 and
   * 503 rather than throwing on 503 (same rule as {@link ready}). Public and
   * never load-shed; drain semantics stay with `/ready`.
   */
  healthLive(opts?: RequestOpts): Promise<HealthProbeResponse> {
    return this.transport.requestJson("GET", "/health/live", { opts, acceptStatuses: [503] });
  }

  /**
   * `GET /health/query` — can the database serve a neutral read end-to-end
   * (every collection's count + ontology counts; no user data returned) within
   * 2 s? `{ healthy }` for both 200 and 503, like {@link healthLive}.
   */
  healthQuery(opts?: RequestOpts): Promise<HealthProbeResponse> {
    return this.transport.requestJson("GET", "/health/query", { opts, acceptStatuses: [503] });
  }

  /** `GET /metrics` — Prometheus exposition (text/plain). */
  metrics(opts?: RequestOpts): Promise<string> {
    return this.transport.requestText("GET", "/metrics", { opts });
  }

  // --- discovery -----------------------------------------------------------

  /**
   * `GET /schema?include_deprecated=` — classes, individual count, collections,
   * classifier flags. Pass `include_deprecated: true` to keep deprecated
   * classes in `classes`.
   */
  schema(opts?: SchemaOpts): Promise<SchemaResponse> {
    const path = withQuery("/schema", { include_deprecated: opts?.include_deprecated });
    return this.transport.requestJson("GET", path, { opts });
  }

  /** `GET /properties` — data/object property names with usage counts. */
  properties(opts?: RequestOpts): Promise<PropertiesResponse> {
    return this.transport.requestJson("GET", "/properties", { opts });
  }

  /**
   * `GET /ontology?include_deprecated=` — class hierarchy + axioms (including
   * inferred) and every individual. Pass `include_deprecated: true` to keep
   * deprecated classes in `classes`.
   */
  ontology(opts?: OntologyOpts): Promise<OntologyResponse> {
    const path = withQuery("/ontology", { include_deprecated: opts?.include_deprecated });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /ontology/summary` — the class backbone plus per-class full-extent
   * counts and totals, with **no** individuals in the body (bounded by class
   * count, so it stays small on a large A-box). Pass `include_deprecated: true`
   * to keep deprecated classes in `classes` / `class_counts`.
   */
  ontologySummary(opts?: OntologySummaryOpts): Promise<OntologySummaryResponse> {
    const path = withQuery("/ontology/summary", {
      include_deprecated: opts?.include_deprecated,
    });
    return this.transport.requestJson("GET", path, { opts });
  }

  /** `GET /collections` — list collections (name, dimensions, vectors, metric, default). */
  collections(opts?: RequestOpts): Promise<CollectionsResponse> {
    return this.transport.requestJson("GET", "/collections", { opts });
  }

  /**
   * `GET /collections/{name}` — one collection's descriptor (the same shape as
   * a {@link collections} row: `dimensions`, `vectors`, `metric`, `default`,
   * `quantization`, `cold_f32`, `hnsw`, `non_unit`). 404 if unknown.
   */
  collection(name: string, opts?: RequestOpts): Promise<CollectionInfo> {
    return this.transport.requestJson("GET", `/collections/${seg(name)}`, { opts });
  }

  /**
   * `GET /collections/{name}/_orphans?limit=` — vectors whose term is no longer
   * a live individual / class (#407), in term-id order; `total` is independent
   * of `limit`. 404 if the collection does not exist. Preview before
   * {@link deleteCollectionOrphans}.
   */
  collectionOrphans(name: string, opts?: CollectionOrphansOpts): Promise<CollectionOrphansResponse> {
    const path = withQuery(`/collections/${seg(name)}/_orphans`, { limit: opts?.limit });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `DELETE /collections/{name}/_orphans?expected_total=` — prune the orphan
   * vectors. Pass the `total` a {@link collectionOrphans} preview reported as
   * `expected_total`: if the live count differs the prune is refused with
   * `409 ORPHAN_COUNT_MISMATCH` and nothing is deleted.
   */
  deleteCollectionOrphans(
    name: string,
    opts?: DeleteCollectionOrphansOpts,
  ): Promise<DeleteCollectionOrphansResponse> {
    const path = withQuery(`/collections/${seg(name)}/_orphans`, {
      expected_total: opts?.expected_total,
    });
    return this.transport.requestJson("DELETE", path, { opts });
  }

  // --- query ---------------------------------------------------------------

  /** `POST /query` — run OxQL with cursor pagination and optional hydration. */
  query(req: QueryRequest, opts?: RequestOpts): Promise<QueryResponse> {
    return this.transport.requestJson("POST", "/query", { json: req, opts });
  }

  /**
   * `POST /documents/{name}/_search/geo` — geo-03 typed radius/nearest search
   * over a collection's `GeoPoint` field. Each hit carries its exact
   * great-circle `distance_m` and its `{ lat, lon }` location.
   */
  geoSearch(
    collection: string,
    req: GeoSearchRequest,
    opts?: RequestOpts,
  ): Promise<GeoSearchResponse> {
    return this.transport.requestJson(
      "POST",
      `/documents/${seg(collection)}/_search/geo`,
      { json: req, opts },
    );
  }

  /**
   * Stream every hit across all pages: walks the cursor and terminates on
   * `has_more`, the server's authoritative end-of-results answer (apidx-02). The
   * recommended path; `query` is the per-page escape hatch.
   *
   * See {@link paginate} for the ordering and cursor-stability caveats — they are
   * properties of the walk, not of this method.
   */
  queryAll(req: QueryRequest, opts?: RequestOpts): AsyncIterable<QueryHit> {
    return paginate(this, req, opts);
  }

  /** `POST /explain` — plan (strategy, selectivity, per-stage estimates). */
  explain(req: QueryRequest, opts?: RequestOpts): Promise<ExplainResponse> {
    return this.transport.requestJson("POST", "/explain", { json: req, opts });
  }

  /** `POST /explain/analyze` — plan + actual results + per-stage timing. */
  explainAnalyze(req: QueryRequest, opts?: RequestOpts): Promise<ExplainAnalyzeResponse> {
    return this.transport.requestJson("POST", "/explain/analyze", { json: req, opts });
  }

  /**
   * `GET /snapshot` — current MVCC snapshot timestamps: the latest commit
   * (`timestamp`) and the oldest retained ontology snapshot (`oldest`, the AS-OF
   * floor). Always 200.
   */
  snapshot(opts?: RequestOpts): Promise<SnapshotResponse> {
    return this.transport.requestJson("GET", "/snapshot", { opts });
  }

  // --- individuals ---------------------------------------------------------

  /** `GET /individuals/{iri}` — entity detail (404 if unknown). */
  individual(iri: string, opts?: RequestOpts): Promise<IndividualResponse> {
    return this.transport.requestJson("GET", `/individuals/${seg(iri)}`, { opts });
  }

  /**
   * `GET /individuals/{iri}/_similar` — nearest neighbors (`k`, `collection`).
   * `classes: true` adds each hit's asserted `classes` (+ `classified` on the
   * response); `inferred: true` on top adds `inferred_classes` (server
   * ≥ 0.9.16; `inferred` without `classes` is a `400`).
   */
  individualSimilar(iri: string, opts?: SimilarOpts): Promise<IndividualSimilarResponse> {
    const params = new URLSearchParams();
    if (opts?.k !== undefined) params.set("k", String(opts.k));
    if (opts?.collection !== undefined) params.set("collection", opts.collection);
    if (opts?.classes !== undefined) params.set("classes", String(opts.classes));
    if (opts?.inferred !== undefined) params.set("inferred", String(opts.inferred));
    const qs = params.toString();
    const path = `/individuals/${seg(iri)}/_similar${qs ? `?${qs}` : ""}`;
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /individuals/{iri}/_why?class=` — why is this individual a member of
   * `className`? Shorthand for {@link why} with `kind: "membership"`, and needs
   * only `ReadIndividual`. Read-only; it never classifies, so `classified: false`
   * means `classify()` has to run first. An unknown IRI or class is a `404`.
   */
  individualWhy(iri: string, className: string, opts?: RequestOpts): Promise<WhyResponse> {
    const path = withQuery(`/individuals/${seg(iri)}/_why`, { class: className });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /individuals/_search?q=&limit=` — bounded, case-insensitive substring
   * search over individual IRIs and `skos:prefLabel` / `rdfs:label` values.
   * A scan (not an index), capped at 100 000 scanned terms; `limit` is clamped
   * to `[1, 200]` (default 50). An empty `q` returns no results.
   */
  searchIndividuals(q: string, opts?: SearchIndividualsOpts): Promise<IndividualSearchResponse> {
    const path = withQuery("/individuals/_search", { q, limit: opts?.limit });
    return this.transport.requestJson("GET", path, { opts });
  }

  /** `PUT /individuals/{iri}` — update class and/or vector (404 if unknown). */
  updateIndividual(iri: string, body: UpdateIndividualRequest, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("PUT", `/individuals/${seg(iri)}`, { json: body, opts });
  }

  /** `DELETE /individuals/{iri}` — remove an individual (404 if unknown). */
  deleteIndividual(iri: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("DELETE", `/individuals/${seg(iri)}`, { opts });
  }

  /**
   * `POST /individuals/{iri}/_classes` — add class memberships (set-union,
   * idempotent). `classes` must be non-empty.
   */
  addIndividualClasses(
    iri: string,
    req: IndividualClassesRequest,
    opts?: RequestOpts,
  ): Promise<OkResponse> {
    return this.transport.requestJson("POST", `/individuals/${seg(iri)}/_classes`, {
      json: req,
      opts,
    });
  }

  /**
   * `PUT /individuals/{iri}/_classes` — replace the individual's asserted class
   * set with exactly `classes` (non-empty).
   */
  replaceIndividualClasses(
    iri: string,
    req: IndividualClassesRequest,
    opts?: RequestOpts,
  ): Promise<OkResponse> {
    return this.transport.requestJson("PUT", `/individuals/${seg(iri)}/_classes`, {
      json: req,
      opts,
    });
  }

  /**
   * `POST /individuals/{iri}/_property` — assert a data or object property. For
   * `kind: "object"` the value is an IRI; for `kind: "data"` a string / number /
   * boolean literal.
   */
  assertProperty(iri: string, body: PropertyAssertion, opts?: RequestOpts): Promise<OkResponse> {
    return this.transport.requestJson("POST", `/individuals/${seg(iri)}/_property`, {
      json: body,
      opts,
    });
  }

  /**
   * `DELETE /individuals/{iri}/_property` — retract a previously asserted property
   * (404 if the individual/property/assertion is unknown). No body on success (204).
   */
  retractProperty(iri: string, body: PropertyAssertion, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("DELETE", `/individuals/${seg(iri)}/_property`, {
      json: body,
      opts,
    });
  }

  // --- mutation ------------------------------------------------------------

  /** `POST /insert` — insert one individual (optional vector or auto-embed text). */
  insert(req: InsertRequest, opts?: RequestOpts): Promise<InsertResponse> {
    return this.transport.requestJson("POST", "/insert", { json: req, opts });
  }

  /**
   * `POST /insert/batch` — bulk insert. Returns `{ ok, inserted, errors }`;
   * `ok` is false if any entity failed. Subject to the 32 MiB body cap (§4.9).
   */
  insertBatch(req: InsertBatchRequest, opts?: RequestOpts): Promise<InsertBatchResponse> {
    return this.transport.requestJson("POST", "/insert/batch", { json: req, opts });
  }

  // --- entities (DX one-call upsert) ---------------------------------------

  /**
   * `POST /entities` — upsert one entity (classes + properties + optional vector)
   * in a single call. When `gate: true`, the assertion is routed through the OAG
   * consistency gate and a rejection arrives as **HTTP 200** — branch on
   * `result.ok` (a rejection carries the consistency verdict, not `asserted`).
   *
   * ⚠️ **MERGE, not replace** (#1232). On an IRI that already exists this write is
   * ADDITIVE in every facet — `classes` is unioned with the individual's existing
   * class assertions, each `properties` entry is a new assertion beside any value
   * that property already held, and nothing is retracted — so `[A]` then `[B]`
   * leaves the individual in BOTH, which for a reasoner means both classes'
   * premises match. `asserted` counts what *this* call asserted, so it reads the
   * same both times. Set `resulting_classes: true` to get the post-write class set
   * back in the reply; {@link replaceIndividualClasses} (`PUT
   * /individuals/{iri}/_classes`) is the route that REPLACES.
   *
   * schema-06 (#1465) — `vectors` writes this individual into N vector
   * collections in the same transaction (exactly one of `vector` / `vectors`,
   * or neither: both is a 400), and `embed` is the declared-embedding mode,
   * `"declared"` (the server default) or `"off"` — ⚠️ `"off"`, not `"none"`.
   */
  upsertEntity(req: EntityUpsertRequest, opts?: RequestOpts): Promise<EntityUpsertResponse> {
    return this.transport.requestJson("POST", "/entities", { json: req, opts });
  }

  /**
   * `POST /entities/batch` — upsert many entities in one call. Best-effort by
   * default (`atomic: false`): inserts what it can and returns per-entity
   * `results`. With `atomic: true` + `gate: true` a single violation fails the
   * whole batch, arriving as **HTTP 200** — branch on `result.ok`. Subject to the
   * 32 MiB body cap (§4.9).
   */
  upsertEntities(req: EntitiesUpsertRequest, opts?: RequestOpts): Promise<EntitiesUpsertResponse> {
    return this.transport.requestJson("POST", "/entities/batch", { json: req, opts });
  }

  /** `POST /classes` — create a class (optionally under a parent). */
  createClass(req: CreateClassRequest, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("POST", "/classes", { json: req, opts });
  }

  /** `POST /subclass` — add a SubClassOf axiom. */
  addSubclass(req: SubclassRequest, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("POST", "/subclass", { json: req, opts });
  }

  /** `POST /disjoint` — add a disjointness axiom. */
  addDisjoint(req: DisjointRequest, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("POST", "/disjoint", { json: req, opts });
  }

  /**
   * `POST /collections` — create a vector collection. Optionally set
   * `quantization` (`"sq8"`/`"binary"`), `cold_f32` (memory-mapped exact
   * f32; sq8 + `--features mmap` + durable server only), and the HNSW build
   * params `m` (2..=256) / `ef_construction` (1..=4096, #481/#599) — both
   * optional and independent; an omitted one falls back to the server's
   * `[hnsw]` default. Resolves to the server-resolved shape (canonical
   * `metric`, applied `quantization`, `cold_f32`, effective `hnsw`), so an
   * omitted field can be read back without a follow-up {@link collections}
   * call.
   */
  createCollection(req: CreateCollectionRequest, opts?: RequestOpts): Promise<CreateCollectionResponse> {
    return this.transport.requestJson("POST", "/collections", { json: req, opts });
  }

  /** `DELETE /collections/{name}` — drop a collection → `{ ok, dropped }` (200 JSON, not 204). */
  dropCollection(name: string, opts?: RequestOpts): Promise<DropCollectionResponse> {
    return this.transport.requestJson("DELETE", `/collections/${seg(name)}`, { opts });
  }

  /**
   * `PATCH /collections/{name}` (defcoll-01) — reshape an **empty named**
   * collection's dim/metric. Throws `409 COLLECTION_NOT_EMPTY` if it holds
   * vectors, and `409 DEFAULT_COLLECTION_EMBEDDER_OWNED` for the current default
   * (whose dim is owned by the embedder config — configure the embedder to
   * reshape it).
   */
  patchCollection(
    name: string,
    req: PatchCollectionRequest,
    opts?: RequestOpts,
  ): Promise<PatchCollectionResponse> {
    return this.transport.requestJson("PATCH", `/collections/${seg(name)}`, {
      json: req,
      opts,
    });
  }

  /**
   * `POST /collections/{name}/_default` (defcoll-02) — promote `name` to be the
   * database's default collection (the no-collection insert target). The demoted
   * former default then becomes droppable via {@link dropCollection}. Throws
   * `404` if the target collection does not exist.
   */
  setDefaultCollection(name: string, opts?: RequestOpts): Promise<SetDefaultCollectionResponse> {
    return this.transport.requestJson("POST", `/collections/${seg(name)}/_default`, { opts });
  }

  /**
   * `POST /collections/_provision` — create a vector collection and/or a
   * document→class binding in one idempotent call (supply either half or both).
   * A shape conflict with an existing collection/binding throws
   * `409 COLLECTION_SHAPE_CONFLICT` (an {@link OxidHttpError}; inspect `err.code`).
   */
  provisionCollection(
    req: ProvisionCollectionRequest,
    opts?: RequestOpts,
  ): Promise<ProvisionCollectionResponse> {
    return this.transport.requestJson("POST", "/collections/_provision", { json: req, opts });
  }

  // --- class lifecycle (ontology-02) ---------------------------------------

  /**
   * `DELETE /classes/{iri}` — delete a class and return its impact report. The
   * `mode` (`cascade` | `orphan`, default `orphan`) and `reattach`
   * (`parent` | `thing`, default `parent`) knobs travel as query params.
   */
  deleteClass(iri: string, opts?: DeleteClassOpts): Promise<DeleteClassResponse> {
    const params = new URLSearchParams();
    if (opts?.mode !== undefined) params.set("mode", opts.mode);
    if (opts?.reattach !== undefined) params.set("reattach", opts.reattach);
    const qs = params.toString();
    const path = `/classes/${seg(iri)}${qs ? `?${qs}` : ""}`;
    return this.transport.requestJson("DELETE", path, { opts });
  }

  /**
   * `POST /classes/{iri}/_preview` — dry-run a class delete and return the same
   * impact report without mutating anything.
   */
  previewDeleteClass(
    iri: string,
    req?: PreviewDeleteClassRequest,
    opts?: RequestOpts,
  ): Promise<PreviewDeleteClassResponse> {
    return this.transport.requestJson("POST", `/classes/${seg(iri)}/_preview`, {
      json: req ?? {},
      opts,
    });
  }

  /** `POST /classes/{iri}/_deprecate` — mark a class deprecated (reversible). */
  deprecateClass(
    iri: string,
    req?: DeprecateClassRequest,
    opts?: RequestOpts,
  ): Promise<DeprecateClassResponse> {
    return this.transport.requestJson("POST", `/classes/${seg(iri)}/_deprecate`, {
      json: req ?? {},
      opts,
    });
  }

  /** `POST /classes/{iri}/_undeprecate` — clear a class's deprecated flag. */
  undeprecateClass(iri: string, opts?: RequestOpts): Promise<UndeprecateClassResponse> {
    return this.transport.requestJson("POST", `/classes/${seg(iri)}/_undeprecate`, { opts });
  }

  /**
   * `GET /classes/{iri}/_individuals?offset=&limit=` — one page of the class's
   * **full extent** (asserted + inferred members) in term-id order. `limit` is
   * clamped to `[1, 1000]` (default 300). 404 for an unknown class.
   */
  classIndividuals(iri: string, opts?: ClassIndividualsOpts): Promise<ClassIndividualsResponse> {
    const path = withQuery(`/classes/${seg(iri)}/_individuals`, {
      offset: opts?.offset,
      limit: opts?.limit,
    });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /classes?offset=&limit=&include_deprecated=` — one page of the
   * declared classes (`{ iri, deprecated }` rows) with the `{ total, offset,
   * limit }` envelope. `limit` above 1000 is a `400 LIMIT_TOO_LARGE`, never a
   * silent clamp.
   */
  listClasses(opts?: ListClassesOpts): Promise<ListClassesResponse> {
    const path = withQuery("/classes", {
      offset: opts?.offset,
      limit: opts?.limit,
      include_deprecated: opts?.include_deprecated,
    });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /classes/{iri}` — one class: direct `parents` / `children`,
   * `direct_members` (asserted) and `extent` (asserted + inferred). 404 for an
   * unknown class.
   */
  classDetail(iri: string, opts?: RequestOpts): Promise<ClassDetailResponse> {
    return this.transport.requestJson("GET", `/classes/${seg(iri)}`, { opts });
  }

  // --- class schemas (schema-03) + drift (schema-04) -------------------------

  /**
   * `GET /classes/_schemas?offset=&limit=&effective=` — every class that
   * DECLARES a schema, paginated like {@link listClasses}. `effective: true`
   * adds `effective_fields` per row (an ancestor-closure walk per class).
   */
  listClassSchemas(opts?: ListClassSchemasOpts): Promise<ListClassSchemasResponse> {
    const path = withQuery("/classes/_schemas", {
      offset: opts?.offset,
      limit: opts?.limit,
      effective: opts?.effective,
    });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `GET /classes/{iri}/_schema` — the class's declared schema as canonical
   * JSON (404 if none declared). With `effective: true` the response is the
   * {@link EffectiveClassSchemaResponse} fold of everything the class inherits
   * (always 200 for a known class; `classified: false` is reported rather than
   * a classification computed).
   */
  classSchema(iri: string, opts: ClassSchemaOpts & { effective: true }): Promise<EffectiveClassSchemaResponse>;
  classSchema(iri: string, opts?: ClassSchemaOpts & { effective?: false }): Promise<ClassSchemaResponse>;
  classSchema(iri: string, opts?: ClassSchemaOpts): Promise<ClassSchemaResponse | EffectiveClassSchemaResponse>;
  classSchema(iri: string, opts?: ClassSchemaOpts): Promise<ClassSchemaResponse | EffectiveClassSchemaResponse> {
    const path = withQuery(`/classes/${seg(iri)}/_schema`, { effective: opts?.effective });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `PUT /classes/{iri}/_schema?assert_reasoned=` — whole-value replace of the
   * class's schema. An invalid schema is a `422 SCHEMA_INVALID` whose
   * `OxidHttpError.body.issues` lists each finding (a bare class name with no
   * resolvable namespace is `namespace.unresolvable`); an unknown class is a
   * 404. Warnings that do not block come back in `warnings`.
   */
  putClassSchema(iri: string, schema: ClassSchema, opts?: PutClassSchemaOpts): Promise<PutClassSchemaResponse> {
    const path = withQuery(`/classes/${seg(iri)}/_schema`, { assert_reasoned: opts?.assert_reasoned });
    return this.transport.requestJson("PUT", path, { json: schema, opts });
  }

  /** `DELETE /classes/{iri}/_schema` — drop the declared schema (204; 404 if none declared). */
  deleteClassSchema(iri: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("DELETE", `/classes/${seg(iri)}/_schema`, { opts });
  }

  /**
   * `GET /classes/{iri}/_drift?individuals=` — the class's extent observed
   * against its effective schema (schema-04, server ≥ 0.9.16): undeclared
   * properties, missing required columns, constraint violations, missing
   * vectors per declared embedding, namespace mismatches. An observation,
   * never a gate. `individuals: true` adds the member lists behind the chip
   * counts. 404 for an unknown class.
   */
  classDrift(iri: string, opts?: ClassDriftOpts): Promise<ClassDrift> {
    const path = withQuery(`/classes/${seg(iri)}/_drift`, { individuals: opts?.individuals });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `DELETE /subclass` — remove a SubClassOf edge. Returns `{ ok, removed }`;
   * `removed` is false (200, not 404) if the edge did not exist.
   */
  deleteSubclass(req: DeleteSubclassRequest, opts?: RequestOpts): Promise<DeleteSubclassResponse> {
    return this.transport.requestJson("DELETE", "/subclass", { json: req, opts });
  }

  // --- collection introspection (document-fix-02) --------------------------

  /** `GET /documents/{name}/_indexes` — list a collection's declared indexes. */
  listIndexes(collection: string, opts?: RequestOpts): Promise<CollectionIndexesResponse> {
    return this.transport.requestJson("GET", `/documents/${seg(collection)}/_indexes`, { opts });
  }

  /**
   * `POST /documents/{name}/_indexes` — create a single-field (`{ field }`),
   * spatial (`{ field, spatial: true }` over a `GeoPoint` field, geo-04,
   * server ≥ 0.9.7) or compound (`{ name, fields }`) index. Supply exactly one
   * form.
   */
  createIndex(
    collection: string,
    req: CreateIndexRequest,
    opts?: RequestOpts,
  ): Promise<CreateIndexResponse> {
    return this.transport.requestJson("POST", `/documents/${seg(collection)}/_indexes`, {
      json: req,
      opts,
    });
  }

  /**
   * `DELETE /documents/{name}/_indexes/{id}` — drop an index by compound name,
   * dotted field path, or spatial field path, tried in that order (404 if
   * unknown). No body on success (204). When a field index and a spatial index
   * share a path this drops the field index first; use {@link dropSpatialIndex}
   * to target the spatial one.
   */
  dropIndex(collection: string, id: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid(
      "DELETE",
      `/documents/${seg(collection)}/_indexes/${seg(id)}`,
      { opts },
    );
  }

  /**
   * `DELETE /documents/{name}/_indexes/{field}?spatial=true` — drop **only** the
   * spatial (geo-04) index on `field` (404 if there is none), leaving a field
   * index on the same path in place. Server with the #405 fix (> 0.9.8).
   */
  dropSpatialIndex(collection: string, field: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid(
      "DELETE",
      withQuery(`/documents/${seg(collection)}/_indexes/${seg(field)}`, { spatial: true }),
      { opts },
    );
  }

  /** `GET /documents/{name}/_schema` — observed document schemas + frequencies. */
  collectionSchema(collection: string, opts?: RequestOpts): Promise<CollectionSchemaResponse> {
    return this.transport.requestJson("GET", `/documents/${seg(collection)}/_schema`, { opts });
  }

  /** `GET /documents/{name}/_stats` — per-field cardinality / null / density stats. */
  collectionStats(collection: string, opts?: RequestOpts): Promise<CollectionStatsResponse> {
    return this.transport.requestJson("GET", `/documents/${seg(collection)}/_stats`, { opts });
  }

  /**
   * `GET /collections/{name}/_entities?cursor=&limit=` — a page of the entities
   * (IRI + label) that own a vector in this collection, in stable term-id
   * order. Follow `next_cursor` (`null` on the last page); `limit` is clamped
   * to `[1, 1000]` (default 300). 404 if the collection does not exist.
   */
  collectionEntities(
    collection: string,
    opts?: CollectionEntitiesOpts,
  ): Promise<CollectionEntitiesResponse> {
    const path = withQuery(`/collections/${seg(collection)}/_entities`, {
      cursor: opts?.cursor,
      limit: opts?.limit,
    });
    return this.transport.requestJson("GET", path, { opts });
  }

  // --- ingest --------------------------------------------------------------

  /**
   * `POST /import/csv` — import ontology axioms from CSV. The body is the **raw
   * CSV text** (not JSON); a `collection` arg is not consumed by this endpoint.
   */
  importCsv(csv: string, opts?: ImportCsvOpts & RequestOpts): Promise<ImportResponse> {
    const path = withQuery("/import/csv", { checkpoint: opts?.checkpoint });
    return this.transport.requestJson("POST", path, {
      raw: csv,
      contentType: "text/csv; charset=utf-8",
      opts,
    });
  }

  /**
   * `POST /import/owl` — import an ontology from **raw** OWL text. Accepted
   * serializations: OWL/XML (`owx`/`owl`/`xml`), functional syntax (`ofn`),
   * OBO, Manchester (`omn`), Turtle (`ttl`) and N-Triples (`nt`); RDF/XML is
   * **not** supported. Omit `format` to let the server content-sniff, or set it
   * to force one (`?format=`, server ≥ 0.9.7; an unknown value is a 400).
   * `base` supplies a base IRI for resolving relative / bare references
   * (`?base=`; the document's own `xml:base` still wins). `checkpoint: "defer"`
   * leaves the O(database) checkpoint to the next one or to
   * {@link adminCheckpoint} (#490), so a batch of files pays it once.
   */
  importOwl(owl: string, opts?: ImportOwlOpts & RequestOpts): Promise<ImportResponse> {
    const path = withQuery("/import/owl", {
      format: opts?.format,
      base: opts?.base,
      checkpoint: opts?.checkpoint,
    });
    return this.transport.requestJson("POST", path, {
      raw: owl,
      contentType: owlContentType(opts?.format),
      opts,
    });
  }

  /**
   * `POST /import/owl/_preview?diff=&max_diff_pairs=&base=&format=` — a dry
   * run of {@link importOwl}: the same raw body and content-type rules, applied
   * speculatively, classified and discarded. Reports the consistency /
   * coherence verdict with witnesses, what the import would add (`counts`),
   * and — with `diff: true` — the {@link SubsumptionDiff} it would cause.
   * Never mutates; a `507` is a memory refusal.
   */
  importOwlPreview(
    owl: string,
    opts?: ImportOwlPreviewOpts & RequestOpts,
  ): Promise<ImportOwlPreviewResponse> {
    const path = withQuery("/import/owl/_preview", {
      diff: opts?.diff,
      max_diff_pairs: opts?.max_diff_pairs,
      base: opts?.base,
      format: opts?.format,
    });
    return this.transport.requestJson("POST", path, {
      raw: owl,
      contentType: owlContentType(opts?.format),
      opts,
    });
  }

  // --- reasoner ------------------------------------------------------------

  /** `POST /classify` — run the EL⊥ classifier (a tractable subset of OWL 2 EL; no request body). */
  classify(opts?: RequestOpts): Promise<ClassifyResponse> {
    return this.transport.requestJson("POST", "/classify", { opts });
  }

  /**
   * `GET /reasoner/fragment` — read-only diagnostic of what the reasoner cannot
   * model in the loaded ontology (axiom shapes dropped at normalization, OWL
   * constructs collapsed or axioms skipped at import). `fully_supported` is the
   * overall verdict; `summary` is the one-line human form. Server ≥ 0.9.6.
   */
  reasonerFragment(opts?: RequestOpts): Promise<FragmentReport> {
    return this.transport.requestJson("GET", "/reasoner/fragment", { opts });
  }

  // --- governance (OAG; oag-01 / oag-02) -----------------------------------

  /**
   * `POST /consistency/check` — speculatively test `assertions` (default `[]`,
   * which checks the current committed state) and return the consistency /
   * coherence verdict. Read-only; never mutates.
   */
  checkConsistency(
    req?: ConsistencyCheckRequest,
    opts?: RequestOpts,
  ): Promise<ConsistencyCheckResponse> {
    return this.transport.requestJson("POST", "/consistency/check", { json: req ?? {}, opts });
  }

  /**
   * `POST /why` — which asserted axioms entail this conclusion? Covers a class
   * membership, a subsumption, a role edge, or the database's inconsistency.
   * Needs `Classify`, but is read-only: it answers from the current
   * classification, and `classified: false` means `classify()` has to run first.
   * An unknown IRI is a `404`. `entailed: true` with `explainable: false` is a
   * normal answer: it holds, and `reason` says why there is no proof.
   */
  why(req: WhyRequest, opts?: RequestOpts): Promise<WhyResponse> {
    return this.transport.requestJson("POST", "/why", { json: req, opts });
  }

  /**
   * `POST /actions/assert-typed` — a **gated** class assertion. Returns HTTP 200
   * whether committed or rejected — branch on `result.committed` (rejection
   * carries the consistency verdict).
   */
  assertTyped(req: AssertTypedRequest, opts?: RequestOpts): Promise<ActionResult> {
    return this.transport.requestJson("POST", "/actions/assert-typed", { json: req, opts });
  }

  /**
   * `POST /actions/add-axiom` — a **gated** axiom add (`kind: "subclass"` and
   * `"subproperty"` need `sub`+`sup`; `"disjoint"` and `"equivalent"` need
   * `a`+`b`; `"chain"` needs `chain: [r₁, r₂]`+`sup`; `"transitive"` needs
   * `property`). Returns HTTP 200 whether committed or rejected — branch on
   * `result.committed`.
   */
  addAxiom(req: AddAxiomRequest, opts?: RequestOpts): Promise<ActionResult> {
    return this.transport.requestJson("POST", "/actions/add-axiom", { json: req, opts });
  }

  /**
   * `POST /actions/add-axiom` with `kind: "equivalent"` — a **gated**
   * EquivalentClasses(`a`, `b`) axiom add. A convenience over {@link addAxiom};
   * returns HTTP 200 whether committed or rejected — branch on `result.committed`.
   */
  addEquivalent(a: string, b: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "equivalent", a, b }, opts);
  }

  /**
   * `POST /actions/add-axiom` with `kind: "subproperty"` — a **gated** role
   * hierarchy axiom `sub ⊑ sup` (SubObjectPropertyOf; reasoner-09, server
   * ≥ 0.9.7). A convenience over {@link addAxiom}; returns HTTP 200 whether
   * committed or rejected — branch on `result.committed`.
   */
  addSubproperty(sub: string, sup: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "subproperty", sub, sup }, opts);
  }

  /**
   * `POST /actions/add-axiom` with `kind: "chain"` — a **gated** length-2 role
   * chain axiom `r1 ∘ r2 ⊑ sup` (SubObjectPropertyOf(ObjectPropertyChain(r1, r2),
   * sup); reasoner-09 chain family, CR8). Exactly two chained properties — the
   * server answers 400 for any other length (v1 fence). A convenience over
   * {@link addAxiom}; returns HTTP 200 whether committed or rejected — branch
   * on `result.committed`.
   */
  addChain(r1: string, r2: string, sup: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "chain", chain: [r1, r2], sup }, opts);
  }

  /**
   * `POST /actions/add-axiom` with `kind: "transitive"` — a **gated**
   * TransitiveObjectProperty(`property`) axiom, stored as the self-chain
   * `property ∘ property ⊑ property` exactly as the OWL importer desugars it
   * (reasoner-09 chain family). A convenience over {@link addAxiom}; returns
   * HTTP 200 whether committed or rejected — branch on `result.committed`.
   */
  addTransitive(property: string, opts?: RequestOpts): Promise<ActionResult> {
    return this.addAxiom({ kind: "transitive", property }, opts);
  }

  // --- ops -----------------------------------------------------------------

  /** `PUT /config/embedder` — switch the runtime embedder (fastembed/Ollama/OpenAI/OpenAI-compatible/manual). */
  configEmbedder(req: EmbedderConfigRequest, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("PUT", "/config/embedder", { json: req, opts });
  }

  /**
   * `GET /config/embedder` — read back the persisted embedder config
   * (`provider`, `model`, `endpoint`, `dim`; never the API key) plus `ready`,
   * which reflects whether a **live** embedder is actually usable.
   */
  embedderConfig(opts?: RequestOpts): Promise<EmbedderConfigStatus> {
    return this.transport.requestJson("GET", "/config/embedder", { opts });
  }

  /**
   * `POST /config/embedder/probe` — test a provider config **without** applying
   * it: one real embedding round-trip, then discarded. Always 200 — branch on
   * `ok` (`false` carries the provider's `error`; an unreachable endpoint is a
   * verdict, not a 5xx). `manual` has nothing to test. Unknown provider: 400.
   */
  probeEmbedder(req: EmbedderProbeRequest, opts?: RequestOpts): Promise<EmbedderProbeResponse> {
    return this.transport.requestJson("POST", "/config/embedder/probe", { json: req, opts });
  }

  // --- runtime configuration (`/config`, `/config/plan|apply|history|rollback`) ---

  /**
   * `GET /config` — the running configuration: `mutable_keys` (what
   * {@link configApply} accepts), the live `runtime` values and the effective
   * config as `toml` text. Secrets are redacted.
   */
  config(opts?: RequestOpts): Promise<ConfigResponse> {
    return this.transport.requestJson("GET", "/config", { opts });
  }

  /**
   * `POST /config/plan {changes}` — dry-run a set of dotted-key changes: the
   * `diff` they would make, the `rejected` keys (not runtime-mutable /
   * restart-only, with the verbatim reason) and `consistent`. Never mutates.
   */
  configPlan(req?: ConfigChangesRequest, opts?: RequestOpts): Promise<ConfigPlanResponse> {
    return this.transport.requestJson("POST", "/config/plan", { json: req ?? {}, opts });
  }

  /**
   * `POST /config/apply {changes}` — apply dotted-key changes to the RUNNING
   * server (process-only; edit `oxd.toml` to persist) and record a new
   * `revision`. Always 200: `applied` is `false` when any key could not be
   * applied, and an invalid resulting config is reverted with its reason in
   * `results`. Admin-tier.
   */
  configApply(req: ConfigChangesRequest, opts?: RequestOpts): Promise<ConfigApplyResponse> {
    return this.transport.requestJson("POST", "/config/apply", { json: req, opts });
  }

  /**
   * `GET /config/history?limit=` — the bounded, in-memory reload ring (newest
   * first; `durable: false` — it starts empty at every restart). Each revision
   * carries its `changes` and the redacted config snapshot.
   */
  configHistory(opts?: ConfigHistoryOpts): Promise<ConfigHistoryResponse> {
    const path = withQuery("/config/history", { limit: opts?.limit });
    return this.transport.requestJson("GET", path, { opts });
  }

  /**
   * `POST /config/rollback {revision}` — return to a revision from
   * {@link configHistory}, through the same per-key path as
   * {@link configApply} (recorded as a NEW revision; history is never
   * rewritten). Always 200: `rolled_back: false` with a `reason` when the
   * target is not in the ring, or with per-key `results` when a
   * restart-required key cannot take effect.
   */
  configRollback(req: ConfigRollbackRequest, opts?: RequestOpts): Promise<ConfigRollbackResponse> {
    return this.transport.requestJson("POST", "/config/rollback", { json: req, opts });
  }

  /**
   * `GET /export` — full-DB **bincode** snapshot (`application/octet-stream`),
   * returned as a Node `Readable`. This is an opaque binary blob — **not** JSON
   * or NDJSON; pipe it to a file. The overall timeout is suspended; a per-read
   * `chunkTimeout` applies (§4.4c). Use `exportDocumentsNdjson` for line-parseable output.
   */
  exportStream(opts?: RequestOpts): Promise<Readable> {
    return this.transport.requestStream("GET", "/export", { opts });
  }

  /**
   * `GET /export/okf` — project the current knowledge into an OKF v0.2 bundle
   * and stream it as a `.tar.gz` (`application/gzip`), returned as a Node
   * `Readable`. Read-only. The query knobs (`base`, `docs`, `doc_field`, `lang`,
   * `generated_by`, `generated_at`, `reasoner_actor`) travel as query params.
   * Per-read `chunkTimeout` applies (§4.4c).
   */
  exportOkfStream(opts?: ExportOkfOpts & RequestOpts): Promise<Readable> {
    const path = withQuery("/export/okf", {
      base: opts?.base,
      docs: opts?.docs,
      doc_field: opts?.doc_field,
      lang: opts?.lang,
      generated_by: opts?.generated_by,
      generated_at: opts?.generated_at,
      reasoner_actor: opts?.reasoner_actor,
    });
    return this.transport.requestStream("GET", path, { opts });
  }

  /**
   * `GET /export/owl?format=&iri=&base=&on_invalid=` — serialize the stored
   * ontology (TBox, declarations, assertions) as OWL/XML (`owx`, default),
   * functional syntax (`ofn`) or Turtle (`ttl`), returned as a Node `Readable`
   * of text. Turtle needs absolute IRIs, so pass `base` for bare terms or
   * `on_invalid: "skip"`; otherwise an axiom the format cannot write is a
   * `422 OWL_EXPORT_INVALID` (thrown before any byte streams). Read-only.
   * Per-read `chunkTimeout` applies (§4.4c).
   */
  exportOwlStream(opts?: ExportOwlOpts & RequestOpts): Promise<Readable> {
    const path = withQuery("/export/owl", {
      format: opts?.format,
      iri: opts?.iri,
      base: opts?.base,
      on_invalid: opts?.on_invalid,
    });
    return this.transport.requestStream("GET", path, { opts });
  }

  /** `POST /train` — train KG embeddings (TransE/RotatE) into a collection. */
  train(req: TrainRequest, opts?: RequestOpts): Promise<TrainResponse> {
    return this.transport.requestJson("POST", "/train", { json: req, opts });
  }

  /**
   * `GET /train/status` — every persisted KGE model with its staleness
   * (`stale`, `changes_since_train`, `retrain_pending`) and the retrain policy.
   */
  trainStatus(opts?: RequestOpts): Promise<TrainStatusResponse> {
    return this.transport.requestJson("GET", "/train/status", { opts });
  }

  /**
   * `POST /predict-links` — KGE link prediction for `(head, relation, ?)`, each
   * candidate tagged with the reasoner's consistency verdict. Set
   * `only_consistent: true` to drop vetoed candidates server-side (oag-04).
   */
  predictLinks(req: PredictLinksRequest, opts?: RequestOpts): Promise<PredictLinksResponse> {
    return this.transport.requestJson("POST", "/predict-links", { json: req, opts });
  }

  /**
   * `POST /backup` — write a server-side snapshot to `<data_dir>/backups/{name}`
   * (`name` is a plain sandboxed filename). `format: "bundle"` writes a
   * full-fidelity `.oxdb-bundle`; the default `"legacy"` single file cannot
   * carry paged documents / KGE models and is **refused with 422
   * `BACKUP_WOULD_LOSE_DATA`** (an `OxidHttpError`) when it would lose them,
   * unless `allow_partial: true`. 403 if auth is disabled on a non-loopback bind
   * without `allow_unauthenticated_admin`; 400 in in-memory mode.
   */
  backup(req: BackupRequest, opts?: RequestOpts): Promise<BackupResponse> {
    return this.transport.requestJson("POST", "/backup", { json: req, opts });
  }

  /**
   * `GET /admin/memory` — live memory breakdown by region + collection and the
   * memory-governor admission state (fable-02).
   */
  adminMemory(opts?: RequestOpts): Promise<MemoryReport> {
    return this.transport.requestJson("GET", "/admin/memory", { opts });
  }

  /**
   * `POST /admin/memory/reclaim?heap_dump=` — the recovery lever for an
   * RSS-driven `507` (#388): asks the allocator to return unused pages, then
   * re-samples RSS and admission (`rss_before` / `rss_after` / `freed_bytes`,
   * `admission_before` / `admission_after`). `heap_dump: 1` also requests a
   * heap dump where the reclaimer supports one. Admin-gated like
   * {@link backup}; never memory-gated.
   */
  adminMemoryReclaim(opts?: AdminMemoryReclaimOpts): Promise<AdminMemoryReclaimResponse> {
    const path = withQuery("/admin/memory/reclaim", { heap_dump: opts?.heap_dump });
    return this.transport.requestJson("POST", path, { opts });
  }

  /**
   * `POST /admin/checkpoint` — force the whole-world checkpoint a deferred
   * import (`checkpoint: "defer"` or `"amortized"` on {@link importOwl} /
   * {@link importCsv}, #490 / #1635) left pending; until then those imports are
   * not on disk, so close every multi-file batch with this call. `ran: false`
   * when nothing was pending. Admin-gated like {@link backup}.
   */
  adminCheckpoint(opts?: RequestOpts): Promise<AdminCheckpointResponse> {
    return this.transport.requestJson("POST", "/admin/checkpoint", { opts });
  }

  /**
   * `GET /admin/query-stats?limit=&sort=` — the `pg_stat_statements`-style
   * table of query SHAPES (literals stripped, vectors elided): calls, errors,
   * rows, total / min / max / p50 latency and the per-stage split, bounded to
   * `capacity` patterns with LRU eviction. In-memory since `since_unix_ms`.
   */
  queryStats(opts?: QueryStatsOpts): Promise<QueryStatsResponse> {
    const path = withQuery("/admin/query-stats", { limit: opts?.limit, sort: opts?.sort });
    return this.transport.requestJson("GET", path, { opts });
  }

  /** `DELETE /admin/query-stats` — reset the table → `{ ok, cleared }`. */
  resetQueryStats(opts?: RequestOpts): Promise<QueryStatsResetResponse> {
    return this.transport.requestJson("DELETE", "/admin/query-stats", { opts });
  }

  /**
   * `POST /admin/compact` — compact the paged document store **online**
   * (writes and reads pause for the seconds the rewrite takes, then resume).
   * Reports the before/after size and bytes reclaimed; `compacted: false` for an
   * in-memory / non-paged database. Admin-gated like {@link backup}.
   */
  adminCompact(opts?: RequestOpts): Promise<AdminCompactResponse> {
    return this.transport.requestJson("POST", "/admin/compact", { opts });
  }

  /**
   * `GET /license` — the licence the server runs under. Needs `ReadSchema`.
   * Without a licence in force (`mode` is `free`: missing, refused, or expired
   * past its grace period) it answers the verdict, the reason, the expected path
   * and the limits and usage of the built-in free tier.
   */
  getLicense(opts?: RequestOpts): Promise<LicenseResponse> {
    return this.transport.requestJson("GET", "/license", { opts });
  }

  /**
   * `PUT /license` — replace the licence. `token` is the text of a licence file
   * (at most 64 KiB). It takes effect at once, without a restart. Needs
   * `ConfigureServer`. Errors: 400 when the
   * token does not verify or has expired (nothing changes), 409 when the licence
   * comes from `$OXD_LICENSE`.
   */
  putLicense(token: string, opts?: RequestOpts): Promise<LicenseInfo> {
    return this.transport.requestJson("PUT", "/license", {
      raw: token,
      contentType: "text/plain; charset=utf-8",
      opts,
    });
  }

  /**
   * `POST /admin/reset` — **destructive**. Empty one collection's documents
   * (`{ scope: "collection", collection }`), clear all data but keep the TBox
   * (`{ scope: "individuals" }`), or reset to a pristine empty database
   * (`{ scope: "database" }`). Admin-gated like {@link backup}: 403 when auth is
   * disabled on a non-loopback bind; 404 for an unknown collection.
   */
  adminReset(req: AdminResetRequest, opts?: RequestOpts): Promise<AdminResetResponse> {
    return this.transport.requestJson("POST", "/admin/reset", { json: req, opts });
  }

  /**
   * `GET /admin/export` — stream the whole data directory as a full-fidelity
   * `.oxdb-bundle` (tar; checkpoint + paged documents + cold vectors + KGE
   * models) as a Node `Readable`. Requires a durable `--data-dir` (an
   * in-memory server answers `IN_MEMORY_NO_BUNDLE`; 0.9.7 surfaces it as a 500 —
   * GitHub #406). Pipe it to a file; feed that file to {@link adminImport} or
   * `oxd restore`. Per-read `chunkTimeout` applies (§4.4c). Server ≥ 0.9.6.
   */
  adminExportStream(opts?: RequestOpts): Promise<Readable> {
    return this.transport.requestStream("GET", "/admin/export", { opts });
  }

  /**
   * `POST /admin/import` — **destructive whole-database restore**. Uploads an
   * `.oxdb-bundle` (bytes or a `Readable`; buffered client-side — the server
   * caps the body at `max_body_mb`, 32 MiB by default), validates and stages
   * it, then **restarts the server** to apply it: `restart: "exec"` (default)
   * re-execs the process, `"exit"` exits 0 for a supervisor to restart,
   * `"manual"` only stages (applied on the next boot). Expect the server to be
   * unreachable for a moment after the **202** returns. `keep_secret` (default
   * `true`) keeps the destination's own embedder secret. Errors: 409
   * `IN_MEMORY_NO_IMPORT` / `RESTORE_ALREADY_STAGED`, 400 for a bad bundle,
   * 403 like {@link adminReset}. Server ≥ 0.9.6.
   */
  async adminImport(
    body: Buffer | Uint8Array | Readable,
    opts?: AdminImportOpts & RequestOpts,
  ): Promise<AdminImportResponse> {
    const path = withQuery("/admin/import", {
      restart: opts?.restart,
      keep_secret: opts?.keep_secret,
    });
    const bytes = await toBuffer(body);
    return this.transport.requestJson("POST", path, {
      raw: bytes,
      contentType: "application/octet-stream",
      opts,
    });
  }

  // --- bridge + documents (document-04 / document-05; sdk-01 §1.10) --------

  /** `GET /collections/_map` — list registered collection→class mappings. */
  listMappings(opts?: RequestOpts): Promise<MappingsResponse> {
    return this.transport.requestJson("GET", "/collections/_map", { opts });
  }

  /**
   * `POST /collections/_map?replace=` — register a collection→class field
   * mapping. A collection that is already mapped differently is a
   * `409 COLLECTION_ALREADY_MAPPED_DIFFERENT` unless `replace: true`, which
   * overwrites it (`replaced` / `changed` on the response).
   */
  registerMapping(
    req: RegisterMappingRequest,
    opts?: RegisterMappingOpts & RequestOpts,
  ): Promise<RegisterMappingResponse> {
    const path = withQuery("/collections/_map", { replace: opts?.replace });
    return this.transport.requestJson("POST", path, { json: req, opts });
  }

  /** `DELETE /collections/_map/{collection}` — drop a mapping (404 if none). */
  unregisterMapping(collection: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid("DELETE", `/collections/_map/${seg(collection)}`, { opts });
  }

  /**
   * `POST /documents/{collection}` — insert one JSON document. A top-level
   * `_iri` field on the document sets its IRI; the bridge fires if the
   * collection is mapped with `auto_type`.
   */
  insertDocument(
    collection: string,
    doc: OxidDocument,
    opts?: RequestOpts,
  ): Promise<InsertDocumentResponse> {
    return this.transport.requestJson("POST", `/documents/${seg(collection)}`, { json: doc, opts });
  }

  /**
   * `POST /documents/{collection}/_bulk` — bulk-insert a JSON array of documents
   * (deferred indexing). Per-doc `_iri`/`$id` set identity. Subject to the 32 MiB
   * body cap (§4.9) — chunk large arrays client-side.
   */
  bulkInsertDocuments(
    collection: string,
    docs: OxidDocument[],
    opts?: RequestOpts,
  ): Promise<BulkInsertDocumentsResponse> {
    return this.transport.requestJson("POST", `/documents/${seg(collection)}/_bulk`, {
      json: docs,
      opts,
    });
  }

  /**
   * `POST /documents/{collection}/_import` — import **raw NDJSON text** (one doc
   * per line, `$id`/`_iri` per line). Subject to the 32 MiB body cap; batch lines
   * client-side for large imports.
   */
  importDocumentsNdjson(
    collection: string,
    ndjson: string,
    opts?: RequestOpts,
  ): Promise<ImportNdjsonResponse> {
    return this.transport.requestJson("POST", `/documents/${seg(collection)}/_import`, {
      raw: ndjson,
      contentType: "application/x-ndjson",
      opts,
    });
  }

  /**
   * `GET /documents/{collection}/_export` — export a collection as NDJSON
   * (`application/x-ndjson`), returned as a Node `Readable`. Line-parseable:
   * split on `\n` and `JSON.parse` each non-empty line. 404 if the collection
   * is missing. Per-read `chunkTimeout` applies (§4.4c).
   */
  exportDocumentsNdjson(collection: string, opts?: RequestOpts): Promise<Readable> {
    return this.transport.requestStream("GET", `/documents/${seg(collection)}/_export`, { opts });
  }

  /**
   * `PUT /documents/{collection}/{iri}` with NO `?txn=` (204) — the server
   * autocommits it, so replacing one document by id costs ONE round trip
   * instead of the three a transaction needs (begin, PUT, commit).
   *
   * This is a REPLACE, not an upsert. The document must already exist: an
   * unknown id is a `404` and nothing is created. Use `insertDocument` to
   * create one.
   *
   * It is also a WHOLE-document replace, not a merge — a field absent from
   * `document` is dropped, so read-modify-write the full body (`getDocument`
   * -> edit -> `replaceDocument` is a lossless round trip, which `POST` is
   * not: an identity-less `POST` body mints a new `{collection}#{n}`).
   *
   * The replacement's identity is the PATH segment; the body needs no `_iri`.
   * A body identity is accepted only when it resolves to the SAME term — a
   * mismatch is a `400`, so a replace cannot rename.
   *
   * `Transaction.updateDocument` is the same route staged inside an explicit
   * transaction; it is unchanged. Reach for it when the replace must be atomic
   * with other writes, and for this one when it must not.
   */
  replaceDocument(
    collection: string,
    iri: string,
    document: OxidDocument | JsonObject,
    opts?: RequestOpts,
  ): Promise<void> {
    return this.transport.requestVoid(
      "PUT",
      `/documents/${seg(collection)}/${seg(iri)}`,
      { json: document, opts },
    );
  }

  /** `DELETE /documents/{collection}/{id}` — delete a document by IRI (404 if missing). */
  deleteDocument(collection: string, id: string, opts?: RequestOpts): Promise<void> {
    return this.transport.requestVoid(
      "DELETE",
      `/documents/${seg(collection)}/${seg(id)}`,
      { opts },
    );
  }

  /**
   * `POST /documents/{collection}/_delete` — delete a SET of documents in one
   * call, paying the axiom-store pass ONCE for the whole set (#982).
   *
   * On a collection mapped to an ontology class, deleting a document also
   * retracts its individual, and that retraction re-reads the whole axiom
   * store — which grows with the data. So a client-side loop over N ids is
   * super-linear in N (#645 measured 27.5 s for 16 000 documents against
   * 0.14 s for 500), and wrapping the loop in one transaction does not fix it:
   * a transaction is not a batch. This route pays the pass once.
   *
   * Partial outcomes are a `200`, not a `404`: an id with no document comes
   * back in `missing`, and a repeated id is counted once. The path is NOT
   * `DELETE /documents/{collection}` — that is drop-collection.
   */
  batchDeleteDocuments(
    collection: string,
    ids: string[],
    opts?: RequestOpts,
  ): Promise<BatchDeleteDocumentsResponse> {
    return this.transport.requestJson("POST", `/documents/${seg(collection)}/_delete`, {
      json: { ids },
      opts,
    });
  }

  /**
   * `GET /documents` — list document collections, each decorated with its bridge
   * mapping state (`mapped`, `class`, `auto_type` — null when unmapped).
   */
  listDocumentCollections(opts?: RequestOpts): Promise<DocumentCollectionsResponse> {
    return this.transport.requestJson("GET", "/documents", { opts });
  }

  /**
   * `GET /documents/{collection}/{id}` — fetch one document's raw field object
   * (no envelope; the `$id`/IRI key is stripped). 404 if unknown.
   */
  getDocument(collection: string, id: string, opts?: RequestOpts): Promise<JsonObject> {
    return this.transport.requestJson("GET", `/documents/${seg(collection)}/${seg(id)}`, { opts });
  }
}
