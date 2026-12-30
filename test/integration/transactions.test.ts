import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "init", dim: 4 });
  db = new OxidClient({ baseUrl: server.url });
  // A tiny ontology so inserts have a class to attach to.
  await db.addSubclass({ sub: "Lager", sup: "Beer" });
});
afterAll(async () => {
  await server?.stop();
});

/** Is `iri` an IS-A Beer individual right now? */
async function isBeer(iri: string): Promise<boolean> {
  const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 50" });
  return page.results.some((r) => r.iri === iri);
}

describe("explicit transactions (?txn={id})", () => {
  it("commit persists the inserted individual", async () => {
    const txn = await db.begin();
    // apidx-07 row 7 — `insert()` resolves to `void`. The deleted mirror answered
    // `{term}`, a raw internal `Term` id that was on the wire by accident; the
    // autocommit route it now calls has never exposed one.
    const out = await txn.insert({ iri: "Heineken", class: "Lager", vector: [0.4, 0.2, 0.1, 0.4] });
    expect(out).toBeUndefined();
    const res = await txn.commit();
    expect(res.state).toBe("committed");
    expect(txn.settled).toBe(true);
    expect(await isBeer("Heineken")).toBe(true);
  });

  it("rollback undoes every mutation", async () => {
    const txn = await db.begin();
    await txn.insert({ iri: "Ghost", class: "Lager", vector: [0.1, 0.1, 0.1, 0.1] });
    const res = await txn.rollback();
    expect(res.state).toBe("aborted");
    expect(await isBeer("Ghost")).toBe(false);
  });

  it("savepoint + rollbackTo keeps work before the savepoint", async () => {
    const txn = await db.begin();
    await txn.insert({ iri: "Corona", class: "Lager", vector: [0.25, 0.2, 0.15, 0.35] });
    const sp = await txn.savepoint();
    expect(typeof sp).toBe("number");
    await txn.insert({ iri: "Undone", class: "Lager", vector: [0.3, 0.3, 0.3, 0.3] });
    await txn.rollbackTo(sp);
    await txn.commit();
    expect(await isBeer("Corona")).toBe(true); // before the savepoint → kept
    expect(await isBeer("Undone")).toBe(false); // after the savepoint → dropped
  });

  it("transaction() helper commits on success", async () => {
    await db.transaction(async (txn) => {
      await txn.insert({ iri: "Guinness", class: "Lager", vector: [0.9, 0.3, 0.0, 0.7] });
      await txn.addObjectProperty({ subject: "Guinness", property: "pairsWith", object: "Corona" });
    });
    expect(await isBeer("Guinness")).toBe(true);
  });

  it("transaction() helper rolls back on a thrown error", async () => {
    const boom = new Error("caller aborted");
    await expect(
      db.transaction(async (txn) => {
        await txn.insert({ iri: "Rollback", class: "Lager", vector: [0.5, 0.5, 0.5, 0.5] });
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(await isBeer("Rollback")).toBe(false);
  });

  it("documents are addressed by IRI, and a rollback leaves none behind", async () => {
    const txn = await db.begin();
    // apidx-07 rows 8-10: the response carries the document's IRI (not a term id),
    // and `updateDocument` / `deleteDocument` take that IRI in the path.
    const iri = await txn.insertDocument({
      collection: "notes",
      document: { _iri: "note:1", body: "hi" },
    });
    expect(iri).toBe("note:1");
    await txn.updateDocument("notes", iri, { _iri: "note:1", body: "edited" });
    // 204 — a document that is not there would be a 404, not `{existed:false}`.
    await txn.deleteDocument("notes", iri);
    await txn.commit();
  });

  it("inspect reports the staged work before it is committed (apidx-08 A8)", async () => {
    const txn = await db.begin();
    const empty = await txn.inspect();
    expect(empty.state).toBe("active");
    expect(empty.staged.undo_entries).toBe(0);
    expect(empty.savepoints).toEqual([]);

    await txn.insert({ iri: "Inspected", class: "Lager", vector: [0.2, 0.2, 0.2, 0.2] });
    const sp = await txn.savepoint();
    const busy = await txn.inspect();
    expect(busy.savepoints).toEqual([sp]);
    expect(busy.staged.undo_entries).toBeGreaterThan(0);
    expect(busy.staged.ontology_touched).toBe(true);
    // `opened_at` is wall-clock ms and must not move between two reads.
    expect(busy.opened_at).toBe(empty.opened_at);

    await txn.rollback();
    // Reaped on settle: "finished" and "never existed" are the same answer.
    await expect(txn.inspect()).rejects.toMatchObject({ status: 404, code: "TXN_NOT_FOUND" });
  });

  it("the GET plane refuses ?txn= (D36); a CHUNKED route refuses it (D38 residue)", async () => {
    const txn = await db.begin();
    // Neither is reachable through the typed `Transaction` — which is the point —
    // so drive the wire directly to prove the server's side of the contract the
    // SDK relies on to keep those methods absent.
    const read = await fetch(`${server.url}/schema?txn=${txn.id}`);
    expect(read.status).toBe(400);
    expect(((await read.json()) as { code?: string }).code).toBe("TXN_READ_UNSUPPORTED");

    // ⚠️ This arm used to probe `POST /entities`, which apidx-11 Item B MOVED into
    // `TXN_SUPPORTED_ROUTES` — so it asserted a refusal the server had stopped
    // issuing, and answered 200. It read green for one reason only: no workflow runs
    // this suite on a PR into Develop (`sdk-nodejs.yml` filters `pull_request` on
    // `[staging]`), so it would first have gone red on the promotion PR.
    //
    // Re-pointed at `POST /entities/batch`, which is still excluded — and for a
    // reason apidx-11 did NOT resolve: a batch commits in CHUNKS and replays a
    // failed chunk entity-by-entity, so a partial batch lands by design. Item B
    // made the consistency gate DEFERRABLE to an explicit commit; it did nothing
    // about needing several commits. Keeping a live refusal arm here matters
    // because the alternative is a suite that only ever sees acceptance and would
    // not notice if the refusal machinery itself disappeared.
    const chunked = await fetch(`${server.url}/entities/batch?txn=${txn.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entities: [{ iri: "Gated", classes: ["Lager"] }] }),
    });
    expect(chunked.status).toBe(400);
    expect(((await chunked.json()) as { code?: string }).code).toBe("TXN_UNSUPPORTED_ON_ROUTE");

    // Both were refused BEFORE the handler, so the transaction is still usable.
    await txn.addSubclass({ sub: "Pilsner", sup: "Beer" });
    await txn.rollback();
  });

  it("a gated route ACCEPTS ?txn= and the write defers to the commit (apidx-11 Item B)", async () => {
    const txn = await db.begin();
    // `POST /entities` is EL⊥-gated and now takes `?txn=`. Asserting only "200" would
    // pass equally for a handler that ignored `?txn=` and autocommitted — the very
    // failure mode that makes an unrecognised query parameter dangerous — so the
    // claim under test is that the write is INVISIBLE outside the transaction and
    // DISAPPEARS on rollback.
    const gated = await fetch(`${server.url}/entities?txn=${txn.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ iri: "Deferred", classes: ["Lager"] }),
    });
    expect(gated.status).toBe(200);

    // Outside the transaction: not there yet.
    expect(await isBeer("Deferred")).toBe(false);
    // Inside it: mine to read (apidx-11 Item A — the seven POST reads take `?txn=`).
    const inside = await txn.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 50" });
    expect(inside.results.map((r) => r.iri)).toContain("Deferred");

    await txn.rollback();
    expect(await isBeer("Deferred")).toBe(false);
  });
});
