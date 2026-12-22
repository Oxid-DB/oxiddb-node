import type { RequestOpts } from "../config.js";
import type { JsonValue } from "./common.js";
import type { IndividualSummary } from "./individual.js";

/**
 * Class lifecycle (ontology-02, `lib.rs`): delete / preview / deprecate /
 * undeprecate a class, and delete a SubClassOf edge. The delete + preview paths
 * return a {@link ConflictReport} describing the full impact of the removal.
 */

/** Per-call options for `classIndividuals` — the `offset` / `limit` query params. */
export interface ClassIndividualsOpts extends RequestOpts {
  /** Server default 0. */
  offset?: number;
  /** Page size; server clamps to `[1, 1000]`, default 300. */
  limit?: number;
}

/**
 * `GET /classes/{iri}/_individuals?offset=&limit=` → one page of the class's
 * **full extent** (asserted + inferred members), in term-id order (web-02).
 * 404 for an unknown class; an `offset` past the end yields empty `members`
 * with the correct `total`.
 */
export interface ClassIndividualsResponse {
  /** The class IRI as requested. */
  class: string;
  total: number;
  offset: number;
  /** The effective (clamped) page size. */
  limit: number;
  members: IndividualSummary[];
}

/** How a class deletion redistributes (cascade) or drops (orphan) affected axioms. */
export type DeleteMode = "cascade" | "orphan";

/** Where orphaned children reattach after an `orphan`-mode delete. */
export type Reattach = "parent" | "thing";

/**
 * A single warning in a {@link ConflictReport}. **Tagged** by `type`; each variant
 * carries extra fields (kept open here so new variants don't break decoding).
 */
export interface ConflictWarning {
  type:
    | "EquivalenceDropped"
    | "ExistentialDropped"
    | "ConjunctionShrunk"
    | "NoParentReattachToThing";
  [key: string]: JsonValue;
}

/** Impact report for a class delete / preview (`serialize_report_with_dict`, `lib.rs`). */
export interface ConflictReport {
  target_iri: string | null;
  mode: string;
  /** `[child, newParent]` pairs reparented under the delete. */
  subclasses_reparented: [string, string][];
  /** `[individual, newParent]` pairs reparented under the delete. */
  individuals_reparented: [string, string][];
  subclasses_deleted: string[];
  individuals_deleted: string[];
  axioms_removed_count: number;
  axioms_rewritten_count: number;
  warnings: ConflictWarning[];
  post_state_consistent: boolean;
  /** `[a, b]` disjointness pairs no longer enforceable after the delete. */
  disjointness_lost: [string, string][];
  embedding_invalidation_count: number;
}

/**
 * Per-call options for `deleteClass` — the mode/reattach knobs travel as query
 * params (`DELETE /classes/{iri}?mode=…&reattach=…`), not a body.
 */
export interface DeleteClassOpts extends RequestOpts {
  /** How to handle the class's children. Server default: `"orphan"`. */
  mode?: DeleteMode;
  /** Where orphaned children reattach. Server default: `"parent"`. */
  reattach?: Reattach;
}

/** `DELETE /classes/{iri}` → impact report. `recoverable` is always `false`. */
export interface DeleteClassResponse {
  ok: boolean;
  report: ConflictReport;
  recoverable: boolean;
}

/** `POST /classes/{iri}/_preview` body — a dry run of a delete (all fields optional). */
export interface PreviewDeleteClassRequest {
  mode?: DeleteMode;
  reattach?: Reattach;
}

/** `POST /classes/{iri}/_preview` → the same report as a delete, but no mutation. */
export interface PreviewDeleteClassResponse {
  ok: boolean;
  report: ConflictReport;
}

/** `POST /classes/{iri}/_deprecate` body. */
export interface DeprecateClassRequest {
  /** Optional IRI of the class that supersedes this one. */
  replaced_by?: string;
}

/** `POST /classes/{iri}/_deprecate` → `{ ok, changed, recoverable: true }`. */
export interface DeprecateClassResponse {
  ok: boolean;
  /** `false` if the class was already deprecated. */
  changed: boolean;
  recoverable: boolean;
}

/** `POST /classes/{iri}/_undeprecate` → `{ ok, changed }`. */
export interface UndeprecateClassResponse {
  ok: boolean;
  changed: boolean;
}

/** `DELETE /subclass` body. */
export interface DeleteSubclassRequest {
  sub: string;
  sup: string;
}

/** `DELETE /subclass` → `{ ok, removed }` (200; `removed: false` if the edge was absent). */
export interface DeleteSubclassResponse {
  ok: boolean;
  removed: boolean;
}

// --- class listing + detail (`GET /classes`, `GET /classes/{iri}`; server ≥ 0.9.16 SDK) ---

