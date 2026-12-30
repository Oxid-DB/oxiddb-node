import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OxidClient,
  OxidCommitRefusedError,
  OxidUsageError,
  Transaction,
} from "../../src/index.js";

interface Captured {
  url: string;
  method: string;
  body: string | undefined;
}

let calls: Captured[];

/**
 * apidx-11 Item B — when set, the next `POST /txn/{id}/_commit` answers with the
 * GATE-REFUSAL shape: `200`, `ok: false`, `state: "active"`, and the clash detail.
 * That is a real server response, not an error, and the transaction stays open.
 */
let commitRefused = false;

/**
 * JSON body the server would echo. apidx-07 — these are the AUTOCOMMIT response
 * shapes, because that is what a transactional call now receives: `?txn=` changes
 * which transaction the write lands in, not what the route answers.
 */
function bodyFor(url: string): unknown {
  const path = new URL(url).pathname;
  if (path === "/txn") return { txn_id: 7 };
  if (path.endsWith("/_commit"))
    return commitRefused
      ? {
          ok: false,
          committed: false,
          txn_id: 7,
          state: "active",
          gated_because: "a consistency-gated route staged work into this transaction",
          consistent: false,
          coherent: true,
          violations: [
            { individual: "Rex", class_a: "Dog", class_b: "Cat", reason: "disjoint" },
          ],
          unsatisfiable: [],
        }
      : { ok: true, txn_id: 7, state: "committed", commit_ts: 42 };
  if (path.endsWith("/_rollback")) return { ok: true, txn_id: 7, state: "aborted" };
  if (path.endsWith("/_savepoint")) return { ok: true, savepoint: 3 };
  if (path.includes("/_rollback-to/")) return { ok: true, rolled_back_to: 3 };
  // `GET /txn/{id}` (apidx-08). Matched before the generic tail so it wins over
  // the `/txn` prefix check above having already returned.
  if (/^\/txn\/\d+$/.test(path))
    return {
      txn_id: 7,
      state: "active",
      owner: 0,
      opened_at: 1_700_000_000_000,
      savepoints: [3],
      staged: { undo_entries: 2, documents: 1, vectors: 0, ontology_touched: true },
      work: 4,
    };
  // A created document answers `{ok, collection, iri}` — never a raw term id.
  if (/^\/documents\/[^/]+$/.test(path)) return { ok: true, collection: "docs", iri: "docs#0" };
  if (path.endsWith("/_bulk")) return { ok: true, inserted: 2, upserts: 1 };
  return { ok: true };
}

function mockFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const i = (init ?? {}) as RequestInit;
    const u = String(url);
    calls.push({ url: u, method: i.method ?? "GET", body: typeof i.body === "string" ? i.body : undefined });
    return Promise.resolve(
      new Response(JSON.stringify(bodyFor(u)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

beforeEach(() => {
  calls = [];
  commitRefused = false;
  mockFetch();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const client = (cfg = {}) => new OxidClient({ baseUrl: "http://oxd.test", ...cfg });

async function openTxn(): Promise<Transaction> {
  const txn = await client().begin();
  calls = []; // drop the POST /txn call so per-test assertions see only the mutator
  return txn;
}

describe("begin / transaction lifecycle", () => {
  it("begin: POST /txn and exposes the server id", async () => {
    const txn = await client().begin();
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/txn" });
    expect(txn).toBeInstanceOf(Transaction);
    expect(txn.id).toBe(7);
    expect(txn.settled).toBe(false);
  });

  it("commit: POST /txn/{id}/_commit and marks settled", async () => {
    const txn = await openTxn();
    const res = await txn.commit();
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/txn/7/_commit" });
    // `commit_ts` is the logical timestamp the transaction became visible at — the
    // read-your-writes token an `AS OF commit_ts` read uses. The server has always
    // returned it; the exact-equality assertion here now includes it.
    expect(res).toEqual({ ok: true, txn_id: 7, state: "committed", commit_ts: 42 });
    expect(txn.settled).toBe(true);
  });

  it("rollback: POST /txn/{id}/_rollback and marks settled", async () => {
    const txn = await openTxn();
    const res = await txn.rollback();
    expect(calls[0]!.url).toBe("http://oxd.test/txn/7/_rollback");
    expect(res.state).toBe("aborted");
    expect(txn.settled).toBe(true);
  });

  it("throws OxidUsageError (no network) when used after settling", async () => {
    const txn = await openTxn();
    await txn.commit();
    calls = [];
    await expect(txn.insert({ iri: "X", class: "Y" })).rejects.toBeInstanceOf(OxidUsageError);
    await expect(txn.commit()).rejects.toBeInstanceOf(OxidUsageError);
    expect(calls).toHaveLength(0); // guard fired before any fetch
  });

  it("savepoint returns the id; rollbackTo hits the savepoint path", async () => {
    const txn = await openTxn();
    const sp = await txn.savepoint();
    expect(sp).toBe(3);
    expect(calls[0]!.url).toBe("http://oxd.test/txn/7/_savepoint");
    calls = [];
    await txn.rollbackTo(sp);
    expect(calls[0]!.url).toBe("http://oxd.test/txn/7/_rollback-to/3");
  });
});

describe("transaction() helper", () => {
  it("commits when the callback resolves", async () => {
    const out = await client().transaction(async (txn) => {
      await txn.insert({ iri: "Alice", class: "Person" });
      return "done";
    });
    expect(out).toBe("done");
    const paths = calls.map((c) => new URL(c.url).pathname);
    expect(paths).toEqual(["/txn", "/insert", "/txn/7/_commit"]);
  });

  it("rolls back and re-throws when the callback throws", async () => {
    const boom = new Error("boom");
    await expect(
      client().transaction(async (txn) => {
        await txn.insert({ iri: "Alice", class: "Person" });
        throw boom;
      }),
    ).rejects.toBe(boom);
    const paths = calls.map((c) => new URL(c.url).pathname);
    expect(paths).toEqual(["/txn", "/insert", "/txn/7/_rollback"]);
  });
});

describe("mutator paths + bodies", () => {
  it("insert posts the AUTOCOMMIT body to /insert?txn= and returns nothing", async () => {
    const txn = await openTxn();
    const out = await txn.insert({ iri: "Alice", class: "Person", vector: [1, 0] });
    // apidx-07 row 7 — no internal identifier survives: the mirror answered
    // `{term}`, a raw `Term` id that was on the wire by accident.
    expect(out).toBeUndefined();
    expect(calls[0]!.url).toBe("http://oxd.test/insert?txn=7");
    // …and the field is `individual`, not `iri`: the autocommit shape won.
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      individual: "Alice",
      class: "Person",
      vector: [1, 0],
    });
  });

  it("ontology mutators hit their own routes with ?txn=", async () => {
    const txn = await openTxn();
    await txn.addSubclass({ sub: "Lager", sup: "Beer" });
    await txn.addDisjoint({ a: "Lager", b: "Stout" });
    await txn.addObjectProperty({ subject: "Alice", property: "knows", object: "Bob" });
    await txn.addAnnotation({ subject: "Alice", property: "rdfs:label", value: "Alice" });
    await txn.retractAnnotation({ subject: "Alice", property: "rdfs:label", value: "Alice" });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual([
      "POST /subclass?txn=7",
      "POST /disjoint?txn=7",
      "POST /individuals/Alice/_property?txn=7",
      "POST /individuals/Alice/_annotation?txn=7",
      "DELETE /individuals/Alice/_annotation?txn=7",
    ]);
    // The subject moved into the PATH and `kind` became explicit — the autocommit
    // route serves data and object properties through one endpoint.
    expect(JSON.parse(calls[2]!.body!)).toEqual({
      property: "knows",
      kind: "object",
      value: "Bob",
    });
    expect(JSON.parse(calls[3]!.body!)).toEqual({ property: "rdfs:label", value: "Alice" });
  });

  it("the two vector writes are POST-create and PUT-replace, not one route", async () => {
    const txn = await openTxn();
    await txn.insertIntoCollection({ iri: "Alice", collection: "c", vector: [1, 0] });
    await txn.upsertVector({ collection: "c", iri: "Alice", vector: [0, 1] });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /collections/c/_vectors",
      "PUT /collections/c/_vectors/Alice",
    ]);
    // `POST` creates an individual (so it carries the iri); `PUT` replaces the
    // vector of one that already exists (so the iri is in the path).
    expect(JSON.parse(calls[0]!.body!)).toEqual({ iri: "Alice", vector: [1, 0] });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ vector: [0, 1] });
  });

  it("document mutators address a document by its IRI, never a term id", async () => {
    const txn = await openTxn();
    const iri = await txn.insertDocument({ collection: "docs", document: { a: 1 } });
    expect(iri).toBe("docs#0");
    await txn.updateDocument("docs", "docs#0", { a: 2 });
    await txn.deleteDocument("docs", "docs#0");
    const bulk = await txn.bulkInsertDocuments({
      collection: "docs",
      documents: [{ a: 1 }, { a: 2 }],
    });
    // The AUTOCOMMIT response shape: `inserted` / `upserts`, not the mirror's
    // `inserted_count` / `upsert_count`.
    expect(bulk).toEqual({ ok: true, inserted: 2, upserts: 1 });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /documents/docs",
      "PUT /documents/docs/docs%230",
      "DELETE /documents/docs/docs%230",
      "POST /documents/docs/_bulk",
    ]);
    // The body IS the document — the mirror wrapped it in `{collection, document}`.
    expect(JSON.parse(calls[0]!.body!)).toEqual({ a: 1 });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ a: 2 });
  });

  it("insertDocument lifts an explicit iri into the document as _iri", async () => {
    const txn = await openTxn();
    await txn.insertDocument({ collection: "docs", document: { a: 1 }, iri: "mine" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ a: 1, _iri: "mine" });
  });

  it("registerMapping sends the BARE dto; unregister is a path DELETE", async () => {
    const txn = await openTxn();
    await txn.registerMapping({ collection: "docs", class: "Doc", field_mappings: [] });
    expect(calls[0]!.url).toBe("http://oxd.test/collections/_map?txn=7");
    // apidx-07 row 12 — the mirror's `{"mapping": {…}}` wrapper is gone.
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      collection: "docs",
      class: "Doc",
      field_mappings: [],
    });
    calls = [];
    await txn.unregisterMapping("docs");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/collections/_map/docs?txn=7");
    expect(calls[0]!.body).toBeUndefined();
  });

  it("every write carries ?txn= and nothing else names the transaction", async () => {
    const txn = await openTxn();
    await txn.addSubclass({ sub: "Lager", sup: "Beer" });
    await txn.insert({ iri: "A", class: "B" });
    await txn.insertDocument({ collection: "d", document: {} });
    await txn.registerMapping({ collection: "d", class: "D", field_mappings: [] });
    for (const c of calls) {
      const u = new URL(c.url);
      expect(u.searchParams.get("txn")).toBe("7");
      expect(u.pathname.startsWith("/txn/")).toBe(false);
    }
  });
});

