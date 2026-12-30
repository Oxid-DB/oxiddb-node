/**
 * Operational surface: MVCC snapshot timestamps (`GET /snapshot`), the live
 * memory report + admission state (`GET /admin/memory`, fable-02),
 * server-side backups (`POST /backup`), online compaction / reset
 * (`POST /admin/compact|reset`), and whole-database bundle export / import
 * (`GET /admin/export`, `POST /admin/import`, snapimport-01, server ≥ 0.9.6).
 */

import type { RequestOpts } from "../config.js";
import type { JsonValue } from "./common.js";

/** `GET /snapshot` → current MVCC snapshot timestamps (infallible; always 200). */
export interface SnapshotResponse {
  /** Latest commit timestamp. */
  timestamp: number;
  /** Oldest retained ontology snapshot timestamp (the AS-OF floor). */
  oldest: number;
}

/** Per-region byte breakdown inside a {@link MemoryReport}. */
export interface MemoryRegions {
  ontology: number;
  dictionary: number;
  vectors_index: number;
  vectors_chain: number;
  documents: number;
  classification: number;
  wal_buffer: number;
  /** Bytes held by the embedding cache (embcache-04, server ≥ 0.9.6; 0 when disabled). */
  embedding_cache?: number;
  /** Bytes held by the paged document store's redb cache (server ≥ 0.9.16). */
  documents_redb_cache?: number;
  /** Bytes held by resident per-collection embedder models (schema-06b, server ≥ 0.9.18). */
  embedders?: number;
}

/**
 * Operational stats of the embedding cache (embcache-05, server ≥ 0.9.6):
 * live per-instance counters (a model switch resets them).
 */
export interface EmbeddingCacheStats {
  enabled: boolean;
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  /** `hits / (hits + misses)`; `null` at zero requests. */
  hit_ratio: number | null;
}

/** The documented growth leaks (fable-07 / ooc-06), also on `/metrics`. */
export interface MemoryLeaks {
  dictionary_terms: number;
  vector_live: number;
  vector_tombstones: number;
  vector_tombstone_ratio: number;
}

export interface VectorCollectionMemory {
  name: string;
  dim: number;
  vectors: number;
  chain_versions: number;
  index_bytes: number;
  chain_bytes: number;
  /** Vectors whose stored norm is not 1 (server ≥ 0.9.16). */
  non_unit: number;
}

export interface DocumentCollectionMemory {
  name: string;
  documents: number;
  bytes: number;
}

/** Admission-control state under the memory governor (fable-02). */
export type AdmissionState = "ok" | "soft" | "hard";

export interface MemoryBudget {
  enabled: boolean;
  /** `null` when no budget is configured. */
  budget_bytes: number | null;
  /** `null` when no budget is configured. */
  usage_ratio: number | null;
  admission_state: AdmissionState;
  /** Real process RSS (anonymous) in bytes; 0 where unavailable (non-Linux). Server ≥ 0.9.6. */
  rss_bytes?: number;
  /** The figure admission gates on: `max(total_bytes, rss_bytes)`. Server ≥ 0.9.6. */
  admission_bytes?: number;
  /**
   * Which figure drives admission: `"estimate"` (logical live data — delete to
   * recover) or `"rss"` (real-RSS floor — raise the budget or restart). Server ≥ 0.9.7.
   */
  admission_driver?: string;
  /** cgroup memory the process cannot give back (Linux containers; 0 elsewhere). Server ≥ 0.9.16. */
  cgroup_unreclaimable_bytes?: number;
}

/**
 * The outcome of one allocator reclaim (#388) — `POST /admin/memory/reclaim`'s
 * body and `allocator.last_reclaim` on `GET /admin/memory`.
 */
export interface ReclaimOutcome {
  /** `"jemalloc"` | `"glibc"` | `"noop"` — which reclaimer ran. */
  reclaimer: string;
  rss_before: number;
  rss_after: number;
  freed_bytes: number;
  duration_ms: number;
  /** Admission state before / after, see {@link AdmissionState}. */
  admission_before: string;
  admission_after: string;
  error: string | null;
}

/** `allocator.last_reclaim` on `GET /admin/memory`: a {@link ReclaimOutcome} plus what triggered it and when. */
export interface LastReclaim extends ReclaimOutcome {
  /** `"manual"` (the route) | `"governor"` (automatic, under RSS pressure). */
  trigger: string;
  at_unix_secs: number;
}

