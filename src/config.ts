/**
 * Client configuration. The same logical option set + defaults is shared across
 * all three Oxid-DB SDKs (sdk-00 §4.1); names follow each language's idiom.
 */

/**
 * SDK version, surfaced in the default User-Agent. Tracks the `oxd-server`
 * minor it is tested against (the SDK is pinned to the exact server version,
 * pre-1.0); keep this in lockstep with the workspace version in `Cargo.toml`.
 */
export const SDK_VERSION = "0.9.24";

/** Per-call overrides accepted by every endpoint method. */
export interface RequestOpts {
  /** Cancel the request. Caller-driven aborts are terminal (never retried). */
  signal?: AbortSignal;
  /** Override `config.timeout` (ms) for this call only. Ignored for streaming endpoints. */
  timeout?: number;
  /** Extra request headers. `Authorization` is always set from `config.auth` and cannot be overridden. */
  headers?: Record<string, string>;
}

/**
 * A structured debug record emitted per request when `debug` is set.
 * The auth token is never included (sdk-00 §4.2 / §4.7).
 */
export interface DebugRecord {
  method: string;
  url: string;
  status?: number;
  latencyMs: number;
  attempts: number;
  errorClass?: string;
}

export interface OxidConfig {
  /** Base URL of the running oxd-server. Default: "http://127.0.0.1:7878". */
  baseUrl: string;
  /** Overall per-request timeout in milliseconds (suspended for streaming endpoints). Default: 30_000. */
  timeout: number;
  /**
   * Between-chunk read timeout in milliseconds, applied to the streaming
   * endpoints (`/export`, `/documents/{collection}/_export`) in place of the
   * overall `timeout` (sdk-00 §4.4c). Default: 30_000.
   */
  chunkTimeout: number;
  /** Optional bearer token. Sent as `Authorization: Bearer <token>`; never logged. */
  auth?: string;
  /**
   * Retry count for transient failures (5xx + network) on idempotent methods
   * only (GET/HEAD/PUT/DELETE). POST is never retried — it is not idempotent
   * without a server-honored idempotency key (sdk-00 §4.4b). Default: 2.
   */
  retries: number;
  /**
   * How many times a `429` (the server's per-IP rate limiter) is auto-retried
   * after honoring the `Retry-After` hint. This is a SEPARATE budget from
   * {@link retries} and applies to ALL methods (including POST): a rate-limited
   * request is rejected before the handler runs, so it never executed and is
   * safe to replay. Default: 4. Set `0` to surface a `429` immediately.
   */
  rateLimitRetries: number;
  /** User-Agent header. Default: `@oxiddb/node/<version>`. */
  userAgent: string;
  /** Optional debug sink. Off by default; never receives request bodies or tokens. */
  debug?: (record: DebugRecord) => void;
}

export const DEFAULT_CONFIG: OxidConfig = {
  baseUrl: "http://127.0.0.1:7878",
  timeout: 30_000,
  chunkTimeout: 30_000,
  retries: 2,
  rateLimitRetries: 4,
  userAgent: `@oxiddb/node/${SDK_VERSION}`,
};

/** Merge user-supplied config over the defaults, normalizing `baseUrl`. */
export function resolveConfig(config?: Partial<OxidConfig>): OxidConfig {
  const merged = { ...DEFAULT_CONFIG, ...config };
  // Strip a single trailing slash so path joins are unambiguous.
  merged.baseUrl = merged.baseUrl.replace(/\/+$/, "");
  return merged;
}
