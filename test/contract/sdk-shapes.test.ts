import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OxidClient,
  OxidHttpError,
  geo,
  queryBuilder,
  type FragmentReport,
  type GeoSearchResponse,
  type QueryResponse,
  type ImportResponse,
  type GeoValue,
} from "../../src/index.js";
import { startServer, CONTRACT_DIR, type RunningServer } from "../helpers/server.js";

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(CONTRACT_DIR, "fixtures", name), "utf8")) as T;

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
  db = new OxidClient({ baseUrl: server.url });
});
afterAll(async () => {
  await server?.stop();
});

describe("SDK parses the seeded server's wire shapes", () => {
  it("metrics() returns Prometheus text with an oxdb_ metric (sdk-00 §8.2 row 7)", async () => {
    const body = await db.metrics();
    expect(typeof body).toBe("string");
    expect(body).toMatch(/^oxdb_/m);
  });

  it("schema() reflects the seeded ontology", async () => {
    const s = await db.schema();
    expect(s.classes).toContain("Beer");
    expect(s.classified).toBe(true);
    expect(s.collections.find((c) => c.name === "default")?.dimensions).toBe(4);
  });

  it("ontology() exposes the subclass axioms", async () => {
    const o = await db.ontology();
    expect(o.subclass_of).toContainEqual(["Lager", "Beer"]);
    expect(o.classified).toBe(true);
  });

  it("collections() lists the default collection with 20 seeded vectors", async () => {
    const list = await db.collections();
    const def = list.collections.find((c) => c.name === "default");
    expect(def).toBeDefined();
    expect(def!.vectors).toBe(20);
  });

  it("properties() returns the data/object property arrays", async () => {
    const p = await db.properties();
    expect(Array.isArray(p.data_properties)).toBe(true);
    expect(Array.isArray(p.object_properties)).toBe(true);
  });

  it("explainAnalyze() returns a plan with timing", async () => {
    const r = await db.explainAnalyze({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
    expect(r.plan.strategy).toBeTruthy();
    expect(Array.isArray(r.plan.logical_stages)).toBe(true);
    expect(r.result_count).toBeGreaterThan(0);
  });

  it("individualSimilar() returns scored neighbors from the seeded vectors", async () => {
    const sim = await db.individualSimilar("Heineken", { k: 3 });
    expect(sim.reference).toBe("Heineken");
    expect(sim.results.length).toBeGreaterThan(0);
    expect(sim.results.length).toBeLessThanOrEqual(3);
    expect(typeof sim.results[0]!.score).toBe("number");
  });
});

// --- sdk-sync-01: the 0.9.5–0.9.7 surface against the seeded 0.9.7 server ----
// The seed carries an UNMAPPED `places` document collection with three `$geo`
// points (Amsterdam 52.37/4.90 = places#0, Utrecht 52.09/5.12 = places#1,
// Paris 48.86/2.35 = places#2).

describe("sdk-sync-01 — geo, fragment, import formats, admin + D2 routes (live 0.9.7)", () => {
  it("fixtures compile against the SDK types (geo_search / query_within / reasoner_fragment / turtle import)", () => {
    const gs = fixture<GeoSearchResponse>("geo_search.json");
    expect(gs.count).toBe(gs.hits.length);
    expect(typeof gs.hits[0]!.distance_m).toBe("number");
    const qw = fixture<QueryResponse>("query_within_sort_distance.json");
    expect(qw.results.every((h) => typeof h.distance_m === "number")).toBe(true);
    expect(qw.results[0]!.fields!.location).toEqual({ lat: 52.37, lon: 4.9 });
    const fr = fixture<FragmentReport>("reasoner_fragment.json");
    expect(fr.fully_supported).toBe(true);
    expect(Array.isArray(fr.skipped_at_import)).toBe(true);
    const im = fixture<ImportResponse>("import_owl_turtle_sniff.json");
    expect(im.axioms_added).toBe(1);
    expect(im.edges_added).toBe(0);
    const doc = fixture<{ name: string; location: GeoValue }>("document_get_geo.json");
    expect(doc.location).toEqual(geo(52.37, 4.9));
  });

  it("getDocument echoes the $geo value verbatim", async () => {
    const doc = await db.getDocument("places", "places#0");
    expect(doc.location).toEqual({ $geo: { lat: 52.37, lon: 4.9 } });
  });

  it("geoSearch: radius + nearest over `places`, hits carry distance_m + location", async () => {
    const res = await db.geoSearch("places", {
      field: "location",
      lat: 52.37,
      lon: 4.9,
      radius_m: 100_000,
      nearest: 5,
    });
    expect(res.count).toBe(2);
    expect(res.hits.map((h) => h.iri)).toEqual(["places#0", "places#1"]);
    expect(res.hits[0]!.distance_m).toBeCloseTo(0, 6);
    expect(res.hits[1]!.distance_m).toBeCloseTo(34552.33, 1);
    expect(res.hits[1]!.location).toEqual({ lat: 52.09, lon: 5.12 });
  });

  it("geoSearch: 400 on a bad radius, 404 on an unknown collection", async () => {
    await expect(
      db.geoSearch("places", { field: "location", lat: 52.37, lon: 4.9, radius_m: -1 }),
    ).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    await expect(
      db.geoSearch("no-such-collection", { field: "location", lat: 0, lon: 0, radius_m: 1 }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("query: builder within() + sortDistance() → distance_m on every hit, nearest-first, {lat,lon} projection", async () => {
    const oxql = queryBuilder()
      .find("x")
      .from("places")
      .within("location", 100, "km", 52.37, 4.9)
      .project("name", "location")
      .sortDistance("location", 52.37, 4.9)
      .toOxql();
    expect(oxql).toBe(
      "FIND ?x FROM places WHERE ?x.location WITHIN 100 km OF (52.37, 4.9) PROJECT name, location SORT DISTANCE(?x.location, (52.37, 4.9))",
    );
    const res = await db.query({ query: oxql });
    expect(res.results.map((h) => h.fields!.name)).toEqual(["Amsterdam", "Utrecht"]);
    expect(res.results.every((h) => typeof h.distance_m === "number")).toBe(true);
    expect(res.results[0]!.distance_m).toBeCloseTo(0, 6);
    expect(res.results[1]!.distance_m!).toBeGreaterThan(30_000);
    expect(res.results[0]!.fields!.location).toEqual({ lat: 52.37, lon: 4.9 });
  });

  it("insertDocument with geo(): rejected out-of-range server-side too (400)", async () => {
    // The helper range-checks first; hand-written bad values reach the server and 400.
    await expect(
      db.insertDocument("places", { name: "Nowhere", location: { $geo: { lat: 99, lon: 0 } } }),
    ).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  it("createIndex spatial:true → {ok, field, spatial, cells}; listed under spatial_indexes and droppable (#405 fixed)", async () => {
    const created = await db.createIndex("places", { field: "location", spatial: true });
    expect(created).toMatchObject({ ok: true, field: "location", spatial: true, cells: 3 });
    const listed = await db.listIndexes("places");
    expect(listed.field_indexes.map((f) => f.field_path)).not.toContain("location");
    expect(listed.spatial_indexes).toEqual([{ field_path: "location", cells: 3 }]);
    // The geo query works with the index in place.
    const res = await db.geoSearch("places", { field: "location", lat: 48.86, lon: 2.35, radius_m: 10 });
    expect(res.hits.map((h) => h.iri)).toEqual(["places#2"]);
    // A plain field index may share the path; dropSpatialIndex targets only
    // the spatial one and leaves it in place.
    await db.createIndex("places", { field: "location" });
    await expect(db.dropSpatialIndex("places", "location")).resolves.toBeUndefined();
    const after = await db.listIndexes("places");
    expect(after.spatial_indexes).toEqual([]);
    expect(after.field_indexes.map((f) => f.field_path)).toContain("location");
    await expect(db.dropSpatialIndex("places", "location")).rejects.toMatchObject({ status: 404 });
    // The bare form drops the remaining field index; then nothing is left.
    await expect(db.dropIndex("places", "location")).resolves.toBeUndefined();
    await expect(db.dropIndex("places", "location")).rejects.toMatchObject({ status: 404 });
  });

  it("reasonerFragment: the beverage seed is fully in-fragment", async () => {
    const r = await db.reasonerFragment();
    expect(r.in_fragment).toBe(true);
    expect(r.fully_supported).toBe(true);
    expect(r.axioms_in_fragment).toBe(r.axioms_total);
    expect(r.dropped_at_normalization).toEqual([]);
    expect(typeof r.summary).toBe("string");
  });

  it("importOwl: format:'ttl' imports Turtle; unknown format → 400", async () => {
    const ttl = [
      "@prefix : <http://example.org/sdk-sync#> .",
      "@prefix owl: <http://www.w3.org/2002/07/owl#> .",
      "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
      ":Ale a owl:Class ; rdfs:subClassOf :Beer .",
      ":Beer a owl:Class .",
      "",
    ].join("\n");
    const res = await db.importOwl(ttl, { format: "ttl" });
    expect(res.ok).toBe(true);
    expect(res.axioms_added).toBeGreaterThanOrEqual(1);
    expect(typeof res.edges_added).toBe("number");
    expect(typeof res.iris_unresolved).toBe("number");
    await expect(db.importOwl(ttl, { format: "rdf" as never })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });
  });

  it("ontologySummary / searchIndividuals / classIndividuals (web-02 routes)", async () => {
    await db.classify(); // the Turtle import above invalidated the classification
    const sum = await db.ontologySummary();
    expect(sum.classes).toContain("Beer");
    expect(sum.class_counts["Beer"]).toBeGreaterThan(0);
    expect(sum.total_individuals).toBeGreaterThan(0);
    expect(sum.classified).toBe(true);

    const found = await db.searchIndividuals("heine", { limit: 5 });
    expect(found.query).toBe("heine");
    expect(found.total_matched).toBeGreaterThanOrEqual(1);
    expect(found.results[0]).toMatchObject({ iri: "Heineken", has_vector: true });
    expect(found.results[0]!.collections).toContain("default");

    const page = await db.classIndividuals("Beer", { offset: 0, limit: 2 });
    expect(page.class).toBe("Beer");
    expect(page.limit).toBe(2);
    expect(page.members.length).toBeLessThanOrEqual(2);
    expect(page.total).toBe(sum.class_counts["Beer"]);
    await expect(db.classIndividuals("NoSuchClass")).rejects.toMatchObject({ status: 404 });
  });

  it("collectionEntities pages the vector owners of `default`", async () => {
    const first = await db.collectionEntities("default", { limit: 5 });
    expect(first.collection).toBe("default");
    expect(first.total).toBe(20);
    expect(first.entities).toHaveLength(5);
    expect(typeof first.next_cursor).toBe("string");
    const second = await db.collectionEntities("default", { cursor: first.next_cursor!, limit: 100 });
    expect(second.entities).toHaveLength(15);
    expect(second.next_cursor).toBeNull();
  });

  it("trainStatus + embedderConfig read back", async () => {
    const ts = await db.trainStatus();
    expect(["auto", "manual"]).toContain(ts.policy.mode);
    expect(Array.isArray(ts.models)).toBe(true);
    const ec = await db.embedderConfig();
    expect(ec.ok).toBe(true);
    expect(typeof ec.ready).toBe("boolean");
    expect(ec.provider).toBe("manual");
    expect(ec.dim).toBe(4);
  });

  it("exportOkfStream streams a gzip tarball", async () => {
    const stream = await db.exportOkfStream({ base: "http://example.org/" });
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.from(c as Uint8Array));
    const buf = Buffer.concat(chunks);
    // gzip magic bytes.
    expect(buf[0]).toBe(0x1f);
    expect(buf[1]).toBe(0x8b);
  });

  it("adminMemory carries the 0.9.6 embedding_cache + leaks blocks; ready.checks.memory typed", async () => {
    const m = await db.adminMemory();
    expect(m.embedding_cache).toBeDefined();
    expect(typeof m.embedding_cache!.enabled).toBe("boolean");
    expect(typeof m.leaks!.dictionary_terms).toBe("number");
    expect(typeof m.regions.embedding_cache).toBe("number");
    const r = await db.ready();
    expect(r.checks.memory!.admission_state).toBe("ok");
  });

  it("adminCompact (loopback) → compacted:false on the non-paged test DB", async () => {
    const r = await db.adminCompact();
    expect(r.ok).toBe(true);
    expect(typeof r.reclaimed_bytes).toBe("number");
  });

  it("backup: legacy response carries the 0.9.6 format/partial/dropped fields (loopback)", async () => {
    const legacy = await db.backup({ name: "sdk-sync-legacy.oxbak" });
    expect(legacy.format).toBe("legacy");
    expect(legacy.partial).toBe(false);
    expect(legacy.dropped).toEqual([]);
  });

  // Destructive, last: reset a scope and confirm the summary shape.
  it("adminReset scope:collection (loopback)", async () => {
    const r = await db.adminReset({ scope: "collection", collection: "places" });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatchObject({ scope: "collection", collection: "places" });
    expect((r.summary as { documents_deleted: number }).documents_deleted).toBeGreaterThanOrEqual(3);
  });
});

// The bundle routes need a durable `--data-dir` server (a `--db` server answers
// 500 "in-memory" — GitHub #406), so they get their own seeded instance.
describe("sdk-sync-01 — bundle backup / admin export + import (durable --data-dir server)", () => {
  let durable: RunningServer;
  let ddb: OxidClient;
  beforeAll(async () => {
    durable = await startServer({ prepare: "seed", durable: true });
    ddb = new OxidClient({ baseUrl: durable.url });
  });
  afterAll(async () => {
    await durable?.stop();
  });

  it("backup format:'bundle' → {format:'bundle', profile, includes}", async () => {
    const bundle = await ddb.backup({ name: "sdk-sync.oxdb-bundle", format: "bundle" });
    expect(bundle.ok).toBe(true);
    expect(bundle.format).toBe("bundle");
    expect(typeof bundle.profile).toBe("string");
    expect(bundle.includes).toContain("oxd.db");
    expect(bundle.size).toBeGreaterThan(0);
  });

  it("adminExportStream + adminImport(restart: manual) round-trip a bundle (202; then 409 RESTORE_ALREADY_STAGED)", async () => {
    const stream = await ddb.adminExportStream();
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.from(c as Uint8Array));
    const bundle = Buffer.concat(chunks);
    expect(bundle.length).toBeGreaterThan(0);
    const res = await ddb.adminImport(bundle, { restart: "manual" });
    expect(res.ok).toBe(true);
    expect(res.staged).toBe(true);
    expect(res.restart).toBe("manual");
    expect(typeof res.bundle.oxdb_version).toBe("number");
    expect(res.bundle.includes).toContain("oxd.db");
    // The server keeps serving the old data until the (manual) restart.
    expect((await ddb.health()).status).toBe("ok");
    // A second stage while one is pending is the typed 409.
    try {
      await ddb.adminImport(bundle, { restart: "manual" });
      throw new Error("expected RESTORE_ALREADY_STAGED");
    } catch (e) {
      expect(e).toBeInstanceOf(OxidHttpError);
      expect((e as OxidHttpError).status).toBe(409);
      expect((e as OxidHttpError).code).toBe("RESTORE_ALREADY_STAGED");
    }
  });

  it("adminImport rejects a non-bundle body with 400", async () => {
    await expect(ddb.adminImport(Buffer.from("not a tar"), { restart: "manual" })).rejects.toMatchObject({
      status: 400,
    });
  });
});
