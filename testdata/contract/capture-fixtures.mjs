// Capture the contract fixture set from a running, seeded oxd-server.
//
// Usage (server must already be serving the seed.sh DB):
//   OXD_CONTRACT_URL=http://127.0.0.1:<port> node sdk/_contract/capture-fixtures.mjs
//
// Writes fixtures/*.json (+ metrics_excerpt.txt). These are the captured wire
// shapes referenced by scenarios.json via "<see fixtures/NAME.json>" and serve
// as regression baselines / wire-shape documentation. Re-run to refresh after a
// deliberate server contract change.
//
// #1037 — THIS CAPTURE IS A PURE FUNCTION OF THE SEED. Every body goes through
// `determinism.mjs` before it is written: order-free arrays are sorted and
// run-measuring scalars are redacted to a type-preserving `0`, so two runs from
// the same seeded state produce BYTE-IDENTICAL output and the only thing left in
// a `git diff` after a capture is real contract drift. Read that file before
// adding a capture: a new response with a `HashSet`-rendered array or an
// `elapsed_micros` needs a rule there, or it reintroduces the churn.
//
// ⚠️ WHAT THIS SCRIPT STILL IS NOT: idempotent against the SAME LIVE SERVER
// twice. The two "mutating governance no-ops" at the bottom append a duplicate
// class assertion and a duplicate subclass axiom, and the server does NOT
// deduplicate them — MEASURED: `reasoner_fragment.axioms_total` 50 → 52 across
// two consecutive runs, `preview_delete_class.axioms_removed_count` 4 → 5, and
// `/ontology`'s `classified` flips to `false` because the appends invalidate the
// classification nothing re-runs. Re-run against a FRESH seed (CI always does),
// or restore the seed between runs. GitHub #1037 reports this separately.
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalise, canonicaliseMetrics, assertAllRulesFired, TXN_CAPTURE_OWNS } from "./determinism.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const BASE = process.env.OXD_CONTRACT_URL ?? "http://127.0.0.1:7878";

async function get(path) {
  const r = await fetch(BASE + path, { headers: { accept: "application/json" } });
  return r.json();
}
async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}
// Capture the JSON body of an expected-error response (4xx with the
// `{ code, error }` envelope). The status is asserted by the scenario, not
// stored in the fixture.
async function postErr(path, body) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}
function write(name, value) {
  const canon = canonicalise(name, value);
  const text = typeof canon === "string" ? canon : JSON.stringify(canon, null, 2) + "\n";
  writeFileSync(join(FIX, name), text);
  console.log(`wrote fixtures/${name}`);
}

