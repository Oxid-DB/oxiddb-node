import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
  db = new OxidClient({ baseUrl: server.url });
  await db.classify();
});
afterAll(async () => {
  await server?.stop();
});

describe("why, against a live seeded server", () => {
  it("both routes give the same justification", async () => {
    const viaGet = await db.individualWhy("Heineken", "AlcoholicBeverage");
    expect(viaGet).toMatchObject({ classified: true, entailed: true, explainable: true });
    expect(viaGet.axioms!.length).toBeGreaterThan(0);
    expect(await db.why({ kind: "membership", individual: "Heineken", class: "AlcoholicBeverage" })).toEqual(viaGet);
  });

  it("not entailed is an answer; an unknown class is a 404", async () => {
    expect(await db.individualWhy("Heineken", "Wine")).toMatchObject({ classified: true, entailed: false });
    await expect(db.individualWhy("Heineken", "NoSuchClass")).rejects.toMatchObject({ status: 404 });
  });

  it("a transaction explains its own staged axiom, and nobody else sees it", async () => {
    const txn = await db.begin();
    try {
      await txn.addSubclass({ sub: "Stout", sup: "Lager" });
      // Staging drops the classification and `why` never rebuilds it; an inferring query does.
      expect((await txn.why({ kind: "subsumption", sub: "Stout", sup: "Lager" })).classified).toBe(false);
      await txn.query({ query: "FIND ?x WHERE ?x IS-A Lager" });
      const inside = await txn.why({ kind: "subsumption", sub: "Stout", sup: "Lager" });
      expect(inside).toMatchObject({ entailed: true, explainable: true });
      expect(inside.axioms).toContainEqual({ kind: "SubClassOf", sub: "Stout", sup: "Lager" });
      expect((await db.why({ kind: "subsumption", sub: "Stout", sup: "Lager" })).entailed).toBe(false);
    } finally {
      await txn.rollback();
    }
  });
});
