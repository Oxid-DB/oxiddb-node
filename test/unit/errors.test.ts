import { describe, expect, it } from "vitest";
import {
  OxidError,
  OxidHttpError,
  OxidNetworkError,
  OxidDecodeError,
} from "../../src/index.js";

describe("error classes", () => {
  it("OxidHttpError carries status, code, parsed body, and raw body", () => {
    const e = new OxidHttpError(404, '{"error":"nope","code":"NOT_FOUND"}', {
      error: "nope",
      code: "NOT_FOUND",
    });
    expect(e.status).toBe(404);
    expect(e.code).toBe("NOT_FOUND");
    expect(e.body?.error).toBe("nope");
    expect(e.rawBody).toContain("nope");
    expect(e.message).toMatch(/404/);
  });

  it("OxidHttpError tolerates a non-JSON body (e.g. a 413 from the body-limit layer)", () => {
    const e = new OxidHttpError(413, "Payload Too Large");
    expect(e.status).toBe(413);
    expect(e.code).toBeUndefined();
    expect(e.body).toBeUndefined();
    expect(e.rawBody).toBe("Payload Too Large");
    expect(e.retryAfterSeconds).toBeUndefined(); // only a 429 carries a Retry-After
  });

  it("OxidHttpError carries retryAfterSeconds on a 429 (undefined otherwise)", () => {
    const rl = new OxidHttpError(
      429,
      '{"error":"too many attempts; retry in 2s","code":"TOO_MANY_REQUESTS"}',
      { error: "too many attempts; retry in 2s", code: "TOO_MANY_REQUESTS" },
      2,
    );
    expect(rl.status).toBe(429);
    expect(rl.code).toBe("TOO_MANY_REQUESTS");
    expect(rl.retryAfterSeconds).toBe(2);

    const notFound = new OxidHttpError(404, '{"error":"nope","code":"NOT_FOUND"}', {
      error: "nope",
      code: "NOT_FOUND",
    });
    expect(notFound.retryAfterSeconds).toBeUndefined();
  });

  it("all error classes extend OxidError and carry their own name", () => {
    for (const e of [
      new OxidNetworkError("net"),
      new OxidHttpError(500, "x"),
      new OxidDecodeError("decode", "raw"),
    ]) {
      expect(e).toBeInstanceOf(OxidError);
      expect(e).toBeInstanceOf(Error);
      expect(e.name).toBe(e.constructor.name);
    }
  });

  it("OxidDecodeError keeps the raw body for debugging", () => {
    const e = new OxidDecodeError("bad shape", "<html>not json</html>");
    expect(e.rawBody).toBe("<html>not json</html>");
  });
});
