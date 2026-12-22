// @oxiddb/node — quick-start (golden path against a running oxd-server).
//
// Prereqs: an initialized 4-dim DB served locally, e.g.:
//   oxd --db /tmp/oxd-demo.db init --dim 4
//   oxd --db /tmp/oxd-demo.db serve --bind 127.0.0.1:7878
//
// Run:  node examples/quickstart.mjs           (uses http://127.0.0.1:7878)
//       OXD_URL=http://host:port node examples/quickstart.mjs
//
// When installed from npm this import is `from "@oxiddb/node"`; here we use the
// local build so the example runs in-repo.
import { OxidClient, OxidHttpError } from "../dist/esm/index.js";

const db = new OxidClient({ baseUrl: process.env.OXD_URL ?? "http://127.0.0.1:7878" });

// 1. A fresh Oxid-DB ships EMPTY (defcoll-03) — create the `default` vector
//    collection our inserts below target (4-dim, cosine — matches `init --dim 4`).
//    Idempotent: ignore a 409 so re-runs against a persisted DB stay clean.
try {
  await db.createCollection({ name: "default", dimensions: 4, metric: "cosine" });
} catch (e) {
  if (!(e instanceof OxidHttpError && e.status === 409)) throw e;
}

// 2. Build a tiny beverage ontology.
await db.addSubclass({ sub: "Lager", sup: "Beer" });
await db.addSubclass({ sub: "Stout", sup: "Beer" });
await db.addDisjoint({ a: "Beer", b: "Wine" });

// 3. Insert individuals with 4-dim vectors.
await db.insert({ individual: "Heineken", class: "Lager", vector: [0.4, 0.2, 0.1, 0.4] });
await db.insert({ individual: "Guinness", class: "Stout", vector: [0.9, 0.3, 0.0, 0.7] });
await db.insertBatch({
  entities: [
    { iri: "Corona", class: "Lager", vector: [0.25, 0.2, 0.15, 0.35] },
    { iri: "ImperialStout", class: "Stout", vector: [0.95, 0.35, 0.05, 0.9] },
  ],
});

// 4. Run the reasoner.
const { consistent } = await db.classify();
console.log(`classified — consistent: ${consistent}`);

// 5. Query with transitive reasoning (Lager/Stout ⊑ Beer).
const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
console.log(`\nIS-A Beer (${page.total_count}):`);
for (const hit of page.results) console.log(`  • ${hit.iri}`);

// 6. Hybrid query: Beers nearest a flavour vector.
const hybrid = await db.query({
  query: "FIND ?x WHERE ?x IS-A Beer NEAR ?x TO [0.9, 0.3, 0.0, 0.7] LIMIT 3",
});
console.log("\nBeers nearest [0.9, 0.3, 0.0, 0.7]:");
for (const hit of hybrid.results) console.log(`  • ${hit.iri}  (score ${hit.score})`);

// 7. Vector neighbours of an individual.
const sim = await db.individualSimilar("Heineken", { k: 2 });
console.log(`\nMost similar to Heineken: ${sim.results.map((r) => r.iri).join(", ")}`);

// 8. Typed error handling.
try {
  await db.individual("DoesNotExist");
} catch (e) {
  if (e instanceof OxidHttpError) console.log(`\nlookup miss → HTTP ${e.status} ${e.code}`);
}

console.log("\nquickstart complete.");
