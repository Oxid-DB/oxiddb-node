import { afterEach, describe, expect, it, vi } from "vitest";
import { paginate, OxidDecodeError } from "../../src/index.js";
import { OxidClient } from "../../src/index.js";
import type { QueryRequest, QueryHit } from "../../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("paginate", () => {
  it("follows next_cursor across pages and terminates on null", async () => {
    const pages = [
      { results: [{ iri: "A" }, { iri: "B" }], next_cursor: "c1" },
      { results: [{ iri: "C" }], next_cursor: "c2" },
      { results: [{ iri: "D" }], next_cursor: null },
    ];
    const seenCursors: (string | undefined)[] = [];
    let i = 0;
    const fake = {
      query(req: QueryRequest): Promise<{ results: QueryHit[]; next_cursor: string | null }> {
        seenCursors.push(req.cursor);
        return Promise.resolve(pages[i++]!);
      },
    };

    const hits: string[] = [];
    for await (const h of paginate(fake, { query: "q" })) hits.push(h.iri);

    expect(hits).toEqual(["A", "B", "C", "D"]);
    expect(seenCursors).toEqual([undefined, "c1", "c2"]); // 3 pages, last had no next_cursor
  });

  it("queryAll on the client drives pagination via /query", async () => {
    const responses = [
      { results: [{ iri: "A" }], next_cursor: "c1", total_count: 2 },
      { results: [{ iri: "B" }], next_cursor: null, total_count: 2 },
    ];
    let i = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(responses[i++]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const client = new OxidClient({ baseUrl: "http://oxd.test" });
    const hits: string[] = [];
    for await (const h of client.queryAll({ query: "q" })) hits.push(h.iri);
    expect(hits).toEqual(["A", "B"]);
  });
});