/** Per-call options for `listClasses` — the `offset` / `limit` / `include_deprecated` query params. */
export interface ListClassesOpts extends RequestOpts {
  /** Server default 0. */
  offset?: number;
  /** Page size; server default 300, at most 1000 (`400 LIMIT_TOO_LARGE` above — never a silent clamp). */
  limit?: number;
  /** Keep deprecated classes in the page. Server default: `false`. */
  include_deprecated?: boolean;
}

/** One row of `GET /classes`. */
export interface ClassListEntry {
  iri: string;
  deprecated: boolean;
}

/**
 * `GET /classes?offset=&limit=&include_deprecated=` → one page of the declared
 * classes with the `{ total, offset, limit }` envelope `classIndividuals` uses.
 */
export interface ListClassesResponse {
  classes: ClassListEntry[];
  total: number;
  offset: number;
  /** The effective page size. */
  limit: number;
}

/**
 * `GET /classes/{iri}` → one class: its direct `parents` / `children`,
 * `direct_members` (asserted) and `extent` (asserted + inferred). 404 for an
 * unknown class.
 */
export interface ClassDetailResponse {
  iri: string;
  parents: string[];
  children: string[];
  deprecated: boolean;
  direct_members: number;
  extent: number;
}

// --- class schemas (schema-03, `GET /classes/_schemas`, `GET|PUT|DELETE /classes/{iri}/_schema`) ---

/** The `type.base` of a {@link SchemaField}. */
export type SchemaFieldBase = "string" | "number" | "boolean" | "datetime" | "reference" | "geo";

/**
 * A field's declared type. `base` is the discriminator; a `reference` type
 * carries its target class under additional keys (kept open here).
 */
export interface SchemaFieldType {
  base: SchemaFieldBase;
  [key: string]: JsonValue;
}

/** Stacked value constraints on a {@link SchemaField} (`min`, `max`, `pattern`, …). */
export interface SchemaFieldConstraints {
  min?: number;
  max?: number;
  /** A regular expression the stored string must match. */
  pattern?: string;
  [key: string]: JsonValue | undefined;
}

/** One declared column of a {@link ClassSchema}. */
export interface SchemaField {
  name: string;
  required?: boolean;
  type: SchemaFieldType;
  description?: string;
  unit?: string;
  constraints?: SchemaFieldConstraints;
  /** On a conflict's `suggested` merge: the stricter declaration overrides the parent's. */
  overrides?: boolean;
}

/** A declared embedding of a {@link ClassSchema}: which vector collection the `source_fields` feed. */
export interface SchemaEmbedding {
  collection: string;
  source_fields: string[];
}

/**
 * A class schema as PUT and as read back (`ClassSchema`). `version` is always `1`.
 * `PUT` is a whole-value replace; the server answers canonical JSON on `GET`.
 */
export interface ClassSchema {
  class: string;
  version: 1;
  fields: SchemaField[];
  embeddings: SchemaEmbedding[];
}

/** `GET /classes/{iri}/_schema` → the declared schema plus the `ontology_revision` it was read at. 404 if none declared. */
export interface ClassSchemaResponse extends ClassSchema {
  ontology_revision: number;
}

/** A column of an effective schema: a {@link SchemaField} plus where it came `from` and its stacked `patterns`. */
export interface EffectiveSchemaColumn extends SchemaField {
  /** The class whose declaration this column comes from. */
  from: string;
  /** Every `pattern` constraint stacked along the inheritance path. */
  patterns: string[];
}

/** One inherited declaration inside an effective schema. */
export interface InheritedSchemaField {
  /** Subclass distance to the declaring class (1 = direct parent). */
  distance: number;
  field: SchemaField;
  from: string;
  /** `"asserted"` | `"inferred"` — how the ancestry was established. */
  via: string;
}

/** One side of a {@link SchemaConflict}. */
export interface SchemaConflictDeclaration {
  field: SchemaField;
  from: string;
}

/** Two ancestors declare the same column differently; `suggested` is the stricter merge. */
export interface SchemaConflict {
  name: string;
  declarations: SchemaConflictDeclaration[];
  patterns: string[];
  suggested: SchemaField;
}

/** An embedding in an effective schema, with the class it comes `from`. */
export interface EffectiveSchemaEmbedding {
  config: SchemaEmbedding;
  from: string;
}

/**
 * `GET /classes/{iri}/_schema?effective=true` → the class's own declaration
 * folded with everything it inherits. Reads an already-computed classification
 * and reports `classified: false` rather than computing one. Always 200 for a
 * known class (an undeclared class folds to empty lists).
 */