const ISA_LAGER = { query: "FIND ?x WHERE ?x IS-A Lager LIMIT 20" };
const ISA_BEER = { query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" };

write("schema_response.json", await get("/schema"));
write("properties_response.json", await get("/properties"));
write("ontology_response.json", await get("/ontology"));
write("collections_list.json", await get("/collections"));
write("query_response_basic.json", await post("/query", ISA_LAGER));
write("query_response_isa_beer.json", await post("/query", ISA_BEER));
write("query_response_hydrate_true.json", await post("/query", { ...ISA_LAGER, hydrate: true }));
write("explain_response.json", await post("/explain", ISA_BEER));
write("explain_analyze_response.json", await post("/explain/analyze", ISA_BEER));
write("individual_detail.json", await get("/individuals/Heineken"));
write("individual_similar.json", await get("/individuals/Heineken/_similar?k=3&collection=default"));
write("classify_response.json", await post("/classify", {}));
// reasoner-why-04 — the demo-facing positive-case justification. Right after
// classify, before anything mutates: Heineken:Lager⊑Beer⊑AlcoholicBeverage is
// a clean 2-hop membership chain over seeded data nobody else touches first.
write("individual_why.json", await get("/individuals/Heineken/_why?class=AlcoholicBeverage"));
// reasoner-why-04 — the SAME question through the general POST form, so
// `tier`/`axioms`/`conclusion`/`minimal`/`complete_set`/`uncitable` are
// recorded for `POST /why` too, not only `GET .../_why` (G11 compares each
// operation's own recorded evidence separately).
write("why_membership.json", await post("/why", { kind: "membership", individual: "Heineken", class: "AlcoholicBeverage" }));

// 0.9.16 fleet sync — the routes and flags the seven SDKs gained typed methods
// for in one pass (schema-04 drift, schema-05 `classes[]` on hits, the schema-03
// class-schema reads, the health probes, the config planner, the single-collection
// read). Every fixture here is read-only and taken from the SEEDED state, so the
// block sits before anything that mutates; each one is deep-compared by the
// scenario of the same name in scenarios.json. The refusals (`inferred` without
// `classes`, Turtle export of bare IRIs, drift on an unknown class) follow below.
write("class_drift_beer.json", await get("/classes/Beer/_drift"));
write("class_drift_beer_individuals.json", await get("/classes/Beer/_drift?individuals=true"));
write("query_classes_inferred.json", await post("/query", { ...ISA_LAGER, classes: true, inferred: true }));
write("individual_similar_classes_inferred.json", await get("/individuals/Heineken/_similar?k=3&collection=default&classes=true&inferred=true"));
write("class_schemas_list_seed.json", await get("/classes/_schemas"));
write("class_schema_effective_beer.json", await get("/classes/Beer/_schema?effective=true"));
write("collection_get_default.json", await get("/collections/default"));
write("health_live.json", await get("/health/live"));
write("health_query.json", await get("/health/query"));
write("config_plan_empty.json", await post("/config/plan", { changes: {} }));
// The three refusals, recorded so G4 validates their envelopes against the
// declared 4xx schemas (an inline `value` under `ignore_paths` is counted as
// UNVALIDATED by gate-g4.mjs). `get`/`postErr` return the body whatever the status.
write("class_drift_unknown_class.json", await get("/classes/NoSuchClass/_drift"));
write("error_query_inferred_without_classes.json", await postErr("/query", { ...ISA_LAGER, inferred: true }));
write("export_owl_ttl_invalid.json", await get("/export/owl?format=ttl"));
write("error_not_found.json", await get("/individuals/DoesNotExist"));

// --- restored surface (2026-07-18; sdk-00 coverage restoration) -------------
// All reads / dry-runs / idempotent no-ops / expected-errors — deterministic
// against a fresh seed.sh DB, so this script stays re-runnable.

// Reads unblocked by the `people` document collection in seed.sh.
write("query_response_hydrate_whitelist.json", await post("/query", {
  query: "FIND ?x WHERE ?x IS-A Person LIMIT 50",
  hydrate: ["name"],
}));
write("query_response_paginated.json", await post("/query", { query: "FIND ?x WHERE ?x IS-A Beer LIMIT 2" }));
write("document_collections.json", await get("/documents"));
write("document_get.json", await get("/documents/people/Alice"));
write("mappings_list.json", await get("/collections/_map"));
write("collection_schema.json", await get("/documents/people/_schema"));
write("collection_stats.json", await get("/documents/people/_stats"));
write("collection_indexes.json", await get("/documents/people/_indexes"));

// --- geo surface (sdk-sync, 2026-09-13; server 0.9.7 + #405 fix) ------------
// Backed by the unmapped `places` collection in seed.sh (3 `$geo` docs, IRIs
// `places#0..2`). The spatial-index create is the one mutating step: the CLI
// cannot create a spatial index, so the contract creates it over HTTP
// (scenario `collection-create-spatial-index`). The block is re-runnable
// because it ends by dropping the index again (#405: list + drop over HTTP)
// after the geo reads, which therefore all run index-backed. On a re-run the
// create answers 400 only if a previous run died mid-block; the previously
// captured fixture is then kept.
write("document_get_geo.json", await get("/documents/places/places%230")); // `$geo` echoed verbatim
{
  const r = await fetch(BASE + "/documents/places/_indexes", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ field: "location", spatial: true }),
  });
  const json = await r.json();
  if (r.status === 200) {
    write("collection_index_create_spatial.json", json); // { ok, field, spatial: true, cells }
  } else {
    console.log(`POST /collections/places/indexes -> ${r.status} (${json.error}); keeping the existing collection_index_create_spatial.json`);
  }
}
// GitHub #405 (fixed): the listing carries a third, always-present
// `spatial_indexes: [{ field_path, cells }]` array; all three arrays key-sorted.
write("collection_indexes_spatial.json", await get("/documents/places/_indexes"));
write("geo_search.json", await post("/documents/places/_search/geo", {
  field: "location", lat: 52.37, lon: 4.90, radius_m: 100000, nearest: 5,
})); // { hits: [{ iri, distance_m, location: {lat, lon} }], count }
write("geo_search_bad_radius.json", await postErr("/documents/places/_search/geo", {
  field: "location", lat: 52.37, lon: 4.90, radius_m: -1,
})); // 400 BAD_REQUEST — validated at the boundary, no query runs
write("geo_search_unknown_collection.json", await postErr("/documents/no-such-collection/_search/geo", {
  field: "location", lat: 52.37, lon: 4.90, radius_m: 1000,
})); // 404 NOT_FOUND
write("query_within_sort_distance.json", await post("/query", {
  query: "FIND ?x FROM places WHERE ?x.location WITHIN 100 km OF (52.37, 4.90) PROJECT name, location SORT DISTANCE(?x.location, (52.37, 4.90))",
})); // hits carry distance_m; fields.location projected as plain {lat, lon}; order = nearest-first
// #405: drop the spatial index (204, no body) and capture the listing + the
// second-drop 404 envelope. Also what makes this block re-runnable.
{
  const r = await fetch(BASE + "/documents/places/_indexes/location?spatial=true", {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  console.log(`DELETE /collections/places/indexes/location?spatial=true -> ${r.status}`);
}
write("collection_indexes_spatial_dropped.json", await get("/documents/places/_indexes"));
{
  const r = await fetch(BASE + "/documents/places/_indexes/location?spatial=true", {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  write("collection_drop_spatial_index_missing.json", await r.json()); // 404 NOT_FOUND
}

// #528: the collection lifecycle pair. `POST /collections` echoes the
// SERVER-RESOLVED shape (canonical metric, applied quantization/cold_f32, the
// effective #481 `hnsw` block) and `DELETE /collections/{name}` answers 200
// JSON `{ok, dropped}` — the bodies every SDK used to discard. The create sends
// ONLY name+dimensions so the fixture pins the server's defaults. Create +
// drop restore the seeded collection set, so this block is re-runnable.
write("collection_create.json", await post("/collections", { name: "contract_tmp", dimensions: 4 }));
{
  const r = await fetch(BASE + "/collections/contract_tmp", {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  write("collection_drop.json", await r.json()); // { ok, dropped }
}

// #599: same lifecycle, but with explicit `m`/`ef_construction` (#481) on the
// request, proving the request side is wired (not just echoed defaults) and
// that the effective params survive a `GET /collections` read-back alongside
// the `default` collection. `collections_list_hnsw_params.json` is compared
// `list_order: "unordered"` (scenario side) since the server's collection map
// is a `HashMap` with no promised order once there are 2+ entries.
write(
  "collection_create_hnsw_params.json",
  await post("/collections", { name: "contract_tmp_hnsw", dimensions: 4, m: 8, ef_construction: 64 }),
);
write("collections_list_hnsw_params.json", await get("/collections"));
{
  const r = await fetch(BASE + "/collections/contract_tmp_hnsw", {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  write("collection_drop_hnsw_params.json", await r.json()); // { ok, dropped }
}

// Reasoner fragment report (0.9.6) — pure read; captured BEFORE the mutating
// governance no-ops below (they append axioms and would shift axioms_total).
write("reasoner_fragment.json", await get("/reasoner/fragment"));

// Time-travel + governance (OAG) + memory — pure reads / dry-runs / expected
// errors FIRST, so they see the clean seed. The two *mutating* governance
// no-ops (assert-typed / add-axiom, which append to the ontology) are captured
// LAST so nothing else observes their effect.
write("snapshot_response.json", await get("/snapshot"));
write("admin_memory.json", await get("/admin/memory")); // shape doc; scenario is status-only (volatile bytes)
write("consistency_check.json", await post("/consistency/check", {}));
// Non-destructive dry-run delete report (captured before any mutation).
write("preview_delete_class.json", await post("/classes/Lager/_preview", {}));

// Expected-error envelopes (all non-mutating — rejected before touching state).
// ⚠️ #1037 — THE FIELD IS `top_k`, AND THE `k` THIS USED TO SEND IS WHY THIS
// FIXTURE READ `UNKNOWN_FIELD`. `/predict-links` has never had a `k` field; the
// server used to ignore the unknown key, so this capture passed while testing
// something it did not mean, and apidx-03's `deny_unknown_fields` (D23) turned
// that into a `400 UNKNOWN_FIELD` about `k`. `scenarios.json` was corrected to
// `top_k` by apidx-09 (`a6df9e9e`) and this script was NOT — so the capture and
// the scenario that replays it drifted apart, and re-blessing the server's
// `UNKNOWN_FIELD` answer would have frozen the mistake into the fixture that the
// `predict-links-no-model` scenario deep-compares. Request fixed; the subject the
// scenario id names ("no trained model") is what gets recorded again.
write("predict_links_error.json", await postErr("/predict-links", {
  model: "default", head: "Heineken", relation: "brewedBy", top_k: 5,
})); // 400 BAD_REQUEST — no trained model (training is non-deterministic; fixture the precondition)
write("error_validation.json", await postErr("/actions/add-axiom", { kind: "bogus" })); // 400 BAD_REQUEST — unknown axiom kind (rejected pre-commit, no mutation)
// #950 step 1 — this capture used to send `?x FROBNICATE Beer`, which is a
// `QueryError::UnknownIri` and now answers its OWN code (`UNKNOWN_IRI`), so it
// would no longer pin the catch-all. The query below is a `DimensionMismatch`
// against the seeded 4-dim `default` collection: a genuine catch-all condition,
// reachable, non-mutating and deterministic. `error_query_error.json` therefore
// keeps both its name and its meaning.
write("error_query_error.json", await postErr("/query", { query: "FIND ?x WHERE NEAR ?x.default TO [1.0, 0.0] LIMIT 3" })); // 400 QUERY_ERROR
// 0.9.7 `?format=` hint on /import/owl — rejected before the body is parsed,
// so nothing is imported. The message enumerates the accepted formats.
{
  const r = await fetch(BASE + "/import/owl?format=bogus", {
    method: "POST",
    headers: { "content-type": "text/turtle", accept: "application/json" },
    body: "@prefix : <http://example.org/> .\n",
  });
  write("import_owl_format_bad.json", await r.json()); // 400 BAD_REQUEST — "unknown ?format=bogus; expected one of ..."
}

// ── prod-07 W2 / gate G8 — operations that declared a 2xx schema with no
// VALIDATED evidence. A schema nobody compared against a real response is a
// guess that looks like a contract: `POST /backup`'s declared 200 was missing
// `size`, `timestamp`, `profile` and `includes` for as long as it existed,
// while the only "evidence" was an inline expectation that ignore_path'd two of
// them. These captures are the real bodies.
//
// Placed before the mutating no-ops below, per this file's ordering discipline:
// every capture here is non-mutating (the transaction is rolled back; the OWL
// preview applies to a clone and commits nothing), so the shapes reflect the
// same seeded state every other fixture was taken from.
write("ready_response.json", await get("/ready"));          // + the three 0.9.12 format versions
// schema-08 §1.1 — the public capability-negotiation body. Non-mutating and
// parameter-free, so it belongs in this block.
//
// ⚠️ THIS FIXTURE GOES SILENTLY STALE, and the reason is NOT the declared types.
// It is `class: "documentation"` with `scenarios: []` in `fixtures.lock.json`:
// no scenario deep-compares it to a live server, so NOTHING notices when its
// recorded values stop matching the build. That is the same property keeping
// `ready_response.json`'s `"version": "0.9.16"` green on a 0.9.17 tree. (The
// schema typing `version` as `string` only stops gate G4 from objecting; G4 was
// never the thing that would have caught a stale VALUE.)
//
// The asymmetry that follows is worth knowing before you trust this file:
//   * `$.version`      — stale here, and harmless: nothing pins the release
//                        number except `/ready`'s Rust test, which reads
//                        `CARGO_PKG_VERSION` rather than this file.
//   * `$.oxdb_version` — stale here and NOT harmless: on an OXDB_VERSION bump
//                        this fixture keeps claiming the old integer while
//                        `test/bruno/v1/00 Smoke/13 Version.yml` (which pins it
//                        with `eq`) goes RED and `version_contract.rs` (which
//                        reads the constant) stays green. So the bump is caught,
//                        but re-recording THIS file is a manual step nothing
//                        prompts — do it in the same commit as the bump.
// Do NOT add a scenario that deep-compares this fixture without first
// ignore_path'ing `$.version`.
write("version_response.json", await get("/version"));
// `GET /api/v1/instance` — the licence block the UI reads before it holds a token.
// A SIBLING of `/version`, not an extension of it, so it gets its own fixture.
// `$.build.commit`/`$.build.date` are redacted (see `determinism.mjs`). The server
// under capture must run a licence that grants every feature, passed inline in
// `$OXD_LICENSE`: that is what makes `licence.state` `valid`, `upload_allowed`
// false and all four `features` true in the recorded body.
write("instance_response.json", await get("/api/v1/instance"));
write("classes_list.json", await get("/classes"));
write("query_stats.json", await get("/admin/query-stats")); // populated by the queries captured above
{
  // A transaction is opened, INSPECTED, and rolled back — the fixture is the
  // inspect shape, and the rollback keeps this capture non-mutating like its
  // neighbours.
  const begun = await post("/txn", {});
  write("txn_detail.json", await get(`/txn/${begun.txn_id}`));
  await post(`/txn/${begun.txn_id}/_rollback`, {});
}
{
  // Bounded bulk-TBox dry run (prod-04 W1): applies to a CLONE and commits
  // nothing, so it is safe here. One axiom the seed does not already carry.
  const r = await fetch(BASE + "/import/owl/_preview", {
    method: "POST",
    headers: { "content-type": "text/turtle", accept: "application/json" },
    body:
      "@prefix owl: <http://www.w3.org/2002/07/owl#> .\n" +
      "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n" +
      "@prefix : <http://example.org/beverages#> .\n" +
      ":Porter a owl:Class ; rdfs:subClassOf :Beer .\n",
  });
  write("import_owl_preview.json", await r.json());
}
{
  // rl-04 §1 (lane W2-2) wire-sync audit F1 — no captured scenario anywhere
  // produced a non-empty violations/violation_witnesses list, so the
  // ViolationWitness schema and the SDK models were never exercised against
  // a real witness row. Non-mutating (applies to a clone, same discipline as
  // the block above): stages three independent property clashes, one per
  // rl-04 §1 shape (standard OWL 2 conformance fixtures,
  // conformance/owl-rl/consistency/New-Feature-{NegativeObjectPropertyAssertion,
  // IrreflexiveProperty,NegativeDataPropertyAssertion}-001.owx, combined).
  const r = await fetch(BASE + "/import/owl/_preview", {
    method: "POST",
    headers: { "content-type": "application/xml", accept: "application/json" },
    body:
      '<?xml version="1.0"?>\n' +
      '<Ontology xmlns="http://www.w3.org/2002/07/owl#"\n' +
      '     xml:base="http://www.w3.org/2002/07/owl#"\n' +
      '     xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"\n' +
      '     xmlns:xml="http://www.w3.org/XML/1998/namespace"\n' +
      '     xmlns:xsd="http://www.w3.org/2001/XMLSchema#"\n' +
      '     xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#">\n' +
      '    <Prefix name="owl" IRI="http://www.w3.org/2002/07/owl#"/>\n' +
      '    <Prefix name="rdf" IRI="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>\n' +
      '    <Prefix name="xml" IRI="http://www.w3.org/XML/1998/namespace"/>\n' +
      '    <Prefix name="xsd" IRI="http://www.w3.org/2001/XMLSchema#"/>\n' +
      '    <Prefix name="rdfs" IRI="http://www.w3.org/2000/01/rdf-schema#"/>\n' +
      '    <Declaration>\n        <ObjectProperty IRI="http://example.org/hasSon"/>\n    </Declaration>\n' +
      '    <Declaration>\n        <ObjectProperty IRI="http://example.org/marriedTo"/>\n    </Declaration>\n' +
      '    <Declaration>\n        <DataProperty IRI="http://example.org/hasAge"/>\n    </Declaration>\n' +
      '    <Declaration>\n        <NamedIndividual IRI="http://example.org/Peter"/>\n    </Declaration>\n' +
      '    <Declaration>\n        <NamedIndividual IRI="http://example.org/Meg"/>\n    </Declaration>\n' +
      '    <!-- prp-npa1: an Edge witness (subject, property, object) -->\n' +
      '    <ObjectPropertyAssertion>\n        <ObjectProperty IRI="http://example.org/hasSon"/>\n        <NamedIndividual IRI="http://example.org/Peter"/>\n        <NamedIndividual IRI="http://example.org/Meg"/>\n    </ObjectPropertyAssertion>\n' +
      '    <NegativeObjectPropertyAssertion>\n        <ObjectProperty IRI="http://example.org/hasSon"/>\n        <NamedIndividual IRI="http://example.org/Peter"/>\n        <NamedIndividual IRI="http://example.org/Meg"/>\n    </NegativeObjectPropertyAssertion>\n' +
      '    <!-- prp-irp: a SelfEdge witness (individual, property) -->\n' +
      '    <ObjectPropertyAssertion>\n        <ObjectProperty IRI="http://example.org/marriedTo"/>\n        <NamedIndividual IRI="http://example.org/Peter"/>\n        <NamedIndividual IRI="http://example.org/Peter"/>\n    </ObjectPropertyAssertion>\n' +
      '    <IrreflexiveObjectProperty>\n        <ObjectProperty IRI="http://example.org/marriedTo"/>\n    </IrreflexiveObjectProperty>\n' +
      '    <!-- prp-npa2: a DataEdge witness (subject, property) -->\n' +
      '    <DataPropertyAssertion>\n        <DataProperty IRI="http://example.org/hasAge"/>\n        <NamedIndividual IRI="http://example.org/Meg"/>\n        <Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#integer">5</Literal>\n    </DataPropertyAssertion>\n' +
      '    <NegativeDataPropertyAssertion>\n        <DataProperty IRI="http://example.org/hasAge"/>\n        <NamedIndividual IRI="http://example.org/Meg"/>\n        <Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#integer">5</Literal>\n    </NegativeDataPropertyAssertion>\n' +
      "</Ontology>\n",
  });
  write("import_owl_preview_witnesses.json", await r.json());
}

// ── rl-09 TODO 3 — `SubsumptionDiff`, which NOTHING validated ───────────────
//
// `openapi/components/schemas/SubsumptionDiff.yaml` declares 17 required
// properties plus two conditional ones, and before these three captures
// `grep -rln individuals_gaining test/ sdk/ web-next/` came back EMPTY: G4
// only validates captured fixtures, `openapi_conformance.rs` never probes
// `_preview`, and the wire-baseline's preview entries are all 400s. The
// headline deliverable of the rl- series was declared and validated by
// nothing.
//
// Three captures, chosen so that between them every property is RECORDED and
// all THREE values of the `conservative` tri-state are exercised — an empty
// array validates against `type: array` trivially, so "recorded as `[]`" is
// not coverage:
//
//   (1) `edges_added` NON-EMPTY, `conservative: true`  — below.
//   (2) the SAME proposal at `max_diff_pairs=1`: `truncated: true`,
//       `conservative: null`, `unknown_reason`.
//   (3) `POST /consistency/check` with `diff: true`: `added` /
//       `memberships_added` / `individuals_gaining` non-empty and
//       `conservative: false` with `non_conservative_reason`.
//   (4) the same route retracting an axiom: `removed` /
//       `memberships_removed` / `individuals_losing` non-empty — the
//       WITHDRAWAL direction, which (1)-(3) only ever record as `[]`.
//
// Non-mutating, like the two blocks above: `_preview` applies to a clone, and
// `/consistency/check` is a read-only dry run. No new route, no new query
// parameter, no edition gate (rl-00 §7-G): `?diff` and `?max_diff_pairs`
// already exist on `_preview`, and `diff` / `max_diff_pairs` already exist in
// the `/consistency/check` body.
//
// ⚠️ THE BARE IRIs IN THE DOCUMENT BELOW ARE DELIBERATE and the two
// "no scheme and no base was supplied" warnings in the recorded body are the
// point, not a mistake. `seed.sh` drives the `oxd` CLI, which interns BARE
// terms (`GET /ontology` answers `["AlcoholicBeverage", "Beer", …]`, and
// `GET /properties` answers `manager`, not an absolute IRI). An OWL document
// using absolute IRIs therefore cannot name anything the seed committed, and
// the diff would be a self-contained upload diffed against nothing — which
// would not test that the diff is taken against COMMITTED state at all. The
// bare spelling is what reaches `manager(Alice, Carol)` / `manager(Bob, Carol)`,
// so `SubObjectPropertyOf(manager reportsTo)` makes CR7 derive
// `reportsTo(Alice, Carol)` and `reportsTo(Bob, Carol)` — two DERIVED rows in
// `edges_added`, over edges this upload did not supply.
const DIFF_OFN =
  "Ontology(<http://ex.org/rl09diff>\n" +
  "Declaration(ObjectProperty(<manager>))\n" +
  "Declaration(ObjectProperty(<reportsTo>))\n" +
  "SubObjectPropertyOf(<manager> <reportsTo>)\n" +
  ")\n";
async function previewDiff(query) {
  const r = await fetch(BASE + "/import/owl/_preview" + query, {
    method: "POST",
    headers: { "content-type": "text/plain", accept: "application/json" },
    body: DIFF_OFN,
  });
  return r.json();
}
// (1) the uncapped diff: `edges_added` non-empty and `conservative: true`
// (reachable ONLY when nothing was capped — `Conservativity::evaluate` demands
// a `NotTruncated` token for that arm).
write("import_owl_preview_diff.json", await previewDiff("?diff=true"));
// (2) the SAME proposal capped at one pair per list, so the tri-state lands on
// its third value. `conservative: null` is NOT "no": a consumer that narrows
// this field to a boolean turns "we cannot tell" into "nothing moved", which is
// the opposite of the honest answer. `edges_added_total` stays 2 while
// `edges_added` holds 1, so the reader is told the scale as well as the
// verdict's absence.
write("import_owl_preview_diff_truncated.json", await previewDiff("?diff=true&max_diff_pairs=1"));
// (3) `/consistency/check`'s diff form. ALSO the recorded evidence for this
// route's `reached` / `diff` / `rl_rules` / `rule_set`, none of which the
// plain gate form emits — G11 reds on a declared field no recorded response
// carries, and `rl_rules` / `rule_set` are declared on this arm as of the
// rl-04 W3 honest-count fix.
write("consistency_check_diff.json", await post("/consistency/check", {
  diff: true,
  assertions: [{ kind: "subclass", sub: "Stout", sup: "Lager" }],
}));
// (4) the WITHDRAWAL direction. `retract_subclass` is the only assertion kind
// that can shrink a closure, so it is the only way `removed`, `removed_total`,
// `memberships_removed`, `memberships_removed_total` and `individuals_losing`
// are ever recorded as anything but zero/empty.
write("consistency_check_diff_retract.json", await post("/consistency/check", {
  diff: true,
  assertions: [{ kind: "retract_subclass", sub: "Lager", sup: "Beer" }],
}));

// Mutating governance no-ops LAST. These append a (duplicate) class assertion /
// subclass axiom, so the scenarios that use them are ordered last too.
write("action_assert_typed.json", await post("/actions/assert-typed", { individual: "Guinness", class: "Stout" }));
write("action_add_axiom.json", await post("/actions/add-axiom", { kind: "subclass", sub: "Lager", sup: "Beer" }));

// schema-07 §1.3 G8 — `POST /ontology/deltas` declares a 2xx schema with no
// recorded evidence. Ordered in this same no-later-ontology-reader tail: it
// bumps `ontology_revision` by one (the `touched_tbox` single-bump rule) via
// an add-class + a named/named subclass_of axiom + an add-individual + a
// class_assertion referencing the class the first delta in this SAME publish
// created — deltas apply in order, so the later ones depend on the earlier
// ones. `base_revision` is fetched live from `/ontology/summary` immediately
// before the publish, same as this PR's own Bruno smoke test does via its
// `deltaBaseRevision` variable, so this capture stays correct however many
// other mutating captures run before it. Bound via `openapi/fixture-map.json`
// rather than a `sdk/_contract/scenarios.json` deep-compare: `ontology_revision`
// is a monotonic counter whose value depends on how many ontology-mutating
// scenarios ran first, and pinning it with an inline expectation previously
// made a scenario depend on cross-suite replay order (see the schema-04
// `ontology_revision` comments elsewhere in `scenarios.json`).
{
  const { ontology_revision } = await get("/ontology/summary");
  write("ontology_deltas_publish.json", await post("/ontology/deltas", {
    base_revision: ontology_revision,
    label: "contract capture: publish a class + axiom + individual",
    client_txn: "contract-capture-1",
    deltas: [
      { op: "add-class", meta: { iri: "http://ex/zzz_DeltaCaptureDemo", labels: { en: "Delta Capture Demo" } } },
      { op: "add-axiom", axiom: { kind: "subclass_of", sub: { kind: "named", iri: "http://ex/zzz_DeltaCaptureDemo" }, super: { kind: "named", iri: "http://www.w3.org/2002/07/owl#Thing" } } },
      { op: "add-individual", meta: { iri: "http://ex/zzz_DeltaCaptureDemoInstance", labels: {} } },
      { op: "add-axiom", axiom: { kind: "class_assertion", individual: "http://ex/zzz_DeltaCaptureDemoInstance", cls: { kind: "named", iri: "http://ex/zzz_DeltaCaptureDemo" } } },
    ],
    gate: false,
    force: false,
  }));
}

// reasoner-why-05 — `POST /why {"kind":"inconsistency"}`'s composed
// justification, never exercised by any scenario before this. MUTATING, and
// genuinely LEAVES THE SEED INCONSISTENT for the rest of this run — placed
// here, after every other capture that needs `classified: true`/a consistent
// ontology, and before only the two G8 captures below that neither read nor
// care about classification state. `POST /individuals/{iri}/_classes` is the
// raw, ungated additive write (no consistency check at write time, unlike
// `/actions/assert-typed`): asserts Heineken (already Lager⊑Beer⊑
// AlcoholicBeverage) into RedWine⊑Wine too, and Beer/Wine are disjoint in this
// seed (`seed.sh`'s own disjointness block). Reclassify so the contradiction
// is REAL, not a preview, then capture the composed trace: `Disjoint(Beer,
// Wine)` + the derivation of `Heineken:Beer` (asserted Lager, two SubClassOf
// hops) + the direct `Heineken:RedWine` assertion.
await post("/individuals/Heineken/_classes", { classes: ["RedWine"] });
await post("/classify", {});
write("why_inconsistency.json", await post("/why", { kind: "inconsistency" }));

// prod-07 W2 — the two remaining G8 operations, both of which have to be LAST.
//
// `POST /backup` writes a file into the data dir, and its scenario
// (`backup-permitted-on-loopback`) used to assert an INLINE body with
// `ignore_paths: ["$.size", "$.timestamp"]`. G4 treats a partial inline
// expectation as unvalidatable, so the declared schema was never compared with a
// real response — and it was missing four fields the server answers, two of them
// the very ones that scenario ignore_path'd. A fixture fixes that: `ignore_paths`
// still absorbs the volatile VALUES at replay time, but every KEY is recorded, so
// G4 validates the whole shape. Same request body as the scenario.
write("backup_response.json", await post("/backup", { name: "snap1" }));

// `DELETE /admin/query-stats` resets the table, so it must run after
// `query_stats.json` was captured above — otherwise that fixture is empty.
{
  const r = await fetch(BASE + "/admin/query-stats", {
    method: "DELETE",
    headers: { accept: "application/json" },
  });
  write("query_stats_reset.json", await r.json());
}

const metrics = await (await fetch(BASE + "/metrics")).text();
// #1037: sorted BEFORE the slice. The old `filter(...).slice(0, 12)` took the
// first twelve lines of a registry whose iteration order is a map order, so each
// run kept a different TWELVE LINES — 9 of 12 changed identity between two runs
// on the same seed. See `canonicaliseMetrics`.
write("metrics_excerpt.txt", canonicaliseMetrics(metrics, 12));

// Every rule in determinism.mjs must have selected something. The fixtures the
// DESTRUCTIVE sibling script owns are skipped here; it asserts its own.
assertAllRulesFired(TXN_CAPTURE_OWNS);

console.log("\nfixture capture complete.");
