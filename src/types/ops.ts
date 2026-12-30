/**
 * The pre-rl witness row — `individual` is a member of two classes the TBox
 * declares disjoint. EXACTLY these four keys and no `witness` discriminator:
 * every 0.9.x server has emitted this row unchanged (rl-04 W1).
 */
export interface DisjointClassesWitness {
  witness?: undefined;
  individual: string;
  class_a: string;
  class_b: string;
  /** `"individual belongs to two disjoint classes"`. */
  reason: string;
}

/**
 * rl-04 — `individual` is forced into `owl:Nothing`. `class` is the member
 * class the TBox entails unsatisfiable: its asserted type when that type is
 * `⊑ ⊥` on its own, or `owl:Nothing` itself when only the individual's own
 * saturated node reaches ⊥ (two asserted types meeting an unsatisfiable
 * conjunction). Servers before rl-04 reported this verdict with an EMPTY list.
 */
export interface IndividualInBottomWitness {
  witness: "individual_in_bottom";
  individual: string;
  class: string;
  /** `"individual in unsatisfiable class"`. */
  reason: string;
}

/**
 * rl-04 — a class that must be empty yet cannot be: today only `owl:Thing`
 * (`owl:Thing ⊑ owl:Nothing` leaves no model). An unsatisfiable NAMED class
 * with no member is incoherence (`unsatisfiable`), not a witness.
 */
export interface UnsatisfiableClassWitness {
  witness: "unsatisfiable_class";
  class: string;
  /** `"owl:Thing is unsatisfiable"`. */
  reason: string;
}

/**
 * rl-04 §1 (lane W2-2) — the offending OBJECT-property edge between two named
 * individuals (`prp-asyp`, `prp-pdw`, `prp-adp`, `prp-npa1`). `property` is the
 * property the edge holds under; for the two disjointness rules it is the
 * SMALLER of the disjoint pair, the other being named by the
 * `DisjointObjectProperties` axiom the reader already has.
 */
export interface EdgeWitness {
  witness: "edge";
  subject: string;
  property: string;
  object: string;
  reason: string;
}

/**
 * rl-04 §1 (lane W2-2) — a self edge `property(individual, individual)`
 * (`prp-irp`, the irreflexive-property clash).
 */
export interface SelfEdgeWitness {
  witness: "self_edge";
  individual: string;
  property: string;
  reason: string;
}

/**
 * rl-04 §1 (lane W2-2) — `prp-npa2`: a `NegativeDataPropertyAssertion(subject,
 * property, v)` whose value `v` the ABox also asserts. The clashing literal is
 * deliberately NOT a key: every witness names only IRIs, resolved through the
 * term dictionary like every other row.
 */
export interface DataEdgeWitness {
  witness: "data_edge";
  subject: string;
  property: string;
  reason: string;
}

/**
 * One inconsistency witness surfaced by the classifier — why `consistent` is
 * `false`. Discriminate on `witness`: absent ⇒ the legacy disjoint-pair row.
 * Structurally the same object as the OAG `SpeculativeViolation`.
 */
export type ViolationWitness =
  | DisjointClassesWitness
  | IndividualInBottomWitness
  | UnsatisfiableClassWitness
  | EdgeWitness
  | SelfEdgeWitness
  | DataEdgeWitness;

/** `POST /classify` → consistency summary. */
export interface ClassifyResponse {
  ok: boolean;
  consistent: boolean;
  /** Whether the ontology is coherent (no unsatisfiable classes). Present on 0.9.x servers. */
  coherent?: boolean;
  /** Number of disjointness/consistency violations found (the integer count). */
  violations: number;
  /**
   * The concrete violations behind the `violations` count. Present on servers
   * that report witnesses; `undefined` on older servers.
   */
  violation_witnesses?: ViolationWitness[];
  /**
   * rl-04 W3 — `true` when `violation_witnesses` was capped (1000 rows, the
   * smallest in the server's deterministic order) and `violations` is
   * therefore the capped length, not the count. `undefined` on older servers.
   */
  violations_truncated?: boolean;
  /** IRIs of unsatisfiable classes. Present on 0.9.x servers. */
  unsatisfiable?: string[];
  /**
   * Object-property edges the classification derived (CR7 super-role mirrors,
   * CR8 chains, the OWL 2 RL/RDF Horn rule tail's property rules) and nobody
   * asserted. Server ≥ 0.9.16.
   */
  derived_role_assertions?: number;
}

export type EmbedderProvider = "fastembed" | "ollama" | "openai" | "openai_compatible" | "manual";

/** `PUT /config/embedder` body. Required fields vary by provider. */
export interface EmbedderConfigRequest {
  provider: EmbedderProvider;
  /** Model name — required for `ollama`, `openai` and `openai_compatible`; defaults for `fastembed`. */
  model?: string;
  /**
   * Endpoint URL for `ollama` (default "http://localhost:11434") and base URL for
   * `openai_compatible` (required, e.g. "http://localhost:11434/v1"). Refused
   * with `openai`.
   */
  endpoint?: string;
  /**
   * `openai`: falls back to the server's `OPENAI_API_KEY` env var.
   * `openai_compatible`: optional, sent to `endpoint` only.
   */
  api_key?: string;
}

