import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient, OxidHttpError, type ClassSchema } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

// --- sync0916: the 0.9.16 surface against a live, seeded 0.9.16 server ---------
// Same shape as the `sdk-sync-01` block in sdk-shapes.test.ts, on its own
// seeded instance (this file mutates: imports, schemas, config revisions).
// Cases run in declaration order; the read-only ones go first so the counts
// they assert are the seed's.

let server: RunningServer;
let db: OxidClient;

/** The seed's bare class names have no namespace, so a schema PUT on them is 422; use the absolute-IRI classes a Turtle import adds. */
const NS = "http://example.org/sdk0916#";
const TTL = [
  `@prefix : <${NS}> .`,
  "@prefix owl: <http://www.w3.org/2002/07/owl#> .",
  "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
  ":Ale a owl:Class ; rdfs:subClassOf :Beer .",
  ":Beer a owl:Class .",
  "",
].join("\n");

const beerSchema: ClassSchema = {
  class: `${NS}Beer`,
  version: 1,
  fields: [
    { name: "abv", required: true, type: { base: "number" }, constraints: { min: 0 }, unit: "%" },
    { name: "brewer", required: false, type: { base: "string" }, description: "Brewer name" },
  ],
  embeddings: [{ collection: "default", source_fields: ["brewer"] }],
};

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
  db = new OxidClient({ baseUrl: server.url });
});
afterAll(async () => {
  await server?.stop();
});

