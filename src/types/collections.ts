import type { RequestOpts } from "../config.js";

/**
 * Vector quantization mode (scalability-07a/07c). `"none"` = full f32;
 * `"sq8"` = scalar u8 index + exact-f32 rerank; `"binary"` = 1-bit index.
 */
export type Quantization = "none" | "sq8" | "binary";

/**
 * A collection descriptor, as returned by `GET /collections` and embedded in
 * `GET /schema`. Note the field is `dimensions` (not `dim`), and `metric` is the
 * canonical lowercase metric string
 * (`"cosine"` | `"l2"` | `"ip"` | `"manhattan"`) — as of server 0.10.0 (DEC-2
 * A1); servers ≤ 0.9.x emitted the Debug casing (`"Cosine"` | `"L2"` | …).
 */
export interface CollectionInfo {
  name: string;
  dimensions: number;
  vectors: number;
  metric: string;
  default: boolean;
  /**
   * Vector quantization mode of the resident index (scalability-07a). Present
   * only on servers that report it in the collections listing; `undefined` on
   * older servers.
   */
  quantization?: Quantization;
  /**
   * Whether exact f32 is memory-mapped off-RAM (fable-04 cold-f32; sq8 only).
   * Present only on servers that report it; `undefined` on older servers.
   */
  cold_f32?: boolean;
  /**
   * Effective HNSW build/search parameters of this collection's vector graph
   * (#481/#599). `null` for a flat (non-HNSW) collection; `undefined` on
   * servers older than 0.9.10, which did not report the field.
   */
  hnsw?: HnswParams | null;
  /** Vectors whose stored norm is not 1 (server ≥ 0.9.16). */
  non_unit?: number;
}

export interface CollectionsResponse {
  collections: CollectionInfo[];
}

/** Metric accepted by `POST /collections` (lowercase wire values). */
export type Metric = "cosine" | "l2" | "ip" | "manhattan";

export interface CreateCollectionRequest {
  name: string;
  /** Vector dimensionality. */
  dimensions: number;
  /** Distance metric. Default: `"cosine"`. */
  metric?: Metric;
  /**
   * Vector quantization (scalability-07a/07c). Omitted ⇒ `"none"` (f32), so
   * existing callers are unaffected. `"sq8"` cuts resident vector memory ~4×.
   */
  quantization?: Quantization;
  /**
   * Opt this collection into memory-mapped cold f32 (fable-04 / scalability-07b).
   * Requires `quantization: "sq8"`, a server built with `--features mmap`, and a
   * durable server (`--data-dir`); the server returns a clear `400` otherwise.
   * Ignored by servers that predate the feature. Omitted ⇒ `false`.
   */
  cold_f32?: boolean;
  /**
   * Per-collection HNSW build params (#481/#599). Omitted ⇒ the server's
   * `[hnsw]` defaults. Bounds enforced server-side: `m` 2..=256,
   * `ef_construction` 1..=4096 (400 naming the key otherwise);
   * `ef_construction < m` is accepted with a server-side warning only.
   * Structural: a collection keeps whatever it was created with for life
   * (drop + recreate to change). Not settable: `m_max0` (derived as `2·m`)
   * and `ef_search` (from the server's `[hnsw]` defaults) — both are
   * read-only and only ever appear in the echoed {@link HnswParams}.
   */
  m?: number;
  /** See {@link CreateCollectionRequest.m}. */
  ef_construction?: number;
}

/**
 * Effective HNSW build/search parameters of a collection's vector graph (#481),
 * as echoed by `POST /collections`. `m_max0` is the layer-0 neighbour cap the
 * server derives from `m`; `ef_search` already carries the SQ8/binary floor.
 * Absent on servers older than 0.9.10, which did not report them.
 */
export interface HnswParams {
  m: number;
  m_max0: number;
  ef_construction: number;
  ef_search: number;
}

/**
 * `POST /collections` → the **server-resolved** shape of the collection it just
 * created. A caller that omitted `metric` / `quantization` / `cold_f32` (or the
 * HNSW build params) reads the applied defaults back from here instead of
 * issuing a follow-up `GET /collections`.
 */
