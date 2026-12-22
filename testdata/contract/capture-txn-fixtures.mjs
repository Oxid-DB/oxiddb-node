// Capture the STATEFUL + host-affecting contract fixtures that the
// non-destructive `capture-fixtures.mjs` deliberately omits: the explicit
// transaction family (acid-02) and the three "full live surface"
// routes the Node SDK does not yet wrap — `GET /collections/{name}/_entities`
// (colview-01), `POST /admin/compact` (fable-06), `POST /admin/reset` (ux-04).
//
// apidx-07: a transactional MUTATOR is now its autocommit twin plus `?txn={id}`;
// only the lifecycle (`/txn`, `/txn/{id}/_commit|_rollback|_savepoint|
// _rollback-to/{n}`) still names a transaction in its path. The steps below must
// therefore stay byte-identical to the `txn-*` scenarios in `scenarios.json` —
// this script is what regenerates the fixtures those scenarios diff against, so a
// drift here is a drift the harness cannot see.
//
// WHY A SEPARATE SCRIPT. `capture-fixtures.mjs` is re-runnable and
// non-destructive so it can be replayed against a live seeded server. This one
// drives a real transaction (begin → mutate → savepoint → rollback-to →
// commit / rollback) and ENDS with a destructive `POST /admin/reset`, so it
// must run **against its own freshly-seeded server** and always **last**. It is
// still fully deterministic (fixed IRIs / documents, no network, no randomness).
//
// Usage (server must already be serving a fresh seed.sh DB):
//   OXD_CONTRACT_URL=http://127.0.0.1:<port> node sdk/_contract/capture-txn-fixtures.mjs
//
// Writes fixtures/txn_{begin,savepoint,bulk_insert_documents,rollback_to,
// rollback,commit,error_unknown}.json + fixtures/{collection_entities,admin_compact,
// admin_reset,import_owl_turtle_sniff}.json (the last one is the 0.9.7
// content-sniffed Turtle import, which mutates the ontology — sdk-sync).
// As with capture-fixtures.mjs, only the response BODY is
// stored; the status is asserted by the scenario in scenarios.json.
//
// #1037 — bodies go through `determinism.mjs` on the way to disk, same as the
// sibling script: `txn_id` is a SERVER-WIDE counter (autocommit writes share it)
// and `commit_ts` / the compact byte counts move with every preceding write, so
// none of them is a function of the seed. All of them are already under their
// scenario's `ignore_paths`, so redacting them to `0` changes nothing the replay
// reads — it only stops the fixtures rewriting themselves on every capture.
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalise, assertAllRulesFired, ORDER_FREE, VOLATILE, TXN_CAPTURE_OWNS } from "./determinism.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const BASE = process.env.OXD_CONTRACT_URL ?? "http://127.0.0.1:7878";

async function req(method, path, body) {
  const init = { method, headers: { accept: "application/json" } };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const r = await fetch(BASE + path, init);
  const text = await r.text();
  const json = text.length ? JSON.parse(text) : null;
  return { status: r.status, json };
}
const get = (p) => req("GET", p);
const post = (p, b) => req("POST", p, b);

function write(name, value) {
  const canon = canonicalise(name, value);
  const text = typeof canon === "string" ? canon : JSON.stringify(canon, null, 2) + "\n";
  writeFileSync(join(FIX, name), text);
  console.log(`wrote fixtures/${name}`);
}

// --- 0. non-destructive read: browse a vector collection (colview-01) --------
{
  const { status, json } = await get("/collections/default/_entities?limit=5");
  console.log(`GET /collections/default/entities -> ${status}`);
  write("collection_entities.json", json);
}

// --- 0b. ontology-mutating import: Turtle content sniff (0.9.7) --------------
// POST /import/owl with a raw Turtle body and NO `?format=` hint exercises the
// server-side content sniff (the request Content-Type is ignored on the wire).
// It ADDS a class (`CraftBeer` under a full-IRI `Beer`, disjoint from the
// seeded bare `Beer`), so it lives in this mutating script, not in the
// re-runnable read capture, and the scenario is ordered after every ontology
// read (schema / ontology / fragment / classify) and before the txn block.
{
  const ttl = [
    "@prefix owl: <http://www.w3.org/2002/07/owl#> .",
    "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
    "@prefix : <http://example.org/bev#> .",
    ":CraftBeer a owl:Class ; rdfs:subClassOf :Beer .",
    "",
  ].join("\n");
  const r = await fetch(BASE + "/import/owl", {
    method: "POST",
    headers: { "content-type": "text/turtle", accept: "application/json" },
    body: ttl,
  });
  const json = await r.json();
  console.log(`POST /import/owl (turtle, sniffed) -> ${r.status}`);
  write("import_owl_turtle_sniff.json", json); // { ok, axioms_added:1, classes_added:1, edges_*, individuals_*, iris_unresolved, warnings }
}