describe("sync0916 — read-only surface against the seed (live 0.9.16)", () => {
  it("healthLive / healthQuery answer { healthy: true }", async () => {
    expect(await db.healthLive()).toEqual({ healthy: true });
    expect(await db.healthQuery()).toEqual({ healthy: true });
  });

  it("listClasses pages the 18 seeded classes; over-cap limit is 400 LIMIT_TOO_LARGE", async () => {
    const all = await db.listClasses();
    expect(all.total).toBe(18);
    expect(all.classes.map((c) => c.iri)).toContain("Beer");
    expect(all.classes.every((c) => c.deprecated === false)).toBe(true);
    const page = await db.listClasses({ offset: 1, limit: 2, include_deprecated: true });
    expect(page).toMatchObject({ offset: 1, limit: 2, total: 18 });
    expect(page.classes).toHaveLength(2);
    await expect(db.listClasses({ limit: 99_999 })).rejects.toMatchObject({ status: 400, code: "LIMIT_TOO_LARGE" });
  });

  it("classDetail: parents / children / extent; unknown class is 404", async () => {
    const beer = await db.classDetail("Beer");
    expect(beer.iri).toBe("Beer");
    expect(beer.parents).toEqual(["AlcoholicBeverage"]);
    expect(beer.children).toContain("Lager");
    expect(beer.extent).toBe(12);
    expect(beer.direct_members).toBe(0);
    await expect(db.classDetail("NoSuchClass")).rejects.toMatchObject({ status: 404 });
  });

  it("query classes:true + inferred:true → classes / inferred_classes on hits, classified on the response; inferred alone is 400", async () => {
    const res = await db.query({ query: "FIND ?x WHERE ?x IS-A Lager LIMIT 2", classes: true, inferred: true });
    expect(res.classified).toBe(true);
    expect(res.results).toHaveLength(2);
    for (const hit of res.results) {
      expect(hit.classes).toEqual(["Lager"]);
      expect(hit.inferred_classes).toEqual(["AlcoholicBeverage", "Beer", "Beverage", "Lager"]);
    }
    const plain = await db.query({ query: "FIND ?x WHERE ?x IS-A Lager LIMIT 1" });
    expect(plain.classified).toBeUndefined();
    expect(plain.results[0]!.classes).toBeUndefined();
    await expect(db.query({ query: "FIND ?x WHERE ?x IS-A Lager LIMIT 1", inferred: true })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });
  });

  it("explain / explainAnalyze accept the flags; the analyze top level is {has_scores, plan, result_count, results}", async () => {
    const ex = await db.explain({ query: "FIND ?x WHERE ?x IS-A Lager LIMIT 2", classes: true });
    expect(ex.strategy).toBe("LogicalOnly");
    const an = await db.explainAnalyze({ query: "FIND ?x WHERE ?x IS-A Lager LIMIT 2", classes: true, inferred: true });
    expect(Object.keys(an).sort()).toEqual(["has_scores", "plan", "result_count", "results"]);
    expect(an.result_count).toBe(2);
    expect(an.plan.document_stages).toEqual([]);
  });

  it("individualSimilar classes:true + inferred:true; individual() carries classes + inferred_object_properties", async () => {
    const sim = await db.individualSimilar("Heineken", { k: 2, classes: true, inferred: true });
    expect(sim.classified).toBe(true);
    expect(sim.results).toHaveLength(2);
    expect(sim.results[0]!.classes).toHaveLength(1);
    expect(sim.results[0]!.inferred_classes).toContain("Beverage");
    const bare = await db.individualSimilar("Heineken", { k: 1 });
    expect(bare.classified).toBeUndefined();
    const ind = await db.individual("Heineken");
    expect(ind.classes).toEqual(["Lager"]);
    expect(ind.inferred_object_properties).toEqual({});
    expect(ind.annotations).toEqual({});
  });

  it("ontology / schema take include_deprecated; ontology carries subclass_of + deprecated", async () => {
    const o = await db.ontology({ include_deprecated: true });
    expect(o.subclass_of).toContainEqual(["Lager", "Beer"]);
    expect(o.deprecated).toEqual([]);
    expect(o.individuals["Heineken"]).toMatchObject({ class: "Lager", classes: ["Lager"], collections: ["default"], label: "" });
    const s = await db.schema({ include_deprecated: true });
    expect(s.classes).toContain("Beer");
  });

  it("collection(name) is one collections() row; unknown is 404", async () => {
    const c = await db.collection("default");
    expect(c).toMatchObject({ name: "default", dimensions: 4, vectors: 20, metric: "cosine", default: true, non_unit: 0 });
    expect(c.hnsw?.m).toBe(16);
    await expect(db.collection("nope")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("collectionOrphans / deleteCollectionOrphans: a clean seed has none; a wrong expected_total is 409 ORPHAN_COUNT_MISMATCH", async () => {
    const o = await db.collectionOrphans("default", { limit: 2 });
    expect(o).toEqual({ collection: "default", orphans: [], total: 0, unresolvable: 0 });
    expect(await db.deleteCollectionOrphans("default", { expected_total: 0 })).toEqual({ collection: "default", deleted: 0 });
    await expect(db.deleteCollectionOrphans("default", { expected_total: 5 })).rejects.toMatchObject({
      status: 409,
      code: "ORPHAN_COUNT_MISMATCH",
    });
  });

  it("reasonerFragment carries iri_mismatches + rl_profile; classify reports derived_role_assertions", async () => {
    const fr = await db.reasonerFragment();
    expect(fr.iri_mismatches).toEqual([]);
    expect(fr.rl_profile.in_rl_profile).toBe(true);
    expect(fr.reasoned_rules.length).toBeGreaterThan(0);
    const c = await db.classify();
    expect(typeof c.derived_role_assertions).toBe("number");
    expect(c.violations_truncated).toBe(false);
  });

  it("adminMemory carries allocator + mvcc; adminMemoryReclaim is the noop reclaimer here", async () => {
    const m = await db.adminMemory();
    expect(typeof m.allocator!.kind).toBe("string");
    expect(typeof m.mvcc!.ontology_versions).toBe("number");
    expect(m.vector_collections[0]!.non_unit).toBe(0);
    expect(typeof m.regions.documents_redb_cache).toBe("number");
    const r = await db.adminMemoryReclaim();
    expect(r.ok).toBe(true);
    expect(typeof r.reclaimer).toBe("string");
    expect(r.heap_dump).toBeNull();
    const hd = await db.adminMemoryReclaim({ heap_dump: 1 });
    expect(hd.heap_dump).not.toBeNull();
    expect(typeof hd.heap_dump!.ok).toBe("boolean");
  });

  it("queryStats tracks the shapes above; sort is honoured; resetQueryStats clears; bad sort is 400", async () => {
    const s = await db.queryStats({ sort: "calls" });
    expect(s.sort).toBe("calls");
    expect(s.tracked).toBeGreaterThanOrEqual(1);
    expect(s.entries.some((e) => e.shape.includes("IS-A Lager"))).toBe(true);
    expect(s.entries[0]!.calls).toBeGreaterThanOrEqual(s.entries[s.entries.length - 1]!.calls);
    const one = await db.queryStats({ limit: 1 });
    expect(one.entries).toHaveLength(1);
    expect(one.tracked).toBe(s.tracked);
    await expect(db.queryStats({ sort: "bogus" as never })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    const reset = await db.resetQueryStats();
    expect(reset.ok).toBe(true);
    expect(reset.cleared).toBe(s.tracked);
    expect((await db.queryStats()).tracked).toBe(0);
  });

  it("exportOwlStream: Turtle needs a base (422 OWL_EXPORT_INVALID); ofn + iri streams a functional-syntax document; bad format is 400", async () => {
    await expect(db.exportOwlStream({ format: "ttl" })).rejects.toMatchObject({ status: 422, code: "OWL_EXPORT_INVALID" });
    const read = async (format: Parameters<typeof db.exportOwlStream>[0]) => {
      const stream = await db.exportOwlStream(format);
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(Buffer.from(c as Uint8Array));
      return Buffer.concat(chunks).toString("utf8");
    };
    const ofn = await read({ format: "ofn", iri: "http://ex/o", base: "http://ex/" });
    expect(ofn.startsWith("Ontology(<http://ex/o>")).toBe(true);
    expect(ofn).toContain("Declaration(Class(<http://ex/Beer>))");
    const ttl = await read({ format: "ttl", base: "http://ex/", on_invalid: "skip" });
    expect(ttl).toContain("http://ex/Beer");
    const owx = await read({});
    expect(owx).toContain("<Ontology");
    await expect(db.exportOwlStream({ format: "bogus" as never })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  it("checkConsistency diff:true reports the SubsumptionDiff; retract_subclass is accepted", async () => {
    const r = await db.checkConsistency({ assertions: [{ kind: "subclass", sub: "Stout", sup: "Lager" }], diff: true, max_diff_pairs: 10 });
    expect(r.consistent).toBe(true);
    expect(r.diff!.added).toContainEqual(["Stout", "Lager"]);
    expect(r.diff!.conservative).toBe(false);
    expect(typeof r.diff!.non_conservative_reason).toBe("string");
    expect(r.diff!.max_diff_pairs).toBe(10);
    expect(r.rule_set).toBe(1);
    const retract = await db.checkConsistency({ assertions: [{ kind: "retract_subclass", sub: "Lager", sup: "Beer" }], diff: true });
    expect(retract.diff!.removed_total).toBeGreaterThan(0);
    const plain = await db.checkConsistency();
    expect(plain.diff).toBeUndefined();
  });

  it("probeEmbedder: manual → ok:false (nothing to test); unreachable Ollama → ok:false verdict, not a 5xx", async () => {
    const manual = await db.probeEmbedder({ provider: "manual" });
    expect(manual).toMatchObject({ ok: false, provider: "manual" });
    expect(manual.error).toMatch(/manual/);
    const ollama = await db.probeEmbedder({ provider: "ollama", endpoint: "http://127.0.0.1:1", model: "x" });
    expect(ollama.ok).toBe(false);
    expect(ollama.provider).toBe("ollama");
    expect(ollama.error).toMatch(/Ollama/);
    await expect(db.probeEmbedder({} as never)).rejects.toMatchObject({ status: 400, code: "MISSING_FIELD" });
  });
});

describe("sync0916 — mutating surface (import preview, class schemas, drift, config) (live 0.9.16)", () => {
  it("importOwlPreview: dry run with counts; diff:true + max_diff_pairs reports the subsumption the import would add", async () => {
    const p = await db.importOwlPreview(TTL, { format: "ttl" });
    expect(p.dry_run).toBe(true);
    expect(p.ok).toBe(true);
    expect(p.consistent).toBe(true);
    expect(p.counts.classes_added).toBe(2);
    expect(p.counts.axioms_added).toBe(1);
    expect(p.counts.namespaces_distinct).toBe(1);
    expect(p.rule_set).toBe(1);
    expect(p.diff).toBeUndefined();
    const d = await db.importOwlPreview(TTL, { format: "ttl", diff: true, max_diff_pairs: 1, base: "http://example.org/" });
    expect(d.diff!.added).toEqual([[`${NS}Ale`, `${NS}Beer`]]);
    expect(d.diff!.added_total).toBe(1);
    expect(d.diff!.max_diff_pairs).toBe(1);
    expect(d.diff!.conservative).toBe(true);
    // A preview never lands.
    expect((await db.listClasses()).total).toBe(18);
  });

  it("importOwl checkpoint:'defer' + adminCheckpoint; the response carries the 0.9.16 counters", async () => {
    const r = await db.importOwl(TTL, { format: "ttl", checkpoint: "defer" });
    expect(r.ok).toBe(true);
    expect(r.classes_added).toBe(2);
    expect(r.namespaces_distinct).toBe(1);
    expect(typeof r.data_properties_added).toBe("number");
    expect(typeof r.axiom_annotations_dropped).toBe("number");
    expect(["immediate", "deferred"]).toContain(r.checkpoint);
    const cp = await db.adminCheckpoint();
    expect(cp.ok).toBe(true);
    expect(typeof cp.ran).toBe("boolean");
    expect(typeof cp.elapsed_ms).toBe("number");
    expect(cp.bulk_checkpoint_pending).toBe(false);
    expect((await db.listClasses()).total).toBe(20);
  });

  it("class schema cycle: PUT → GET (canonical) → effective on the subclass → list → DELETE (204) → 404", async () => {
    await expect(db.classSchema(`${NS}Beer`)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    const put = await db.putClassSchema(`${NS}Beer`, beerSchema, { assert_reasoned: false });
    expect(put.ok).toBe(true);
    expect(put.asserted_axioms).toBe(0);
    expect(put.warnings).toEqual([]);
    const got = await db.classSchema(`${NS}Beer`);
    expect(got.ontology_revision).toBe(put.ontology_revision);
    expect(got.fields.map((f) => f.name)).toEqual(["abv", "brewer"]);
    expect(got.fields[0]).toEqual({ constraints: { min: 0 }, name: "abv", required: true, type: { base: "number" }, unit: "%" });
    expect(got.embeddings).toEqual(beerSchema.embeddings);
    const eff = await db.classSchema(`${NS}Ale`, { effective: true });
    expect(eff.own).toEqual([]);
    expect(eff.inherited).toHaveLength(2);
    expect(eff.inherited[0]).toMatchObject({ distance: 1, from: `${NS}Beer`, via: "asserted" });
    expect(eff.columns.map((c) => c.name)).toEqual(["abv", "brewer"]);
    expect(eff.columns[0]!.from).toBe(`${NS}Beer`);
    expect(eff.embeddings[0]).toEqual({ config: beerSchema.embeddings[0], from: `${NS}Beer` });
    const list = await db.listClassSchemas({ effective: true });
    expect(list.total).toBe(1);
    expect(list.schemas[0]!.class).toBe(`${NS}Beer`);
    expect(list.schemas[0]!.own_fields).toHaveLength(2);
    expect(list.schemas[0]!.effective_fields![0]).toMatchObject({ name: "abv", from: `${NS}Beer`, patterns: [] });
    const bare = await db.listClassSchemas();
    expect(bare.schemas[0]!.effective_fields).toBeUndefined();
    // Drift against the declared schema: one `missing_vector` row per declared embedding.
    const drift = await db.classDrift(`${NS}Beer`, { individuals: true });
    expect(drift.extent).toBe(0);
    expect(drift.missing_vector).toEqual({ default: 0 });
    expect(drift.undeclared_individuals).toEqual([]);
    expect(drift.ontology_revision).toBe(put.ontology_revision);
    await expect(db.deleteClassSchema(`${NS}Beer`)).resolves.toBeUndefined();
    await expect(db.deleteClassSchema(`${NS}Beer`)).rejects.toMatchObject({ status: 404 });
    await expect(db.classSchema(`${NS}Beer`)).rejects.toMatchObject({ status: 404 });
    // The effective fold of an undeclared class is still 200 (empty lists).
    expect((await db.classSchema(`${NS}Beer`, { effective: true })).columns).toEqual([]);
  });

  it("putClassSchema refusals: unknown class 404; bad field type 400 INVALID_FIELD_TYPE; bare namespace 422 SCHEMA_INVALID with issues", async () => {
    await expect(db.putClassSchema("NoSuchClass", { ...beerSchema, class: "NoSuchClass" })).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    const badType = { ...beerSchema, fields: [{ name: "x", type: { base: "nope" as never } }] };
    await expect(db.putClassSchema(`${NS}Beer`, badType)).rejects.toMatchObject({ status: 400, code: "INVALID_FIELD_TYPE" });
    try {
      await db.putClassSchema("Person", { class: "Person", version: 1, fields: [{ name: "name", required: true, type: { base: "string" } }], embeddings: [] });
      throw new Error("expected SCHEMA_INVALID");
    } catch (e) {
      expect(e).toBeInstanceOf(OxidHttpError);
      const err = e as OxidHttpError;
      expect(err.status).toBe(422);
      expect(err.code).toBe("SCHEMA_INVALID");
      expect(err.body?.issues?.[0]).toMatchObject({ code: "namespace.unresolvable", level: "error" });
    }
  });

  it("txn.putClassSchema stages through ?txn= and a rollback discards it", async () => {
    const txn = await db.begin();
    const staged = await txn.putClassSchema(`${NS}Beer`, beerSchema);
    expect(staged.ok).toBe(true);
    await txn.rollback();
    await expect(db.classSchema(`${NS}Beer`)).rejects.toMatchObject({ status: 404 });
  });

  it("classDrift on the seed's Person: the bridge-written properties are undeclared (no schema), with their kinds and the members", async () => {
    const d = await db.classDrift("Person", { individuals: true });
    expect(d.class).toBe("Person");
    expect(d.extent).toBe(3);
    expect(d.undeclared["name"]).toEqual({ count: 3, kinds: ["string"] });
    expect(d.undeclared["score"]).toEqual({ count: 3, kinds: ["int"] });
    expect(d.undeclared["manager"]).toEqual({ count: 2, kinds: ["iri"] });
    expect(d.individuals).toEqual({ with_undeclared: 3, missing_required: 0 });
    expect(d.undeclared_individuals).toEqual(["Alice", "Bob", "Carol"]);
    expect(d.missing_required_individuals).toEqual([]);
    expect(d.approximate).toBe(false);
    const chips = await db.classDrift("Person");
    expect(chips.undeclared_individuals).toBeUndefined();
    await expect(db.classDrift("NoSuchClass")).rejects.toMatchObject({ status: 404 });
  });

  it("registerMapping replace:true overwrites the seed's people mapping (replaced / changed on the response)", async () => {
    const r = await db.registerMapping(
      { collection: "people", class: "Person", field_mappings: [], auto_type: true },
      { replace: true },
    );
    expect(r).toMatchObject({ ok: true, collection: "people", auto_type: true, replaced: true });
    expect(typeof r.changed).toBe("boolean");
  });

  it("config family: GET → plan (diff + rejected) → apply (revision) → history → rollback; unknown revision is a 200 refusal", async () => {
    const cfg = await db.config();
    expect(cfg.mutable_keys).toContain("inference.top_k");
    expect(cfg.runtime.inference.top_k).toBe(10);
    expect(cfg.toml).toContain("[server]");
    expect(cfg.toml).not.toContain("auth_token = \"");
    const plan = await db.configPlan({ changes: { "inference.top_k": 15, "server.bind": "0.0.0.0:1" } });
    expect(plan.consistent).toBe(true);
    expect(plan.diff).toEqual([{ from: 10, key: "inference.top_k", sign: "~", to: 15 }]);
    expect(plan.rejected.map((r) => r.key)).toEqual(["server.bind"]);
    expect((await db.configPlan()).diff).toEqual([]);
    const applied = await db.configApply({ changes: { "inference.top_k": 15 } });
    expect(applied.applied).toBe(true);
    expect(applied.results).toEqual([{ applied: true, from: 10, key: "inference.top_k", to: 15 }]);
    expect(applied.schema_version).toEqual({ config: 1 });
    expect((await db.config()).runtime.inference.top_k).toBe(15);
    const hist = await db.configHistory({ limit: 5 });
    expect(hist.durable).toBe(false);
    expect(hist.current).toBe(applied.revision);
    expect(hist.revisions[0]).toMatchObject({ revision: applied.revision, source: "http", outcome: "applied" });
    expect(hist.revisions[0]!.changes[0]!.key).toBe("inference.top_k");
    // An invalid resulting config is reverted, reported, and still a 200.
    const bad = await db.configApply({ changes: { "inference.top_k": 0 } });
    expect(bad.applied).toBe(false);
    expect(bad.results.find((r) => r.key === "inference.top_k")!.reason).toMatch(/must be >= 1/);
    expect((await db.config()).runtime.inference.top_k).toBe(15);
    const back = await db.configRollback({ revision: applied.revision - 1 });
    expect(back.rolled_back).toBe(true);
    expect(back.target_revision).toBe(applied.revision - 1);
    expect(back.results).toEqual([{ applied: true, from: 15, key: "inference.top_k", to: 10 }]);
    expect((await db.config()).runtime.inference.top_k).toBe(10);
    const missing = await db.configRollback({ revision: 999 });
    expect(missing.rolled_back).toBe(false);
    expect(missing.reason).toMatch(/not in the reload history/);
  });
});