export interface CreateCollectionResponse {
  ok: boolean;
  name: string;
  dimensions: number;
  /** The canonical metric the server resolved (`"Cosine"` in ⇒ `"cosine"` out). */
  metric: string;
  /** Echoes the resolved quantization mode. */
  quantization?: Quantization;
  /** Echoes whether cold-f32 was enabled (only on servers that support it). */
  cold_f32?: boolean;
  /**
   * The effective HNSW parameters the graph was created with — the server's
   * `[hnsw]` defaults where the request omitted `m` / `ef_construction`. `null`
   * for a non-HNSW index; `undefined` on servers that predate the field.
   */
  hnsw?: HnswParams | null;
}

/** `DELETE /collections/{name}` → `{ ok, dropped }` (200 JSON, not 204). */
export interface DropCollectionResponse {
  ok: boolean;
  dropped: string;
}

/**
 * `PATCH /collections/{name}` body (defcoll-01) — reshape an **empty named**
 * collection's dim/metric. Refused on a non-empty collection
 * (`409 COLLECTION_NOT_EMPTY`) and on the current *default* collection
 * (`409 DEFAULT_COLLECTION_EMBEDDER_OWNED` — the default's dim is owned by the
 * embedder config; configure the embedder to reshape it).
 */
export interface PatchCollectionRequest {
  /** New dimensionality for the (empty) collection. */
  dimensions: number;
  /** Optional new metric; omit to keep the collection's current metric. */
  metric?: Metric;
}

/** `PATCH /collections/{name}` → `{ ok, dimensions, metric }`. */
export interface PatchCollectionResponse {
  ok: boolean;
  dimensions: number;
  /** Resolved metric string (`"cosine"` | `"l2"` | `"ip"`). */
  metric: string;
}

/**
 * `POST /collections/{name}/_default` → `{ ok, default }` (defcoll-02). Promotes
 * `name` to be the database's default (no-collection insert target); the demoted
 * former default then becomes droppable. `404` if the target does not exist.
 */
export interface SetDefaultCollectionResponse {
  ok: boolean;
  /** The now-default collection name. */
  default: string;
}

// --- document-collection introspection (document-fix-02, `lib.rs`) ----------

/** A single-field index on a document collection. */
export interface FieldIndexInfo {
  /** Dotted field path, e.g. `"address.city"`. */
  field_path: string;
  cardinality: number;
}

/** A compound (multi-field) index on a document collection. */
export interface CompoundIndexInfo {
  name: string;
  field_paths: string[];
  cardinality: number;
}

/**
 * A spatial (`GeoPoint`) index on a document collection (geo-04), listed under
 * `spatial_indexes` by `GET /documents/{name}/_indexes` (server > 0.9.8,
 * GitHub #405; absent on 0.9.8 and earlier).
 */
export interface SpatialIndexInfo {
  field_path: string;
  /** Number of populated grid cells. */
  cells: number;
}

/** `GET /documents/{name}/_indexes` → the collection's declared indexes. */
export interface CollectionIndexesResponse {
  collection: string;
  field_indexes: FieldIndexInfo[];
  compound_indexes: CompoundIndexInfo[];
  /**
   * Always present on servers with the #405 fix (empty when none). Absent on
   * 0.9.7 and earlier, where spatial indexes were create-only over HTTP.
   */
  spatial_indexes: SpatialIndexInfo[];
}

/**
 * `POST /documents/{name}/_indexes` body. Supply **exactly one** form:
 * `field` (single-field), `field` + `spatial: true` (geo-04 spatial index over
 * a `GeoPoint` field), **or** `name` + `fields` (compound).
 */
