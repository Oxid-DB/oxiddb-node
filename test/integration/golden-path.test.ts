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

describe("golden path: create → insert → classify → query → paginate → update → delete → export", () => {
  it("creates and lists a collection", async () => {
    await db.createCollection({ name: "demo", dimensions: 4, metric: "cosine" });
    const list = await db.collections();
    const names = list.collections.map((c) => c.name);
    expect(names).toContain("demo");
    expect(names).toContain("default");
  });

  it("builds an ontology and inserts individuals with vectors", async () => {
    await db.addSubclass({ sub: "Lager", sup: "Beer" });
    await db.addSubclass({ sub: "Stout", sup: "Beer" });
    await db.insert({ individual: "Heineken", class: "Lager", vector: [0.4, 0.2, 0.1, 0.4] });
    await db.insert({ individual: "Guinness", class: "Stout", vector: [0.9, 0.3, 0.0, 0.7] });
    const batch = await db.insertBatch({
      entities: [
        { iri: "Corona", class: "Lager", vector: [0.25, 0.2, 0.15, 0.35] },
        { iri: "ImperialStout", class: "Stout", vector: [0.95, 0.35, 0.05, 0.9] },
      ],
    });
    expect(batch.ok).toBe(true);
    expect(batch.inserted).toBe(2);
  });

  it("classifies and reports ready", async () => {
    const c = await db.classify();
    expect(c.ok).toBe(true);
    expect(c.consistent).toBe(true);
    const r = await db.ready();
    expect(r.status).toBe("ready");
  });

  it("queries IS-A with transitive reasoning", async () => {
    const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
    const iris = page.results.map((r) => r.iri).sort();
    expect(iris).toEqual(["Corona", "Guinness", "Heineken", "ImperialStout"]);
    expect(page.total_count).toBe(4);
    // oxql-ext-04: successful /query responses carry the server-side execution
    // time. The contract scenarios ignore its (nondeterministic) value; this
    // pins its presence and type so the field can't silently vanish.
    expect(typeof page.elapsed_micros).toBe("number");
  });

  it("streams all hits via queryAll", async () => {
    // NOTE: OxQL LIMIT caps the executor output and the cursor cannot page past
    // that window, so use a LIMIT >= the result count to exercise full paging.
    const iris: string[] = [];
    for await (const hit of db.queryAll({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" })) {
      iris.push(hit.iri);
    }
    expect(iris.sort()).toEqual(["Corona", "Guinness", "Heineken", "ImperialStout"]);
  });

  it("fetches individual detail with vectors", async () => {
    const ind = await db.individual("Heineken");
    expect(ind.class).toBe("Lager");
    expect(ind.vectors["default"]).toHaveLength(4);
    expect(ind.inferred_classes).toContain("Beer");
  });

  it("finds nearest neighbors", async () => {
    const sim = await db.individualSimilar("Guinness", { k: 1, collection: "default" });
    expect(sim.reference).toBe("Guinness");
    expect(sim.results.length).toBe(1);
    expect(sim.results[0]!.iri).toBe("ImperialStout"); // closest vector to Guinness
  });

  it("explains a query plan", async () => {
    const plan = await db.explain({ query: "FIND ?x WHERE ?x IS-A Beer" });
    expect(typeof plan.strategy).toBe("string");
    expect(plan.total_individuals).toBeGreaterThan(0);
  });

  it("updates an individual", async () => {
    // The default collection is cosine (vectors are stored normalized), so use a
    // unit vector — its direction is preserved regardless of normalization.
    await db.updateIndividual("Heineken", { vector: [1, 0, 0, 0] });
    const ind = await db.individual("Heineken");
    expect(ind.vectors["default"]![0]).toBeCloseTo(1, 5);
    expect(ind.vectors["default"]![1]).toBeCloseTo(0, 5);
  });

  it("exports the full DB as a bincode stream", async () => {
    const stream = await db.exportStream();
    let bytes = 0;
    for await (const chunk of stream) bytes += (chunk as Buffer).length;
    expect(bytes).toBeGreaterThan(0);
  });

  it("deletes an individual (then 404 on re-fetch)", async () => {
    await db.deleteIndividual("Heineken");
    await expect(db.individual("Heineken")).rejects.toMatchObject({ status: 404 });
  });

  it("drops the demo collection", async () => {
    await db.dropCollection("demo");
    const list = await db.collections();
    expect(list.collections.map((c) => c.name)).not.toContain("demo");
  });
});
