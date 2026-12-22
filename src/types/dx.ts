/**
 * Developer-experience (DX) surface: the higher-level "do it in one call"
 * endpoints layered on top of the primitive mutation/collection routes —
 * `POST /entities`, `POST /entities/batch`, and `POST /collections/_provision`.
 *
 * Self-contained block so it can be version-pinned/revised independently
 * (sdk-01 §1.10) — these are among the newest server endpoints. The wire field
 * names are authoritative (server DTOs): note `classes` (plural), `dimensions`
 * (not `dim`), `class` (not `name`), and `document_collection`.
 */

import type { SpeculativeViolation } from "./governance.js";

/** Whether an entity property assertion targets a data literal or an object (IRI) value. */
export type EntityPropertyKind = "data" | "object";

/**
 * One property assertion carried by an entity upsert. For `kind: "object"` the
 * `value` is an IRI string; for `kind: "data"` a string / number / boolean literal.
 */
export interface EntityProperty {
  property: string;
  kind: EntityPropertyKind;
  value: unknown;
}

/**
 * The vector portion of an entity upsert. Supply `values` for an explicit
 * vector, or `text` to have the server-side embedder produce one; `collection`
 * targets a named vector collection (defaults to the DB's default collection).
 */
export interface EntityVector {
  values?: number[];
  /** Text to auto-embed (requires a server-side embedder). */
  text?: string;
  /** Target vector collection (defaults to the DB's default collection). */
  collection?: string;
}

/**
 * schema-06 — ONE explicit target of {@link EntityUpsertRequest.vectors}: write
 * this individual into `collection`, in the same transaction as every other
 * target. Server-side since 0.9.19.
 *
 * ⚠️ A FLAT record whose `collection` is **REQUIRED**, unlike
 * {@link EntityVector}'s, which may be omitted to mean the DB's default. The
 * default collection is a convenience of the legacy singular form only: a
 * caller writing into N collections has named N−1 of them anyway, and an
 * unnamed Nth would be the one entry whose destination depends on server
 * configuration.
 *
 * Exactly ONE of `values` / `text` per entry. Both together, neither, a
 * duplicate `collection`, a collection that does not exist, and a dimension
 * mismatch are each a `400` naming the entry's index — the server rejects
 * them, and this type deliberately does not try to model the either/or (the
 * backend struct does not either).
 */
export interface EntityVectorTarget {
  /** REQUIRED target vector collection — this form has NO default. */
  collection: string;
  values?: number[];
  /** Text to auto-embed (requires a server-side embedder). */
  text?: string;
}

/**
 * `POST /entities` body — upsert one entity (classes + properties + optional
 * vector) in a single call. Set `gate: true` to route the assertion through the
 * OAG consistency gate (rejection then arrives as HTTP 200; branch on `ok`).
 */
