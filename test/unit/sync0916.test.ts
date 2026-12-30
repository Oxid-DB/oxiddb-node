import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OxidClient,
  OxidHttpError,
  type AdminCheckpointResponse,
  type AdminMemoryReclaimResponse,
  type ClassDetailResponse,
  type ClassDrift,
  type ClassSchemaResponse,
  type ClassifyResponse,
  type ConfigApplyResponse,
  type ConfigHistoryResponse,
  type ConfigPlanResponse,
  type ConfigResponse,
  type ConfigRollbackResponse,
  type ConsistencyCheckResponse,
  type EffectiveClassSchemaResponse,
  type EmbedderProbeResponse,
  type ExplainAnalyzeResponse,
  type FragmentReport,
  type HealthProbeResponse,
  type ImportOwlPreviewResponse,
  type ImportCheckpoint,
  type ImportResponse,
  type IndividualResponse,
  type IndividualSimilarResponse,
  type ListClassSchemasResponse,
  type ListClassesResponse,
  type MappingInfo,
  type MappingsResponse,
  type MemoryReport,
  type OntologyResponse,
  type OxidErrorCode,
  type PutClassSchemaResponse,
  type QueryResponse,
  type QueryStatsEntry,
  type QueryStatsResetResponse,
  type QueryStatsResponse,
  type SubsumptionDiff,
} from "../../src/index.js";
import { CONTRACT_DIR } from "../helpers/server.js";

// --- sync0916 (0.9.16 wire): request shapes + fixture decoding for every new method/flag ---
//
// Same shape as the `sdk-sync-01` block in client.test.ts: a mocked `fetch`
// captures the URL / method / headers / body the SDK emits, and the recorded
// fixtures under sdk/_contract/fixtures (captured on 0.9.16) are decoded into
// the SDK's types. `expectShape` goes one step further than the older block:
// it compares a fixture's key set against the interface's key set in BOTH
// directions (every required key present, no key the model does not know), so
// a field the server adds or the model misspells is a red test, not a silent
// `undefined`.

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

let calls: Captured[];

const jsonResponse = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockFetch(response: () => Response = jsonResponse({ ok: true })) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const i = (init ?? {}) as RequestInit;
    calls.push({
      url: String(url),
      method: i.method ?? "GET",
      headers: (i.headers ?? {}) as Record<string, string>,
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

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(CONTRACT_DIR, "fixtures", name), "utf8")) as T;

/**
 * Key-by-key shape check. `spec` must name EVERY key of `T` (TypeScript
 * enforces that through `Record<keyof T, …>`), tagged `"req"` or `"opt"`. The
 * object must carry every `"req"` key and nothing outside `spec`.
 */
function expectShape<T extends object>(obj: T, spec: Record<keyof T, "req" | "opt">): void {
  const actual = Object.keys(obj);
  const known = Object.keys(spec);
  for (const k of known) {
    if (spec[k as keyof T] === "req") expect(actual, `required key "${k}" missing`).toContain(k);
  }
  for (const k of actual) expect(known, `key "${k}" is not modelled`).toContain(k);
}

