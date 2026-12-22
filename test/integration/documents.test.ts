import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "init", dim: 4 });
  db = new OxidClient({ baseUrl: server.url });
});
afterAll(async () => {
  await server?.stop();
});

describe("bridge + document layer (document-04/05; sdk-01 §1.10)", () => {
  it("registers and lists a collection→class mapping", async () => {
    const res = await db.registerMapping({
      collection: "people",
      class: "Person",
      field_mappings: [
        { field: "name", property: "name", type: { kind: "data_property" } },
        { field: "score", property: "score", type: { kind: "data_property" } },
      ],
      auto_type: true,
    });
    expect(res.ok).toBe(true);
    expect(res.collection).toBe("people");

    const mappings = await db.listMappings();
    const m = mappings.mappings.find((x) => x.collection === "people");
    expect(m).toBeDefined();
    expect(m!.class).toBe("Person");
    expect(m!.field_count).toBe(2);
  });

  it("inserts a single document (bridge synthesizes the typed individual)", async () => {
    const res = await db.insertDocument("people", { _iri: "Alice", name: "Alice", score: 9 });
    expect(res.ok).toBe(true);
    expect(res.iri).toBe("Alice");
  });

  it("bulk-inserts documents", async () => {
    const res = await db.bulkInsertDocuments("people", [
      { _iri: "Bob", name: "Bob", score: 5 },
      { _iri: "Carol", name: "Carol", score: 7 },
    ]);
    expect(res.ok).toBe(true);
    expect(res.inserted).toBe(2);
  });

  it("round-trips a collection through NDJSON export", async () => {
    const stream = await db.exportDocumentsNdjson("people");
    let buf = "";
    for await (const chunk of stream) buf += chunk;
    const docs = buf
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(docs.length).toBe(3);
    const names = docs.map((d) => d["name"]).sort();
    expect(names).toEqual(["Alice", "Bob", "Carol"]);
  });

  it("imports documents from raw NDJSON", async () => {
    const ndjson = '{"$id":"Dave","name":"Dave","score":3}\n{"$id":"Eve","name":"Eve","score":8}\n';
    const res = await db.importDocumentsNdjson("people", ndjson);
    expect(res.ok).toBe(true);
    expect(res.imported).toBe(2);
  });

  it("hydrates bridged data properties in all three shapes (sdk-00 §8.2 row 8)", async () => {
    // The bridge typed each document as a Person with `name`/`score` data props.
    const q = "FIND ?x WHERE ?x IS-A Person LIMIT 50";

    const plain = await db.query({ query: q });
    expect(plain.results.length).toBeGreaterThan(0);
    expect(plain.results[0]).not.toHaveProperty("data_properties");

    const full = await db.query({ query: q, hydrate: true });
    const alice = full.results.find((r) => r.iri === "Alice");
    expect(alice?.data_properties).toMatchObject({ name: "Alice" });

    const whitelist = await db.query({ query: q, hydrate: ["name"] });
    const aliceW = whitelist.results.find((r) => r.iri === "Alice");
    expect(aliceW?.data_properties).toHaveProperty("name");
    expect(aliceW?.data_properties).not.toHaveProperty("score");
  });

  it("deletes a document and unregisters the mapping", async () => {
    await db.deleteDocument("people", "Bob");
    await expect(db.deleteDocument("people", "Bob")).rejects.toMatchObject({ status: 404 });
    await db.unregisterMapping("people");
    const mappings = await db.listMappings();
    expect(mappings.mappings.find((x) => x.collection === "people")).toBeUndefined();
  });
});
