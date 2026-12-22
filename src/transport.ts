import { Readable } from "node:stream";
import type { OxidConfig, RequestOpts } from "./config.js";
import {
  OxidDecodeError,
  OxidHttpError,
  OxidNetworkError,
  type OxidErrorBody,
} from "./errors.js";

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Methods safe to retry on transient failure (sdk-00 §4.4b). POST is excluded;
 * PATCH is also excluded (not auto-retried) even though `PATCH /collections/{name}`
 * happens to be idempotent — the general PATCH contract is not.
 */
const IDEMPOTENT: ReadonlySet<HttpMethod> = new Set(["GET", "HEAD", "PUT", "DELETE"]);

/** How a request body is encoded. */
interface SendBody {
  /** JSON value — `JSON.stringify`'d with `Content-Type: application/json`. */
  json?: unknown;
  /**
   * Raw body — sent verbatim, bypassing JSON encode: a `string` (CSV / OWL /
   * NDJSON) or bytes (`Uint8Array` / `Buffer`, e.g. an `.oxdb-bundle`).
   */
  raw?: string | Uint8Array;
  /** Content-Type for a `raw` body. Defaults to `text/plain; charset=utf-8`. */
  contentType?: string;
}

interface SendArgs extends SendBody {
  opts?: RequestOpts;
  /** Streaming response: suspend the overall timeout, apply `chunkTimeout` per read. */
  stream?: boolean;
  /**
   * Non-2xx statuses to treat as a successful, parseable response rather than
   * an error — and never retry. Used by `ready()`, where a `503` carries the
   * not-ready JSON body (`/ready` returns 503 until the DB is classified,
   * `lib.rs:184`), not a transient failure.
   */
  acceptStatuses?: readonly number[];
}

/**
 * Transport: one fetch wrapper shared by every endpoint method. Owns auth,
 * timeout, retry (idempotent-only), error parsing, and the streaming-timeout
 * swap. The endpoint methods on {@link OxidClient} are thin callers of this.
 */
export class Transport {
  constructor(private readonly config: OxidConfig) {}

  /** Issue a request and decode the JSON body into `T`. */
  async requestJson<T>(method: HttpMethod, path: string, args: SendArgs = {}): Promise<T> {
    const res = await this.execute(method, path, args);
    const text = await res.text();
    if (text.length === 0) {
      // A 200 with an empty body where JSON was expected is a contract break.
      throw new OxidDecodeError(`expected JSON body from ${method} ${path}, got empty response`, text);
    }
    try {
      return JSON.parse(text) as T;
    } catch (e) {
      throw new OxidDecodeError(
        `failed to parse JSON from ${method} ${path}: ${(e as Error).message}`,
        text,
        e,
      );
    }
  }

  /** Issue a request and return the raw text body (used by `/metrics`). */
  async requestText(method: HttpMethod, path: string, args: SendArgs = {}): Promise<string> {
    const res = await this.execute(method, path, args);
    return res.text();
  }

  /** Issue a request and discard the body — used by 204 / fire-and-forget endpoints. */
  async requestVoid(method: HttpMethod, path: string, args: SendArgs = {}): Promise<void> {
    const res = await this.execute(method, path, args);
    // Drain/close the body so the socket can be reused.
    await res.body?.cancel().catch(() => undefined);
  }

  /**
   * Issue a request and return its body as a Node `Readable` (used by the two
   * export endpoints). The overall timeout is suspended; a per-read
   * `chunkTimeout` is applied instead (sdk-00 §4.4c).
   */
  async requestStream(method: HttpMethod, path: string, args: SendArgs = {}): Promise<Readable> {
    const res = await this.execute(method, path, { ...args, stream: true });
    if (!res.body) {
      throw new OxidDecodeError(`expected a streaming body from ${method} ${path}, got none`, "");
    }
    const node = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    return withChunkTimeout(node, this.config.chunkTimeout);
  }

  // --- internals -----------------------------------------------------------