describe("sync0916 — request shapes (mocked transport)", () => {
  it("healthLive / healthQuery: GET, and a 503 body is returned, not thrown", async () => {
    mockFetch(jsonResponse({ healthy: true }));
    const live = await client().healthLive();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/health/live", method: "GET" });
    expect(live.healthy).toBe(true);
    mockFetch(jsonResponse({ healthy: false }, 503));
    const q: HealthProbeResponse = await client().healthQuery();
    expect(calls[1]).toMatchObject({ url: "http://oxd.test/health/query", method: "GET" });
    expect(q.healthy).toBe(false);
  });

  it("schema / ontology: include_deprecated travels as a query flag; bare path when unset", async () => {
    mockFetch(jsonResponse({ classes: [], individuals: 0, collections: [], classified: true, consistent: true }));
    await client().schema();
    await client().schema({ include_deprecated: true });
    mockFetch(jsonResponse(fixture<OntologyResponse>("ontology_response.json")));
    await client().ontology();
    const o = await client().ontology({ include_deprecated: false });
    expect(calls.map((c) => c.url)).toEqual([
      "http://oxd.test/schema",
      "http://oxd.test/schema?include_deprecated=true",
      "http://oxd.test/ontology",
      "http://oxd.test/ontology?include_deprecated=false",
    ]);
    expect(o.subclass_of).toContainEqual(["Lager", "Beer"]);
    expect(o.deprecated).toEqual([]);
    expect(o.individuals["Heineken"]!.classes).toEqual(["Lager"]);
    expect(o.individuals["Heineken"]!.collections).toEqual(["default"]);
  });

  it("query / explain / explainAnalyze: classes + inferred are TOP-LEVEL body flags, not hydrate members", async () => {
    mockFetch(jsonResponse(fixture<QueryResponse>("query_classes.json")));
    await client().query({ query: "FIND ?x WHERE ?x IS-A Beer", classes: true, inferred: true });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ query: "FIND ?x WHERE ?x IS-A Beer", classes: true, inferred: true });
    mockFetch(jsonResponse({ strategy: "LogicalOnly", display: "", logical_stages: [], estimated_results: 0, total_individuals: 0, combined_selectivity: 0, vector_stages: [] }));
    await client().explain({ query: "FIND ?x", classes: true, max_millis: 50 });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ query: "FIND ?x", classes: true, max_millis: 50 });
    mockFetch(jsonResponse(fixture<ExplainAnalyzeResponse>("explain_analyze_response.json")));
    await client().explainAnalyze({ query: "FIND ?x", classes: true, inferred: false });
    expect(JSON.parse(calls[2]!.body!)).toEqual({ query: "FIND ?x", classes: true, inferred: false });
    // Old request bytes unchanged when the new flags are unset.
    mockFetch(jsonResponse(fixture<QueryResponse>("query_response_basic.json")));
    await client().query({ query: "FIND ?x" });
    expect(calls[3]!.body).toBe('{"query":"FIND ?x"}');
  });

  it("query: inferred without classes is the server's 400 (passed through as OxidHttpError)", async () => {
    mockFetch(jsonResponse({ error: "`inferred` requires `classes`", code: "BAD_REQUEST" }, 400));
    await expect(client().query({ query: "FIND ?x", inferred: true })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });
  });

  it("individualSimilar: classes + inferred join k + collection as query params", async () => {
    mockFetch(jsonResponse(fixture<IndividualSimilarResponse>("individual_similar_classes.json")));
    const r = await client().individualSimilar("Heineken", { k: 2, collection: "default", classes: true, inferred: true });
    expect(calls[0]!.url).toBe("http://oxd.test/individuals/Heineken/_similar?k=2&collection=default&classes=true&inferred=true");
    expect(r.classified).toBe(true);
    expect(r.results[0]!.classes).toEqual(["Lager", "Pilsner"]);
    expect(r.results[0]!.inferred_classes).toContain("Beverage");
    await client().individualSimilar("Heineken");
    expect(calls[1]!.url).toBe("http://oxd.test/individuals/Heineken/_similar");
  });

  it("listClasses: offset / limit / include_deprecated; bare path when unset", async () => {
    mockFetch(jsonResponse(fixture<ListClassesResponse>("classes_list.json")));
    const r = await client().listClasses({ offset: 1, limit: 2, include_deprecated: true });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes?offset=1&limit=2&include_deprecated=true", method: "GET" });
    expect(r.total).toBe(18);
    expect(r.classes[0]).toEqual({ deprecated: false, iri: "AlcoholicBeverage" });
    await client().listClasses();
    expect(calls[1]!.url).toBe("http://oxd.test/classes");
  });

  it("classDetail: GET /classes/{iri} with an encoded IRI", async () => {
    mockFetch(jsonResponse({ iri: "ns:Beer", parents: ["AlcoholicBeverage"], children: ["Lager"], deprecated: false, direct_members: 0, extent: 12 }));
    const r: ClassDetailResponse = await client().classDetail("ns:Beer");
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes/ns%3ABeer", method: "GET" });
    expect(r.extent).toBe(12);
    expect(r.children).toEqual(["Lager"]);
  });

  it("classDrift: GET /classes/{iri}/_drift with the individuals flag; decodes the recorded fixture", async () => {
    mockFetch(jsonResponse(fixture<ClassDrift>("class_drift.json")));
    const d = await client().classDrift("ex#Employee", { individuals: true });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes/ex%23Employee/_drift?individuals=true", method: "GET" });
    expect(calls[0]!.body).toBeUndefined();
    expect(d.extent).toBe(3);
    expect(d.undeclared["email"]).toEqual({ count: 1, kinds: ["string"] });
    expect(d.missing_required).toEqual({ name: 1 });
    expect(d.missing_required_individuals).toEqual(["ex#e2"]);
    expect(d.missing_vector).toEqual({ people: 3 });
    expect(d.warnings).toEqual(["collection 'people' does not exist"]);
    expect(d.individuals).toEqual({ with_undeclared: 2, missing_required: 1 });
    await client().classDrift("Beer");
    expect(calls[1]!.url).toBe("http://oxd.test/classes/Beer/_drift");
  });

  it("classSchema: bare GET, ?effective=true, and the two response shapes", async () => {
    mockFetch(jsonResponse(fixture<ClassSchemaResponse>("class_schema.json")));
    const s = await client().classSchema("ex#Person");
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes/ex%23Person/_schema", method: "GET" });
    expect(s.version).toBe(1);
    expect(s.ontology_revision).toBe(2);
    expect(s.fields.map((f) => f.name)).toEqual(["name", "email", "salary"]);
    expect(s.fields[2]!.constraints).toEqual({ min: 0 });
    expect(s.fields[2]!.unit).toBe("USD");
    expect(s.embeddings).toEqual([{ collection: "people", source_fields: ["name"] }]);

    mockFetch(jsonResponse(fixture<EffectiveClassSchemaResponse>("class_schema_effective.json")));
    const e = await client().classSchema("ex#Employee", { effective: true });
    expect(calls[1]!.url).toBe("http://oxd.test/classes/ex%23Employee/_schema?effective=true");
    expect(e.classified).toBe(false);
    expect(e.columns.map((c) => c.name)).toEqual(["name", "salary"]);
    expect(e.columns[0]!.from).toBe("ex#Person");
    expect(e.inherited[0]).toMatchObject({ distance: 1, from: "ex#Person", via: "asserted" });
    expect(e.conflicts[0]!.name).toBe("email");
    expect(e.conflicts[0]!.declarations).toHaveLength(2);
    expect(e.conflicts[0]!.suggested).toMatchObject({ name: "email", required: true, overrides: true });
    expect(e.embeddings[0]).toEqual({ config: { collection: "people", source_fields: ["name"] }, from: "ex#Person" });
  });

  it("listClassSchemas: offset / limit / effective; effective_fields only with the flag", async () => {
    mockFetch(jsonResponse(fixture<ListClassSchemasResponse>("class_schemas_list.json")));
    const r = await client().listClassSchemas({ offset: 0, limit: 300 });
    expect(calls[0]!.url).toBe("http://oxd.test/classes/_schemas?offset=0&limit=300");
    expect(r.total).toBe(2);
    expect(r.schemas[1]!.own_fields).toHaveLength(3);
    expect(r.schemas[1]!.effective_fields).toBeUndefined();
    mockFetch(jsonResponse(fixture<ListClassSchemasResponse>("class_schemas_list_effective.json")));
    const eff = await client().listClassSchemas({ effective: true });
    expect(calls[1]!.url).toBe("http://oxd.test/classes/_schemas?effective=true");
    expect(eff.schemas[1]!.effective_fields![1]).toMatchObject({ name: "email", from: "ex#Person", patterns: ["^[^@\\s]+@[^@\\s]+$"] });
  });

  it("putClassSchema: PUT with the schema body + assert_reasoned; 422 SCHEMA_INVALID carries issues on the error body", async () => {
    mockFetch(jsonResponse(fixture<PutClassSchemaResponse>("class_schema_put.json")));
    const schema = { class: "ex#Person", version: 1 as const, fields: [{ name: "name", required: true, type: { base: "string" as const } }], embeddings: [] };
    const r = await client().putClassSchema("ex#Person", schema, { assert_reasoned: true });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes/ex%23Person/_schema?assert_reasoned=true", method: "PUT" });
    expect(JSON.parse(calls[0]!.body!)).toEqual(schema);
    expect(r.ok).toBe(true);
    expect(r.ontology_revision).toBe(3);
    expect(r.warnings[0]).toMatchObject({ code: "ref.unknownClass", field: "badge", level: "warning", params: { target: "ex#Unknown" } });
    await client().putClassSchema("ex#Person", schema);
    expect(calls[1]!.url).toBe("http://oxd.test/classes/ex%23Person/_schema");

    mockFetch(jsonResponse({ code: "SCHEMA_INVALID", error: "schema has 1 issue", issues: [{ code: "namespace.unresolvable", level: "error", message: "schema.issue.namespace.unresolvable", params: { class: "Person" } }] }, 422));
    try {
      await client().putClassSchema("Person", schema);
      throw new Error("expected SCHEMA_INVALID");
    } catch (e) {
      expect(e).toBeInstanceOf(OxidHttpError);
      const err = e as OxidHttpError;
      expect(err.status).toBe(422);
      expect(err.code).toBe("SCHEMA_INVALID");
      expect(err.body?.issues?.[0]?.code).toBe("namespace.unresolvable");
    }
  });

  it("deleteClassSchema: DELETE, no body (204)", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await expect(client().deleteClassSchema("ex#Person")).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/classes/ex%23Person/_schema", method: "DELETE" });
    expect(calls[0]!.body).toBeUndefined();
  });

  it("txn.createClass: POST /classes?txn= with the autocommit {class, parent} body", async () => {
    mockFetch(jsonResponse({ txn_id: 11 }));
    const txn = await client().begin();
    mockFetch(() => new Response(null, { status: 201 }));
    await expect(txn.createClass({ class: "Ale", parent: "Beer" })).resolves.toBeUndefined();
    expect(calls[1]).toMatchObject({ url: "http://oxd.test/classes?txn=11", method: "POST" });
    expect(calls[1]!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[1]!.body!)).toEqual({ class: "Ale", parent: "Beer" });
    await txn.createClass({ class: "Stout" });
    expect(calls[2]!.body).toBe('{"class":"Stout"}');
  });

  it("txn.putClassSchema / txn.deleteClassSchema / txn.registerMapping(replace): ?txn= appended", async () => {
    mockFetch(jsonResponse({ txn_id: 9 }));
    const txn = await client().begin();
    mockFetch(jsonResponse({ ok: true, asserted_axioms: 0, ontology_revision: 4, warnings: [] }));
    await txn.putClassSchema("ex#Person", { class: "ex#Person", version: 1, fields: [], embeddings: [] }, { assert_reasoned: false });
    expect(calls[1]!.url).toBe("http://oxd.test/classes/ex%23Person/_schema?assert_reasoned=false&txn=9");
    expect(calls[1]!.method).toBe("PUT");
    mockFetch(() => new Response(null, { status: 204 }));
    await txn.deleteClassSchema("ex#Person");
    expect(calls[2]!.url).toBe("http://oxd.test/classes/ex%23Person/_schema?txn=9");
    mockFetch(jsonResponse({ ok: true, collection: "people", auto_type: true, replaced: true, changed: true, embed: null }));
    await txn.registerMapping({ collection: "people", class: "Person", field_mappings: [] }, { replace: true });
    expect(calls[3]!.url).toBe("http://oxd.test/collections/_map?replace=true&txn=9");
  });

  it("collection / collectionOrphans / deleteCollectionOrphans: paths + query params", async () => {
    mockFetch(jsonResponse({ name: "default", dimensions: 4, vectors: 20, metric: "cosine", default: true, quantization: "none", cold_f32: false, hnsw: { m: 16, m_max0: 32, ef_construction: 200, ef_search: 64 }, non_unit: 0 }));
    const c = await client().collection("my coll");
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/collections/my%20coll", method: "GET" });
    expect(c.non_unit).toBe(0);
    mockFetch(jsonResponse({ collection: "default", orphans: ["orphan"], total: 1, unresolvable: 0 }));
    const o = await client().collectionOrphans("default", { limit: 5 });
    expect(calls[1]!.url).toBe("http://oxd.test/collections/default/_orphans?limit=5");
    expect(o.orphans).toEqual(["orphan"]);
    mockFetch(jsonResponse({ collection: "default", deleted: 1 }));
    const d = await client().deleteCollectionOrphans("default", { expected_total: 1 });
    expect(calls[2]).toMatchObject({ url: "http://oxd.test/collections/default/_orphans?expected_total=1", method: "DELETE" });
    expect(d.deleted).toBe(1);
    await client().collectionOrphans("default");
    expect(calls[3]!.url).toBe("http://oxd.test/collections/default/_orphans");
  });

  // #2115 — what listMappings returns can be sent back; an older server only counts.
  it("listMappings: field_mappings has the shape registerMapping takes", async () => {
    const fx = fixture<MappingsResponse>("mappings_list.json");
    mockFetch(jsonResponse(fx));
    const people = (await client().listMappings()).mappings[0]!;
    expectShape<MappingInfo>(people, {
      collection: "req",
      class: "req",
      auto_type: "req",
      field_count: "req",
      field_mappings: "opt",
    });
    await client().registerMapping({ collection: "people", class: "Person", field_mappings: people.field_mappings! }, { replace: true });
    expect(JSON.parse(calls[1]!.body as string).field_mappings).toEqual(fx.mappings[0]!.field_mappings);
  });

  it("registerMapping: ?replace=true; old request bytes unchanged when unset", async () => {
    mockFetch(jsonResponse({ ok: true, collection: "people", auto_type: true, replaced: true, changed: true, embed: null }));
    const r = await client().registerMapping({ collection: "people", class: "Person", field_mappings: [] }, { replace: true });
    expect(calls[0]!.url).toBe("http://oxd.test/collections/_map?replace=true");
    expect(r.replaced).toBe(true);
    await client().registerMapping({ collection: "people", class: "Person", field_mappings: [] });
    expect(calls[1]!.url).toBe("http://oxd.test/collections/_map");
    expect(calls[1]!.body).toBe('{"collection":"people","class":"Person","field_mappings":[]}');
  });

  it("importCsv / importOwl: ?checkpoint= travels as a query param; bare path when unset", async () => {
    mockFetch(jsonResponse({ ok: true, classes_added: 0, individuals_added: 0, axioms_added: 0, checkpoint: "deferred", warnings: [] }));
    const r: ImportResponse = await client().importCsv("a,b\n", { checkpoint: "defer" });
    expect(calls[0]!.url).toBe("http://oxd.test/import/csv?checkpoint=defer");
    expect(calls[0]!.headers["content-type"]).toMatch(/text\/csv/);
    expect(r.checkpoint).toBe("deferred");
    await client().importCsv("a,b\n");
    expect(calls[1]!.url).toBe("http://oxd.test/import/csv");
    await client().importOwl("<Ontology/>", { format: "owx", base: "http://ex/", checkpoint: "immediate" });
    expect(calls[2]!.url).toBe("http://oxd.test/import/owl?format=owx&base=http%3A%2F%2Fex%2F&checkpoint=immediate");
  });

  // #1635 — `amortized` is the mode the docs now RECOMMEND for a multi-file load, and the three
  // typed SDKs (python/node/web) used to exclude it from a CLOSED union: `checkpoint: "amortized"`
  // did not compile, so the recommended recipe was unreachable from a typed caller while the server
  // and the OpenAPI enum accepted it. Both spellings are in that enum, so both are asserted; the
  // value must reach the wire untranslated.
  it("importOwl / importCsv: ?checkpoint=amortized (and the -ised spelling) type-check and travel (#1635)", async () => {
    mockFetch(jsonResponse({ ok: true, classes_added: 0, individuals_added: 0, axioms_added: 0, checkpoint: "deferred", warnings: [] }));
    const mode: ImportCheckpoint = "amortized";
    await client().importOwl("<Ontology/>", { format: "nt", checkpoint: mode });
    expect(calls[0]!.url).toBe("http://oxd.test/import/owl?format=nt&checkpoint=amortized");
    await client().importCsv("a,b\n", { checkpoint: "amortised" });
    expect(calls[1]!.url).toBe("http://oxd.test/import/csv?checkpoint=amortised");
  });

  it("importOwlPreview: raw body with the OWL content-type rules, diff / max_diff_pairs / base / format as query", async () => {
    mockFetch(jsonResponse(fixture<ImportOwlPreviewResponse>("import_owl_preview.json")));
    const r = await client().importOwlPreview("@prefix : <http://ex/> .", { format: "ttl", diff: true, max_diff_pairs: 10, base: "http://ex/" });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/import/owl/_preview?diff=true&max_diff_pairs=10&base=http%3A%2F%2Fex%2F&format=ttl", method: "POST" });
    expect(calls[0]!.headers["content-type"]).toMatch(/^text\/turtle/);
    expect(calls[0]!.body).toBe("@prefix : <http://ex/> .");
    expect(r.dry_run).toBe(true);
    expect(r.rule_set).toBe(1);
    expect(r.rl_rules).toBe(true);
    expect(r.counts.classes_added).toBe(1);
    expect(r.counts.namespaces_distinct).toBe(1);
    expect(r.violations_truncated).toBe(false);
    expect(r.diff).toBeUndefined();
    await client().importOwlPreview("<Ontology/>");
    expect(calls[1]!.url).toBe("http://oxd.test/import/owl/_preview");
    expect(calls[1]!.headers["content-type"]).toBe("application/rdf+xml");
  });

  it("exportOwlStream: GET /export/owl with format / iri / base / on_invalid; 422 OWL_EXPORT_INVALID throws before streaming", async () => {
    mockFetch(() => new Response("Ontology(<http://ex/o>)", { status: 200, headers: { "content-type": "text/owl-functional" } }));
    const stream = await client().exportOwlStream({ format: "ofn", iri: "http://ex/o", base: "http://ex/", on_invalid: "skip" });
    let buf = "";
    for await (const chunk of stream) buf += chunk;
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/export/owl?format=ofn&iri=http%3A%2F%2Fex%2Fo&base=http%3A%2F%2Fex%2F&on_invalid=skip", method: "GET" });
    expect(buf).toBe("Ontology(<http://ex/o>)");
    await client().exportOwlStream().then((s) => s.destroy());
    expect(calls[1]!.url).toBe("http://oxd.test/export/owl");
    mockFetch(jsonResponse({ error: "cannot be written as valid ttl", code: "OWL_EXPORT_INVALID" }, 422));
    await expect(client().exportOwlStream({ format: "ttl" })).rejects.toMatchObject({ status: 422, code: "OWL_EXPORT_INVALID" });
  });

  it("adminCheckpoint / adminMemoryReclaim: POST, no body; heap_dump as query", async () => {
    mockFetch(jsonResponse({ ok: true, ran: false, elapsed_ms: 0.003, bulk_checkpoint_pending: false, bulk_import_landed: false }));
    const cp: AdminCheckpointResponse = await client().adminCheckpoint();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/checkpoint", method: "POST" });
    expect(calls[0]!.body).toBeUndefined();
    expect(cp.ran).toBe(false);
    mockFetch(jsonResponse({ ok: true, reclaimer: "noop", rss_before: 0, rss_after: 0, freed_bytes: 0, duration_ms: 0, admission_before: "ok", admission_after: "ok", error: null, heap_dump: { ok: false, error: "heap dump is not supported by the noop reclaimer" } }));
    const r: AdminMemoryReclaimResponse = await client().adminMemoryReclaim({ heap_dump: 1 });
    expect(calls[1]).toMatchObject({ url: "http://oxd.test/admin/memory/reclaim?heap_dump=1", method: "POST" });
    expect(r.reclaimer).toBe("noop");
    expect(r.heap_dump?.ok).toBe(false);
    await client().adminMemoryReclaim();
    expect(calls[2]!.url).toBe("http://oxd.test/admin/memory/reclaim");
  });

  it("queryStats / resetQueryStats: limit + sort query; DELETE resets", async () => {
    mockFetch(jsonResponse(fixture<QueryStatsResponse>("query_stats.json")));
    const s = await client().queryStats({ limit: 10, sort: "calls" });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/query-stats?limit=10&sort=calls", method: "GET" });
    expect(s.tracked).toBe(5);
    expect(s.capacity).toBe(1024);
    expect(s.entries[0]!.shape).toContain("WITHIN ? km OF (?, ?)");
    expect(s.entries[0]!.stages.vector_micros).toBe(0);
    await client().queryStats();
    expect(calls[1]!.url).toBe("http://oxd.test/admin/query-stats");
    mockFetch(jsonResponse(fixture<QueryStatsResetResponse>("query_stats_reset.json")));
    const r = await client().resetQueryStats();
    expect(calls[2]).toMatchObject({ url: "http://oxd.test/admin/query-stats", method: "DELETE" });
    expect(r).toEqual({ cleared: 5, ok: true });
  });

  it("config family: GET /config, plan/apply bodies, history limit, rollback body", async () => {
    mockFetch(jsonResponse({ mutable_keys: ["inference.top_k"], runtime: { embedder: { provider: "manual", model: "", dim: 4 }, embedder_bindings: [], inference: { gate: "el_bot", link_prediction: true, top_k: 10 }, kge: { mode: "manual", retrain_after: 50, model: "transe", dim: 128, epochs: 100, collection: "structural" } }, toml: "[server]\n" }));
    const c: ConfigResponse = await client().config();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/config", method: "GET" });
    expect(c.mutable_keys).toContain("inference.top_k");
    expect(c.runtime.inference.top_k).toBe(10);

    mockFetch(jsonResponse({ consistent: true, diff: [{ from: 10, key: "inference.top_k", sign: "~", to: 15 }], rejected: [{ key: "server.bind", reason: "restart-only" }], violations: [] }));
    const p: ConfigPlanResponse = await client().configPlan({ changes: { "inference.top_k": 15, "server.bind": "0.0.0.0:1" } });
    expect(calls[1]).toMatchObject({ url: "http://oxd.test/config/plan", method: "POST" });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ changes: { "inference.top_k": 15, "server.bind": "0.0.0.0:1" } });
    expect(p.diff[0]).toEqual({ from: 10, key: "inference.top_k", sign: "~", to: 15 });
    expect(p.rejected[0]!.key).toBe("server.bind");
    await client().configPlan();
    expect(JSON.parse(calls[2]!.body!)).toEqual({});

    mockFetch(jsonResponse({ applied: true, consistent: true, note: "process-only", results: [{ applied: true, from: 10, key: "inference.top_k", to: 15 }], revision: 2, schema_version: { config: 1 }, violations: [] }));
    const a: ConfigApplyResponse = await client().configApply({ changes: { "inference.top_k": 15 } });
    expect(calls[3]).toMatchObject({ url: "http://oxd.test/config/apply", method: "POST" });
    expect(a.revision).toBe(2);
    expect(a.results[0]!.applied).toBe(true);

    mockFetch(jsonResponse({ cap: 16, current: 2, durable: false, note: "in-memory only", oldest: 1, retained: 2, revisions: [{ changes: [], outcome: "applied", revision: 2, schema_version: 1, source: "http", toml: "", ts_unix: 1 }] }));
    const h: ConfigHistoryResponse = await client().configHistory({ limit: 5 });
    expect(calls[4]).toMatchObject({ url: "http://oxd.test/config/history?limit=5", method: "GET" });
    expect(h.durable).toBe(false);
    expect(h.revisions[0]!.source).toBe("http");
    await client().configHistory();
    expect(calls[5]!.url).toBe("http://oxd.test/config/history");

    mockFetch(jsonResponse({ applied: false, current: 2, oldest: 1, reason: "revision 0 is not in the reload history", results: [], rolled_back: false, target_revision: 0 }));
    const rb: ConfigRollbackResponse = await client().configRollback({ revision: 0 });
    expect(calls[6]).toMatchObject({ url: "http://oxd.test/config/rollback", method: "POST" });
    expect(JSON.parse(calls[6]!.body!)).toEqual({ revision: 0 });
    expect(rb.rolled_back).toBe(false);
    expect(rb.reason).toMatch(/not in the reload history/);
  });

  it("probeEmbedder: POST /config/embedder/probe; ok:false is a 200 verdict, not an error", async () => {
    mockFetch(jsonResponse({ ok: false, provider: "ollama", error: "Ollama connection failed" }));
    const r: EmbedderProbeResponse = await client().probeEmbedder({ provider: "ollama", endpoint: "http://127.0.0.1:1", model: "x" });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/config/embedder/probe", method: "POST" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ provider: "ollama", endpoint: "http://127.0.0.1:1", model: "x" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Ollama/);
    mockFetch(jsonResponse({ ok: true, provider: "fastembed", model: "all-MiniLM-L6-v2", dim: 384, latency_ms: 12 }));
    const ok = await client().probeEmbedder({ provider: "fastembed" });
    expect(ok.dim).toBe(384);
    expect(ok.latency_ms).toBe(12);
  });

  it("checkConsistency: diff + max_diff_pairs + retract_subclass travel in the body; decodes the diff fixture", async () => {
    mockFetch(jsonResponse(fixture<ConsistencyCheckResponse>("consistency_check_diff.json")));
    const r = await client().checkConsistency({ assertions: [{ kind: "retract_subclass", sub: "Lager", sup: "Beer" }], diff: true, max_diff_pairs: 10 });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ assertions: [{ kind: "retract_subclass", sub: "Lager", sup: "Beer" }], diff: true, max_diff_pairs: 10 });
    expect(r.diff!.added).toEqual([["Stout", "Lager"]]);
    expect(r.diff!.conservative).toBe(false);
    expect(r.diff!.non_conservative_reason).toMatch(/new entailment/);
    expect(r.diff!.memberships_added_total).toBe(2);
    expect(r.rule_set).toBe(1);
    expect(r.reached?.classes).toBe(18);
  });

  it("error codes: a 0.9.16 code is typed, and an UNKNOWN code is passed through, never thrown on", async () => {
    const known: OxidErrorCode[] = [
      "DEFAULT_COLLECTION_UNRESOLVED",
      "DOCUMENT_COLLECTION_NOT_FOUND",
      "EMBEDDER_FAILED",
      "EMBEDDER_UNAVAILABLE",
      "ENTITY_NOT_IN_COLLECTION",
      "UNKNOWN_CLASS",
      "UNKNOWN_IRI",
      "VECTOR_COLLECTION_NOT_FOUND",
      "OWL_EXPORT_INVALID",
      "SCHEMA_INVALID",
      "LIMIT_TOO_LARGE",
      "ORPHAN_COUNT_MISMATCH",
    ];
    expect(known).toHaveLength(12);
    mockFetch(jsonResponse({ error: "unknown class: Nope", code: "UNKNOWN_CLASS", correlation_id: "abc" }, 400));
    await expect(client().classDrift("Nope")).rejects.toMatchObject({ status: 400, code: "UNKNOWN_CLASS" });
    mockFetch(jsonResponse({ error: "from the future", code: "SOME_FUTURE_CODE" }, 400));
    try {
      await client().classDrift("Nope");
      throw new Error("expected an OxidHttpError");
    } catch (e) {
      expect(e).toBeInstanceOf(OxidHttpError);
      expect((e as OxidHttpError).code).toBe("SOME_FUTURE_CODE");
      expect((e as OxidHttpError).body?.correlation_id).toBeUndefined();
    }
  });
});

