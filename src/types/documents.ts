import type { JsonObject } from "./common.js";

/**
 * Bridge + document layer (document-04 / document-05), `lib.rs:1766-2140`.
 * Self-contained block so it can be version-pinned/revised independently
 * (sdk-01 §1.10) — these are the newest server endpoints and the likeliest to
 * churn pre-1.0.
 */

/**
 * The mapping type for a field→property binding. **Tagged** union on `kind`
 * (`MappingTypeDto`, `#[serde(tag = "kind", rename_all = "snake_case")]`,
 * `lib.rs:1791`) — unlike the untagged `HydrateSpec`.
 */
export type MappingType =
  | { kind: "data_property" }
  | { kind: "object_property" }
  | {
      kind: "vector_property";
      collection: string;
      /** Whether the document keeps the vector as well. */
      store_inline?: boolean;
    };

export interface FieldMapping {
  /** Dotted field path, e.g. `"address.city"`. */
  field: string;
  /** Property IRI in the main term dictionary. */
  property: string;
  type: MappingType;
}

/**
 * Auto-embed config for a bridge-mapped collection (server `EmbedConfigDto`,
 * SDV-E2 Track B). When set on a mapping, each inserted document has its
 * `text_field` embedded by the server's configured embedder and the resulting
 * vector upserted into `target_collection`. This is the REST-reachable
 * equivalent of the native binding's `set_embed_config`; clear it by
 * re-registering the mapping with `embed: null`. Leaving
 * `embed` out keeps the config in force.
 */
export interface EmbedConfig {
  /** Dotted document field path whose text is embedded, e.g. `"description"`. */
  text_field: string;
  /** Vector collection the embedding is written to. */
  target_collection: string;
}

/** `POST /collections/_map` body. */
export interface RegisterMappingRequest {
  collection: string;
  /** Class IRI the collection's documents are typed as. */
  class: string;
  field_mappings: FieldMapping[];
  /** Whether inserts auto-fire the bridge (type the document). Server default: true. */
  auto_type?: boolean;
  /**
   * Optional per-collection auto-embed config (server `CollectionMapDto.embed`).
   * `null` removes it; leaving it out changes nothing.
   */
  embed?: EmbedConfig | null;
}

/** Per-call options for `registerMapping` — the `replace` query flag. */
export interface RegisterMappingOpts {
  /**
   * Replace an existing mapping for the collection instead of refusing with
   * `409 COLLECTION_ALREADY_MAPPED_DIFFERENT`. Server default: `false`.
   */
  replace?: boolean;
}

export interface RegisterMappingResponse {
  ok: boolean;
  collection: string;
  auto_type: boolean;
  /** `true` when `replace: true` overwrote an existing mapping. */
  replaced?: boolean;
  /** `false` when the registered mapping was identical to the existing one. */
  changed?: boolean;
  /** The auto-embed config in force after this call (`null` when none). */
  embed?: EmbedConfig | null;
}

export interface MappingInfo {
  collection: string;
  class: string;
  auto_type: boolean;
  field_count: number;
  /**
   * In the shape `registerMapping` takes, so it can be changed and sent back with
   * `replace: true`. Missing from a server that only counts them.
   */
  field_mappings?: FieldMapping[];
}

/** `GET /collections/_map` → registered collection→class mappings. */
export interface MappingsResponse {
  mappings: MappingInfo[];
}

/**
 * A document is an arbitrary JSON object. An optional top-level `_iri` sets the
 * document's IRI (otherwise the server synthesizes `{collection}#{n}`); for bulk
 * inserts `$id` is also accepted per line.
 */
export type OxidDocument = JsonObject & { _iri?: string; $id?: string };

export interface InsertDocumentResponse {
  ok: boolean;
  collection: string;
  /** The resolved (supplied or synthesized) document IRI. */
  iri: string;
}

/**
 * #982 — `POST /documents/{collection}/_delete`: the batch delete that pays the
 * axiom-store pass ONCE for a whole id set.
 *
 * Per-id accounting rather than a bare count, because a batch's interesting
 * failure is partial. Two consequences for a caller:
 *
 * * an id with no document is reported in `missing` and the call is still a
 *   `200` — the id list for a sparse subset normally comes from a query that
 *   may have raced a concurrent delete, so failing the whole call would make
 *   the route unusable for the case it exists for;
 * * `deleted + missing.length` can be LESS than `requested`, which is how a
 *   caller sees that it sent the same id twice (a repeat names a document the
 *   same call already took, so it is counted once).
 */
export interface BatchDeleteDocumentsResponse {
  ok: boolean;
  collection: string;
  /** The raw length of the request's `ids`, duplicates included. */
  requested: number;
  /** How many documents were removed. */
  deleted: number;
  /**
   * How many of the deleted documents were typed individuals, i.e. how many
   * retractions the single batched axiom-store pass covered. `0` on an
   * unmapped collection, where there is no ontology work to amortise.
   */
  retracted: number;
  /**
   * The requested IRIs that had no document in this collection, in request
   * order.
   */
  missing: string[];
}

/** One per-document outcome in a bulk document insert. */
export interface BulkInsertDocumentResult {
  index: number;
  iri: string;
  ok: boolean;
}

export interface BulkInsertDocumentsResponse {
  ok: boolean;
  collection: string;
  inserted: number;
  upserts: number;
  indexes_built: number;
  /**
   * Per-document outcomes, index-aligned with the request array. Present on
   * servers that report them; `undefined` on older servers.
   */
  results?: BulkInsertDocumentResult[];
  /** True when `results` was capped server-side (large arrays). Newer servers only. */
  results_truncated?: boolean;
}

export interface ImportNdjsonResponse {
  ok: boolean;
  collection: string;
  imported: number;
  upserts: number;
}

/**
 * One entry in `GET /documents` (`list_document_collections`, `lib.rs`).
 * `class` / `auto_type` are `null` when the collection is not bridge-mapped.
 */
export interface DocumentCollectionInfo {
  name: string;
  count: number;
  mapped: boolean;
  class: string | null;
  auto_type: boolean | null;
}

/** `GET /documents` → document collections decorated with bridge-mapping state. */
export interface DocumentCollectionsResponse {
  collections: DocumentCollectionInfo[];
}
