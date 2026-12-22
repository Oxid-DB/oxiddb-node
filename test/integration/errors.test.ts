import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient, OxidHttpError, OxidNetworkError } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
  db = new OxidClient({ baseUrl: server.url });
});
afterAll(async () => {
  await server?.stop();
});

describe("error mapping (sdk-00 §8.2)", () => {
  it("404 NOT_FOUND for a missing individual", async () => {
    await expect(db.individual("DoesNotExist")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  it("400 for invalid OxQL (BAD_REQUEST or QUERY_ERROR)", async () => {
    try {
      await db.query({ query: "this is not OxQL at all" });
      throw new Error("expected the query to fail");
    } catch (e) {
      expect(e).toBeInstanceOf(OxidHttpError);
      const err = e as OxidHttpError;
      expect(err.status).toBe(400);
      expect(["BAD_REQUEST", "QUERY_ERROR"]).toContain(err.code);
    }
  });

  it("rejects a request body over the 32 MiB server cap", async () => {
    // ~34 MB of valid JSON — over the server's 32 MiB default body cap
    // ([server.limits].max_body_mb, raised 2 -> 32 MiB in ING-2), so the
    // RequestBodyLimitLayer rejects it. The server returns a clean 413 (curl
    // observes it), but Node's fetch resets mid-upload on a multi-MB body and
    // may surface a connection error instead. Both are valid "too large"
    // rejections; if it IS an HTTP error it's 413.
    const huge = "x".repeat(34_000_000);
    try {
      await db.insertBatch({ entities: [{ iri: "Big", class: "Beer", text: huge }] });
      throw new Error("expected the oversized request to be rejected");
    } catch (e) {
      if (e instanceof OxidHttpError) {
        expect(e.status).toBe(413);
      } else {
        expect(e).toBeInstanceOf(OxidNetworkError);
      }
    }
  });
});