  /**
   * Perform the request with two independent retry budgets, timeout, and error
   * mapping. Transient failures (5xx + network) are retried on idempotent
   * methods only; a `429` (the per-IP rate limiter) is retried on ALL methods
   * after honoring `Retry-After` — a rate-limited request is rejected before the
   * handler runs, so it never executed and is safe to replay. Returns a 2xx
   * `Response`; throws {@link OxidHttpError} on a non-2xx and
   * {@link OxidNetworkError} on transport failure.
   */
  private async execute(method: HttpMethod, path: string, args: SendArgs): Promise<Response> {
    const url = this.config.baseUrl + path;
    const init = this.buildInit(method, args);
    // Transient (5xx / network) retries: idempotent methods only.
    const maxTransientAttempts = IDEMPOTENT.has(method) ? this.config.retries + 1 : 1;
    // Rate-limit (429) retries: ALL methods — a SEPARATE budget.
    let rlLeft = this.config.rateLimitRetries;
    const start = Date.now();

    let attempt = 0; // total attempts across both budgets (for telemetry)
    let transientAttempt = 0; // attempts charged to the transient budget (drives backoff)
    for (;;) {
      attempt++;
      transientAttempt++;
      const transientLeft = maxTransientAttempts - transientAttempt;
      let res: Response | undefined;
      let errorClass: string | undefined;
      try {
        res = await this.sendOnce(url, init, args);
      } catch (e) {
        errorClass = (e as Error).name;
        // A caller-driven abort is terminal — never retry it.
        if (args.opts?.signal?.aborted) {
          this.emit(method, url, undefined, start, attempt, errorClass);
          throw e;
        }
        if (transientLeft > 0) {
          await sleep(backoffMs(transientAttempt));
          continue;
        }
        this.emit(method, url, undefined, start, attempt, errorClass);
        throw e;
      }

      const accepted = res.ok || (args.acceptStatuses?.includes(res.status) ?? false);

      // 429: honor Retry-After and retry (all methods — pre-handler rejection).
      // A separate budget from transient retries; POST is retried here.
      if (!accepted && res.status === 429) {
        const err = await toHttpError(res); // reads the body + parses Retry-After
        if (rlLeft > 0) {
          rlLeft--;
          transientAttempt--; // a 429 wait is not charged to the transient budget
          const waitMs = rateLimitWaitMs(err.retryAfterSeconds);
          const cancelled = await abortableSleep(waitMs, args.opts?.signal);
          if (!cancelled) continue;
          // Caller aborted while waiting out the limit — fall through and surface
          // the 429 (with its retryAfterSeconds) rather than spin.
        }
        this.emit(method, url, res.status, start, attempt, err.name);
        throw err;
      }

      // Retry transient 5xx on idempotent methods (unless explicitly accepted).
      if (!accepted && res.status >= 500 && transientLeft > 0) {
        await res.body?.cancel().catch(() => undefined);
        await sleep(backoffMs(transientAttempt));
        continue;
      }

      if (!accepted) {
        const err = await toHttpError(res);
        this.emit(method, url, res.status, start, attempt, err.name);
        throw err;
      }

      this.emit(method, url, res.status, start, attempt, undefined);
      return res;
    }
  }

  /** A single fetch attempt, with timeout + signal composition and error wrapping. */
  private async sendOnce(url: string, init: RequestInit, args: SendArgs): Promise<Response> {
    const controller = new AbortController();
    const composed = composeSignal(controller.signal, args.opts?.signal);

    // Streaming endpoints suspend the overall timeout (sdk-00 §4.4c).
    const budget = args.stream ? undefined : (args.opts?.timeout ?? this.config.timeout);
    let timedOut = false;
    const timer =
      budget !== undefined
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, budget)
        : undefined;

    try {
      return await fetch(url, { ...init, signal: composed });
    } catch (e) {
      if (timedOut) {
        throw new OxidNetworkError(`request to ${url} timed out after ${budget}ms`, e);
      }
      if (args.opts?.signal?.aborted) {
        throw new OxidNetworkError(`request to ${url} aborted by caller`, e);
      }
      throw new OxidNetworkError(`network error contacting ${url}: ${(e as Error).message}`, e);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Build the fetch `RequestInit` — headers, body encoding, auth. */
  private buildInit(method: HttpMethod, args: SendArgs): RequestInit {
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.config.userAgent,
      ...args.opts?.headers,
    };
    if (this.config.auth) {
      // Composed last so a caller can never override it from opts.headers,
      // and never logged (see `emit`).
      headers["authorization"] = `Bearer ${this.config.auth}`;
    }

    let body: string | Uint8Array | undefined;
    if (args.json !== undefined) {
      body = JSON.stringify(args.json);
      headers["content-type"] = "application/json";
    } else if (args.raw !== undefined) {
      body = args.raw;
      headers["content-type"] = args.contentType ?? "text/plain; charset=utf-8";
    }

    return { method, headers, body };
  }