/** jemalloc `stats.*` / glibc `mallinfo2` readback; every figure `null` where the allocator does not report it. */
export interface AllocatorStats {
  allocated: number | null;
  active: number | null;
  resident: number | null;
  metadata: number | null;
  retained: number | null;
  mapped: number | null;
}

/** The EFFECTIVE allocator options, read back from the running allocator. */
export interface AllocatorConfig {
  narenas: number | null;
  background_thread: boolean | null;
  dirty_decay_ms: number | null;
  muzzy_decay_ms: number | null;
  malloc_arena_max_env: string | null;
}

/** The `allocator` block of `GET /admin/memory` (#388, server ≥ 0.9.16). */
export interface AllocatorReport {
  /** `"jemalloc"` | `"glibc"` | `"noop"`. */
  kind: string;
  /** `null` for the `noop` allocator. */
  stats: AllocatorStats | null;
  /** `null` for the `noop` allocator. */
  config: AllocatorConfig | null;
  /** `null` until a reclaim has run. */
  last_reclaim: LastReclaim | null;
}

/** The `mvcc` block of `GET /admin/memory` (server ≥ 0.9.16). */
export interface MvccReport {
  /** Retained ontology snapshot versions. */
  ontology_versions: number;
  oldest_ts: number;
  latest_ts: number;
}

/**
 * Which layer answered a hardware probe: a cgroup file, the host, or no reader
 * at all (`unknown` — a platform with neither cgroups nor a host reader).
 */
export type HardwareSource = "cgroup_v2" | "cgroup_v1" | "host" | "unknown";

/**
 * The `cores` half of {@link Hardware} (hw-02, server ≥ 0.9.22). `usable` and
 * `licensed` legitimately differ: `usable` FLOORS a fractional CPU quota and
 * `licensed` ROUNDS IT UP, so `--cpus=1.5` is `usable: 1`, `licensed: 2`. What
 * the server runs with is `effective`.
 */
export interface HardwareCores {
  /** Logical processors of the HOST — unchanged by a CPU quota or a cpuset. */
  host_logical: number;
  /**
   * Container CPU quota in whole-core units (`--cpus=1.5` → `1.5`); `null` when
   * uncapped. `--cpu-shares` / Kubernetes `requests` are a contention ratio,
   * not a cap, and are deliberately invisible here.
   */
  quota: number | null;
  /**
   * Size of the effective CPU set, `null` when unrestricted. ⚠️ Non-null does
   * NOT mean a cpuset was configured: cgroup v2 always exposes
   * `cpuset.cpus.effective`, so an uncapped container reports every host core.
   */
  cpuset: number | null;
  /**
   * The cores the server may use now, before any licence limit:
   * `std::thread::available_parallelism()`. A fractional quota FLOORS
   * (`--cpus=1.5` → `1`).
   */
  usable: number;
  /**
   * `max(1, min(cpuset, ceil(quota)))`, defaulting to `host_logical`; can sit one
   * above `usable`. The count a licence is measured against, NOT the number of
   * cores the licence allows.
   */
  licensed: number;
  /**
   * The cores the server sized its thread pools from: the smaller of `usable`
   * and the licence's core limit, both as they were when the server started, so
   * another licence changes it at the next restart. Absent on older servers.
   */
  effective?: number;
  source: HardwareSource;
}

/** The `memory` half of {@link Hardware} (hw-02, server ≥ 0.9.22). */
export interface HardwareMemory {
  /** The EFFECTIVE ceiling: `cgroup_limit` when there is one, else `host_total`; `null` when neither is knowable. */
  limit_bytes: number | null;
  /** The RAW container cap, `null` on bare metal and whenever the cap is not meaningfully below host RAM. */
  cgroup_limit: number | null;
  /** Host physical RAM. */
  host_total: number | null;
  source: HardwareSource;
}

/**
 * The `hardware` block of `GET /admin/memory` (hw-02, server ≥ 0.9.22): the
 * machine this process actually runs on, re-detected on every call so a live
 * `docker update` shows immediately. AUTHENTICATED ONLY — no unauthenticated
 * route carries these figures. The same numbers are on the server's boot line
 * and the `oxdb_hardware_*` gauges.
 */
