# @oxiddb/node

A typed Node.js HTTP client for [Oxid-DB](../../README.md) — the neurosymbolic
ontology + vector database. Talks to a running `oxd-server` over its public HTTP
API; every public endpoint is a typed method. **Transport only**: no embedded
database, no reasoning, no LLM.

> Status: v0.9.16, Node.js 20+ (version tracks the `oxd-server` minor it targets).
> The **full 0.9.16 data plane** is implemented — every in-scope route has a
> typed method, including the `/txn/*` explicit-transaction family (see
> [Transactions](#transactions)), the 0.9.5–0.9.7 additions
> ([geospatial](#geospatial), `reasonerFragment`, bundle export/import, OWL
> `?format=`) and the [0.9.16 surface](#whats-new-for-0916) (class schemas +
> drift, `classes[]` on hits, OWL export, import preview, the `/config` family,
> query stats, health probes). Only the `/auth/*` API, `/demos*` and
> `/openapi.json` are out of scope. Unit, contract and integration test suites
> are green against a real `oxd-server` **0.9.16**. See
> [Parity with the embedded `oxiddb` package](#parity-with-the-embedded-oxiddb-package)
> for how this maps to the in-process Python binding.

## Quick start

```ts
import { OxidClient } from "@oxiddb/node";

const db = new OxidClient({ baseUrl: "http://127.0.0.1:7878" });

// Run an OxQL query.
const page = await db.query({ query: "FIND ?x WHERE ?x IS-A Beer LIMIT 20" });
console.log(page.results.map((r) => r.iri));

// Or stream every hit across pages.
for await (const hit of db.queryAll({ query: "FIND ?x WHERE ?x IS-A Beverage" })) {
  console.log(hit.iri);
}
```

### Bound parameters

Bind values with `params` instead of concatenating them into the query text
(apidx-04). A bound value is never parsed as OxQL, so a name containing a quote —
or the word `LIMIT` — stays a value rather than becoming a syntax error or a
different query:

```ts
await db.query({
  query: "FIND ?x WHERE ?x IS-A Beer AND ?x.brewery = $b LIMIT $n",
  params: { b: 'Brouwerij "De Halve Maan"', n: 10 },
});
```

Names are bare in `params` (`b`, not `$b`). A placeholder nothing binds is a `400`,
and so is a param the query never mentions — neither silently does nothing. The
query *text* is still assembled by you; it is the *values* that are bound.

## Which package?

| Package | Runtime | Use when |
|---|---|---|
| **`@oxiddb/node`** (this) | Node.js 20+ | server-side apps, scripts, CLIs talking to a remote `oxd-server` |
| `@oxiddb/web` | browsers | front-end apps (CORS-aware, `ReadableStream`, no Node built-ins) |
| `oxiddb-client` | Python | Python apps/services talking to a remote `oxd-server` |
| `oxiddb` | Python | **embedded** DB in-process (PyO3) — no server |

## Configuration

```ts
new OxidClient({
  baseUrl: "http://127.0.0.1:7878", // default
  timeout: 30_000,                  // ms, overall per-request (suspended for streams)
  chunkTimeout: 30_000,             // ms, between-read timeout for /export streams
  retries: 2,                       // transient (5xx/network) retries, idempotent methods only
  rateLimitRetries: 4,              // 429 auto-retries, ALL methods (see Rate limiting below)
  auth: undefined,                  // optional bearer token (never logged)
  userAgent: "@oxiddb/node/0.9.16",
  debug: undefined,                 // optional (record) => void; never receives bodies or tokens
});
```

## API surface

Every server endpoint has a method — the full public surface **except**
`/auth/*`, `/demos*` and `/openapi.json` (deliberately out of scope). Grouped:

- **Discovery:** `health`, `healthLive`, `healthQuery`, `ready`, `metrics`, `schema`, `properties`, `ontology`, `ontologySummary` (all three take `include_deprecated`), `collections`, `collection`
- **Query:** `query`, `queryAll` (async iterator), `explain`, `explainAnalyze`, `snapshot`; the fluent `queryBuilder()` (incl. `within` / `sortDistance`); `classes: true` / `inferred: true` put each hit's class memberships on the response
- **Geospatial:** `geo()` value helper, `geoSearch`, OxQL `WITHIN` / `SORT DISTANCE` through `query` (see [Geospatial](#geospatial))
- **Individuals:** `individual`, `individualSimilar` (with `classes` / `inferred`), `searchIndividuals`, `updateIndividual`, `deleteIndividual`, `addIndividualClasses`, `replaceIndividualClasses`, `assertProperty`, `retractProperty`
- **Mutation:** `insert`, `insertBatch`, `upsertEntity`, `upsertEntities`, `createClass`, `addSubclass`, `addDisjoint`, `createCollection`, `dropCollection`, `patchCollection`, `setDefaultCollection`, `provisionCollection`
- **Classes:** `listClasses`, `classDetail`, `deleteClass`, `previewDeleteClass`, `deprecateClass`, `undeprecateClass`, `deleteSubclass`, `classIndividuals`
- **Class schemas + drift:** `listClassSchemas`, `classSchema` (`effective: true` folds inheritance), `putClassSchema`, `deleteClassSchema`, `classDrift` (see [What's new for 0.9.16](#whats-new-for-0916))
- **Collection introspection:** `listIndexes`, `createIndex` (field / compound / `spatial: true`), `dropIndex`, `dropSpatialIndex`, `collectionSchema`, `collectionStats`, `collectionEntities`, `collectionOrphans`, `deleteCollectionOrphans`
- **Governance (OAG):** `checkConsistency` (with `diff: true`), `assertTyped`, `addAxiom`, `addEquivalent`, `addSubproperty`, `addChain`, `addTransitive` — the gated `/actions/*` return HTTP 200 whether committed or rejected; branch on `result.committed`
- **Ingest:** `importCsv`, `importOwl` (with `format` / `base` / `checkpoint`, see [Ontology import formats](#ontology-import-formats)), `importOwlPreview` (dry run, optional subsumption `diff`)
- **Reasoner:** `classify`, `reasonerFragment`
- **KGE:** `train`, `trainStatus`, `predictLinks` — link prediction with per-candidate reasoner veto
- **Ops:** `configEmbedder`, `embedderConfig` (read-back), `probeEmbedder`, `exportStream`, `exportOkfStream`, `exportOwlStream`, `backup`, `adminMemory`, `adminMemoryReclaim`, `adminCheckpoint`, `adminCompact`, `adminReset`, `adminExportStream`, `adminImport` (see [Backup & restore](#backup--restore)), `queryStats`, `resetQueryStats`
- **Runtime config:** `config`, `configPlan`, `configApply`, `configHistory`, `configRollback`
- **Bridge + documents:** `listMappings`, `registerMapping` (with `replace`), `unregisterMapping`, `insertDocument`, `bulkInsertDocuments`, `importDocumentsNdjson`, `exportDocumentsNdjson`, `replaceDocument`, `deleteDocument`, `batchDeleteDocuments`, `listDocumentCollections`, `getDocument`
  - `replaceDocument(collection, iri, document)` is `PUT /documents/{c}/{iri}` with no `?txn=` — the server autocommits it, so replacing one document by id is **one** round trip instead of the three a transaction needs. It is a **replace, not an upsert**: an unknown id is a `404` and nothing is created, and a field absent from `document` is dropped. The txn-scoped `Transaction.updateDocument` is the same route staged inside a transaction.
- **Transactions:** `begin`, `transaction` (see [below](#transactions))

Every method takes an optional final `opts` (`{ signal, timeout, headers }`).

### Route table — added for 0.9.16

| Method | Route |
|---|---|
| `listClasses({ offset, limit, include_deprecated })` | `GET /classes` |
| `classDetail(iri)` | `GET /classes/{iri}` |
| `listClassSchemas({ offset, limit, effective })` | `GET /classes/_schemas` |
| `classSchema(iri, { effective })` | `GET /classes/{iri}/_schema` |
| `putClassSchema(iri, schema, { assert_reasoned })` | `PUT /classes/{iri}/_schema` |
| `deleteClassSchema(iri)` | `DELETE /classes/{iri}/_schema` |
| `classDrift(iri, { individuals })` | `GET /classes/{iri}/_drift` |
| `collection(name)` | `GET /collections/{name}` |
| `collectionOrphans(name, { limit })` | `GET /collections/{name}/_orphans` |
| `deleteCollectionOrphans(name, { expected_total })` | `DELETE /collections/{name}/_orphans` |
| `exportOwlStream({ format, iri, base, on_invalid })` | `GET /export/owl` |
| `importOwlPreview(owl, { diff, max_diff_pairs, base, format })` | `POST /import/owl/_preview` |
| `adminCheckpoint()` | `POST /admin/checkpoint` |
| `adminMemoryReclaim({ heap_dump })` | `POST /admin/memory/reclaim` |
| `queryStats({ limit, sort })` / `resetQueryStats()` | `GET` / `DELETE /admin/query-stats` |
| `healthLive()` / `healthQuery()` | `GET /health/live` / `GET /health/query` |
| `config()` | `GET /config` |
| `configPlan({ changes })` / `configApply({ changes })` | `POST /config/plan` / `POST /config/apply` |
| `configHistory({ limit })` / `configRollback({ revision })` | `GET /config/history` / `POST /config/rollback` |
| `probeEmbedder({ provider, endpoint, model, api_key })` | `POST /config/embedder/probe` |
| `txn.createClass({ class, parent })` | `POST /classes?txn={id}` |

## What's new for 0.9.16

Everything below is additive — no existing method changed its request bytes
when the new options are left unset.

- **Class drift** — `classDrift(iri, { individuals })` observes a class's
  extent against its effective schema (undeclared properties with the literal
  kinds seen, missing required columns, constraint violations, missing vectors
  per declared embedding, namespace mismatches). An observation, never a gate.
- **Class memberships on hits** — `query` / `explain` / `explainAnalyze` take
  top-level `classes: true` (asserted `classes` on each `QueryHit`, `classified`
  on the response) and `inferred: true` on top of it (`inferred_classes`);
  `individualSimilar(iri, { classes, inferred })` does the same for
  `SimilarHit`. `inferred` without `classes` is a `400`. `individual()` now
  also carries `classes`, `label` and `annotations`.
- **Class schemas** — `listClassSchemas`, `classSchema` (canonical JSON;
  `effective: true` folds in inherited columns, overrides and conflicts),
  `putClassSchema` (whole-value replace; an invalid schema is `422
  SCHEMA_INVALID` with per-field `issues` on `err.body`), `deleteClassSchema`.
- **OWL export** — `exportOwlStream({ format: "ttl", base, on_invalid })`
  streams the stored ontology as OWL/XML, functional syntax or Turtle; an axiom
  the format cannot write validly is `422 OWL_EXPORT_INVALID` unless
  `on_invalid: "skip"`.
- **Import preview** — `importOwlPreview(owl, { diff: true })` dry-runs an
  import: consistency / coherence verdict with witnesses, `counts` of what it
  would add, and the `SubsumptionDiff` (`added` / `removed` subsumptions,
  memberships, role edges, each with an uncapped `*_total`, plus the
  `conservative` verdict). `checkConsistency({ diff: true })` carries the same
  diff and accepts a `retract_subclass` assertion. `importOwl` / `importCsv`
  take `checkpoint: "defer"`; `adminCheckpoint()` lands the deferred batch.
- **Runtime config** — `config()`, `configPlan` (dry run), `configApply`
  (process-only; records a revision), `configHistory` (in-memory ring),
  `configRollback`, and `probeEmbedder` to test a provider without applying it.
- **Query stats** — `queryStats({ limit, sort })` is the
  `pg_stat_statements`-style table of query shapes; `resetQueryStats()` clears it.
- **Health probes** — `healthLive()` / `healthQuery()` answer `{ healthy }` for
  both 200 and 503 (each bounds its own wait at 2 s); `adminMemoryReclaim()`
  is the lever for an RSS-driven `507`, and `adminMemory()` now reports
  `allocator` and `mvcc`.
- **New error codes** — `DEFAULT_COLLECTION_UNRESOLVED`,
  `DOCUMENT_COLLECTION_NOT_FOUND`, `EMBEDDER_FAILED`, `EMBEDDER_UNAVAILABLE`,
  `ENTITY_NOT_IN_COLLECTION`, `UNKNOWN_CLASS`, `UNKNOWN_IRI`,
  `VECTOR_COLLECTION_NOT_FOUND` (all `400` unless the route says otherwise).
  The full set is the exported `OxidErrorCode` type; `err.code` stays a plain
  `string`, so a code a newer server adds is passed through, never thrown on.
- **Score basis** (#1078) — `QueryHit.score` / `SimilarHit.score` is ONE basis:
  a per-metric similarity (higher is better) for a single `NEAR`, the RRF score
  for two or more; see the field docs.

## Geospatial

Server ≥ 0.9.7 stores a document field written as `{ "$geo": { lat, lon } }` as
a `GeoPoint`. Build it with `geo(lat, lon)` (range-checked client-side; the
server also validates and answers `400 BAD_REQUEST` for a bad point):

```ts
import { geo, queryBuilder } from "@oxiddb/node";

await db.insertDocument("places", { _iri: "ams", name: "Amsterdam", location: geo(52.37, 4.9) });
await db.insertDocument("places", { _iri: "utr", name: "Utrecht", location: geo(52.09, 5.12) });

// Optional spatial grid index over the GeoPoint field.
await db.createIndex("places", { field: "location", spatial: true });
// → { ok: true, field: "location", spatial: true, cells: 2 }

// Typed radius / nearest search: every hit carries its great-circle distance.
const near = await db.geoSearch("places", {
  field: "location", lat: 52.37, lon: 4.9, radius_m: 100_000, nearest: 5,
});
// near.hits → [{ iri: "ams", distance_m: 0, location: { lat: 52.37, lon: 4.9 } }, { iri: "utr", distance_m: 34552.3, … }]

// The same through OxQL (`WITHIN … OF` predicate + `SORT DISTANCE(...)`), via
// the builder or a hand-written string. SORT comes AFTER PROJECT.
const oxql = queryBuilder()
  .find("x").from("places")
  .within("location", 100, "km", 52.37, 4.9)
  .project("name", "location")
  .sortDistance("location", 52.37, 4.9)
  .toOxql();
// "FIND ?x FROM places WHERE ?x.location WITHIN 100 km OF (52.37, 4.9) PROJECT name, location SORT DISTANCE(?x.location, (52.37, 4.9))"
for await (const hit of db.queryAll({ query: oxql })) {
  console.log(hit.iri, hit.distance_m, hit.fields?.location); // "ams" 0 { lat: 52.37, lon: 4.9 }
}
```

Two read shapes to know: `getDocument` echoes the field **verbatim**
(`{ $geo: { lat, lon } }`), while a `PROJECT`ed field on a query hit comes back
as a plain `{ lat, lon }`. `distance_m` is present on a `QueryHit` **only** for
`WITHIN` / `SORT DISTANCE` queries. `sort()` and `sortDistance()` share the
single SORT slot (calling both throws `OxidUsageError`).

A spatial index is listed by `listIndexes` under `spatial_indexes`
(`[{ field_path, cells }]`) and removed with `dropSpatialIndex("places", "location")`
(`DELETE …/indexes/location?spatial=true`, which leaves a plain field index on the
same path alone) or the generic `dropIndex`, which tries compound name, field
path, then spatial path. Servers before the fix (0.9.8 and earlier) listed nothing and answered
404 on the drop ([#405](https://github.com/vincentbrand/Oxid-DB/issues/405)).

## Ontology import formats

`importOwl` takes the **raw** ontology text. Server ≥ 0.9.7 accepts OWL/XML
(`owx` / `owl` / `xml`), functional syntax (`ofn`), OBO, Manchester (`omn`),
Turtle (`ttl`) and N-Triples (`nt`); **RDF/XML is not supported**. Omit `format`
to let the server content-sniff, or force one; `base` supplies a base IRI for
relative / bare references (the document's own `xml:base` still wins):

```ts
const res = await db.importOwl(turtleText, { format: "ttl", base: "http://example.org/" });
// { ok, classes_added, individuals_added, axioms_added, edges_added, edges_skipped,
//   individuals_skipped, iris_unresolved, data_properties_added, annotations_added,
//   axiom_annotations_dropped, language_tags_dropped, namespaces_distinct, checkpoint, warnings }

// Dry-run first: the verdict, the counts, and (with diff) what the closure would gain/lose.
const preview = await db.importOwlPreview(turtleText, { format: "ttl", diff: true });
// preview.consistent, preview.counts.classes_added, preview.diff?.added, preview.diff?.conservative
```

An unknown `format` is a `400 BAD_REQUEST`. After an import, `reasonerFragment()`
tells you whether everything loaded is inside the reasoner's EL⊥ fragment
(`fully_supported`) and lists what was collapsed / skipped at import. For a
batch of files pass `checkpoint: "defer"` to each import and call
`adminCheckpoint()` once at the end (#490).

> Role chains (`SubObjectPropertyOf` with a property chain, CR8) are **on by
> default** since 0.9.7 (`OXD_REASONER_ROLE_CHAINS=0` opts out server-side), so
> classification results can include chain-derived object-property inferences.
> `addSubproperty(sub, sup)` adds a gated role-hierarchy axiom; `addChain(r1, r2, sup)`
> authors the length-2 chain `r1 ∘ r2 ⊑ sup` itself (exactly two — the server answers
> 400 for longer chains) and `addTransitive(property)` makes a property transitive
> (`kind: "chain"` / `"transitive"` on `addAxiom`; also on a transaction).

## Backup & restore

`backup({ name })` writes a server-side snapshot under `<data_dir>/backups/`. The
default `"legacy"` single file cannot carry paged documents or KGE models, so
when the database holds either, the server **refuses with 422
`BACKUP_WOULD_LOSE_DATA`** unless you opt in:

```ts
try {
  const r = await db.backup({ name: "nightly.oxbak" });
  console.log(r.format, r.partial, r.dropped); // "legacy" false []
} catch (e) {
  if (e instanceof OxidHttpError && e.status === 422 && e.code === "BACKUP_WOULD_LOSE_DATA") {
    // Either take a full-fidelity bundle …
    await db.backup({ name: "nightly.oxdb-bundle", format: "bundle" }); // → { format: "bundle", profile, includes }
    // … or accept the loss explicitly (the response lists what was dropped).
    await db.backup({ name: "nightly.oxbak", allow_partial: true });
  } else throw e;
}
```

For a whole-database move there is a streaming pair (server ≥ 0.9.6, needs a
durable `--data-dir` server; both are admin-gated like `backup`):

```ts
import { pipeline } from "node:stream/promises";
import { createReadStream, createWriteStream } from "node:fs";

// Download a full-fidelity `.oxdb-bundle` (checkpoint + paged docs + cold vectors + KGE models).
await pipeline(await db.adminExportStream(), createWriteStream("snapshot.oxdb-bundle"));

// DESTRUCTIVE: stage the bundle as the new database and RESTART the server to apply it.
const res = await db.adminImport(createReadStream("snapshot.oxdb-bundle"), { restart: "exec" });
// 202 → { ok, staged: true, restart: "exec", bundle: { oxdb_version, profile, includes } }
```

`restart: "exec"` (default) re-execs the process, `"exit"` exits 0 for a
supervisor to restart, `"manual"` only stages (applied on the next boot).
Expect the server to be unreachable for a moment after the 202. `keep_secret`
(default `true`) keeps the destination's embedder secret. A second import while
one is staged is `409 RESTORE_ALREADY_STAGED`. `adminImport` buffers the body
(the server caps it at `max_body_mb`, 32 MiB by default — larger restores go
through the offline `oxd restore` CLI). `adminReset({ scope })` and
`adminCompact()` complete the admin family.

## Transactions

`db.begin()` opens an explicit multi-statement transaction (strict-2PL, owned by
the caller). Prefer `db.transaction(fn)`, which **commits**
when `fn` resolves and **rolls back** if it throws:

```ts
await db.transaction(async (txn) => {
  await txn.insert({ iri: "Alice", class: "Person", vector: [0.1, 0.2, 0.3, 0.4] });
  await txn.addObjectProperty({ subject: "Alice", property: "knows", object: "Bob" });
  // resolve → commit; throw → rollback (the error is re-raised)
});
```

Manual control, with a savepoint:

```ts
const txn = await db.begin();
try {
  await txn.insert({ iri: "Corona", class: "Lager" });
  const sp = await txn.savepoint();
  await txn.insert({ iri: "Maybe", class: "Lager" });
  await txn.rollbackTo(sp);          // drop "Maybe", keep "Corona"
  await txn.commit();
} catch (e) {
  if (!txn.settled) await txn.rollback();
  throw e;
}
```

A `Transaction` is single-use: after `commit()`/`rollback()` any further call
throws `OxidUsageError` before touching the network. Deadlock-victim aborts and
lock conflicts surface from the server as `OxidHttpError` (400/404). Mutators:
`insert`, `insertIntoCollection`, `upsertVector`, `insertDocument`,
`updateDocument`, `deleteDocument`, `bulkInsertDocuments`, `createClass`,
`addSubclass`, `addDisjoint`, `putClassSchema`, `deleteClassSchema`,
`addObjectProperty`, `addAnnotation`, `retractAnnotation`, `registerMapping`,
`unregisterMapping`. `inspect()` (`GET /txn/{id}`) reports what
the transaction has staged without committing it.

> **apidx-07 — how a transaction reaches the server.** There is no separate
> transactional route family any more. Every mutator above calls the SAME endpoint
> its autocommit twin calls with `?txn={id}` appended — `POST /insert?txn=7` is
> `db.insert()` running in your transaction. Only the lifecycle (`POST /txn`,
> `_commit`, `_rollback`, `_savepoint`, `_rollback-to/{n}`, `GET /txn/{id}`) names a
> transaction in its path. Consequences: bodies are the autocommit bodies;
> `insert()` resolves to `void` and `insertDocument()` to the document's IRI (the
> raw `Term` id is off the wire); `deleteDocument()` / `unregisterMapping()` are
> `void` (a missing target is a `404`, not `{existed:false}`); and
> `setEmbedderConfig` is **gone** — `PUT /config/embedder` refuses `?txn=` (D38), so
> use `db.configEmbedder()` outside a transaction.
>
> **apidx-11 — reads inside a transaction.** Reads DO take `?txn=`, on the six POST
> read routes: `query`, `explain`, `explainAnalyze`, `checkConsistency`,
> `predictLinks`, `geoSearch`. Each returns the latest committed state **plus this
> transaction's own staged writes, and no other transaction's** —
> read-your-own-writes — so write, read back what you wrote, decide, write again,
> commit once. `AS OF <ts>` is unaffected: it means committed history, and a staged
> write has no commit timestamp. The GET plane still refuses `?txn=`
> (`400 TXN_READ_UNSUPPORTED`), which is why the reads on the handle are those six
> and not `individual()`; use `query()` to read an individual you have just staged.
>
> **apidx-11 — gated writes, and a refused commit.** Three EL⊥-gated writes take
> `?txn=` too: `upsertEntity`, `assertTyped`, `addAxiom`. Inside a transaction the
> gate is DEFERRED, not skipped — staging work through any of them marks the
> transaction, so `commit()` must classify before it publishes, whether or not you
> ask for it. `upsertEntities` (`POST /entities/batch`) stays absent: it commits in
> CHUNKS, so it cannot run inside one transaction at all. A refusal from that gate is
> a `200`, **not** an error — `ok: false`, `state: "active"`, plus the clashing
> `violations` — and the server deliberately leaves the transaction OPEN, so a
> refused `commit()` does not settle a handle from `begin()`: retract the offending
> axiom and commit again on it. The `db.transaction(fn)` scope cannot offer that loop
> (your handle is gone once the callback returns, and an open transaction nobody can
> reach holds its locks until the lock timeout), so it rolls back and throws
> `OxidCommitRefusedError` instead of returning your callback's value for work that
> never landed.

## Error handling

Three error classes (all extend `OxidError`):

```ts
import { OxidHttpError, OxidNetworkError, OxidDecodeError } from "@oxiddb/node";

try {
  await db.individual("DoesNotExist");
} catch (e) {
  if (e instanceof OxidHttpError) {
    console.error(e.status, e.code, e.body?.error); // 404 NOT_FOUND ...
  } else if (e instanceof OxidNetworkError) {
    // timeout / abort / connection failure
  } else if (e instanceof OxidDecodeError) {
    // server responded with an unexpected shape ("server is ahead of us")
  }
}
```

- **`OxidHttpError`** — non-2xx with the server's `{ error, code }` envelope
  (`code` is one of the exported `OxidErrorCode` names — `BAD_REQUEST`,
  `NOT_FOUND`, `QUERY_ERROR`, `INTERNAL`, `SCHEMA_INVALID`, `UNKNOWN_CLASS`, … —
  typed as a plain `string` so an unknown code is passed through, never thrown
  on); a `422 SCHEMA_INVALID` also carries `body.issues`; a 413 from the
  body-limit layer has no JSON body.
- **POST is never retried on 5xx / network errors.** Retrying a POST on a
  transient failure risks double-insert/double-classify, and this client does not
  decide for you that a given POST is safe to repeat. GET/HEAD/PUT/DELETE retry on
  5xx + network errors up to `retries`.

  ⚠️ This used to say the server "does not yet honor an `Idempotency-Key`". It
  does — on **every** unsafe method and every route (apidx-05 D30; `in_scope`
  tests the method with no path check). Node is one of three SDKs that CAN send
  it, via `headers` on the per-call `RequestOpts`, so a caller who wants a
  retryable POST can supply one today:

  ```ts
  await db.insert({ ... }, { headers: { "Idempotency-Key": crypto.randomUUID() } });
  ```

  The key is scoped to `method + path?sorted-query` and replays the first
  response without comparing the body — so reuse a key only for a genuine RETRY
  of the same request. Reusing one for a different body returns the earlier
  response and silently drops the new write.

## Rate limiting (429)

`oxd-server` has a per-IP token-bucket limiter (default **1000 req/s**) that
returns `429 TOO_MANY_REQUESTS` with a `Retry-After` header. A 429 is a
**pre-handler** rejection — the request never executed — so it is safe to
replay even a POST.

The SDK auto-honors it: on a `429` it waits out the `Retry-After` hint (the
header's integer seconds, else the body's `retry in Ns` hint, else 1s, clamped
to at most 30s), then retries. This applies to **all methods, including POST**,
bounded by a **separate** `rateLimitRetries` budget (default **4**) that is
independent of the transient `retries` budget. The wait is abortable — pass a
`signal` (or `timeout`) via `opts` and cancellation short-circuits it.

```ts
const db = new OxidClient({ rateLimitRetries: 0 }); // opt out: surface 429 immediately
try {
  await db.insert({ iri: "Heineken", class: "Lager" });
} catch (e) {
  if (e instanceof OxidHttpError && e.status === 429) {
    console.warn(`rate limited; retry in ${e.retryAfterSeconds}s`);
  }
}
```

On a 429 that outlives the budget (or with `rateLimitRetries: 0`), the SDK
throws `OxidHttpError` with `status === 429` and a parsed `retryAfterSeconds`
(`undefined` for any non-429).

## Streaming exports

Every export method (`exportStream`, `exportDocumentsNdjson`, `exportOkfStream`,
`exportOwlStream`, `adminExportStream`) returns a Node `Readable` and applies
`chunkTimeout` (not the overall `timeout`):

```ts
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

// Full-DB snapshot — OPAQUE bincode, NOT JSON. Pipe it to a file.
await pipeline(await db.exportStream(), createWriteStream("backup.db"));

// One collection as NDJSON — line-parseable.
const stream = await db.exportDocumentsNdjson("beers");
let buf = "";
for await (const chunk of stream) buf += chunk;
for (const line of buf.split("\n").filter(Boolean)) console.log(JSON.parse(line));

// The stored ontology as Turtle (text). Turtle needs absolute IRIs: pass `base`
// for bare terms, or `on_invalid: "skip"` — otherwise 422 OWL_EXPORT_INVALID.
await pipeline(await db.exportOwlStream({ format: "ttl", base: "http://example.org/" }), createWriteStream("ontology.ttl"));
```

## Known limitations (server v0.x)

- **Order across pages.** An OxQL `SORT` **is** carried across pages (apidx-02 added
  deep cursors over `SORT` and `NEAR`), so draining a sorted query with `queryAll`
  yields the same sequence one large page would — `SORT score DESC` stays
  highest-first, `SORT DISTANCE(...)` stays nearest-first. Without a `SORT` the order
  is **unspecified**: it is the engine's natural order for that path (extent order for
  an unsorted `FROM`, which is *not* IRI order), so write a `SORT` if the order matters
  instead of relying on what you observe. Separately, a sorted or `NEAR` query pages by
  offset, so its `cursor_stability` is `best_effort` — a concurrent write can shift a
  page BOUNDARY (repeating or missing a row on a long walk) without disturbing the
  order itself.
- **`/export` is an opaque bincode blob**, not JSON — use
  `exportDocumentsNdjson` for line-parseable output.
- **32 MiB request-body cap.** `insertBatch` / `bulkInsertDocuments` /
  `importDocumentsNdjson` are rejected past it; no auto-chunking. The
  server returns a clean `413`, but Node's `fetch` resets the connection
  mid-upload on a multi-MB body, so the SDK may surface this as an
  `OxidNetworkError` instead of `OxidHttpError(413)`. Treat both as "too large".
- **Document/bridge endpoints** are the newest server surface (document-04/05)
  and the likeliest to churn pre-1.0.
- **`adminExportStream` on a `--db` (non-`--data-dir`) server** answers a bare
  `500` on 0.9.7 instead of the typed `IN_MEMORY_NO_BUNDLE`
  ([#406](https://github.com/vincentbrand/Oxid-DB/issues/406)).

## Parity with the embedded `oxiddb` package

The Python `oxiddb` package is an **in-process** binding — it links the whole
database. This SDK is a **REST client**, so it can only expose what `oxd-server`
serves over HTTP. Audited against the `oxiddb` 0.9.7 surface:

- **Covered — the full HTTP data plane + transactions.** Every non-`/auth`
  server route has a method here, so all the everyday `oxiddb` operations
  (insert/query/classify/documents/vectors-via-`/insert`/mappings/`train`/
  `predictLinks`/`backup`/consistency incl. `coherent` + `unsatisfiable`,
  data **and** object properties via `assertProperty`'s `kind`, per-collection
  auto-embed via `registerMapping({ embed })`, and quantized collections via
  `createCollection({ quantization, cold_f32 })`) have a typed counterpart.
- **Transaction-scoped mutators** — `add_annotation`/`set_label`, re-vectoring an
  existing individual (`insert_vector`/upsert) and `update_document` — are reachable
  via the [transaction API](#transactions) (`txn.addAnnotation`,
  `txn.upsertVector`, `txn.updateDocument`), matching the `oxiddb` binding. The
  global `set_embedder_config` is **not**: `PUT /config/embedder` refuses `?txn=`
  (apidx-07 D38), so it is `db.configEmbedder()` only.
- **Embedded-only (no HTTP route exists).** `open`/`load`/`save`,
  `list_restore_points`/`recover_to` (PITR restore), `evaluate`, `get_vector`,
  `delete_vector`, `retract_disjoint`, and clearing a per-collection document
  embed config (`unset_embed_config`) have no server endpoint at all, so no HTTP
  client can offer them. Use the embedded `oxiddb` binding for those.

## Server compatibility

This SDK is tested against `oxd-server` **v0.9.x** (pre-1.0; pinned to the exact
tested range rather than a v1.x API major). Until `oxd-server` reaches 1.0, SDK
versions track server minor versions (this release: **0.9.16**).

## Development

```bash
npm install
npm run lint            # eslint (flat config)
npm run typecheck       # tsc --noEmit --strict (src)
npm run typecheck:test  # tsc --noEmit --strict (incl. tests)
npm run build           # dual ESM + CJS output -> dist/
npm test                # unit + contract + integration

# Targeted runs:
npm run test:unit         # mocked transport, no server
npm run test:contract     # replays sdk/_contract/scenarios.json vs a seeded server
npm run test:integration  # golden path / errors / streaming / documents
```

The contract + integration suites spawn a real `oxd-server` from
`target/release/oxd`, so build it first:
`cargo build --release -p oxd-cli` (from the repo root). The shared fixtures and
seed live in [`sdk/_contract/`](../_contract/README.md).

## License

This SDK (`@oxiddb/node`) is licensed under the **MIT License** — see
[`LICENSE`](LICENSE). It is permissive: use it commercially, fork it, vendor it,
or ship it inside a closed-source product. The only condition is that the
copyright and permission notice travel with it.

> [!IMPORTANT]
> **The Oxid-DB server is NOT MIT.** This package is only a *client*: it speaks
> HTTP to an `oxd` server that it neither contains nor licenses to you. The
> engine is licensed under the **PolyForm Noncommercial License 1.0.0**
> ([terms](https://polyformproject.org/licenses/noncommercial/1.0.0)) —
> research, teaching, personal projects, experiments and evaluation are
> permitted with no time limit, but **commercial use of the server, including
> running it in production or offering it as a service, requires a separate
> licence.** The MIT grant above conveys no rights of any kind in the server.

The two licences are deliberately different, and that split is enforced: the
`LICENSE` and `NOTICE` files in this directory are gated against the engine by
`scripts/check_sdk_licence_lockstep.py`, which fails CI if this client's MIT
declaration drifts across its manifest, its `LICENSE` file and this section —
or if the engine's own noncommercial terms ever leak back into it. On publish,
both are in the npm tarball (`files` in `package.json`), so both the grant and
the server caveat travel with every install. Section 2 of [`NOTICE`](NOTICE)
restates the split; section 3 lists third-party attributions.

Commercial licences and pilots **for the server**: <https://oxiddb.com>
