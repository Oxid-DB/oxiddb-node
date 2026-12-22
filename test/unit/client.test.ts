import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OxidConfig } from "../../src/index.js";
import {
  OxidClient,
  OxidHttpError,
  OxidUsageError,
  geo,
  queryBuilder,
  type CreateCollectionResponse,
  type DropCollectionResponse,
} from "../../src/index.js";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  /** Raw byte body (e.g. `adminImport`), when the body was not a string. */
  bytes: Uint8Array | undefined;
}

let calls: Captured[];

function mockFetch(response: () => Response = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const i = (init ?? {}) as RequestInit;
    calls.push({
      url: String(url),
      method: i.method ?? "GET",
      headers: (i.headers ?? {}) as Record<string, string>,
      body: typeof i.body === "string" ? i.body : undefined,
      bytes: i.body instanceof Uint8Array ? i.body : undefined,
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

const client = (cfg: Partial<OxidConfig> = {}) =>
  new OxidClient({ baseUrl: "http://oxd.test", ...cfg });

describe("request encoding", () => {
  it("query: POST /query with JSON body", async () => {
    mockFetch();
    await client().query({ query: "FIND ?x WHERE ?x IS-A Beer", hydrate: ["abv"] });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/query", method: "POST" });
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ query: "FIND ?x WHERE ?x IS-A Beer", hydrate: ["abv"] });
  });

  it("geoSearch: POST /documents/{name}/_search/geo with encoded segment", async () => {
    mockFetch();
    await client().geoSearch("my places", {
      field: "location",
      lat: 52.3702,
      lon: 4.8952,
      radius_m: 5000,
      nearest: 3,
    });
    // The collection segment is percent-encoded.
    expect(calls[0]).toMatchObject({
      url: "http://oxd.test/documents/my%20places/_search/geo",
      method: "POST",
    });
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      field: "location",
      lat: 52.3702,
      lon: 4.8952,
      radius_m: 5000,
      nearest: 3,
    });
  });

  it("importCsv: raw text/csv body, not JSON", async () => {
    mockFetch();
    await client().importCsv("a,b\n1,2\n");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("http://oxd.test/import/csv");
    expect(calls[0]!.headers["content-type"]).toMatch(/text\/csv/);
    expect(calls[0]!.body).toBe("a,b\n1,2\n");
  });

  it("importDocumentsNdjson: raw application/x-ndjson body", async () => {
    mockFetch();
    await client().importDocumentsNdjson("beers", '{"a":1}\n{"a":2}\n');
    expect(calls[0]!.url).toBe("http://oxd.test/documents/beers/_import");
    expect(calls[0]!.headers["content-type"]).toBe("application/x-ndjson");
    expect(calls[0]!.body).toBe('{"a":1}\n{"a":2}\n');
  });

  it("deleteIndividual: DELETE with percent-encoded IRI, no body", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await client().deleteIndividual("ns:Foo/Bar");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/individuals/ns%3AFoo%2FBar");
    expect(calls[0]!.body).toBeUndefined();
  });

  it("individualSimilar: encodes k + collection query params", async () => {
    mockFetch();
    await client().individualSimilar("Heineken", { k: 3, collection: "default" });
    expect(calls[0]!.url).toBe("http://oxd.test/individuals/Heineken/_similar?k=3&collection=default");
  });

  it("registerMapping: sends the tagged-union field type on `kind`", async () => {
    mockFetch();
    await client().registerMapping({
      collection: "beers",
      class: "Beer",
      field_mappings: [{ field: "abv", property: "abv", type: { kind: "data_property" } }],
      auto_type: true,
    });
    const body = JSON.parse(calls[0]!.body!);
    expect(body.field_mappings[0].type).toEqual({ kind: "data_property" });
    expect(calls[0]!.url).toBe("http://oxd.test/collections/_map");
  });

  it("registerMapping: forwards the optional auto-embed config (embed)", async () => {
    mockFetch();
    await client().registerMapping({
      collection: "beers",
      class: "Beer",
      field_mappings: [{ field: "abv", property: "abv", type: { kind: "data_property" } }],
      embed: { text_field: "description", target_collection: "beer_vecs" },
    });
    const body = JSON.parse(calls[0]!.body!);
    expect(body.embed).toEqual({ text_field: "description", target_collection: "beer_vecs" });
  });

  it("registerMapping: omits embed when not provided", async () => {
    mockFetch();
    await client().registerMapping({
      collection: "beers",
      class: "Beer",
      field_mappings: [],
    });
    expect(JSON.parse(calls[0]!.body!)).not.toHaveProperty("embed");
  });

  it("createCollection: POST /collections with default (unquantized) body", async () => {
    mockFetch();
    await client().createCollection({ name: "demo", dimensions: 4, metric: "cosine" });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/collections" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ name: "demo", dimensions: 4, metric: "cosine" });
  });

  it("createCollection: forwards the manhattan metric verbatim (industry-align-01)", async () => {
    mockFetch();
    await client().createCollection({ name: "m", dimensions: 3, metric: "manhattan" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ name: "m", dimensions: 3, metric: "manhattan" });
  });

  it("createCollection: forwards quantization + cold_f32", async () => {
    mockFetch();
    await client().createCollection({
      name: "vecs",
      dimensions: 1024,
      quantization: "sq8",
      cold_f32: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      name: "vecs",
      dimensions: 1024,
      quantization: "sq8",
      cold_f32: true,
    });
  });

  // #599 — HNSW build params reach the request when given, and are absent
  // (not `null`/`undefined` keys) when the caller omits them.
  it("createCollection: forwards m + ef_construction (#599)", async () => {
    mockFetch();
    await client().createCollection({
      name: "vecs",
      dimensions: 1024,
      m: 8,
      ef_construction: 64,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      name: "vecs",
      dimensions: 1024,
      m: 8,
      ef_construction: 64,
    });
  });

  it("createCollection: omits m/ef_construction entirely when not given (#599)", async () => {
    mockFetch();
    await client().createCollection({ name: "demo", dimensions: 4 });
    const body = JSON.parse(calls[0]!.body!);
    expect(body).not.toHaveProperty("m");
    expect(body).not.toHaveProperty("ef_construction");
  });

  // GitHub #528 — createCollection/dropCollection used to discard the server's
  // body. They deserialise it now, so a caller that omitted metric /
  // quantization / the HNSW params reads the server-RESOLVED shape back
  // (server test `create_collection_uses_server_defaults`) instead of issuing a
  // follow-up GET /collections.
  it("createCollection: returns the server-resolved response body (#528)", async () => {
    const body = {
      ok: true,
      name: "demo",
      dimensions: 4,
      metric: "cosine",
      quantization: "none",
      cold_f32: false,
      hnsw: { m: 16, m_max0: 32, ef_construction: 200, ef_search: 64 },
    };
    mockFetch(
      () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const res: CreateCollectionResponse = await client().createCollection({
      name: "demo",
      dimensions: 4,
    });
    expect(res).toEqual(body);
    // The point of the change: server-resolved defaults are readable.
    expect(res.metric).toBe("cosine");
    expect(res.hnsw?.ef_construction).toBe(200);
  });

  it("dropCollection: returns `{ ok, dropped }` (#528)", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ ok: true, dropped: "demo" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const res: DropCollectionResponse = await client().dropCollection("demo");
    expect(res).toEqual({ ok: true, dropped: "demo" });
  });

  // #599 — `CollectionInfo.hnsw` is present (an object), explicit `null` (a
  // flat collection), or absent (a pre-0.9.10 server) — all three must parse.
  it("collections: CollectionInfo.hnsw parses present/null/absent", async () => {
    const body = {
      collections: [
        {
          name: "vecs",
          dimensions: 8,
          vectors: 0,
          metric: "cosine",
          default: false,
          hnsw: { m: 8, m_max0: 16, ef_construction: 64, ef_search: 64 },
        },
        { name: "flat", dimensions: 4, vectors: 0, metric: "cosine", default: false, hnsw: null },
        { name: "legacy", dimensions: 4, vectors: 0, metric: "cosine", default: true },
      ],
    };
    mockFetch(
      () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const res = await client().collections();
    expect(res.collections[0]!.hnsw?.ef_construction).toBe(64);
    expect(res.collections[1]!.hnsw).toBeNull();
    expect(res.collections[2]!.hnsw).toBeUndefined();
  });

  it("classify: POST with no body", async () => {
    mockFetch();
    await client().classify();
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/classify" });
    expect(calls[0]!.body).toBeUndefined();
  });
});