  private emit(
    method: string,
    url: string,
    status: number | undefined,
    start: number,
    attempts: number,
    errorClass: string | undefined,
  ): void {
    if (!this.config.debug) return;
    this.config.debug({
      method,
      url, // never carries the token; auth lives only in the header
      status,
      latencyMs: Date.now() - start,
      attempts,
      errorClass,
    });
  }
}

/** Parse a non-2xx response into an {@link OxidHttpError}, tolerating non-JSON bodies. */
async function toHttpError(res: Response): Promise<OxidHttpError> {
  const text = await res.text().catch(() => "");
  let parsed: OxidErrorBody | undefined;
  if (text.length > 0) {
    try {
      const obj = JSON.parse(text) as unknown;
      if (obj && typeof obj === "object" && "error" in obj && "code" in obj) {
        parsed = obj as OxidErrorBody;
      }
    } catch {
      // e.g. the axum body-limit layer returns 413 with a plain-text body.
    }
  }
  // Only a 429 carries a Retry-After hint; leave it undefined otherwise.
  const retryAfterSeconds =
    res.status === 429 ? parseRetryAfterSeconds(res.headers.get("retry-after"), text) : undefined;
  return new OxidHttpError(res.status, text, parsed, retryAfterSeconds);
}

/**
 * The longest a single 429 backoff will block (ms), so a wedged limiter (or a
 * hostile `Retry-After`) can't stall a request indefinitely; the
 * `rateLimitRetries` budget bounds the number of waits.
 */
const MAX_RATE_LIMIT_WAIT_MS = 30_000;

const RETRY_IN_RE = /retry in (\d+)s/;

/**
 * Resolve the 429 backoff, in whole seconds, mirroring the server: the
 * `Retry-After` header (integer seconds, what oxd-server sends) first, else the
 * body's `retry in Ns` hint, else `1`. The value in seconds is what surfaces on
 * {@link OxidHttpError.retryAfterSeconds}; the wait is clamped separately (see
 * {@link rateLimitWaitMs}).
 */
function parseRetryAfterSeconds(header: string | null, body: string): number {
  if (header) {
    // oxd-server sends integer seconds (not an HTTP-date).
    const secs = Number.parseInt(header.trim(), 10);
    if (Number.isFinite(secs)) return secs;
  }
  const m = RETRY_IN_RE.exec(body);
  if (m) {
    const secs = Number.parseInt(m[1]!, 10);
    if (Number.isFinite(secs)) return secs;
  }
  return 1;
}

/** Clamp a parsed Retry-After (seconds) to a sleep budget in `[0, 30_000]` ms. */
function rateLimitWaitMs(retryAfterSeconds: number | undefined): number {
  const ms = (retryAfterSeconds ?? 1) * 1000;
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.min(ms, MAX_RATE_LIMIT_WAIT_MS);
}

/**
 * Sleep `ms`, but resolve early (returning `true`) if `signal` aborts first —
 * the timer is raced against the caller's `AbortSignal`/timeout so a 429 wait
 * never blocks past cancellation. Returns `false` when the full sleep elapsed.
 */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false);
  if (signal?.aborted) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Compose an internal abort signal with an optional caller signal. */
function composeSignal(internal: AbortSignal, caller?: AbortSignal): AbortSignal {
  if (!caller) return internal;
  // Node 20.3+ / 25 has AbortSignal.any.
  return AbortSignal.any([internal, caller]);
}

/**
 * Guard a Node `Readable` with a between-chunk timeout: if no data arrives
 * within `ms`, destroy the stream with a timeout error. The timer is rearmed on
 * every chunk, so a slow-but-progressing consumer never trips it.
 */
function withChunkTimeout(stream: Readable, ms: number): Readable {
  if (!Number.isFinite(ms) || ms <= 0) return stream;
  let timer: NodeJS.Timeout | undefined;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stream.destroy(new OxidNetworkError(`stream stalled: no data for ${ms}ms`));
    }, ms);
  };
  const clear = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  arm();
  stream.on("data", arm);
  stream.on("end", clear);
  stream.on("close", clear);
  stream.on("error", clear);
  return stream;
}

function backoffMs(attempt: number): number {
  // 100ms * 2^(attempt-1) + up to 100ms jitter (sdk-00 §4.4b).
  const base = 100 * 2 ** (attempt - 1);
  return base + Math.floor(Math.random() * 100);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