describe("apidx-02 — the pagination contract", () => {
  it("terminates on has_more: false even when the last page is FULL and carries a cursor", async () => {
    // The case that breaks "infer from a full page": the final page has as many rows as
    // every other page AND the server still handed back a cursor. Only `has_more` says
    // it is the end. Looping on the cursor here would re-request forever.
    const pages = [
      { results: [{ iri: "A" }, { iri: "B" }], next_cursor: "c1", has_more: true },
      { results: [{ iri: "C" }, { iri: "D" }], next_cursor: "c2", has_more: false },
    ];
    let i = 0;
    const fake = { query: () => Promise.resolve(pages[i++]!) };

    const hits: string[] = [];
    for await (const h of paginate(fake, { query: "q" })) hits.push(h.iri);

    expect(hits).toEqual(["A", "B", "C", "D"]);
    expect(i).toBe(2); // exactly two requests — it did not follow "c2"
  });

  it("still works against a server that predates has_more", async () => {
    // `has_more` absent → fall back to the cursor, which is what this loop used to do.
    const pages = [
      { results: [{ iri: "A" }], next_cursor: "c1" },
      { results: [{ iri: "B" }], next_cursor: null },
    ];
    let i = 0;
    const fake = { query: () => Promise.resolve(pages[i++]!) };
    const hits: string[] = [];
    for await (const h of paginate(fake, { query: "q" })) hits.push(h.iri);
    expect(hits).toEqual(["A", "B"]);
  });

  it("reports an unterminated walk instead of stopping silently", async () => {
    // `has_more: true` with no cursor is a contract violation. Stopping here would be
    // indistinguishable from a complete result at the call site, which is the worst
    // outcome for anything counting.
    const fake = {
      query: () =>
        Promise.resolve({ results: [{ iri: "A" }], next_cursor: null, has_more: true }),
    };
    const hits: string[] = [];
    await expect(async () => {
      for await (const h of paginate(fake, { query: "q" })) hits.push(h.iri);
    }).rejects.toBeInstanceOf(OxidDecodeError);
    expect(hits).toEqual(["A"]); // the rows it did get are still yielded first
  });

  it("a null total_count survives as null — it means unknown, not zero", async () => {
    const client = new OxidClient({ baseUrl: "http://oxd.test" });
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            results: [{ iri: "A" }],
            next_cursor: null,
            // An HNSW top-k path: the engine has no pre-window total.
            total_count: null,
            has_more: false,
            cursor_stability: "best_effort",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const res = await client.query({ query: "FIND ?x WHERE NEAR ?x TO [1,0]" });
    // Not `0`, and not `undefined`. A client that coerces this reports "no matches" for
    // a query that matched plenty — one SDK was doing exactly that.
    expect(res.total_count).toBeNull();
    expect(res.has_more).toBe(false);
    expect(res.cursor_stability).toBe("best_effort");
  });

  it("params ride along on the request body (apidx-04)", async () => {
    const client = new OxidClient({ baseUrl: "http://oxd.test" });
    let sentBody = "";
    vi.spyOn(globalThis, "fetch").mockImplementation((_u, init) => {
      sentBody = String((init as RequestInit).body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: [],
            next_cursor: null,
            total_count: 0,
            has_more: false,
            cursor_stability: "stable",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });
    await client.query({
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    });
    // Bound, not interpolated: the quote inside the value stays a quote in JSON and
    // never reaches the OxQL parser.
    expect(JSON.parse(sentBody)).toEqual({
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    });
  });

  it("params reach /explain and /explain/analyze too, not just /query (apidx-09b)", async () => {
    const client = new OxidClient({ baseUrl: "http://oxd.test" });
    const bodies: Record<string, string> = {};
    vi.spyOn(globalThis, "fetch").mockImplementation((u, init) => {
      bodies[new URL(String(u)).pathname] = String((init as RequestInit).body);
      return Promise.resolve(
        new Response(JSON.stringify({ plan: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const req = {
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    };
    await client.explain(req);
    await client.explainAnalyze(req);
    // The explain handlers bypassed `bind_params` until apidx-09b: `/explain/analyze`
    // answered `400 PARAM_MISSING` and `/explain` planned a query with a live
    // placeholder. They bind now, so the SDK has to keep forwarding `params` — a body
    // that quietly dropped them would still get a `200` here without this assertion.
    expect(JSON.parse(bodies["/explain"]!)).toEqual(req);
    expect(JSON.parse(bodies["/explain/analyze"]!)).toEqual(req);
  });

  it("params AND hydrate survive into page two, whole body (apidx-11b)", async () => {
    // The bug this pins: a paginator that rebuilds the next page's request field by
    // field — `{ query: initial.query, cursor }` instead of `{ ...initial, cursor }` —
    // binds page one correctly and then runs the SAME query text with NOTHING bound on
    // page two. That is a `400` for an unbound placeholder, or, when the placeholder was
    // optional, silently a different result set. Page one is identical either way, which
    // is why the assertion has to be on the SECOND page's body.
    const client = new OxidClient({ baseUrl: "http://oxd.test" });
    const pages = [
      {
        results: [{ iri: "A" }],
        next_cursor: "c1",
        total_count: null,
        has_more: true,
        cursor_stability: "stable",
      },
      {
        results: [{ iri: "B" }],
        next_cursor: null,
        total_count: null,
        has_more: false,
        cursor_stability: "stable",
      },
    ];
    const bodies: QueryRequest[] = [];
    let i = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((_u, init) => {
      bodies.push(JSON.parse(String((init as RequestInit).body)) as QueryRequest);
      return Promise.resolve(
        new Response(JSON.stringify(pages[i++]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const req: QueryRequest = {
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      hydrate: ["abv", "origin"],
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    };
    const hits: string[] = [];
    for await (const h of client.queryAll(req)) hits.push(h.iri);

    expect(hits).toEqual(["A", "B"]);
    expect(bodies).toHaveLength(2);
    // The WHOLE body, not `toHaveProperty("params")`: a dropped `hydrate`, a renamed key
    // or an invented extra field all fail here. Page one carries no cursor.
    expect(bodies[0]).toEqual({
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      hydrate: ["abv", "origin"],
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    });
    // Page two: byte-for-byte the same request plus the cursor. The `$b`/`$n` binding
    // and the hydration spec are both still on the wire.
    expect(bodies[1]).toEqual({
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      cursor: "c1",
      hydrate: ["abv", "origin"],
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    });
    // Said once more as a delta so a failure names the field that went missing rather
    // than dumping two whole bodies: the cursor changed and nothing else did.
    const { cursor, ...pageTwoWithoutCursor } = bodies[1]!;
    expect(cursor).toBe("c1");
    expect(pageTwoWithoutCursor).toEqual(bodies[0]);
  });
});
