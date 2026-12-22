import { afterEach, describe, expect, it, vi } from "vitest";
import { Transport } from "../../src/transport.js";
import { resolveConfig } from "../../src/config.js";
import { OxidHttpError, OxidNetworkError, OxidDecodeError } from "../../src/errors.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function transport(overrides = {}) {
  return new Transport(resolveConfig({ baseUrl: "http://oxd.test", retries: 2, ...overrides }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("retry policy (sdk-00 §4.4b)", () => {
  it("retries 5xx on GET up to config.retries, then throws", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 503));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + 2 retries
  });

  it("does NOT retry POST on 5xx (record exactly one attempt)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ error: "boom", code: "INTERNAL" }, 503));
    await expect(transport().requestJson("POST", "/x", { json: {} })).rejects.toBeInstanceOf(OxidHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT retry 4xx", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ error: "bad", code: "BAD_REQUEST" }, 400));
    await expect(transport().requestJson("GET", "/x")).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a network error on GET then succeeds", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("ECONNRESET"))
      .mockRejectedValueOnce(new TypeError("ECONNRESET"))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("GET", "/x");
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry POST on a network error", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("ECONNRESET"));
    await expect(transport().requestJson("POST", "/x", { json: {} })).rejects.toBeInstanceOf(OxidNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

function tooManyResponse(opts: { retryAfter?: string; body?: string } = {}): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.retryAfter !== undefined) headers["retry-after"] = opts.retryAfter;
  const body =
    opts.body ?? JSON.stringify({ error: "too many attempts; retry in 1s", code: "TOO_MANY_REQUESTS" });
  return new Response(body, { status: 429, headers });
}

describe("rate limit (429) honoring — mirrors the Go reference", () => {
  it("auto-retries a 429 (Retry-After: 0) twice then succeeds — exactly 3 attempts", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(tooManyResponse({ retryAfter: "0" }))
      .mockResolvedValueOnce(tooManyResponse({ retryAfter: "0" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("GET", "/x");
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries a 429 on POST then succeeds — proves POST IS retried on 429 (2 attempts)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(tooManyResponse({ retryAfter: "0" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const out = await transport().requestJson<{ ok: boolean }>("POST", "/x", { json: {} });
    expect(out.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces a 429 immediately when rateLimitRetries = 0, carrying retryAfterSeconds from the header", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(tooManyResponse({ retryAfter: "2" }));
    const err = await catchError(() => transport({ rateLimitRetries: 0 }).requestJson("GET", "/x"));
    expect(err).toBeInstanceOf(OxidHttpError);
    expect((err as OxidHttpError).status).toBe(429);
    expect((err as OxidHttpError).retryAfterSeconds).toBe(2);
  });

  it("falls back to the body 'retry in Ns' hint when no Retry-After header is present", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      tooManyResponse({
        body: JSON.stringify({ error: "too many attempts; retry in 3s", code: "TOO_MANY_REQUESTS" }),
      }),
    );
    await expect(
      transport({ rateLimitRetries: 0 }).requestJson("GET", "/x"),
    ).rejects.toMatchObject({ status: 429, retryAfterSeconds: 3 });
  });
});

/** Run `fn`, returning the thrown error (or undefined if it resolved). */
async function catchError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return undefined;
  } catch (e) {
    return e;
  }
}

describe("timeout + cancellation", () => {
  it("aborts after config.timeout and raises OxidNetworkError", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const signal = (init as RequestInit)?.signal as AbortSignal | undefined;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    const t = transport({ timeout: 50, retries: 0 });
    await expect(t.requestJson("GET", "/slow")).rejects.toThrowError(/timed out/);
  });

  it("never retries a caller-aborted request", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const signal = (init as RequestInit)?.signal as AbortSignal | undefined;
      if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
      return Promise.resolve(jsonResponse({}));
    });
    await expect(
      transport().requestJson("GET", "/x", { opts: { signal: controller.signal } }),
    ).rejects.toBeInstanceOf(OxidNetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("acceptStatuses (the /ready 503 path)", () => {
  it("returns the body for an accepted non-2xx and does not retry", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ status: "not_ready" }, 503));
    const out = await transport().requestJson<{ status: string }>("GET", "/ready", {
      acceptStatuses: [503],
    });
    expect(out.status).toBe("not_ready");
    expect(fetchMock).toHaveBeenCalledTimes(1); // 503 accepted => no retry
  });
});

describe("decoding", () => {
  it("throws OxidDecodeError on a non-JSON 200 body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not json", { status: 200 }));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidDecodeError);
  });

  it("throws OxidDecodeError on an empty body where JSON is expected", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 200 }));
    await expect(transport().requestJson("GET", "/x")).rejects.toBeInstanceOf(OxidDecodeError);
  });
});