export interface Hardware {
  cores: HardwareCores;
  memory: HardwareMemory;
  /** When the snapshot was taken, seconds since the Unix epoch. */
  detected_at_unix_secs: number;
}

/** `GET /admin/memory` → live memory breakdown + admission state (fable-02). */
export interface MemoryReport {
  total_bytes: number;
  regions: MemoryRegions;
  vector_collections: VectorCollectionMemory[];
  document_collections: DocumentCollectionMemory[];
  budget: MemoryBudget;
  /** Embedding-cache hit/miss picture (server ≥ 0.9.6). */
  embedding_cache?: EmbeddingCacheStats;
  /** Growth-leak counters (server ≥ 0.9.6). */
  leaks?: MemoryLeaks;
  /** Allocator readback + last reclaim (#388, server ≥ 0.9.16). */
  allocator?: AllocatorReport;
  /** MVCC snapshot retention (server ≥ 0.9.16). */
  mvcc?: MvccReport;
  /** Detected cores + memory ceiling of the machine the server runs on (hw-02, server ≥ 0.9.22). */
  hardware?: Hardware;
}

/** Per-call options for `adminMemoryReclaim` — the `heap_dump` query param. */
export interface AdminMemoryReclaimOpts extends RequestOpts {
  /** Also write a heap dump (jemalloc profiling builds only); `1` to request one. */
  heap_dump?: number;
}

/** The `heap_dump` block of a reclaim response; `ok: false` with `error` when the reclaimer cannot dump. */
export interface HeapDumpOutcome {
  ok: boolean;
  error?: string;
  [key: string]: JsonValue | undefined;
}

/**
 * `POST /admin/memory/reclaim?heap_dump=` → the recovery lever for an
 * RSS-driven `507` (#388): asks the allocator to return unused pages, re-samples
 * RSS and recomputes admission. Admin-tier like {@link OxidClient.backup}; never
 * memory-gated. `heap_dump` is `null` unless requested.
 */
export interface AdminMemoryReclaimResponse extends ReclaimOutcome {
  ok: boolean;
  heap_dump: HeapDumpOutcome | null;
}

/**
 * `POST /admin/checkpoint` → force the whole-world checkpoint a deferred import
 * (`?checkpoint=defer`, #490) left pending. `ran: false` when nothing was
 * pending. Admin-tier (`Backup` permission).
 */
export interface AdminCheckpointResponse {
  ok: boolean;
  /** Whether a checkpoint actually ran. */
  ran: boolean;
  elapsed_ms: number;
  /** Whether a deferred bulk import is still waiting for its checkpoint. */
  bulk_checkpoint_pending: boolean;
  /** Whether this call landed a deferred bulk import on disk. */
  bulk_import_landed: boolean;
}

// --- licence (`GET|PUT /license`) ---------------------------------------------

/** The caps of a licence. `null` is unlimited. */
export interface LicenseLimits {
  max_cores: number | null;
  max_nodes: number | null;
  max_entities: number | null;
  max_collections: number | null;
  max_users: number | null;
}

/** Usage against each limit. `null` is not measured. */
export interface LicenseUsage {
  cores: number | null;
  nodes: number | null;
  entities: number | null;
  collections: number | null;
  users: number | null;
}

/** What the licence says about cluster mode, as the server reads it. */
export interface LicenseCluster {
  /** The licence includes cluster mode. Read this, not `features` and `limits`. */
  licensed: boolean;
  /** Most voting members of one cluster. `null` is no cap, and also what a licence without cluster mode carries. */
  max_voters: number | null;
}

/** `GET /license` while a licence is in force, and the body of `PUT /license`. */
export interface LicenseInfo {
  status: "valid" | "grace";
  mode: "licensed";
  /** Licence format version. */
  fmt: number;
  /** Name of the plan that was sold. For display; branch on `features` and `limits`. */
  plan: string;
  customer: string;
  sub: string;
  env: string;
  /** RFC 3339, UTC. */
  expires_at: string;
  /** RFC 3339, UTC. After it the server falls back to the built-in free tier. */
  grace_until: string;
  limits: LicenseLimits;
  features: string[];
  jti: string;
  previous_jti?: string;
  kid: string;
  /** Number of tokens in the licence file. Absent when it holds one. */
  tokens?: number;
  /** Which token, from 1, gave this verdict. Absent when the file holds one. */
  token?: number;
  /** A file path, or `$OXD_LICENSE`. */
  source: string;
  /** Required like `usage` and `restart_required`: these types mirror the spec of the server release they ship with. A server from before this member does not send it. */
  cluster: LicenseCluster;
  usage: LicenseUsage;
  /** The running server was started for another core count than this licence gives; a restart applies it. */
  restart_required: boolean;
}

