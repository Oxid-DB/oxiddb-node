/** `GET /health` → `{ "status": "ok" }` (always 200). */
export interface HealthResponse {
  status: string;
}

/**
 * `GET /health/live` and `GET /health/query` → `{ healthy }`: **200** when the
 * database can be reached (`live`: the read lock is acquirable) / can serve a
 * neutral read end-to-end (`query`), **503** `{ healthy: false }` when the
 * probe's own 2 s bound expires. The SDK returns the 503 body rather than
 * throwing (like `ready`). Public / unauthenticated and never load-shed.
 */
export interface HealthProbeResponse {
  healthy: boolean;
}

export interface ReadyChecks {
  database_loaded: boolean;
  classification_current: boolean;
  consistent: boolean;
  classes: number;
  individuals: number;
  /** Per-collection vector counts, keyed by collection name. */
  collections: Record<string, { vectors: number; dimension: number }>;
  /** Memory-governor snapshot (fable-02; server ≥ 0.9.6). */
  memory?: ReadyMemoryCheck;
}

/** The `checks.memory` block of `GET /ready` (server ≥ 0.9.6). */
export interface ReadyMemoryCheck {
  /** `"ok"` | `"soft"` | `"hard"` — see `AdmissionState`. */
  admission_state: string;
  /** `null` when no budget is configured. */
  budget_bytes: number | null;
  estimated_bytes: number;
  /** Real process RSS (anonymous); 0 where unavailable (non-Linux). */
  rss_bytes: number;
  /** `"estimate"` | `"rss"` — which figure drives admission (server ≥ 0.9.7). */
  admission_driver?: string;
}

/**
 * `GET /ready` → readiness with subsystem checks.
 *
 * Returns **200** when `status === "ready"` and **503** when `"not_ready"`.
 * `ready` is true only once the DB has been classified (`lib.rs:184`), so a
 * fresh DB reports `not_ready`/503 until a `classify()` call. The SDK surfaces
 * the 503 body rather than throwing.
 */
export interface ReadyResponse {
  status: "ready" | "not_ready";
  checks: ReadyChecks;
  uptime_seconds: number;
  version: string;
  /** What the licence lets the server do. Absent on servers without licensing. */
  licence_mode?: "licensed" | "free";
}