// --- 1. Transaction A: ROLLED BACK -------------------------------------------
// Exercises begin, the autocommit insert / insert-document / bulk / delete under
// `?txn=`, a savepoint + partial rollback, and the final full rollback. Every
// mutation is undone, so the seed is left pristine for the compact/reset steps.
{
  const begin = await post("/txn");
  console.log(`POST /txn -> ${begin.status} (txn ${begin.json.txn_id})`);
  write("txn_begin.json", begin.json);
  const a = begin.json.txn_id;

  // apidx-07 row 7: the AUTOCOMMIT body won — the field is `individual`, not `iri`
  // — and the answer is `{ok:true}`, not the mirror's `{term}` (a raw internal Term
  // id that was on the wire by accident). No fixture: `{ok:true}` is inline in the
  // scenario.
  const ins = await post(`/insert?txn=${a}`, { individual: "TxnAle", class: "Beer" });
  console.log(`POST /insert?txn=${a} -> ${ins.status}`);

  const sp = await post(`/txn/${a}/_savepoint`);
  console.log(`POST /txn/${a}/_savepoint -> ${sp.status}`);
  write("txn_savepoint.json", sp.json); // { ok, savepoint }
  const savepoint = sp.json.savepoint;

  // apidx-07 row 8: the collection is in the path and the body IS the document.
  // `_iri` is explicit on purpose — a synthesized IRI is `{collection}#{n}`, and
  // every port of the harness substitutes a captured value into a path VERBATIM, so
  // an unencoded `#` would start a URL fragment.
  const doc = await post(`/documents/people?txn=${a}`, { name: "Dave", score: 3, _iri: "DaveDoc" });
  console.log(`POST /documents/people?txn=${a} -> ${doc.status}`);
  const docIri = doc.json.iri;

  // apidx-07 row 11: the wrapped `{documents, config}` form is the one that can
  // carry a bulk config; the response is the autocommit shape (inserted/upserts).
  const bulk = await post(`/documents/people/_bulk?txn=${a}`, {
    documents: [
      { name: "Eve", score: 1 },
      { name: "Frank", score: 2 },
    ],
  });
  console.log(`POST /documents/people/_bulk?txn=${a} -> ${bulk.status}`);
  write("txn_bulk_insert_documents.json", bulk.json); // { ok, collection, inserted, upserts, ... }

  // apidx-07 row 10: addressed by the document's IRI in the path. 204 — no body, so
  // no fixture; a document that is not there is a 404, not a `200 {existed:false}`.
  const del = await req("DELETE", `/documents/people/${encodeURIComponent(docIri)}?txn=${a}`);
  console.log(`DELETE /documents/people/${docIri}?txn=${a} -> ${del.status}`);

  const rbTo = await post(`/txn/${a}/_rollback-to/${savepoint}`);
  console.log(`POST /txn/${a}/_rollback-to/${savepoint} -> ${rbTo.status}`);
  write("txn_rollback_to.json", rbTo.json); // { ok, rolled_back_to }

  const rb = await post(`/txn/${a}/_rollback`);
  console.log(`POST /txn/${a}/_rollback -> ${rb.status}`);
  write("txn_rollback.json", rb.json); // { ok, txn_id, state: "aborted" }
}

// --- 2. Transaction B: COMMITTED ---------------------------------------------
// Exercises the `{ok:true}` ontology-mutator shape (subclass — a duplicate axiom,
// harmless), the 404 unregister miss, and the durable commit marker.
{
  const begin = await post("/txn");
  const b = begin.json.txn_id;
  console.log(`POST /txn -> ${begin.status} (txn ${b})`);

  // apidx-07 row 1: identical body, identical response — only the URL changed.
  const sub = await post(`/subclass?txn=${b}`, { sub: "Lager", sup: "Beer" });
  console.log(`POST /subclass?txn=${b} -> ${sub.status}`);

  // apidx-07 row 13: a collection with no mapping is a 404. The mirror answered
  // `200 {existed:false}`, which made "nothing to do" indistinguishable from "done"
  // at the status line. The scenario asserts the envelope inline.
  const unreg = await req("DELETE", `/collections/_map/no-such-collection?txn=${b}`);
  console.log(`DELETE /collections/_map/no-such-collection?txn=${b} -> ${unreg.status} (expected 404)`);

  const commit = await post(`/txn/${b}/_commit`);
  console.log(`POST /txn/${b}/_commit -> ${commit.status}`);
  write("txn_commit.json", commit.json); // { ok, txn_id, state: "committed", commit_ts }
}

// --- 3. Transaction error envelope -------------------------------------------
// Operating on an unknown / already-settled txn id yields the standard
// { code, error } error envelope. Captured as a shape doc; the scenario asserts
// status + code (the volatile message lives under ignore_paths).
{
  const err = await post("/txn/999999/_rollback");
  console.log(`POST /txn/999999/_rollback -> ${err.status} (expected error)`);
  write("txn_error_unknown.json", err.json); // { code, error }
}

// --- 4. compact (fable-06) — mutating but non-destructive --------------------
{
  const { status, json } = await post("/admin/compact", {});
  console.log(`POST /admin/compact -> ${status}`);
  write("admin_compact.json", json); // { ok, compacted, before_bytes, after_bytes, reclaimed_bytes }
}

// --- 5. reset (ux-04) — DESTRUCTIVE, run LAST --------------------------------
// scope=collection empties just the `people` document collection (leaves the
// beverage ontology + vectors intact) — the least-destructive discriminant,
// enough to fixture the { ok, summary } shape.
{
  const { status, json } = await post("/admin/reset", { scope: "collection", collection: "people" });
  console.log(`POST /admin/reset -> ${status}`);
  write("admin_reset.json", json); // { ok, summary: { scope, collection, documents_deleted } }
}

// Only the fixtures THIS script writes are checked; the rest of the table
// belongs to capture-fixtures.mjs, which asserts its own half.
const MINE = new Set(TXN_CAPTURE_OWNS);
assertAllRulesFired(
  [...new Set([...Object.keys(ORDER_FREE), ...Object.keys(VOLATILE)])].filter((n) => !MINE.has(n)),
);

console.log("\ntxn + full-surface fixture capture complete.");