/**
 * `GET /license` while the server runs on the built-in free tier: no licence, a
 * refused one, or one expired past its grace period. The tier is `FREE`: every
 * feature but `users`, `scoped-tokens` and `cluster`; 1 core, 1 node, 50 000
 * entities, no collections cap, 1 user, 1 connection token.
 * Carries no claim from the licence.
 */
export interface LicenseFree {
  status: "missing" | "invalid" | "expired";
  mode: "free";
  /** Stable token for why the licence was refused. Present only when `invalid`. */
  reason?: string;
  /** The file the server reads its licence from. `null` when it comes from `$OXD_LICENSE`. */
  expected_path: string | null;
  /** The limits of the free tier. */
  limits: LicenseLimits;
  /** The features of the free tier: `["core"]`. */
  features: string[];
  cluster: LicenseCluster;
  usage: LicenseUsage;
  /** The running server was started for another core count than the free tier gives; a restart applies it. */
  restart_required: boolean;
}

/** `GET /license` — discriminate on `mode`. */
export type LicenseResponse = LicenseInfo | LicenseFree;

// --- query statistics (`GET|DELETE /admin/query-stats`) ------------------------

/** Sort order for `queryStats`. Server default: `"total_time"`. */
export type QueryStatsSort = "total_time" | "calls" | "mean_time" | "max_time" | "last_seen" | "errors";

/** Per-call options for `queryStats` — the `limit` / `sort` query params. */
export interface QueryStatsOpts extends RequestOpts {
  /** Cap on `entries`. */
  limit?: number;
  /** An unknown value is a `400`. */
  sort?: QueryStatsSort;
}

/** Per-stage time split of one {@link QueryStatsEntry}. */
export interface QueryStatsStages {
  logical_micros: number;
  vector_micros: number;
  document_micros: number;
  aggregation_micros: number;
}

/** One `pg_stat_statements`-style row: a query SHAPE (literals stripped, vectors elided) and its counters. */
export interface QueryStatsEntry {
  /** Stable hash of `shape`. */
  fingerprint: string;
  /** The normalised OxQL text, e.g. `FIND ?x WHERE ?x IS-A Beer LIMIT ?`. */
  shape: string;
  calls: number;
  errors: number;
  /** Rows returned, summed over `calls`. */
  rows: number;
  total_micros: number;
  mean_micros: number;
  min_micros: number;
  max_micros: number;
  p50_micros: number;
  last_seen_unix_ms: number;
  /** Calls that reached the planner (an error before planning does not). */
  planned_calls: number;
  stages: QueryStatsStages;
}

/**
 * `GET /admin/query-stats?limit=&sort=` → the query-shape table, bounded to
 * `capacity` patterns with LRU eviction (`evicted_total`). In-memory only:
 * `since_unix_ms` is the last reset or boot.
 */
export interface QueryStatsResponse {
  capacity: number;
  /** Patterns currently tracked. */
  tracked: number;
  evicted_total: number;
  since_unix_ms: number;
  /** The sort applied. */
  sort: string;
  entries: QueryStatsEntry[];
}

/** `DELETE /admin/query-stats` → `{ ok, cleared }` — the table is reset. */
export interface QueryStatsResetResponse {
  ok: boolean;
  /** Patterns dropped. */
  cleared: number;
}

// --- runtime configuration (`GET /config`, `POST /config/plan|apply|rollback`, `GET /config/history`) ---

/** The `runtime` block of `GET /config` — the live, runtime-mutable settings. */
export interface ConfigRuntime {
  embedder: {
    provider: string;
    model: string;
    dim: number;
    endpoint?: string;
  };
  /** Per-collection embedder bindings. */
  embedder_bindings: JsonValue[];
  inference: {
    gate: string;
    link_prediction: boolean;
    top_k: number;
  };
  kge: {
    mode: string;
    retrain_after: number;
    model: string;
    dim: number;
    epochs: number;
    collection: string;
  };
}