describe("apidx-07 / apidx-08 surface guarantees", () => {
  it("setEmbedderConfig is ABSENT — the route refuses ?txn= (D38)", () => {
    // Applying an embedder config probes the provider over the network and
    // reshapes an empty default collection before the config write; a rollback can
    // undo neither, so `PUT /config/embedder` answers
    // `400 TXN_UNSUPPORTED_ON_ROUTE`. Absent rather than forwarding the 400, so
    // the mistake is a compile error.
    expect("setEmbedderConfig" in Transaction.prototype).toBe(false);
  });

  it("the three single-entity gated routes ARE reachable; the batch one is not (apidx-11 Item B)", () => {
    // Rewritten, not deleted. D38 kept all four EL⊥-gated routes off this class
    // because the gate ran before their OWN commit while an explicit commit was
    // ungated — so `?txn=` would have BYPASSED the gate rather than deferred it.
    // `commit_gated` makes the deferral real (and marks the transaction so the
    // commit cannot skip it), so the three single-entity routes moved onto `?txn=`.
    for (const gated of ["upsertEntity", "assertTyped", "addAxiom"]) {
      expect(gated in Transaction.prototype).toBe(true);
    }
    // `POST /entities/batch` did NOT come with them, for a reason the commit-time
    // gate does not touch: it commits in CHUNKS, so it cannot run inside one
    // transaction at all. Absent rather than forwarding the 400.
    for (const chunked of ["upsertEntities", "upsertEntityBatch"]) {
      expect(chunked in Transaction.prototype).toBe(false);
    }
  });

  it("the seven read routes are reachable and carry ?txn= (apidx-11 Item A)", async () => {
    const txn = await openTxn();
    calls = [];
    await txn.query({ query: "FIND ?x WHERE ?x IS-A Beer" });
    await txn.explain({ query: "FIND ?x WHERE ?x IS-A Beer" });
    await txn.explainAnalyze({ query: "FIND ?x WHERE ?x IS-A Beer" });
    await txn.checkConsistency();
    await txn.why({ kind: "subsumption", sub: "Lager", sup: "Beer" });
    await txn.predictLinks({ model: "m", head: "H" });
    await txn.geoSearch("places", { lat: 52, lon: 5, radius_m: 100, field: "loc" });

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/query",
      "/explain",
      "/explain/analyze",
      "/consistency/check",
      "/why",
      "/predict-links",
      "/documents/places/_search/geo",
    ]);
    for (const c of calls) {
      expect(c.method).toBe("POST");
      // The whole point: read-your-own-writes needs the server to know WHICH
      // transaction is asking. A read that lost `?txn=` would silently answer from
      // committed state.
      expect(new URL(c.url).searchParams.get("txn")).toBe("7");
      expect(new URL(c.url).pathname.startsWith("/txn/")).toBe(false);
    }
  });

  it("params ride along on a transaction's reads, /explain included (apidx-04/09b)", async () => {
    const txn = await openTxn();
    calls = [];
    const req = {
      query: "FIND ?x WHERE ?x.brewery = $b LIMIT $n",
      params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
    };
    await txn.query(req);
    await txn.explain(req);
    await txn.explainAnalyze(req);

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/query",
      "/explain",
      "/explain/analyze",
    ]);
    // Bound values have to survive the `?txn=` detour as well: `/explain` and
    // `/explain/analyze` bypassed the server's `bind_params` until apidx-09b, and a
    // transaction read that dropped `params` would look exactly like one that kept them
    // unless the body is asserted.
    for (const c of calls) {
      expect(JSON.parse(c.body!)).toEqual(req);
      expect(new URL(c.url).searchParams.get("txn")).toBe("7");
    }
  });

  it("GET reads are absent — those routes still refuse ?txn= (apidx-11 Item A)", () => {
    // The server answers `400 TXN_READ_UNSUPPORTED` on the GET plane and names
    // `POST /query?txn=` in the message. Mirroring a GET here would forward that
    // 400 at runtime; leaving it out makes it a compile error, and `query()` is the
    // documented way to read something you have just staged.
    for (const get of ["individual", "schema", "ontology", "collections", "classes"]) {
      expect(get in Transaction.prototype).toBe(false);
    }
  });

  it("inspect: GET /txn/{id} reports staged work (apidx-08 A8)", async () => {
    const txn = await openTxn();
    const info = await txn.inspect();
    expect(calls[0]).toMatchObject({ method: "GET", url: "http://oxd.test/txn/7" });
    expect(info.state).toBe("active");
    expect(info.savepoints).toEqual([3]);
    expect(info.staged.ontology_touched).toBe(true);
    // A bool, not a count — per-axiom counts are not tracked per transaction.
    expect(typeof info.staged.ontology_touched).toBe("boolean");
  });

  it("inspect is allowed after settling (the server answers 404, not the client)", async () => {
    const txn = await openTxn();
    await txn.commit();
    calls = [];
    await txn.inspect();
    // No client-side guard: "committed" and "never existed" are the same answer on
    // the wire, and pretending otherwise would hide a real 404.
    expect(calls).toHaveLength(1);
  });
});