export interface EffectiveClassSchemaResponse {
  class: string;
  classified: boolean;
  ontology_revision: number;
  own: SchemaField[];
  /** Own fields that override an inherited declaration. */
  overrides: JsonValue[];
  inherited: InheritedSchemaField[];
  conflicts: SchemaConflict[];
  embeddings: EffectiveSchemaEmbedding[];
  /** The resolved column set the extent is checked against. */
  columns: EffectiveSchemaColumn[];
}

/** Per-call options for `classSchema` — the `effective` query flag. */
export interface ClassSchemaOpts extends RequestOpts {
  /** Fold in inherited declarations (`?effective=true`). Server default: `false`. */
  effective?: boolean;
}

/** Per-call options for `listClassSchemas` — `offset` / `limit` / `effective` query params. */
export interface ListClassSchemasOpts extends RequestOpts {
  offset?: number;
  /** Server default 300, at most 1000 (`400 LIMIT_TOO_LARGE` above). */
  limit?: number;
  /** Add `effective_fields` per row (an ancestor-closure walk per class). Server default: `false`. */
  effective?: boolean;
}

/** One row of `GET /classes/_schemas` — a class that declares a schema. */
export interface ClassSchemaSummary {
  class: string;
  parents: string[];
  own_fields: SchemaField[];
  embeddings: SchemaEmbedding[];
  /** Present only with `?effective=true`. */
  effective_fields?: EffectiveSchemaColumn[];
}

/** `GET /classes/_schemas` → the declaring classes, paginated like `GET /classes`. */
export interface ListClassSchemasResponse {
  schemas: ClassSchemaSummary[];
  total: number;
  offset: number;
  limit: number;
  classified: boolean;
  ontology_revision: number;
}

/** Per-call options for `putClassSchema` — the `assert_reasoned` query flag. */
export interface PutClassSchemaOpts extends RequestOpts {
  /** Also assert the schema's reasoned axioms. Server default: `false`. */
  assert_reasoned?: boolean;
}

/**
 * One validation finding on a class schema — in a `PUT`'s `warnings` or in the
 * `issues` of a `422 SCHEMA_INVALID` error body (see `OxidErrorBody.issues`).
 */
export interface SchemaIssue {
  /** Stable code, e.g. `"ref.unknownClass"`, `"namespace.unresolvable"`. */
  code: string;
  level: "error" | "warning";
  /** A message key (`"schema.issue.<code>"`), not prose. */
  message: string;
  /** The offending field name, when the issue is field-scoped. */
  field?: string;
  params?: Record<string, JsonValue>;
}

/** `PUT /classes/{iri}/_schema` → `{ ok, asserted_axioms, ontology_revision, warnings }` (422 `SCHEMA_INVALID` with `issues` on an invalid schema). */
export interface PutClassSchemaResponse {
  ok: boolean;
  asserted_axioms: number;
  ontology_revision: number;
  warnings: SchemaIssue[];
}

// --- class drift (schema-04, `GET /classes/{iri}/_drift`; server ≥ 0.9.16) ---

/** Per-call options for `classDrift` — the `individuals` query flag. */
export interface ClassDriftOpts extends RequestOpts {
  /** Add the per-individual lists behind the chip counts (sorted, capped at 1000). Server default: `false`. */
  individuals?: boolean;
}

/** The raw literal kinds observed on an undeclared property. */
export type DriftLiteralKind = "string" | "int" | "float" | "bool" | "iri";

/** An undeclared property observed on the extent: how many members carry it and with what kinds. */
export interface DriftUndeclaredProperty {
  count: number;
  kinds: DriftLiteralKind[];
}

/** A declared local name observed under another namespace. */
export interface DriftNamespaceMismatch {
  name: string;
  seen: string[];
  count: number;
}

/**
 * `GET /classes/{iri}/_drift?individuals=` → the class's extent observed against
 * its effective schema (schema-04). An observation, never a gate: `undeclared`
 * (property → count + kinds), `missing_required` (required column → members
 * lacking it), `violations` (column → members failing its constraints),
 * `missing_vector` (declared embedding collection → members with no live
 * vector; a non-existent collection also adds a `warnings` entry),
 * `namespace_mismatch`, and two per-individual chip counts. 404 for an unknown
 * class.
 */
export interface ClassDrift {
  class: string;
  extent: number;
  classified: boolean;
  ontology_revision: number;
  undeclared: Record<string, DriftUndeclaredProperty>;
  missing_required: Record<string, number>;
  violations: Record<string, number>;
  missing_vector: Record<string, number>;
  namespace_mismatch: DriftNamespaceMismatch[];
  individuals: {
    with_undeclared: number;
    missing_required: number;
  };
  /** Only with `individuals: true`. */
  undeclared_individuals?: string[];
  /** Only with `individuals: true`. */
  missing_required_individuals?: string[];
  warnings?: string[];
  /** `true` when a cap or budget made the counts a lower bound. */
  approximate: boolean;
}