export interface CreateIndexRequest {
  /** Single-field (or, with `spatial: true`, spatial) index on this dotted field path. */
  field?: string;
  /** Compound-index name (paired with `fields`). */
  name?: string;
  /** Compound-index field paths (paired with `name`). */
  fields?: string[];
  /**
   * Build a **spatial** grid index over the `GeoPoint` field named by `field`
   * (server ≥ 0.9.7). Listed under `spatial_indexes` and droppable via
   * `dropSpatialIndex` / `dropIndex` on servers with the #405 fix.
   */
  spatial?: boolean;
}

/**
 * `POST /documents/{name}/_indexes` → echoes the created index. The shape
 * depends on the request form (single-field carries `field` + `cardinality`;
 * spatial carries `field` + `spatial: true` + `cells`; compound carries
 * `name` + `fields`).
 */
export type CreateIndexResponse =
  | { ok: boolean; field: string; cardinality: number }
  | { ok: boolean; field: string; spatial: true; cells: number }
  | { ok: boolean; name: string; fields: string[]; cardinality: number };

/** One observed document schema (`GET /documents/{name}/_schema`). */
export interface CollectionSchemaShape {
  /** `type` is the server's Debug-formatted field type — treat as an opaque string. */
  fields: { path: string; type: string }[];
  frequency: number;
}

export interface CollectionSchemaResponse {
  collection: string;
  distinct_schemas: number;
  schemas: CollectionSchemaShape[];
}

/** Per-field statistics for a document collection (`GET /documents/{name}/_stats`). */
export interface CollectionFieldStats {
  field_path: string;
  cardinality: number;
  null_count: number;
  /** Fraction of documents carrying the field (float). */
  density: number;
  total_docs: number;
}

export interface CollectionStatsResponse {
  collection: string;
  fields: CollectionFieldStats[];
}

/**
 * Per-call options for `collectionEntities` — the `cursor` / `limit` query
 * params of `GET /collections/{name}/_entities`.
 */
export interface CollectionEntitiesOpts extends RequestOpts {
  /** Opaque `next_cursor` from the previous page. */
  cursor?: string;
  /** Page size; server clamps to `[1, 1000]`, default 300. */
  limit?: number;
}

/** One entity owning a vector in a collection (`GET /collections/{name}/_entities`). */
export interface CollectionEntity {
  iri: string;
  /** `skos:prefLabel` / `rdfs:label` when set; `""` otherwise. */
  label: string;
}

/**
 * `GET /collections/{name}/_entities` → a page of the entities (IRI + label)
 * that own a vector in the collection, ordered by term id. 404 if the
 * collection does not exist.
 */
export interface CollectionEntitiesResponse {
  collection: string;
  entities: CollectionEntity[];
  /** `null` on the last page. */
  next_cursor: string | null;
  /** Live vector count of the collection. */
  total: number;
}

// --- orphan vectors (`GET|DELETE /collections/{name}/_orphans`, #407) ---------

/** Per-call options for `collectionOrphans` — the `limit` query param. */
export interface CollectionOrphansOpts extends RequestOpts {
  /** Cap on the listed `orphans`; `total` is independent of it. */
  limit?: number;
}

/**
 * `GET /collections/{name}/_orphans?limit=` → vectors whose term is no longer
 * a live individual / class (deleted, never typed), in term-id order.
 * `unresolvable` counts terms the dictionary cannot name. 404 if the
 * collection does not exist.
 */
export interface CollectionOrphansResponse {
  collection: string;
  /** Orphan IRIs (at most `limit`). */
  orphans: string[];
  /** Orphan count, independent of `limit`. */
  total: number;
  unresolvable: number;
}

/** Per-call options for `deleteCollectionOrphans` — the `expected_total` query param. */
export interface DeleteCollectionOrphansOpts extends RequestOpts {
  /**
   * The `total` a previous `collectionOrphans` reported. The prune is refused
   * with `409 ORPHAN_COUNT_MISMATCH` (nothing deleted) if the live count
   * differs, so a concurrent write cannot widen what you previewed.
   */
  expected_total?: number;
}

/** `DELETE /collections/{name}/_orphans` → `{ collection, deleted }`. */
export interface DeleteCollectionOrphansResponse {
  collection: string;
  deleted: number;
}