describe("restored coverage (2026-07-10)", () => {
  it("addIndividualClasses: POST .../classes with classes body", async () => {
    mockFetch();
    await client().addIndividualClasses("Heineken", { classes: ["Lager", "Beer"] });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/individuals/Heineken/_classes" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ classes: ["Lager", "Beer"] });
  });

  it("replaceIndividualClasses: PUT .../classes", async () => {
    mockFetch();
    await client().replaceIndividualClasses("Heineken", { classes: ["Lager"] });
    expect(calls[0]).toMatchObject({ method: "PUT", url: "http://oxd.test/individuals/Heineken/_classes" });
  });

  it("assertProperty: POST .../property with kind field", async () => {
    mockFetch();
    await client().assertProperty("Heineken", { property: "abv", kind: "data", value: 5 });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/individuals/Heineken/_property" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ property: "abv", kind: "data", value: 5 });
  });

  it("retractProperty: DELETE .../property carries a JSON body", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await client().retractProperty("Heineken", { property: "brewedBy", kind: "object", value: "ns:Heineken" });
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/individuals/Heineken/_property");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ property: "brewedBy", kind: "object", value: "ns:Heineken" });
  });

  it("deleteClass: encodes mode + reattach as query params", async () => {
    mockFetch();
    await client().deleteClass("Beer", { mode: "cascade", reattach: "thing" });
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/classes/Beer?mode=cascade&reattach=thing");
    expect(calls[0]!.body).toBeUndefined();
  });

  it("deleteClass: no query string when no opts", async () => {
    mockFetch();
    await client().deleteClass("Beer");
    expect(calls[0]!.url).toBe("http://oxd.test/classes/Beer");
  });

  it("previewDeleteClass: POST with {} body when no request", async () => {
    mockFetch();
    await client().previewDeleteClass("Beer");
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/classes/Beer/_preview" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({});
  });

  it("undeprecateClass: POST with no body", async () => {
    mockFetch();
    await client().undeprecateClass("Beer");
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/classes/Beer/_undeprecate" });
    expect(calls[0]!.body).toBeUndefined();
  });

  it("deleteSubclass: DELETE /subclass with a JSON body", async () => {
    mockFetch();
    await client().deleteSubclass({ sub: "Lager", sup: "Beer" });
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/subclass");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ sub: "Lager", sup: "Beer" });
  });

  it("checkConsistency: POST with {} default and tagged assertions", async () => {
    mockFetch();
    await client().checkConsistency();
    expect(JSON.parse(calls[0]!.body!)).toEqual({});
    await client().checkConsistency({ assertions: [{ kind: "disjoint", a: "Beer", b: "Wine" }] });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ assertions: [{ kind: "disjoint", a: "Beer", b: "Wine" }] });
  });

  it("assertTyped / addAxiom: POST to the gated action routes", async () => {
    mockFetch();
    await client().assertTyped({ individual: "Heineken", class: "Lager" });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/actions/assert-typed" });
    await client().addAxiom({ kind: "subclass", sub: "Lager", sup: "Beer" });
    expect(calls[1]).toMatchObject({ method: "POST", url: "http://oxd.test/actions/add-axiom" });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ kind: "subclass", sub: "Lager", sup: "Beer" });
  });

  it("predictLinks: POST /predict-links", async () => {
    mockFetch();
    await client().predictLinks({ head: "Heineken", relation: "rdf:type", top_k: 5 });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/predict-links" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ head: "Heineken", relation: "rdf:type", top_k: 5 });
  });

  it("snapshot / adminMemory / listDocumentCollections: GET, no body", async () => {
    mockFetch();
    await client().snapshot();
    await client().adminMemory();
    await client().listDocumentCollections();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://oxd.test/snapshot",
      "GET http://oxd.test/admin/memory",
      "GET http://oxd.test/documents",
    ]);
  });

  it("backup: POST /backup with name", async () => {
    mockFetch();
    await client().backup({ name: "nightly.db" });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/backup" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ name: "nightly.db" });
  });

  it("collection introspection: indexes / schema / stats routes", async () => {
    mockFetch();
    await client().listIndexes("beers");
    await client().createIndex("beers", { field: "abv" });
    await client().collectionSchema("beers");
    await client().collectionStats("beers");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://oxd.test/documents/beers/_indexes",
      "POST http://oxd.test/documents/beers/_indexes",
      "GET http://oxd.test/documents/beers/_schema",
      "GET http://oxd.test/documents/beers/_stats",
    ]);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ field: "abv" });
  });

  it("dropIndex: DELETE with encoded id, no body (204)", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await client().dropIndex("beers", "address.city");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/documents/beers/_indexes/address.city");
  });

  it("dropSpatialIndex: DELETE with ?spatial=true, no body (204) (#405)", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await client().dropSpatialIndex("places", "location");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("http://oxd.test/documents/places/_indexes/location?spatial=true");
    expect(calls[0]!.body).toBeUndefined();
  });

  it("getDocument: GET returns the bare field object", async () => {
    mockFetch(() => new Response(JSON.stringify({ abv: 5, name: "Heineken" }), { status: 200, headers: { "content-type": "application/json" } }));
    const doc = await client().getDocument("beers", "beers#1");
    expect(calls[0]!.url).toBe("http://oxd.test/documents/beers/beers%231");
    expect(doc).toEqual({ abv: 5, name: "Heineken" });
  });
});

