/** Shared `{ ok: boolean }` response shared by several mutating endpoints. */
export interface OkResponse {
  ok: boolean;
}

/**
 * `POST /insert` body. Identity is either `individual` or its alias `iri`, and
 * membership is either `class` (single) or `classes` (plural) — supply one of
 * each (both spellings are optional at the type level so existing single-class
 * callers keep compiling; the server requires at least one identity + one class).
 */
export interface InsertRequest {
  /** Individual IRI. Historical spelling; `iri` is the accepted alias. */
  individual?: string;
  /** Alias for `individual`. */
  iri?: string;
  /** Single class IRI. Historical spelling; `classes` is the plural alias. */
  class?: string;
  /** Class IRIs (plural). Accepted alongside the singular `class`. */
  classes?: string[];
  /** Text to auto-embed (requires a server-side embedder). */
  text?: string;
  /** Explicit vector (mutually exclusive with `text`). */
  vector?: number[];
  /** Target collection (defaults to the DB's default collection). */
  collection?: string;
}

/** `POST /insert` → `{ ok: true }`. */
export type InsertResponse = OkResponse;

/** A single entity in a batch insert. Note the field is `iri` (not `individual`). */
export interface BatchEntity {
  iri: string;
  class: string;
  text?: string;
  vector?: number[];
}

/** `POST /insert/batch` body. */
export interface InsertBatchRequest {
  entities: BatchEntity[];
  collection?: string;
}

/** One per-entity outcome in a batch insert (parallel to the batch's `entities`). */
export interface BatchInsertResult {
  index: number;
  iri: string;
  ok: boolean;
  /** Failure message, present only when `ok` is false. */
  error?: string;
}

/** `POST /insert/batch` → per-batch counts. `ok` is false if any entity errored. */
export interface InsertBatchResponse {
  ok: boolean;
  inserted: number;
  /** One `"<iri>: <message>"` string per failed entity. */
  errors: string[];
  /**
   * Per-entity outcomes, index-aligned with the request's `entities`. Present on
   * servers that report them; `undefined` on older servers.
   */
  results?: BatchInsertResult[];
  /** True when `results` was capped server-side (large batches). Newer servers only. */
  results_truncated?: boolean;
}

/** `POST /classes` body. */
export interface CreateClassRequest {
  class: string;
  /** Optional parent class — when set, also adds a SubClassOf axiom. */
  parent?: string;
}

export interface CreateClassResponse {
  ok: boolean;
  class: string;
}

/** `POST /subclass` body. */
export interface SubclassRequest {
  sub: string;
  sup: string;
}

/** `POST /disjoint` body. */
export interface DisjointRequest {
  a: string;
  b: string;
}