export interface EntityUpsertRequest {
  iri: string;
  classes: string[];
  properties?: EntityProperty[];
  vector?: EntityVector;
  /**
   * #1465 / schema-06 — the N-collection form of {@link vector}: write this one
   * individual into several vector collections in ONE transaction. Server-side
   * since 0.9.19.
   *
   * ⚠️ **Exactly one of `vector` / `vectors`, or neither.** Both present is a
   * `400` ("set either `vector` or `vectors`, not both") with NO silent
   * precedence — the same ruling the server makes for `class` vs `classes`. It
   * is deliberately not checked here: this SDK forwards the body it is given,
   * exactly as it does for every other dual-shape pair.
   *
   * Each entry names its own REQUIRED `collection` — see
   * {@link EntityVectorTarget} for the per-entry refusals.
   *
   * The reply's `asserted.vectors` reports one outcome per collection
   * (`"values"` | `"text"` | `"declared"` | `"skipped:no_embedder"`), and it is
   * present **only** when the request carried a `vectors` key — `[]` included,
   * which answers `{}`.
   *
   * ⚠️ `POST /entities/batch` takes this same object per row and **HONOURS** a
   * per-row `vectors`: unlike {@link resulting_classes} (a 400 naming the row)
   * and unlike `gate` / `require_refs` (ignored there in favour of the
   * batch-level flag).
   */
  vectors?: EntityVectorTarget[];
  /**
   * #1465 / schema-06 — declared-embedding mode: `"declared"` (the SERVER
   * DEFAULT) or `"off"`. Server-side since 0.9.19.
   *
   * With `"declared"`, once the explicit `vectors` entries are resolved the
   * server also fills every *effective* embedding this entity's class schemas
   * declare that no explicit entry already covers, building each one's text
   * from this request's own `properties`. An unsatisfiable declared target is
   * SKIPPED with a `warnings[]` line, never an error. Nothing fires until some
   * class schema carries a non-empty `embeddings[]`, so a database with no
   * class schemas answers byte-identically whichever mode you send.
   *
   * `"off"` fills nothing — only the explicit `vector` / `vectors` entries are
   * written.
   *
   * ⚠️ The "fill nothing" token is **`"off"`, not `"none"`**. Typed as a plain
   * `string` rather than a `"declared" | "off"` union, mirroring the server's
   * own deliberately un-enumerated `String` field: an unrecognised value is a
   * `400` naming both legal ones, and that refusal is the authority.
   *
   * ⚠️ Honoured PER ROW on `POST /entities/batch` — every row's mode is parsed
   * before the single schema snapshot the whole request shares.
   */
  embed?: string;
  /** Route the upsert through the consistency gate (reject on violation). */
  gate?: boolean;
  /**
   * Refuse the write if an object-property target does not already exist,
   * instead of minting it as an untyped individual (#1231). Server default
   * `false`: asserting a relation to a yet-untyped term is legal under OWL's
   * open-world assumption, so silent creation is the shipped behaviour.
   *
   * On a miss NOTHING is asserted — not even the subject — and the server
   * answers `400 UNKNOWN_IRI` naming the missing target, the property that
   * referenced it, and that property's index. Scoped to THIS request: the
   * subjects it creates satisfy their own references, so a self-reference is
   * fine. Not a class check, and not `gate` — `gate` checks logical
   * consistency and says nothing about whether a term exists.
   */
  require_refs?: boolean;
  /**
   * #1232 — ask for `resulting_classes` in the reply: this entity's asserted
   * class set AFTER the write, lexically sorted. Server default `false`, and the
   * key is then **absent entirely** rather than empty.
   *
   * `POST /entities` MERGES on an IRI that already exists — the `classes` above
   * are unioned with the assertions the individual already carries and NOTHING
   * is retracted — while `asserted.classes` counts what *this* call asserted, so
   * it reads `1` both times as the individual ends up in two classes at once.
   * Without this flag the reply is byte-identical under merge and replace
   * semantics, and the only way to see the merge is a follow-up
   * `GET /individuals/{iri}`.
   *
   * It changes what the reply SAYS, never what the write does: there is no
   * `replace` option on this route, and `PUT /individuals/{iri}/_classes` is
   * still the only way to say "these are now the entity's classes".
   *
   * ⚠️ `POST /entities/batch` takes this same object per row and REFUSES the
   * flag with a 400 naming the row — it is not silently ignored there, unlike
   * a per-row `gate` / `require_refs`.
   */
  resulting_classes?: boolean;
}

/** What an entity upsert asserted, echoed back on success. */
export interface EntityAsserted {
  classes: number;
  properties: number;
  vector: boolean;
  /**
   * #1465 / schema-06 — one outcome per collection the write targeted:
   * `"values"` (a literal vector was stored), `"text"` (the server embedded
   * the entry's text), `"declared"` (the target came from a class schema's
   * `embeddings[]`, not from the request) or `"skipped:no_embedder"` (a 200,
   * not an error — #628 settled that for the singular `{vector:{text}}` form
   * on this same door).
   *
   * Present **only** when the request carried a {@link EntityUpsertRequest.vectors}
   * key — `vectors: []` answers `{}`, and a legacy `{vector:{…}}` or
   * vector-less request carries no key at all. That conditionality is what
   * keeps every pre-schema-06 response byte-identical, so do not read it as
   * "no vectors were written".
   */
  vectors?: Record<string, string>;
}