describe("auth + debug redaction (sdk-00 §4.2/§4.7)", () => {
  it("sends Authorization: Bearer when auth is set", async () => {
    mockFetch();
    await client({ auth: "secret-token" }).health();
    expect(calls[0]!.headers["authorization"]).toBe("Bearer secret-token");
  });

  it("never sends Authorization when auth is unset", async () => {
    mockFetch();
    await client().health();
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
  });

  it("debug records never contain the token", async () => {
    mockFetch();
    const records: unknown[] = [];
    await client({ auth: "secret-token", debug: (r: unknown) => records.push(r) }).health();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toContain("secret-token");
  });
});

// --- sdk-sync-01 (0.9.5–0.9.7 wire): request shapes for every new method ----

const jsonResponse = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("sdk-sync-01 — new methods (0.9.5–0.9.7 wire)", () => {
  it("geo(): builds the $geo document value and range-checks", () => {
    expect(geo(52.37, 4.9)).toEqual({ $geo: { lat: 52.37, lon: 4.9 } });
    expect(() => geo(91, 0)).toThrow(OxidUsageError);
    expect(() => geo(0, -181)).toThrow(OxidUsageError);
    expect(() => geo(Number.NaN, 0)).toThrow(OxidUsageError);
  });

  it("insertDocument: a geo() value serializes as {\"$geo\":{lat,lon}}", async () => {
    mockFetch();
    await client().insertDocument("places", { _iri: "ams", name: "Amsterdam", location: geo(52.37, 4.9) });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      _iri: "ams",
      name: "Amsterdam",
      location: { $geo: { lat: 52.37, lon: 4.9 } },
    });
  });

  it("createIndex: forwards spatial:true verbatim", async () => {
    mockFetch(jsonResponse({ ok: true, field: "location", spatial: true, cells: 3 }));
    const res = await client().createIndex("places", { field: "location", spatial: true });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/documents/places/_indexes", method: "POST" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ field: "location", spatial: true });
    expect(res).toEqual({ ok: true, field: "location", spatial: true, cells: 3 });
  });

  it("createIndex: old single-field request bytes are unchanged when spatial is unset", async () => {
    mockFetch();
    await client().createIndex("places", { field: "name" });
    expect(calls[0]!.body).toBe('{"field":"name"}');
  });

  it("query: distance_m on a WITHIN hit is typed and passed through", async () => {
    mockFetch(jsonResponse({ results: [{ iri: "ams", distance_m: 0.0, fields: { location: { lat: 52.37, lon: 4.9 } } }], next_cursor: null, total_count: 1 }));
    const res = await client().query({ query: "FIND ?x FROM places WHERE ?x.location WITHIN 1 km OF (52.37, 4.9)" });
    expect(res.results[0]!.distance_m).toBe(0);
    expect(res.results[0]!.fields).toEqual({ location: { lat: 52.37, lon: 4.9 } });
  });

  it("reasonerFragment: GET /reasoner/fragment", async () => {
    mockFetch(jsonResponse({ in_fragment: true, fully_supported: true, summary: "ok", axioms_total: 1, axioms_in_fragment: 1, axioms_unsupported: 0, dropped_at_normalization: [], collapsed_at_import: [], skipped_at_import: [], realization_gap_present: false, conjunction_realization_gap_present: false }));
    const r = await client().reasonerFragment();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/reasoner/fragment", method: "GET" });
    expect(calls[0]!.body).toBeUndefined();
    expect(r.fully_supported).toBe(true);
  });

  it("importOwl: no opts → no query string, application/rdf+xml (byte-compatible with 0.9.4)", async () => {
    mockFetch();
    await client().importOwl("<Ontology/>");
    expect(calls[0]!.url).toBe("http://oxd.test/import/owl");
    expect(calls[0]!.headers["content-type"]).toBe("application/rdf+xml");
    expect(calls[0]!.body).toBe("<Ontology/>");
  });

  it("importOwl: format + base travel as query params; ttl gets text/turtle", async () => {
    mockFetch();
    await client().importOwl("@prefix : <http://ex/> .", { format: "ttl", base: "http://ex/" });
    expect(calls[0]!.url).toBe("http://oxd.test/import/owl?format=ttl&base=http%3A%2F%2Fex%2F");
    expect(calls[0]!.headers["content-type"]).toMatch(/^text\/turtle/);
  });

  it("importOwl: format alone (ofn → text/plain; owx → rdf+xml)", async () => {
    mockFetch();
    await client().importOwl("Ontology()", { format: "ofn" });
    expect(calls[0]!.url).toBe("http://oxd.test/import/owl?format=ofn");
    expect(calls[0]!.headers["content-type"]).toMatch(/^text\/plain/);
    await client().importOwl("<Ontology/>", { format: "owx" });
    expect(calls[1]!.url).toBe("http://oxd.test/import/owl?format=owx");
    expect(calls[1]!.headers["content-type"]).toBe("application/rdf+xml");
  });

  it("backup: forwards allow_partial + format; 422 BACKUP_WOULD_LOSE_DATA is an OxidHttpError", async () => {
    mockFetch(jsonResponse({ ok: true, name: "b", format: "legacy", size: 1, timestamp: 2, partial: true, dropped: ["paged documents"] }));
    const r = await client().backup({ name: "b", allow_partial: true, format: "legacy" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ name: "b", allow_partial: true, format: "legacy" });
    expect(r.partial).toBe(true);
    expect(r.dropped).toEqual(["paged documents"]);

    mockFetch(jsonResponse({ error: "would lose data", code: "BACKUP_WOULD_LOSE_DATA" }, 422));
    await expect(client().backup({ name: "b" })).rejects.toMatchObject({ status: 422, code: "BACKUP_WOULD_LOSE_DATA" });
    // Old request bytes unchanged when the new options are unset.
    expect(calls[1]!.body).toBe('{"name":"b"}');
  });

  it("adminCompact: POST /admin/compact, no body", async () => {
    mockFetch(jsonResponse({ ok: true, compacted: false, before_bytes: null, after_bytes: null, reclaimed_bytes: 0 }));
    const r = await client().adminCompact();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/compact", method: "POST" });
    expect(calls[0]!.body).toBeUndefined();
    expect(r.reclaimed_bytes).toBe(0);
  });

  it("adminReset: POST /admin/reset with the scope-tagged body", async () => {
    mockFetch(jsonResponse({ ok: true, summary: { scope: "collection", collection: "people", documents_deleted: 3 } }));
    const r = await client().adminReset({ scope: "collection", collection: "people" });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/reset", method: "POST" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ scope: "collection", collection: "people" });
    expect(r.summary.scope).toBe("collection");
  });

  it("collectionEntities: cursor + limit as query params, encoded segment", async () => {
    mockFetch(jsonResponse({ collection: "default", entities: [], next_cursor: null, total: 0 }));
    await client().collectionEntities("my coll", { cursor: "NTM=", limit: 5 });
    expect(calls[0]!.url).toBe("http://oxd.test/collections/my%20coll/_entities?cursor=NTM%3D&limit=5");
    await client().collectionEntities("default");
    expect(calls[1]!.url).toBe("http://oxd.test/collections/default/_entities");
  });

  it("adminExportStream: GET /admin/export, streamed", async () => {
    mockFetch(() => new Response("bundle-bytes", { status: 200, headers: { "content-type": "application/octet-stream" } }));
    const stream = await client().adminExportStream();
    let buf = "";
    for await (const chunk of stream) buf += chunk;
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/export", method: "GET" });
    expect(buf).toBe("bundle-bytes");
  });

  it("adminImport: bytes body, octet-stream, restart + keep_secret query, accepts 202", async () => {
    mockFetch(jsonResponse({ ok: true, staged: true, restart: "manual", bundle: { oxdb_version: 12, profile: "resident", includes: ["oxd.db"] } }, 202));
    const r = await client().adminImport(Buffer.from("tar"), { restart: "manual", keep_secret: false });
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/admin/import?restart=manual&keep_secret=false", method: "POST" });
    expect(calls[0]!.headers["content-type"]).toBe("application/octet-stream");
    expect(Buffer.from(calls[0]!.bytes!).toString()).toBe("tar");
    expect(r.staged).toBe(true);
    expect(r.restart).toBe("manual");
  });

  it("adminImport: a Readable body is buffered; no opts → bare path", async () => {
    mockFetch(jsonResponse({ ok: true, staged: true, restart: "exec", bundle: { oxdb_version: 12, profile: "resident", includes: [] } }, 202));
    await client().adminImport(Readable.from([Buffer.from("ta"), Buffer.from("r")]));
    expect(calls[0]!.url).toBe("http://oxd.test/admin/import");
    expect(Buffer.from(calls[0]!.bytes!).toString()).toBe("tar");
  });

  it("trainStatus / embedderConfig / ontologySummary: GET, no body", async () => {
    mockFetch(jsonResponse({ policy: { mode: "manual", retrain_after: 100 }, models: [] }));
    const ts = await client().trainStatus();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/train/status", method: "GET" });
    expect(ts.policy.mode).toBe("manual");

    mockFetch(jsonResponse({ ok: true, ready: false, provider: "manual", model: "", dim: 4 }));
    const ec = await client().embedderConfig();
    expect(calls[1]).toMatchObject({ url: "http://oxd.test/config/embedder", method: "GET" });
    expect(ec.ready).toBe(false);

    mockFetch(jsonResponse({ classes: [], subclass_of: [], disjoint_with: [], class_counts: {}, total_individuals: 0, total_vectors: 0, deprecated: [], classified: true }));
    await client().ontologySummary();
    expect(calls[2]!.url).toBe("http://oxd.test/ontology/summary");
    await client().ontologySummary({ include_deprecated: true });
    expect(calls[3]!.url).toBe("http://oxd.test/ontology/summary?include_deprecated=true");
  });

  it("exportOkfStream: GET /export/okf with the optional query knobs", async () => {
    mockFetch(() => new Response("gz", { status: 200, headers: { "content-type": "application/gzip" } }));
    await client().exportOkfStream();
    expect(calls[0]).toMatchObject({ url: "http://oxd.test/export/okf", method: "GET" });
    await client().exportOkfStream({ base: "http://ex/", docs: "beers", lang: "nl" });
    expect(calls[1]!.url).toBe("http://oxd.test/export/okf?base=http%3A%2F%2Fex%2F&docs=beers&lang=nl");
  });

  it("searchIndividuals: q + limit query params", async () => {
    mockFetch(jsonResponse({ query: "hei", total_matched: 1, results: [{ iri: "Heineken", class: "Lager", has_vector: true, collections: ["default"], label: "" }] }));
    const r = await client().searchIndividuals("hei", { limit: 5 });
    expect(calls[0]!.url).toBe("http://oxd.test/individuals/_search?q=hei&limit=5");
    expect(r.results[0]!.iri).toBe("Heineken");
    await client().searchIndividuals("a b");
    expect(calls[1]!.url).toBe("http://oxd.test/individuals/_search?q=a+b");
  });

  it("classIndividuals: encoded IRI + offset/limit", async () => {
    mockFetch(jsonResponse({ class: "ns:Beer", total: 0, offset: 10, limit: 2, members: [] }));
    await client().classIndividuals("ns:Beer", { offset: 10, limit: 2 });
    expect(calls[0]!.url).toBe("http://oxd.test/classes/ns%3ABeer/_individuals?offset=10&limit=2");
    await client().classIndividuals("Beer");
    expect(calls[1]!.url).toBe("http://oxd.test/classes/Beer/_individuals");
  });

  it("addSubproperty: POST /actions/add-axiom with kind subproperty", async () => {
    mockFetch(jsonResponse({ committed: true, provenance: { client_txn: null, action: "add_axiom" } }));
    await client().addSubproperty("hasMother", "hasParent");
    expect(calls[0]!.url).toBe("http://oxd.test/actions/add-axiom");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ kind: "subproperty", sub: "hasMother", sup: "hasParent" });
  });

  it("addChain: POST /actions/add-axiom with kind chain — `chain:[r1,r2]` + `sup` by key name", async () => {
    mockFetch(jsonResponse({ committed: true, provenance: { client_txn: null, action: "add_axiom" } }));
    await client().addChain("distributedBy", "ownedBy", "distributedBy");
    expect(calls[0]!.url).toBe("http://oxd.test/actions/add-axiom");
    // The server deserializes with `deny_unknown_fields`: the keys must be
    // exactly `kind`/`chain`/`sup`, nothing renamed, nothing extra.
    expect(JSON.parse(calls[0]!.body!)).toEqual({ kind: "chain", chain: ["distributedBy", "ownedBy"], sup: "distributedBy" });
  });

  it("addTransitive: POST /actions/add-axiom with kind transitive — `property` by key name", async () => {
    mockFetch(jsonResponse({ committed: true, provenance: { client_txn: null, action: "add_axiom" } }));
    await client().addTransitive("ownedBy");
    expect(calls[0]!.url).toBe("http://oxd.test/actions/add-axiom");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ kind: "transitive", property: "ownedBy" });
  });

  it("txn.addChain / txn.addTransitive: same kinds on `?txn=`, gate deferred", async () => {
    mockFetch(jsonResponse({ txn_id: 7 }));
    const txn = await client().begin();
    mockFetch(jsonResponse({ committed: false, provenance: { client_txn: null, action: "add_axiom" } }));
    await txn.addChain("distributedBy", "ownedBy", "distributedBy");
    expect(calls[1]!.url).toBe("http://oxd.test/actions/add-axiom?txn=7");
    expect(JSON.parse(calls[1]!.body!)).toEqual({ kind: "chain", chain: ["distributedBy", "ownedBy"], sup: "distributedBy" });
    mockFetch(jsonResponse({ committed: false, provenance: { client_txn: null, action: "add_axiom" } }));
    await txn.addTransitive("ownedBy");
    expect(calls[2]!.url).toBe("http://oxd.test/actions/add-axiom?txn=7");
    expect(JSON.parse(calls[2]!.body!)).toEqual({ kind: "transitive", property: "ownedBy" });
  });

  it("txn bulk-insert config: validate_consistency survived the apidx-07 collapse", async () => {
    mockFetch(jsonResponse({ txn_id: 7 }));
    const txn = await client().begin();
    mockFetch(jsonResponse({ ok: true, inserted: 1, upserts: 0 }));
    await txn.bulkInsertDocuments({ collection: "c", documents: [{ a: 1 }], config: { validate_consistency: true } });
    // The deleted `POST /txn/{id}/_bulk-insert-documents` mirror was the ONLY route
    // that could set ING-5's clash-at-close gate. apidx-07 carried the optional
    // `config` onto the autocommit bulk route rather than dropping it, so the
    // capability is still reachable — through `?txn=` here, and without it too.
    expect(calls[1]!.url).toBe("http://oxd.test/documents/c/_bulk?txn=7");
    expect(JSON.parse(calls[1]!.body!).config).toEqual({ validate_consistency: true });
  });

  it("query builder: sort() and sortDistance() are mutually exclusive", () => {
    expect(() => queryBuilder().find("x").from("p").sort("name", "ASC").sortDistance("loc", 1, 2)).toThrow(OxidUsageError);
    expect(() => queryBuilder().find("x").from("p").sortDistance("loc", 1, 2).sort("name", "ASC")).toThrow(OxidUsageError);
    // Calling sortDistance twice just replaces the slot.
    expect(queryBuilder().find("x").sortDistance("loc", 1, 2).sortDistance("loc", 3, 4).toOxql()).toBe(
      "FIND ?x SORT DISTANCE(?x.loc, (3, 4))",
    );
  });

  it("HTTP errors keep working for the new routes (404 on geo-search unknown collection)", async () => {
    mockFetch(jsonResponse({ error: "collection not found", code: "NOT_FOUND" }, 404));
    await expect(client().geoSearch("nope", { field: "location", lat: 0, lon: 0, radius_m: 1 })).rejects.toBeInstanceOf(OxidHttpError);
  });
});