/**
 * `GET /config` → the running configuration: `mutable_keys` (the dotted keys
 * `configApply` accepts), the live `runtime` values, and the full effective
 * config as `toml` text. Secrets and key-material paths are redacted.
 */
export interface ConfigResponse {
  mutable_keys: string[];
  runtime: ConfigRuntime;
  toml: string;
}

/**
 * `POST /config/plan` / `POST /config/apply` body — dotted keys from
 * `mutable_keys` to their new values (e.g. `{ "inference.top_k": 15 }`).
 */
export interface ConfigChangesRequest {
  changes?: Record<string, JsonValue>;
}

/** One `diff` row of a plan: what `key` would change `from` → `to`. */
export interface ConfigPlanDiffEntry {
  key: string;
  /** `"~"` for a change. */
  sign: string;
  from: JsonValue;
  to: JsonValue;
}

/** A key the plan / apply refused, with the verbatim reason (not runtime-mutable, restart-only, …). */
export interface ConfigRejectedKey {
  key: string;
  reason: string;
}

/**
 * `POST /config/plan` → a dry run: the `diff` the changes would make, the
 * `rejected` keys, and whether the result is `consistent` (`violations`).
 * Never mutates.
 */
export interface ConfigPlanResponse {
  consistent: boolean;
  diff: ConfigPlanDiffEntry[];
  rejected: ConfigRejectedKey[];
  violations: JsonValue[];
}

/** One per-key outcome of an apply / rollback; `applied: false` carries the `reason`. */
export interface ConfigApplyResult {
  key: string;
  applied: boolean;
  from?: JsonValue;
  to?: JsonValue;
  reason?: string;
}

/**
 * `POST /config/apply` → applies the changes to the RUNNING server
 * (process-only — edit `oxd.toml` to persist) and records a new `revision`.
 * `applied` is `false` whenever any key could not be applied; an invalid
 * resulting config is reverted and reported under `results`.
 */
export interface ConfigApplyResponse {
  applied: boolean;
  consistent: boolean;
  note: string;
  results: ConfigApplyResult[];
  revision: number;
  schema_version: { config: number };
  violations: JsonValue[];
}

/** Per-call options for `configHistory` — the `limit` query param. */
export interface ConfigHistoryOpts extends RequestOpts {
  /** Newest-first cap on `revisions`. */
  limit?: number;
}

/** One recorded reload in `GET /config/history`. */
export interface ConfigRevision {
  revision: number;
  /** `"applied"` | … */
  outcome: string;
  /** `"startup"` | `"http"` | … */
  source: string;
  schema_version: number;
  changes: ConfigApplyResult[];
  /** The full config snapshot at this revision, redacted like `GET /config`. */
  toml: string;
  ts_unix: number;
}

/**
 * `GET /config/history?limit=` → the bounded, **in-memory** reload ring
 * (`durable: false`; starts empty at every restart, `cap` revisions retained).
 */
export interface ConfigHistoryResponse {
  cap: number;
  current: number;
  oldest: number;
  retained: number;
  durable: boolean;
  note: string;
  revisions: ConfigRevision[];
}

/** `POST /config/rollback` body — the `revision` (from `configHistory`) to return to. */
export interface ConfigRollbackRequest {
  revision: number;
}

/**
 * `POST /config/rollback` → always **200**. `rolled_back: true` when every
 * differing key was reverted (recorded as a NEW `revision`); `false` with a
 * `reason` when the target is not in the ring, or with per-key `results` when
 * a restart-required key could not take effect. `manual` lists keys that need
 * an operator.
 */
export interface ConfigRollbackResponse {
  applied: boolean;
  rolled_back: boolean;
  current: number;
  oldest: number;
  target_revision: number;
  results: ConfigApplyResult[];
  reason?: string;
  revision?: number;
  consistent?: boolean;
  note?: string;
  manual?: JsonValue[];
  violations?: JsonValue[];
}

/**
 * Backup file format (snapimport-00, server ≥ 0.9.6). `"legacy"` = the
 * single-file checkpoint (cannot carry paged documents or KGE models);
 * `"bundle"` = a full-fidelity `.oxdb-bundle` tar (loses nothing).
 */
export type BackupFormat = "legacy" | "bundle";

/**
 * `POST /backup` body. `name` is a plain filename sandboxed under
 * `<data_dir>/backups/` — not a path (no `/`, no `..`, not absolute).
 */