/**
 * `POST /entities` result. **Both outcomes are HTTP 200** when gated —
 * discriminate on `ok`. On success `asserted` (and, when gated, `committed`) is
 * present; a gate rejection carries the consistency verdict fields instead.
 */
export type EntityUpsertResponse =
  | {
      ok: true;
      iri: string;
      asserted: EntityAsserted;
      /** Present when the upsert was gated and committed. */
      committed?: boolean;
      /**
       * #1232 — the entity's asserted class set AFTER this write, lexically
       * sorted. Present **only** when the request set `resulting_classes: true`;
       * a request that did not ask carries no key at all.
       *
       * This is the merged set, not an echo of the request's `classes` — that is
       * the whole point of it. Absent on a gate REJECTION even when asked,
       * because nothing was written.
       */
      resulting_classes?: string[];
      /**
       * #1465 / schema-06 — one line per declared embedding the fill could not
       * satisfy (no embedder, a missing collection, a dimension it could not
       * meet, a `windowing` source it could not read). A declared target NEVER
       * fails the write: every unsatisfiable one is a skip plus a line here.
       *
       * Present **only** when there is something to say, so an empty array is
       * never sent — and `embed: "off"` never produces one, because it takes
       * no schema snapshot at all. The one line a request with no `vectors`
       * key can still get: a declaration that WOULD have been filled was
       * passed over because the request used the legacy singular `vector`
       * form, naming the collections and advising `vectors` instead.
       */
      warnings?: string[];
    }
  | {
      ok: false;
      committed: false;
      consistent: boolean;
      coherent: boolean;
      /**
       * ⚠️ apidx-11b — this was typed `number`. The server sends the LIST of clashes, not
       * a count: `[{"individual":"ClashProbe","class_a":"Beer","class_b":"Wine",
       * "reason":"individual belongs to two disjoint classes"}]`, verified over HTTP.
       *
       * It went unnoticed because `POST /entities` has no contract fixture and the only
       * coverage was a unit test whose MOCK returned `"violations": 1` — a body the server
       * never sends. Four SDKs carried the same fiction; in Go and .NET it was a hard
       * decode failure rather than a type lie, so a gate rejection could not be read at
       * all. `sdk/_contract/scenarios.json` now pins the shape for the whole fleet.
       */
      violations: SpeculativeViolation[];
      unsatisfiable: string[];
    };

/**
 * `POST /entities/batch` body — upsert many entities in one call. `atomic: true`
 * commits all-or-nothing (and, with `gate: true`, a single rejection fails the
 * whole batch); the default best-effort mode inserts what it can and reports
 * per-entity outcomes.
 *
 * ⚠️ Which per-row fields of {@link EntityUpsertRequest} this door honours is
 * NOT uniform, so read the field you are setting (#1465): `vectors` and
 * `embed` are HONOURED per row; `gate` and `require_refs` are IGNORED in
 * favour of the batch-level flags below; `resulting_classes` is REFUSED with a
 * 400 naming the row.
 */
export interface EntitiesUpsertRequest {
  entities: EntityUpsertRequest[];
  /** All-or-nothing commit. Server default: false (best-effort). */
  atomic?: boolean;
  /** Route each upsert through the consistency gate. */
  gate?: boolean;
  /**
   * As {@link EntityUpsertRequest.require_refs}, for the whole batch (#1231).
   * Like `gate`, THIS is the flag that governs — a per-entity `require_refs`
   * inside `entities` is ignored — and one check spans the batch, so a row may
   * reference a sibling row in either order.
   */
  require_refs?: boolean;
}