describe("apidx-11 Item B — a gate-refused commit leaves the handle usable", () => {
  it("a refused commit does NOT settle the transaction", async () => {
    commitRefused = true;
    const txn = await openTxn();
    const res = await txn.commit();

    // Not an error: the server answers 200 and reports the refusal in the body.
    expect(res.ok).toBe(false);
    expect(res.state).toBe("active");
    expect(res.consistent).toBe(false);
    // Objects, not strings — the server sends `SpeculativeViolation`.
    expect(res.violations).toEqual([
      { individual: "Rex", class_a: "Dog", class_b: "Cat", reason: "disjoint" },
    ]);
    expect(res.gated_because).toContain("consistency-gated route");

    // The whole point. The server deliberately kept the transaction open — a policy
    // refusal is not an abort — so the handle must stay usable. Settling here would
    // make the documented "retract the offending axiom and commit again" loop
    // unreachable while the server still held every lock the transaction took.
    expect(txn.settled).toBe(false);

    // Provable, not just asserted: the next call goes out instead of throwing.
    calls = [];
    await txn.addSubclass({ sub: "Lager", sup: "Beer" });
    expect(calls[0]!.url).toBe("http://oxd.test/subclass?txn=7");

    // And the retry reaches the server rather than being refused client-side.
    commitRefused = false;
    const second = await txn.commit();
    expect(second.ok).toBe(true);
    expect(second.state).toBe("committed");
    expect(second.commit_ts).toBe(42);
    expect(txn.settled).toBe(true);
  });

  it("a successful commit still settles, and rollback still settles", async () => {
    const a = await openTxn();
    await a.commit();
    expect(a.settled).toBe(true);
    await expect(a.commit()).rejects.toBeInstanceOf(OxidUsageError);

    const b = await openTxn();
    await b.rollback();
    expect(b.settled).toBe(true);
  });
});