describe("sync0916 — recorded 0.9.16 fixtures decode into the SDK types, key by key", () => {
  it("reasoner_fragment.json ↔ FragmentReport", () => {
    const fr = fixture<FragmentReport>("reasoner_fragment.json");
    expectShape<FragmentReport>(fr, {
      in_fragment: "req",
      axioms_total: "req",
      axioms_in_fragment: "req",
      axioms_unsupported: "req",
      dropped_at_normalization: "req",
      collapsed_at_import: "req",
      skipped_at_import: "req",
      stored_not_reasoned: "req",
      realization_gap_present: "req",
      conjunction_realization_gap_present: "req",
      iri_mismatches: "req",
      fully_supported: "req",
      summary: "req",
      rl_rules: "req",
      rl_profile: "req",
      reasoned_rules: "req",
      rl_union_incompleteness: "req",
    });
    expect(fr.rl_profile.in_rl_profile).toBe(true);
    expect(fr.reasoned_rules).toContain("prp-symp");
    expect(fr.iri_mismatches).toEqual([]);
  });

  it("class_drift.json ↔ ClassDrift", () => {
    expectShape<ClassDrift>(fixture<ClassDrift>("class_drift.json"), {
      class: "req",
      extent: "req",
      classified: "req",
      ontology_revision: "req",
      undeclared: "req",
      missing_required: "req",
      violations: "req",
      missing_vector: "req",
      namespace_mismatch: "req",
      individuals: "req",
      undeclared_individuals: "opt",
      missing_required_individuals: "opt",
      warnings: "opt",
      approximate: "req",
    });
  });

  it("import_owl_preview*.json ↔ ImportOwlPreviewResponse (+ SubsumptionDiff, ViolationWitness rows)", () => {
    const spec: Record<keyof ImportOwlPreviewResponse, "req" | "opt"> = {
      ok: "req",
      dry_run: "req",
      consistent: "req",
      coherent: "req",
      violations: "req",
      violations_truncated: "req",
      unsatisfiable: "req",
      reached: "req",
      budget: "req",
      rl_rules: "req",
      rule_set: "req",
      counts: "req",
      warnings: "req",
      diff: "opt",
      post_state_budget_exceeded: "opt",
    };
    const plain = fixture<ImportOwlPreviewResponse>("import_owl_preview.json");
    expectShape<ImportOwlPreviewResponse>(plain, spec);
    expectShape<ImportOwlPreviewResponse["counts"]>(plain.counts, {
      classes_added: "req",
      individuals_added: "req",
      axioms_added: "req",
      edges_added: "req",
      data_properties_added: "req",
      annotations_added: "req",
      individuals_skipped: "req",
      edges_skipped: "req",
      iris_unresolved: "req",
      axiom_annotations_dropped: "req",
      language_tags_dropped: "req",
      namespaces_distinct: "req",
    });
    const diffSpec: Record<keyof SubsumptionDiff, "req" | "opt"> = {
      added: "req",
      removed: "req",
      added_total: "req",
      removed_total: "req",
      individuals_gaining: "req",
      individuals_losing: "req",
      truncated: "req",
      max_diff_pairs: "req",
      memberships_added: "req",
      memberships_removed: "req",
      memberships_added_total: "req",
      memberships_removed_total: "req",
      edges_added: "req",
      edges_removed: "req",
      edges_added_total: "req",
      edges_removed_total: "req",
      conservative: "req",
      non_conservative_reason: "opt",
      unknown_reason: "opt",
    };
    const withDiff = fixture<ImportOwlPreviewResponse>("import_owl_preview_diff.json");
    expectShape<ImportOwlPreviewResponse>(withDiff, spec);
    expectShape<SubsumptionDiff>(withDiff.diff!, diffSpec);
    expect(withDiff.diff!.edges_added).toEqual([["Alice", "reportsTo", "Carol"], ["Bob", "reportsTo", "Carol"]]);
    expect(withDiff.diff!.conservative).toBe(true);
    const truncated = fixture<ImportOwlPreviewResponse>("import_owl_preview_diff_truncated.json");
    expectShape<SubsumptionDiff>(truncated.diff!, diffSpec);
    expect(truncated.diff!.truncated).toBe(true);
    expect(truncated.diff!.conservative).toBeNull();
    expect(truncated.diff!.unknown_reason).toMatch(/max_diff_pairs = 1/);
    const witnesses = fixture<ImportOwlPreviewResponse>("import_owl_preview_witnesses.json");
    expectShape<ImportOwlPreviewResponse>(witnesses, spec);
    expect(witnesses.consistent).toBe(false);
    expect(witnesses.violations.map((v) => v.witness)).toEqual(["self_edge", "edge", "data_edge"]);
    const edge = witnesses.violations[1]!;
    if (edge.witness === "edge") expect(edge.object).toBe("http://example.org/Meg");
    else throw new Error("expected an edge witness");
  });

  it("query_classes.json / individual_similar_classes.json / individual_detail.json ↔ hit + detail fields", () => {
    const q = fixture<QueryResponse>("query_classes.json");
    expect(q.classified).toBe(true);
    expect(q.results[1]!.classes).toEqual(["Lager", "Pilsner"]);
    expect(q.results[1]!.inferred_classes).toEqual(["Beer", "Beverage", "Lager", "Pilsner"]);
    const s = fixture<IndividualSimilarResponse>("individual_similar_classes.json");
    expect(s.classified).toBe(true);
    expect(s.results[0]!.inferred_classes).toContain("Pilsner");
    const d = fixture<IndividualResponse>("individual_detail.json");
    expectShape<IndividualResponse>(d, {
      iri: "req",
      class: "req",
      classes: "req",
      inferred_classes: "req",
      label: "opt",
      vectors: "req",
      data_properties: "req",
      object_properties: "req",
      inferred_object_properties: "req",
      annotations: "opt",
    });
    expect(d.classes).toEqual(["Lager"]);
    expect(d.inferred_object_properties).toEqual({});
  });

  it("explain_analyze_response.json ↔ ExplainAnalyzeResponse: top-level is exactly {has_scores, plan, result_count, results} (#1039)", () => {
    const r = fixture<ExplainAnalyzeResponse>("explain_analyze_response.json");
    expect(Object.keys(r).sort()).toEqual(["has_scores", "plan", "result_count", "results"]);
    expectShape<ExplainAnalyzeResponse>(r, { results: "req", result_count: "req", has_scores: "req", plan: "req", aggregation: "opt" });
    // The model never carried the two fields the spec once (wrongly) declared.
    // @ts-expect-error — `elapsed_micros` is not on the analyze top level
    expect(r.elapsed_micros).toBeUndefined();
    // @ts-expect-error — `total_count` is not on the analyze top level
    expect(r.total_count).toBeUndefined();
    expect(r.plan.document_stages).toEqual([]);
    expect(r.plan.document_collection).toBeNull();
  });

  it("classify_response.json ↔ ClassifyResponse (derived_role_assertions, violations_truncated)", () => {
    const c = fixture<ClassifyResponse>("classify_response.json");
    expectShape<ClassifyResponse>(c, {
      ok: "req",
      consistent: "req",
      coherent: "opt",
      violations: "req",
      violation_witnesses: "opt",
      violations_truncated: "opt",
      unsatisfiable: "opt",
      derived_role_assertions: "opt",
    });
    expect(c.derived_role_assertions).toBe(0);
    expect(c.violations_truncated).toBe(false);
  });

  it("admin_memory.json ↔ MemoryReport (allocator, mvcc, hardware, regions.documents_redb_cache, non_unit, cgroup bytes)", () => {
    const m = fixture<MemoryReport>("admin_memory.json");
    expectShape<MemoryReport>(m, {
      total_bytes: "req",
      regions: "req",
      vector_collections: "req",
      document_collections: "req",
      budget: "req",
      embedding_cache: "opt",
      leaks: "opt",
      allocator: "opt",
      mvcc: "opt",
      hardware: "opt",
    });
    expectShape<MemoryReport["regions"]>(m.regions, {
      ontology: "req",
      dictionary: "req",
      vectors_index: "req",
      vectors_chain: "req",
      documents: "req",
      classification: "req",
      wal_buffer: "req",
      embedding_cache: "opt",
      documents_redb_cache: "opt",
      embedders: "opt",
    });
    expectShape<MemoryReport["budget"]>(m.budget, {
      enabled: "req",
      budget_bytes: "req",
      usage_ratio: "req",
      admission_state: "req",
      rss_bytes: "opt",
      admission_bytes: "opt",
      admission_driver: "opt",
      cgroup_unreclaimable_bytes: "opt",
    });
    // hw-02: recurse into `hardware` the way #1408 made `regions` recurse — the
    // top-level check above passes trivially for a block the model merely HAS.
    expectShape<NonNullable<MemoryReport["hardware"]>>(m.hardware!, { cores: "req", memory: "req", detected_at_unix_secs: "req" });
    expectShape<NonNullable<MemoryReport["hardware"]>["cores"]>(m.hardware!.cores, {
      host_logical: "req",
      quota: "req",
      cpuset: "req",
      usable: "req",
      licensed: "req",
      effective: "opt",
      source: "req",
    });
    expectShape<NonNullable<MemoryReport["hardware"]>["memory"]>(m.hardware!.memory, {
      limit_bytes: "req",
      cgroup_limit: "req",
      host_total: "req",
      source: "req",
    });
    expect(m.allocator).toEqual({ config: null, kind: "noop", last_reclaim: null, stats: null });
    expect(m.mvcc).toEqual({ latest_ts: 0, oldest_ts: 0, ontology_versions: 1 });
    // Uncapped host: no quota, no cpuset, and the three detected counts agree. The
    // free tier runs the pools on one core.
    expect(m.hardware!.cores.source).toBe("host");
    expect(m.hardware!.cores.quota).toBeNull();
    expect(m.hardware!.cores.usable).toBe(m.hardware!.cores.host_logical);
    expect(m.hardware!.cores.licensed).toBe(m.hardware!.cores.host_logical);
    expect(m.hardware!.cores.effective).toBe(1);
    expect(m.hardware!.memory.limit_bytes).toBe(m.hardware!.memory.host_total);
    expect(m.hardware!.memory.cgroup_limit).toBeNull();
    expect(m.vector_collections[0]!.non_unit).toBe(0);
    expect(m.leaks!.vector_tombstone_ratio).toBe(0);
  });

  it("query_stats.json ↔ QueryStatsResponse / QueryStatsEntry", () => {
    const s = fixture<QueryStatsResponse>("query_stats.json");
    expectShape<QueryStatsResponse>(s, { capacity: "req", tracked: "req", evicted_total: "req", since_unix_ms: "req", sort: "req", entries: "req" });
    expectShape<QueryStatsEntry>(s.entries[0]!, {
      fingerprint: "req",
      shape: "req",
      calls: "req",
      errors: "req",
      rows: "req",
      total_micros: "req",
      mean_micros: "req",
      min_micros: "req",
      max_micros: "req",
      p50_micros: "req",
      last_seen_unix_ms: "req",
      planned_calls: "req",
      stages: "req",
    });
    expect(s.entries.find((e) => e.errors === 1)!.planned_calls).toBe(0);
    expect(s.sort).toBe("total_time");
  });

  it("classes_list.json / class_schema*.json ↔ ListClassesResponse / ClassSchemaResponse / PutClassSchemaResponse", () => {
    expectShape<ListClassesResponse>(fixture<ListClassesResponse>("classes_list.json"), { classes: "req", total: "req", offset: "req", limit: "req" });
    expectShape<ClassSchemaResponse>(fixture<ClassSchemaResponse>("class_schema.json"), { class: "req", version: "req", fields: "req", embeddings: "req", ontology_revision: "req" });
    expectShape<EffectiveClassSchemaResponse>(fixture<EffectiveClassSchemaResponse>("class_schema_effective.json"), {
      class: "req",
      classified: "req",
      ontology_revision: "req",
      own: "req",
      overrides: "req",
      inherited: "req",
      conflicts: "req",
      embeddings: "req",
      columns: "req",
    });
    expectShape<ListClassSchemasResponse>(fixture<ListClassSchemasResponse>("class_schemas_list.json"), {
      schemas: "req",
      total: "req",
      offset: "req",
      limit: "req",
      classified: "req",
      ontology_revision: "req",
    });
    expectShape<PutClassSchemaResponse>(fixture<PutClassSchemaResponse>("class_schema_put.json"), { ok: "req", asserted_axioms: "req", ontology_revision: "req", warnings: "req" });
  });

  it("ontology_response.json ↔ OntologyResponse (subclass_of, deprecated, individual rows)", () => {
    const o = fixture<OntologyResponse>("ontology_response.json");
    expectShape<OntologyResponse>(o, { classes: "req", subclass_of: "req", disjoint_with: "req", individuals: "req", classified: "req", deprecated: "opt" });
    expectShape<OntologyResponse["individuals"][string]>(o.individuals["Absolut"]!, {
      class: "req",
      classes: "req",
      inferred_classes: "req",
      has_vector: "req",
      collections: "req",
      label: "req",
    });
  });
});