/** One per-entity outcome in a batch upsert. */
export interface EntityUpsertResult {
  index: number;
  iri: string;
  ok: boolean;
  /** Failure message, present only when `ok` is false. */
  error?: string;
}

/**
 * `POST /entities/batch` result. Best-effort (the default) returns the counts +
 * per-entity `results`; an atomic gated rejection instead returns the
 * consistency verdict (both are HTTP 200 — discriminate on `ok`).
 */
export type EntitiesUpsertResponse =
  | {
      ok: boolean;
      inserted: number;
      /** One `"<iri>: <message>"` string per failed entity. */
      errors: string[];
      results: EntityUpsertResult[];
      /** True when `results` was capped server-side (large batches). */
      results_truncated: boolean;
      /**
       * #1465 / schema-06 — every row's declared-fill warnings, already
       * prefixed `entities[i]: ` and in row order. Present only when non-empty
       * (so an `embed: "off"` batch, or one on a database with no class
       * schemas, carries no key at all).
       */
      warnings?: string[];
    }
  | {
      ok: false;
      committed: false;
      consistent: boolean;
      coherent: boolean;
      /** A LIST of clashes, not a count — see `EntityUpsertResponse` above (apidx-11b). */
      violations: SpeculativeViolation[];
      unsatisfiable: string[];
    };

/** The vector-collection portion of a provision request. */
export interface ProvisionVector {
  name: string;
  /** Vector dimensionality (note: `dimensions`, not `dim`). */
  dimensions: number;
  /** Distance metric (server default: cosine). */
  metric?: string;
  /** Vector quantization mode (server default: none). */
  quantization?: string;
}

/**
 * A field→property binding kind inside a provision request. Note this carries
 * the optional `store_inline` flag (unlike the plain bridge `MappingType`).
 */
export interface ProvisionFieldMappingType {
  kind: "data_property" | "object_property" | "vector_property";
  /** Target vector collection, for `kind: "vector_property"`. */
  collection?: string;
  /** Whether to store the value inline on the document. */
  store_inline?: boolean;
}

/** One field→property binding inside a provision request. */
export interface ProvisionFieldMapping {
  /** Dotted field path, e.g. `"address.city"`. */
  field: string;
  /** Property IRI in the main term dictionary. */
  property: string;
  type: ProvisionFieldMappingType;
}

/** Auto-embed config for a provisioned binding. */
export interface ProvisionEmbed {
  /** Dotted document field path whose text is embedded, e.g. `"description"`. */
  text_field: string;
  /** Vector collection the embedding is written to. */
  target_collection: string;
}

/** The document-collection→class binding portion of a provision request. */
export interface ProvisionBinding {
  document_collection: string;
  /** Class IRI the collection's documents are typed as. */
  class: string;
  field_mappings?: ProvisionFieldMapping[];
  /** Whether inserts auto-fire the bridge (type the document). Server default: true. */
  auto_type?: boolean;
  /** Optional per-collection auto-embed config. */
  embed?: ProvisionEmbed;
}

/**
 * `POST /collections/_provision` body — create a vector collection and/or a
 * document→class binding in one idempotent call. Supply either half or both. A
 * shape conflict (an existing collection/binding with a different shape) returns
 * HTTP 409 `COLLECTION_SHAPE_CONFLICT`, which surfaces as an {@link
 * import("../errors.js").OxidHttpError}.
 */
export interface ProvisionCollectionRequest {
  vector?: ProvisionVector;
  binding?: ProvisionBinding;
}

/**
 * `POST /collections/_provision` → the names of what was provisioned. Each is
 * `null` when that half of the request was omitted.
 */
export interface ProvisionCollectionResponse {
  ok: true;
  /** The provisioned vector collection name, or `null` if none was requested. */
  vector_collection: string | null;
  /** The provisioned binding's document collection name, or `null` if none. */
  binding: string | null;
}
