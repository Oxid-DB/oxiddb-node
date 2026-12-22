/**
 * #1610 — `replaceDocument` is the AUTOCOMMIT document replace: `PUT
 * /documents/{c}/{iri}` with NO `?txn=`. `apidx-07` lifted that route out of
 * txn-only on the server and the capability never reached the clients, so a
 * caller paid a 3-round-trip transaction (begin, PUT, commit) for what the
 * server does in one.
 *
 * The load-bearing assertion below is the EMPTY query string. A test that
 * checked only the method and the path would pass for the txn-scoped
 * `Transaction.updateDocument` too — and that is precisely the method that
 * already existed, so it would pin nothing about the gap this closes.
 *
 * The live wire behaviour these mocks mirror was verified against `oxd`
 * 0.9.21: a no-`?txn=` PUT returns 204, the new value is readable immediately
 * and survives a server restart, and an absent id is a 404 that creates
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OxidClient, OxidHttpError } from "../../src/index.js";

interface Captured {
  url: string;
  method: string;
  body: string | undefined;
}

let calls: Captured[];

function mockFetch(response: () => Response = () => new Response(null, { status: 204 })) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const i = (init ?? {}) as RequestInit;
    calls.push({
      url: String(url),
      method: i.method ?? "GET",
      body: typeof i.body === "string" ? i.body : undefined,
    });
    return Promise.resolve(response());
  });
}

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  vi.restoreAllMocks();
});

const client = () => new OxidClient({ baseUrl: "http://oxd.test" });

describe("replaceDocument (autocommit) — #1610", () => {
  it("PUTs /documents/{c}/{iri} with NO ?txn=", async () => {
    mockFetch();
    await client().replaceDocument("docs", "docs#1", { name: "after", n: 2 });

    const call = calls[0]!;
    const url = new URL(call.url);
    expect(call.method).toBe("PUT");
    expect(url.pathname).toBe("/documents/docs/docs%231");
    // THE assertion. With a `txn` param this would be the txn-scoped method
    // that already existed, and the 3-round-trip cost would be unchanged.
    expect(url.search).toBe("");
    expect(url.searchParams.get("txn")).toBeNull();
  });

  it("sends the replacement document verbatim — no envelope, no injected _iri", async () => {
    mockFetch();
    await client().replaceDocument("docs", "docs#1", { name: "after", n: 2 });

    const body = JSON.parse(calls[0]!.body!) as Record<string, unknown>;
    expect(body).toEqual({ name: "after", n: 2 });
    // The path segment is the identity; a body `_iri` that disagreed would be
    // a 400 server-side, so the client must never add one.
    expect(body).not.toHaveProperty("_iri");
  });

  it("is a replace, NOT an upsert: an absent document is a 404", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ error: "document 'nope' not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
    );
    await expect(client().replaceDocument("docs", "nope", { a: 1 })).rejects.toBeInstanceOf(
      OxidHttpError,
    );
  });

  it("the txn-scoped twin still sends ?txn= — the two differ on exactly that axis", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
      const i = (init ?? {}) as RequestInit;
      calls.push({
        url: String(url),
        method: i.method ?? "GET",
        body: typeof i.body === "string" ? i.body : undefined,
      });
      if (String(url).endsWith("/txn")) {
        return Promise.resolve(
          new Response(JSON.stringify({ txn_id: 7 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const c = client();
    await c.replaceDocument("docs", "d1", { a: 1 });
    const txn = await c.begin();
    await txn.updateDocument("docs", "d1", { a: 2 });

    const puts = calls.filter((x) => x.method === "PUT").map((x) => new URL(x.url).search);
    expect(puts).toEqual(["", "?txn=7"]);
  });
});