export interface BackupRequest {
  name: string;
  /**
   * Accept a **lossy** legacy backup. When the database holds paged documents
   * or KGE models that a single-file backup cannot capture and this is not
   * `true`, the server refuses with **422 `BACKUP_WOULD_LOSE_DATA`**
   * (`OxidHttpError`). Default `false`. Ignored for `format: "bundle"`.
   */
  allow_partial?: boolean;
  /** Omitted ⇒ `"legacy"`. */
  format?: BackupFormat;
}

/**
 * `POST /backup` → `{ ok, name, format, size, timestamp, … }`. A `"legacy"`
 * backup carries `partial` + `dropped`; a `"bundle"` backup carries the bundle
 * manifest's `profile` + `includes` instead.
 */
export interface BackupResponse {
  ok: boolean;
  name: string;
  /** Server ≥ 0.9.6. */
  format?: BackupFormat;
  /** Backup size in bytes. */
  size: number;
  /** MVCC commit timestamp reflected by the backup. */
  timestamp: number;
  /** Legacy only: `true` when data categories were dropped (`allow_partial`). */
  partial?: boolean;
  /** Legacy only: the dropped categories (e.g. `"paged documents"`, `"KGE models"`). */
  dropped?: string[];
  /** Bundle only: the bundle profile name. */
  profile?: string;
  /** Bundle only: the files included in the bundle. */
  includes?: string[];
}

// --- online maintenance (`POST /admin/compact`, `POST /admin/reset`) --------

/**
 * `POST /admin/compact` → before/after size of the paged document store and
 * the bytes reclaimed. `compacted: false` with `null` sizes for an in-memory /
 * non-paged database (nothing on disk to compact).
 */
export interface AdminCompactResponse {
  ok: boolean;
  compacted: boolean;
  before_bytes: number | null;
  after_bytes: number | null;
  reclaimed_bytes: number;
}

/**
 * `POST /admin/reset` body — **tagged** union on `scope` (ux-04):
 *   - `{ scope: "collection", collection }` — empty one collection's documents;
 *   - `{ scope: "individuals" }` — clear all data (ABox + documents), keep the TBox;
 *   - `{ scope: "database" }` — reset to a pristine empty database.
 */
export type AdminResetRequest =
  | { scope: "database" }
  | { scope: "individuals" }
  | { scope: "collection"; collection: string };

/** What `POST /admin/reset` did, per scope. */
export type AdminResetSummary =
  | { scope: "database"; ontology_cleared: boolean; collections_dropped: boolean }
  | { scope: "individuals"; individuals_deleted: number; documents_deleted: number }
  | { scope: "collection"; collection: string; documents_deleted: number };

/** `POST /admin/reset` → `{ ok, summary }`. */
export interface AdminResetResponse {
  ok: boolean;
  summary: AdminResetSummary;
}

// --- whole-database bundle export / import (snapimport-01, ≥ 0.9.6) ---------

/**
 * How the server restarts after `POST /admin/import` stages the bundle:
 * `"exec"` (default on Unix — the process re-execs itself), `"exit"` (exit 0
 * for a supervisor / Docker / systemd to restart), or `"manual"` (stage only;
 * the operator restarts by hand and the restore is applied on the next boot).
 */
export type AdminImportRestart = "exec" | "exit" | "manual";

/** Query options for `adminImport` (`POST /admin/import`). */
export interface AdminImportOpts {
  /** Restart mode after staging. Server default: `"exec"`. */
  restart?: AdminImportRestart;
  /** Keep the destination's own `oxd.embedder.secret`. Server default: `true`. */
  keep_secret?: boolean;
}

/**
 * `POST /admin/import` → **202 Accepted**: the bundle is validated and staged;
 * the restore is applied when the server restarts (per `restart`). Typed
 * errors: `409 IN_MEMORY_NO_IMPORT` (no `--data-dir`), `409
 * RESTORE_ALREADY_STAGED`, `400` for a corrupt / non-bundle body.
 */
export interface AdminImportResponse {
  ok: boolean;
  staged: boolean;
  restart: AdminImportRestart;
  bundle: {
    /** On-disk format version (`OXDB_VERSION`, an integer). */
    oxdb_version: number;
    profile: string;
    includes: string[];
  };
}