describe("apidx-11 Item B — the transaction() scope cannot report a refusal as success", () => {
  it("rolls back and throws OxidCommitRefusedError", async () => {
    commitRefused = true;
    let ran = false;
    await expect(
      client().transaction(async (txn) => {
        ran = true;
        await txn.addSubclass({ sub: "Dog", sup: "Cat" });
        return "callback result";
      }),
    ).rejects.toBeInstanceOf(OxidCommitRefusedError);
    expect(ran).toBe(true);

    // The two things that make this the right behaviour rather than a nuisance.
    const paths = calls.map((c) => new URL(c.url).pathname);
    // (1) The locks are released. The handle is unreachable once the callback
    //     returns, so if the scope left the transaction open nobody could roll it
    //     back and it would hold every lock it took until the lock timeout.
    expect(paths).toContain("/txn/7/_rollback");
    // (2) The commit was genuinely attempted first — this is not a pre-emptive
    //     refusal, it is the server's verdict.
    expect(paths.indexOf("/txn/7/_commit")).toBeLessThan(paths.indexOf("/txn/7/_rollback"));
  });

  it("carries the verdict, so a caller can see what clashed", async () => {
    commitRefused = true;
    const err = await client()
      .transaction(async () => undefined)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OxidCommitRefusedError);
    const refusal = err as OxidCommitRefusedError;
    expect(refusal.response.state).toBe("active");
    const clash = refusal.response.violations?.[0];
    expect(clash && "individual" in clash ? clash.individual : undefined).toBe("Rex");
    // The message names the clash, so a log line is actionable without unwrapping.
    expect(refusal.message).toContain("Rex");
    expect(refusal.message).toContain("Dog");
  });

  it("a scope whose commit succeeds still returns the callback's value", async () => {
    const out = await client().transaction(async (txn) => {
      await txn.addSubclass({ sub: "Lager", sup: "Beer" });
      return 42;
    });
    expect(out).toBe(42);
    expect(calls.map((c) => new URL(c.url).pathname)).toContain("/txn/7/_commit");
    expect(calls.map((c) => new URL(c.url).pathname)).not.toContain("/txn/7/_rollback");
  });
});

describe("OxidCommitRefusedError detail", () => {
  it("surfaces `unsatisfiable` when `violations` is empty", () => {
    // TBox incoherence is reported as `unsatisfiable` with `violations: []`, so this
    // is the real shape of a coherence failure — not a hypothetical. An `??` chain
    // would stop at the empty array's `""` and report "no detail reported".
    const err = new OxidCommitRefusedError({
      ok: false,
      txn_id: 7,
      state: "active",
      consistent: true,
      coherent: false,
      violations: [],
      unsatisfiable: ["Squircle", "Ghost"],
    });
    expect(err.message).toContain("Squircle");
    expect(err.message).toContain("Ghost");
    expect(err.message).not.toContain("no detail reported");
  });

  it("falls back to a plain note when the gate reported neither", () => {
    const err = new OxidCommitRefusedError({ ok: false, txn_id: 7, state: "active" });
    expect(err.message).toContain("no detail reported");
  });
});