/** `PUT /config/embedder` → echo of the applied config (fields vary by provider). */
export interface EmbedderConfigResponse {
  ok: boolean;
  provider: string;
  model?: string;
  endpoint?: string;
  dim?: number;
}

/**
 * `GET /config/embedder` → the persisted embedder config (settings-integration-03
 * W3). Secrets are never returned. `ready` reflects the **live** embedder: a
 * remote provider stored without a resolvable key is `ok: true` (config saved)
 * but `ready: false` (a `text`-embedding insert would fail).
 */
export interface EmbedderConfigStatus {
  ok: boolean;
  ready: boolean;
  /** `"manual"` | `"fastembed"` | `"ollama"` | `"openai"` | `"openai_compatible"`. */
  provider: string;
  /** Model name (`""` for `manual`). */
  model: string;
  /** `ollama` and `openai_compatible` only. */
  endpoint?: string;
  dim: number;
}

/** Query options for `exportOkfStream` (`GET /export/okf`, okf-02). All optional. */
export interface ExportOkfOpts {
  /** IRI prefix stripped to form OKF Concept IDs. Absent → the full IRI is slugged. */
  base?: string;
  /** Document collection to source curated prose (`description` frontmatter) from. */
  docs?: string;
  /** Document field holding the prose. Server default: `"description"`. */
  doc_field?: string;
  /** Language key when the prose field is a `{lang: text}` map. Server default: `"en"`. */
  lang?: string;
  /** `generated.by` actor. Server default: `"process:oxid"`. */
  generated_by?: string;
  /** `generated.at` / `verified.at` ISO-8601 stamp. Absent → omitted. */
  generated_at?: string;
  /** `verified.by` reasoner actor. Absent → `"process:oxid-reasoner"` when classified. */
  reasoner_actor?: string;
}

/**
 * Serialization for `GET /export/owl?format=`: `owx` | `owl` | `xml` (OWL/XML,
 * the default), `ofn` | `functional` (functional syntax), `ttl` | `turtle`.
 * An unknown value is a `400`.
 */
export type OwlExportFormat = "owx" | "owl" | "xml" | "ofn" | "functional" | "ttl" | "turtle";

/**
 * What `GET /export/owl` does with an axiom the chosen serialization cannot
 * write validly (e.g. a bare term where Turtle needs an absolute IRI):
 * `refuse` | `error` | `fail` (the default — `422 OWL_EXPORT_INVALID` naming
 * the axioms) or `skip` | `drop` (omit them).
 */
export type OwlExportOnInvalid = "refuse" | "error" | "fail" | "skip" | "drop";

/** Query options for `exportOwlStream` (`GET /export/owl`). All optional. */
export interface ExportOwlOpts {
  /** Serialization. Server default: OWL/XML. */
  format?: OwlExportFormat;
  /** The exported ontology's own IRI (`Ontology(<iri>)`). */
  iri?: string;
  /** Base IRI to absolutize bare terms against (Turtle requires absolute IRIs). */
  base?: string;
  /** Server default: refuse (`422 OWL_EXPORT_INVALID`). */
  on_invalid?: OwlExportOnInvalid;
}

/** `POST /train` body — all fields optional (server applies defaults). */
export interface TrainRequest {
  /** "transe" (default) or "rotate". */
  model?: "transe" | "rotate";
  /** Embedding dimension. Default: 128. */
  dim?: number;
  /** Training epochs. Default: 100. */
  epochs?: number;
  /** Learning rate. Default: 0.01. */
  lr?: number;
  /** Margin (TransE) / gamma (RotatE). Default: 1.0. */
  margin?: number;
  /** Target collection. Default: "structural". */
  collection?: string;
}

export interface TrainResponse {
  ok: boolean;
  model: string;
  final_loss: number;
  epochs: number;
  entities: number;
  relations: number;
  dim: number;
  collection: string;
  entities_stored: number;
  duration_ms: number;
}

/** `POST /config/embedder/probe` body — a provider config to test **without** applying it. */
export interface EmbedderProbeRequest {
  provider: EmbedderProvider;
  endpoint?: string | null;
  model?: string | null;
  api_key?: string | null;
}

/**
 * `POST /config/embedder/probe` → always **200**: `ok: true` with the resolved
 * `model` / `dim` and the round-trip `latency_ms` of one real embedding, or
 * `ok: false` with the provider's `error` (an unreachable endpoint is a
 * verdict, not a 5xx). `manual` has no embedder to test (`ok: false`). An
 * unknown provider is a `400`.
 */
export interface EmbedderProbeResponse {
  ok: boolean;
  provider: string;
  model?: string;
  dim?: number;
  latency_ms?: number;
  error?: string;
}
