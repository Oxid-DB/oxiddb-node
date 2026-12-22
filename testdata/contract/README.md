# `sdk/_contract/` — shared SDK contract fixtures

The one piece of shared infrastructure across the seven Oxid-DB SDKs
(`@oxiddb/node`, `@oxiddb/web`, `oxiddb-client` Python, Go, Java, .NET, PHP).
It pins the server's HTTP wire shape so the SDKs cannot silently drift from the
server or from each other (sdk-00 §6). Current baseline: **engine 0.9.16** (workspace
`Cargo.toml`; the corpus needs a server **>= 0.9.10** — the `collection-create` fixture pins
the `hnsw` block, which servers before 0.9.10 omit), **104 scenarios** in `scenarios.json` /
93 files under `fixtures/` (schema-06 of 2026-10-18 added 5 scenarios and no fixture — the
multi-vector `POST /entities` write plus a create/drop pair for EACH of the two collections it
targets, all five with complete INLINE expectations because `openapi/gate-g4.mjs`'s
`PARTIAL_CEILING` is saturated at 4; the 0.9.16 fleet sync of 2026-10-15 added 16 scenarios and 13
recordings for the routes and flags the seven SDKs gained typed methods for: `_drift`,
`classes`/`inferred` on `/query` and `_similar`, the class-schema reads, `/health/live|query`,
`/config/plan`, `/export/owl`, `/collections/{name}` and `GET /classes`)

⛔ **TWO CLASSES OF FIXTURE, AND ONLY ONE OF THEM IS A CONTRACT** (GitHub #1037). Read this
before you trust a byte, and before you "fix" a drift by re-recording it.

| class | what reads it | what a drift costs |
|---|---|---|
| **deep-compared** — some scenario in `scenarios.json` names it as `expect.body_match.value` | `harness/run.ts` **plus all seven** SDK contract suites fetch the live response and diff it key-for-key | reds all seven at once — this is what caught `reasoner_fragment.json` on #1035 |
| **documentation** — referenced by no scenario | `openapi/gate-g4.mjs` validates its SHAPE against the declared OpenAPI response schema (bound in `openapi/fixture-map.json`). **Nothing compares it to a live server.** | nothing. The response schemas are `additionalProperties`-open, so a three-release-stale body validates happily |

The split on `cd478e0f` was **54 deep-compared / 19 documentation**; after the 0.9.16 fleet
sync it is **71 deep-compared / 21 documentation** (+1 non-JSON, `metrics_excerpt.txt`). `python3 sdk/_contract/validate_contract.py` prints it on every run,
DERIVES it from `scenarios.json` rather than a list, and RATCHETS it: the deep-compared count
may not fall, because every way this corpus loses coverage is a small quiet edit — dropping
one scenario's `body_match` is a three-line deletion inside a 48 KB file and reds nothing
today.

⚠️ `ignore_paths` is the sharp edge INSIDE the deep-compared class, and it is why two of the
four fixtures #1037 found stale were stale *despite* being deep-compared. It excludes VALUES,
not keys: `stripIgnored` deletes the path from both sides, so the key SET is still pinned and
the value is read by nothing. `error_validation.json` is `{code, error}` with
`ignore_paths: ["$.error"]` — which is exactly how its message could gain three axiom kinds
and stay green on a fixture all seven SDKs "deep-compare".

⚠️ **A THIRD, SMALLER CLASS: two fixtures are written by NOTHING.**
`query_aggregate_group_having.json` and `collection_patch.json` are deep-compared and are
produced by no capture script and no test, so there is no re-bless path: if the server changes
shape under one, the replay reds and the only route back to green is hand-editing the expected
bytes. `validate_contract.py` reports each fixture's `writer` and records it in
`fixtures.lock.json` so this cannot grow quietly.

⛔ **THE CAPTURE IS A PURE FUNCTION OF THE SEED, AND `0` MEANS "REDACTED."** Both capture
scripts pipe every body through `determinism.mjs` before writing it, so two runs from the same
seeded state produce BYTE-IDENTICAL output and the only thing left in a `git diff` after a
capture is real contract drift. The convention, because you will meet it in the files:

- **A redacted value is `0`** (or `0 µs` inside the one prose field that embeds a duration).
  The KEY and its JSON TYPE are preserved on purpose — the fixture still documents the shape
  and `gate-g4.mjs` still validates it — but **the value is a sentinel and is not a
  measurement.** A type-preserving `0` rather than a `"<redacted>"` string precisely because
  a string where an integer is declared would red G4, the gate that reads these files.
- **Order-free arrays are sorted** where the server never promised an order (`inferred_classes`,
  `/ontology`'s `subclass_of` / `disjoint_with`, map-rendered registries). Arrays whose order
  IS the contract — a query's `results`, `SORT DISTANCE` ranking, `/explain`'s pipeline, a
  paginated page — are deliberately left alone. `determinism.mjs` lists every rule with the
  measurement that put it there, and a rule that selects nothing FAILS the capture.
- **Which paths are redacted is auditable**: `determinism.mjs`'s `VOLATILE` table, and for any
  deep-compared fixture the same path is already under the scenario's `ignore_paths` (recorded
  per fixture in `fixtures.lock.json`), so a sentinel never reaches a comparison.

⚠️ **STILL NOT IDEMPOTENT AGAINST THE SAME LIVE SERVER TWICE**, and this is a server-side
defect, not a capture one. `capture-fixtures.mjs` ends with two "mutating governance no-ops"
that append a duplicate class assertion and a duplicate subclass axiom, and the server does
**not** deduplicate them: MEASURED across two consecutive runs on one server,
`reasoner_fragment.axioms_total` went 50 → 52, `preview_delete_class.axioms_removed_count`
4 → 5, and `/ontology`'s `classified` flipped to `false` because the appends invalidate a
classification nothing re-runs. **Re-capture against a FRESH seed** (CI always does), or
restore the seed between runs. Reported separately on #1037.

⚠️ **MIXED PROVENANCE, and worth knowing before you trust a byte.** Most of the corpus was
captured 2026-09-26 on a 0.9.12 Develop build. FIVE fixtures were (re-)captured 2026-10-09
on a 0.9.15 build by the rl-wire lane: `import_owl_preview.json` (it predated rl/wave-2 and
carried none of that wave's three new unconditional fields, so G11's `required`-missing arm
red on it) plus the four new `SubsumptionDiff` recordings. That capture run rewrote 20 OTHER
fixtures and all 20 were REVERTED rather than committed — eighteen were volatile (elapsed
micros, byte counts, timestamps, metrics ordering, `HashSet` iteration order) and two are
pre-existing staleness that is a LATENT RED for whoever re-captures next:
`error_validation.json`'s message has gained four axiom kinds, and `predict_links_error.json`
now answers `UNKNOWN_FIELD` because `capture-fixtures.mjs` still sends a `k` field that
`/predict-links` no longer accepts. Re-blessing those two is a decision, not a refresh,
which is why this lane did not make it (`python3 sdk/_contract/validate_contract.py` prints the live count; GitHub #597
found an older revision of this paragraph still saying 0.9.7 / 67 → 69) (rl-wire, 2026-10-09: the four `SubsumptionDiff` cases —
`import-owl-preview-diff{,-truncated}` and `consistency-check-diff{,-retract}`; the schema's
17 required properties were validated by NOTHING, `grep -rln individuals_gaining test/ sdk/
web-next/` returning 0 hits. ⚠️ This paragraph said 74 / 65 while the live numbers were
76 / 69, i.e. it had drifted by 2 and 4 INDEPENDENTLY — `python3
sdk/_contract/validate_contract.py` prints the live count and is the only figure to trust;
before that 76 — GitHub #598, 2026-09-26: `collection-patch` — `PATCH /collections/{name}` had NO scenario, which is why the Python SDK could declare `dim` where the server sends `dimensions` and no gate saw it; before that 73 — apidx-11b, 2026-09-24: `entity-upsert`, `entity-upsert-gate-veto` and `entities-batch-upsert` — `POST /entities` had NO fixture, which is how four SDKs came to mistype `violations` as a count and Java to mistype `asserted` as lists; and `error-missing-required-field`, the other half of the unknown-vs-missing field PRECEDENCE that `deny_unknown_fields` inverted; before that 69 — GitHub #528, 2026-09-21: `collection-create` + `collection-drop`; before that 67 — reasoner-09 chain family, 2026-09-16: `action-add-axiom-chain` + `action-add-axiom-transitive`; before that 65 — sdk-sync, 2026-09-13; #405 spatial list/drop).

⚠️ **CORRECTION to the paragraph above, measured on `cd478e0f` against a booted 0.9.15
server (GitHub #1037).** It bins all but two of the twenty reverted fixtures as "volatile
(elapsed micros, byte counts, timestamps, metrics ordering, `HashSet` iteration order)". Two
of those twenty are not volatile, and both are DOCUMENTATION-class, which is why nothing
reds:

- **`ready_response.json` carries five CONTRACT fields, not volatility**:
  `format_version` 14 → **15**, `format_opened_at` 14 → **15** (which #1037 did not list),
  `version` `"0.9.14"` → **`"0.9.15"`**, `format_prev_version_representable` `true` → **`false`**,
  and `format_prev_version_blockers` `[]` → **`["pitr_commit_hwm (prod-01 W2)", "rule_set
  (ClassificationCache, rl-03 §6)"]`**. A `format_version` is a downgrade-compatibility
  statement; it is the opposite of a measurement. Its genuinely volatile fields are
  `uptime_seconds` and the per-worker `age_secs` / `beats`, and those are now redacted.
- **`admin_memory.json` gained four KEYS**: `$.allocator`, `$.mvcc`,
  `$.budget.cgroup_unreclaimable_bytes` and `$.regions.documents_redb_cache` — **7 top-level
  keys recorded against the 9 the server answers**. A new key is a schema change by
  definition. Its byte counts ARE a reproducible function of the seed rather than of the run
  (two captures on a restored seed agree on every one of them), and its
  `document_collections` order turned out to be stable within a build too, so the ONLY thing
  wrong with this fixture was three releases of missing fields.

  ⚠️ **And that staleness was already costing a published schema.** GitHub #1066 declared all
  seven previously-undeclared `GET /admin/memory` fields but deliberately left the four nested
  ones NOT `required`, naming this fixture as the reason: marking them `required` would red
  G4 fixture validation against the stale recording, and "hand-editing a recorded body to
  match a schema manufactures the evidence the gate reads." Two lanes reached the same
  conclusion from opposite ends — #1037 from the capture side, #1066 from the schema side —
  which is the independent corroboration that these four keys are contract and not noise.
  Now that the recording carries all nine, promoting them to `required` in
  `openapi/paths/admin.yaml` is unblocked; that is a separate reviewable decision on a
  published surface and is NOT in this diff.

Both are now re-recorded. Everything in this directory was (re-)captured **2026-10-09 on
engine 0.9.15, Develop `cd478e0f`, debug build of `oxd-cli`**, by
`capture-fixtures.mjs` + `capture-txn-fixtures.mjs` in that order against one freshly
`seed.sh`-seeded server — except the five `class_schema*` files, which
`crates/oxd-server/tests/schema_fixtures.rs` owns, and
`query_aggregate_group_having.json` / `collection_patch.json`, which no writer owns at all.

Structural validation (no toolchain, no server) runs on every `sdk/**` PR into
`Develop` via `.github/workflows/sdk-fast.yml`; the server-backed replay below
runs on the same PRs via `sdk-fleet.yml` / `sdk-nodejs.yml` since GitHub #597
(their `gate` job checks the PR's file list, so a crates-only Develop PR does
not pay for the fleet). Locally:

```
python3 sdk/_contract/validate_contract.py
```

It checks that `scenarios.json` and every fixture parse, that every
`"<see fixtures/X.json>"` reference resolves, and that scenario ids are unique.
Since #1037 it also prints the deep-compared / documentation split and each
fixture's writer, ratchets the deep-compared count (`DEEP_COMPARED_FLOOR`), and
checks `fixtures.lock.json` — so deleting a deep-compared fixture, dropping a
scenario's `body_match`, widening an `ignore_paths`, or changing a fixture's bytes
all fail here until someone re-runs `validate_contract.py --bless` in the same
commit. It deliberately does NOT check the fixtures against a live server — that is
the contract replay (the fleet workflows: release train + `sdk/**` PRs into `Develop`).

```
_contract/
  seed/seed.sh               # language-neutral seed: drives `oxd` to build a beverage DB + 4-dim vectors
  harness/run.ts             # reference scenario harness (sdk-02 reuses, sdk-03 ports to Python)
  scenarios.json             # ordered (id, request, expect[, capture]) tuples
  capture-fixtures.mjs       # (re)capture the non-destructive read/dry-run/error fixtures
  capture-txn-fixtures.mjs   # (re)capture the STATEFUL transaction + host-affecting admin fixtures (destructive; run last)
  determinism.mjs            # #1037 — the sort/redact tables both capture scripts pipe every body through
  fixtures.lock.json         # #1037 — committed class + writer + binding + ignores + sha256 of every fixture (`validate_contract.py --bless`)
  fixtures/                  # captured server responses referenced by scenarios (see "Fixtures" below)
```

## How CI uses it

1. Build the server once: `cargo build --release -p oxd-cli` → `target/release/oxd`.
2. Seed a DB: `OXD=target/release/oxd DB=/tmp/oxd_contract.db sdk/_contract/seed/seed.sh`.
3. Serve it: `oxd --db /tmp/oxd_contract.db serve --bind 127.0.0.1:<port> --no-ui`
   ⚠️ **`--no-ui` is not optional.** `serve` binds a SECOND listener for the web UI whose
   default is `127.0.0.1:7880` — regardless of the `--bind` you chose, because `--bind`
   picks the API port and does not move the UI one. Following this recipe without
   `--no-ui` therefore takes 7880 from whatever already holds it, which on a development
   machine is typically a long-lived seeded server. A reviewer running step 3 as written
   did exactly that.
   (note: `--db` is a non-global arg and **must precede** the subcommand; the
   binary is `oxd`, not `oxd-cli`).
4. Replay scenarios: `OXD_CONTRACT_URL=http://127.0.0.1:<port> npx tsx sdk/_contract/harness/run.ts`.

When the server's response shape changes, the fixtures change once and every
SDK's contract test fails until it catches up. `.github/workflows/sdk-nodejs.yml`
does exactly this for Node; `.github/workflows/sdk-fleet.yml` (sdk-sync,
validation-only, heavy tier; both run on push:staging, PR → main and — #597 —
`sdk/**` PRs into `Develop`) does it for the other six SDKs: one `oxd` build,
then a six-leg matrix that seeds + serves this contract and runs each SDK's
unit + contract replay in its Docker toolchain image with `--network host`, so
the replay can reach the server at all: it is bound to `127.0.0.1`, which a
bridge-network container cannot route to.

⚠️ apidx-11b corrected the reason given here. It used to say the `/backup` and
`/admin/reset` scenarios "are loopback-guarded and answer 403 from a Docker bridge IP".
They do not: the guard is **bind-based, not peer-based** —
`unauthenticated_admin_ok() = allow_unauthenticated_admin || loopback_bind` — so a
`127.0.0.1`-bound server permits those routes for any peer that can reach it, and two
independent container runs got **200** (one wrote a real backup). A `0.0.0.0` bind refuses
them for everyone, host included. `--network host` is still required, for reachability.
The correction matters because the old wording implied a container is sandboxed from the
admin routes, and the replay's last scenario is `POST /admin/reset`.


## ⚠️ A scenario MUST leave the seed's collection vector counts unchanged

**Never write a vector into a seeded collection. Create your own, write into that, and drop it.**

`seed.sh` leaves `default` holding exactly **20** 4-dimensional vectors, and three SDKs assert that
number *absolutely*, from an **integration** suite that runs after the whole replay against the very
same server:

| SDK | site | assertion |
|---|---|---|
| go | `sdk/oxiddb-golang-sdk/contract_test.go:474` | `def.Vectors != 20` |
| .NET | `sdk/oxiddb-dotnet-sdk/tests/OxidDb.Client.Tests/IntegrationTests.cs:505` | `Assert.Equal(20, def!.Vectors)` |
| Java | `sdk/oxiddb-java-sdk/src/test/java/db/oxid/client/IntegrationTest.java:291` | `assertEquals(20, defInfo.vectors())` |

`nodejs` and `web` assert it too (`test/contract/sdk-shapes.test.ts`), against their own freshly
seeded server.

⚠️ **Checking that no later SCENARIO reads a count is NOT sufficient**, and that mistake has already
cost one red CI round (schema-06, 2026-10-18): the per-SDK integration suites are a *second,
unlinked* surface, and nothing in this directory references them. The replay itself reported
`104/104 passed` while three fleet legs failed.

What is safe, verified by grepping every absolute assertion in the three live files: creating an
**individual** (`entity-upsert` and `entities-batch-upsert` already leave three behind), a class, a
collection, or a dictionary term. Only `default`'s vector count and dimension are pinned. Note that
most `== 20` / `== 23` hits elsewhere in the SDK trees are **mock** literals (`httptest`/`MockHttp`
stubs), not seed assertions — classify before believing them.

To check your own scenario before pushing: replay against a seeded server, then

```bash
curl -sf "$URL/collections" | python3 -c 'import json,sys; d=json.load(sys.stdin); \
  c=[x for x in d["collections"] if x["name"]=="default"][0]; \
  assert c["vectors"]==20 and c["dimensions"]==4, c; print("seed intact")'
```
## The seed

`seed/seed.sh` authors its own vectors imperatively (4-dim, lifted from
`examples/demo.sh`) because `oxd load` writes only ontology + dictionary — never
vectors — and there is no loadable `beverages.csv/.owl`. It is deterministic: no
model download, no network, no randomness.

**Data-property enrichment (done 2026-07-18).** The seed also registers a
`people` → `Person` bridge mapping (`oxd collection map`) and inserts three
documents (`oxd doc insert`), which the bridge auto-types as `Person`
individuals carrying `name`/`score` **data properties** and a `manager`
**object property**. This backs the `/properties`, hydrate-whitelist,
`/documents`, `/collections/_map`, and `/collections/{name}/schema|stats|indexes`
fixtures — all empty or 404 without a document collection. Everything is offline
and deterministic (no HTTP during seeding).

**Geo enrichment (sdk-sync, 2026-09-13).** The seed also inserts an *unmapped*
`places` document collection with three `$geo` GeoPoint docs (Amsterdam
52.37/4.90, Utrecht 52.09/5.12, Paris 48.86/2.35; auto-generated IRIs
`places#0..2`). It backs the 0.9.7 geo fixtures (`POST
/collections/places/geo-search`, OxQL `WITHIN` / `SORT DISTANCE`, the verbatim
`$geo` echo on `GET /documents/places/places%230`). **The spatial index on
`location` is not created by the seed**: the `oxd` CLI has no index command
(`oxd collection --help` / `oxd doc --help`), so the contract creates it over
HTTP in the `collection-create-spatial-index` scenario (`POST
/collections/places/indexes {"field":"location","spatial":true}`) right before
the geo scenarios, and `capture-fixtures.mjs` does the same before capturing.
The `collection-drop-spatial-index` scenario drops it again right after the
last geo read (GitHub #405 fix), so the geo scenarios run index-backed and the
block is re-runnable. Still offline: `oxd doc insert` only.

## scenarios.json schema

Each scenario is `{ id, request, expect, capture? }`:

- `request`: `{ method, path, headers?, body? }`, or `{ raw_body, content_type }`
  for CSV/OWL/NDJSON.
- `expect`: `{ status, headers?, body_match? }`. `body_match` carries:
  - `value` — an inline JSON value, or `"<see fixtures/NAME.json>"`.
  - `ignore_paths` — `$..key` (recursive) or `$.a.b` / `$.a[*].b` (explicit).
  - `float_tolerance` — for vector scores / hybrid weights.
  - `list_order` — `"preserve"` (default) or `"sorted_by:iri"` for tie-stable
    comparison. Use `sorted_by:iri` for queries **without** a `SORT` clause,
    where the wire order is IRI / score-then-IRI and only the *set* is the
    contract. OxQL `SORT` is honoured server-side over HTTP (since 2026-05-25,
    server fix `a469bd87`): `SORT score DESC` orders results and
    `SORT DISTANCE(...)` orders nearest-first, so scenarios with a `SORT` (e.g.
    `query-within-sort-distance`) use `preserve` because the order *is* the
    contract.
- `capture` (optional) — `{ varName: "$.json.path", … }`. After the scenario's
  response, each named value is extracted into a **run-wide variable bag**;
  later scenarios interpolate it as `{varName}` in their `request.path` or
  `request.body`. A body string that is *exactly* `"{varName}"` is replaced with
  the captured value at its original type (so a numeric `Term` id lands as a JSON
  number). This is what makes the **stateful transaction family** replayable: the
  begin scenario captures its server-assigned `txn_id` (which is **not**
  deterministic — autocommit writes share the counter) and every subsequent step
  interpolates it — into the *path* for the lifecycle (`/txn/{txnA}/_commit`) and
  into the *query string* for a mutator (`/subclass?txn={txnA}`), since apidx-07
  collapsed the mirrors. The sdk-03 Python harness port must mirror this.

The starter `scenarios.json` uses **inline** expected values so it runs green
against a freshly seeded server with no pre-captured fixtures.

## Fixtures

`fixtures/*.json` are full server responses captured against the seeded server.
As of the 2026-07-18 coverage restoration they span the **58-endpoint surface**
(extended 2026-09-13 with the geo / fragment / import routes, see below)
(read / dry-run / idempotent-POST / expected-error shapes — destructive
lifecycle ops stay in the SDK integration tests):

- **Core reads:** schema, properties, ontology, collections, query
  basic/hydrate-true/hydrate-whitelist/paginated, explain, explain/analyze,
  individual detail, similar, classify, metrics excerpt.
- **Document + bridge:** document_collections, document_get, mappings_list,
  collection_schema, collection_stats, collection_indexes.
- **Governance + time-travel + memory:** consistency_check, action_assert_typed,
  action_add_axiom, preview_delete_class, snapshot_response, admin_memory.
- **Expected errors:** error_not_found (404), error_validation (400
  BAD_REQUEST), error_query_error (400 QUERY_ERROR), predict_links_error (400 —
  no trained model). Malformed-body (422) and body-too-large (413) are asserted
  status-only in `scenarios.json` (no JSON fixture). `/backup` on the harness's
  loopback bind is auto-permitted with auth off (200), so the
  `backup-permitted-on-loopback` scenario asserts success, not a 403.

**Transactions + full live surface (added 2026-08-13, `capture-txn-fixtures.mjs`).**
The stateful transaction family (acid-02) and the three "full live surface" routes
the Node SDK does not yet wrap — the mirror-vs-full-surface gap sdk-00 opted to
close (`GET /collections/{name}/_entities` colview-01, `POST /admin/compact`
fable-06, `POST /admin/reset` ux-04):

- **Transaction control:** txn_begin (`{txn_id}`), txn_savepoint
  (`{ok, savepoint}`), txn_rollback_to (`{ok, rolled_back_to}`), txn_commit
  (`{ok, txn_id, state:"committed", commit_ts}` — `commit_ts` since 0.9.9 is the
  logical commit timestamp `AS OF <ts>` reads at, i.e. a read-your-writes token;
  ignored by the scenario like `txn_id`), txn_rollback (`… state:"aborted"`),
  txn_error_unknown (404 `{code:"NOT_FOUND", …}` on an unknown/settled id).
- **Transaction mutators:** txn_bulk_insert_documents (`{ok, collection,
  inserted, upserts, indexes_built, results}` — the AUTOCOMMIT shape; the
  per-row `iri`s are synthesized from `next_local_id` and so depend on every
  earlier write in the run, hence `ignore_paths`).

  ⚠️ apidx-07 DELETED five fixtures here: `txn_insert`, `txn_insert_document`,
  `txn_delete_document`, `txn_unregister_mapping` and `txn_subclass`. Each
  recorded the response of a mirror that no longer exists, and each shape went
  with it — `{term}` (a raw internal `Term` id that was on the wire by accident)
  and `{existed}` (which made "nothing to do" indistinguishable from "done" at
  the status line). Their scenarios now assert the autocommit answer inline:
  `{ok:true}`, a `201` + `Location`, a `204`, or a `404` envelope.
- **Full-surface routes:** collection_entities
  (`{collection, entities:[{iri,label}], next_cursor, total}`), admin_compact
  (`{ok, compacted, before/after/reclaimed_bytes}` — `compacted:false` + null
  bytes on the default in-memory document store; the byte fields + `compacted`
  are `ignore_paths`'d so the scenario is build-agnostic), admin_reset
  (`{ok, summary:{scope, collection, documents_deleted}}`).

Regenerate them after a deliberate server contract change. There are **two**
capture scripts, run against a **freshly-seeded** server:

```bash
# 1. Non-destructive reads / dry-runs / errors. Run it against a FRESH seed: its
#    last two steps (assert-typed / add-axiom) append axioms, so a second run on
#    the same server shifts reasoner_fragment + preview_delete_class. (The
#    spatial-index block creates AND drops its index, so it is re-runnable.)
OXD_CONTRACT_URL=http://127.0.0.1:$PORT node sdk/_contract/capture-fixtures.mjs

# 2. Stateful transaction + host-affecting admin routes. Drives a real transaction and
#    ENDS with a destructive POST /admin/reset, so it must run LAST — against its
#    OWN fresh seed (reseed + restart the server before running it).
OXD_CONTRACT_URL=http://127.0.0.1:$PORT node sdk/_contract/capture-txn-fixtures.mjs
```

**Geo + 0.9.6/0.9.7 surface (added 2026-09-13, sdk-sync; server 0.9.7).**
Thirteen scenarios pin the routes and fields that landed in 0.9.5 to 0.9.7
(plus the #405 list/drop fix):

- **Geo (0.9.7):** `document_get_geo` (`$geo` echoed verbatim by
  `GET /documents/{c}/{id}`), `collection_index_create_spatial`
  (`{ok, field, spatial:true, cells}`), `geo_search` (`{hits:[{iri,
  distance_m, location:{lat,lon}}], count}`, `float_tolerance` on
  `distance_m`, `list_order: preserve` because `nearest` orders nearest-first),
  `geo_search_bad_radius` (400 `BAD_REQUEST`), `geo_search_unknown_collection`
  (404 `NOT_FOUND`), `query_within_sort_distance` (OxQL `WITHIN ... SORT
  DISTANCE(...)`: hits carry `distance_m`, the PROJECTed GeoPoint is a plain
  `{lat, lon}` under `fields`, order preserved).
- **Spatial index list + drop
  ([GitHub #405](https://github.com/vincentbrand/Oxid-DB/issues/405), fixed):**
  `collection_indexes_spatial` (after the create, `GET
  /collections/places/indexes` lists it under a third, always-present
  `spatial_indexes: [{field_path, cells}]` array; `collection_indexes` for
  `people` carries `spatial_indexes: []`; all three arrays are key-sorted
  server-side), `collection-drop-spatial-index` (`DELETE
  /collections/places/indexes/location?spatial=true` -> 204, status-only: the
  flag targets the spatial index alone because a field index may share the
  path; the bare form tries compound name, then field path, then spatial
  path), `collection_indexes_spatial_dropped` (three empty arrays again) and
  `collection_drop_spatial_index_missing` (second drop -> 404 `NOT_FOUND`).
- **Reasoner (0.9.6):** `reasoner_fragment` (`GET /reasoner/fragment`; the
  beverage seed is fully in-fragment, 50/50 axioms, no `ignore_paths`). It is
  ordered before every ontology-mutating scenario because those shift
  `axioms_total`.
- **Import (0.9.7):** `import_owl_format_bad` (`?format=bogus` -> 400 with the
  pinned "unknown ?format=..." text listing the accepted hints; rejected before
  parsing, so non-mutating) and `import_owl_turtle_sniff` (raw Turtle body,
  no `?format=`, Content-Type ignored -> 200 `axioms_added:1, classes_added:1`
  plus the stable `OntologyID` warning). The Turtle import **adds a class**, so
  the scenario sits in the mutating tail (after `action-add-axiom-subproperty`,
  before the `/txn` block) and its fixture is captured by
  `capture-txn-fixtures.mjs`, not the re-runnable read capture.

**0.9.10 additive surface (re-captured 2026-09-18, staging→main PR #505).**
Three engine changes on the 0.9.9 → 0.9.10 train added fields to routes the
corpus already pins. All three are additive (SDKs must tolerate them, none is
a breaking change); the fixtures were re-captured so the exact-match replay
stays green:

- `collections_list` (`GET /collections`): every collection now carries an
  `hnsw: {m, m_max0, ef_construction, ef_search}` block with the effective
  per-collection HNSW parameters (defaults `16 / 32 / 200 / 64`; `[hnsw]`
  config + `POST /collections` overrides, GitHub #481, PR #502). The same
  block appears under `collections[]` in `GET /schema`; `schema_response.json`
  is refreshed too, although `schema-after-seed` is a shape-only scenario
  (status + headers) and never replays that fixture.
- `snapshot_response` (`GET /snapshot`): `mutation_gen` (integer, monotonic
  per boot) is the UI auto-refresh signal (liveui-01/02, PR #496). It is
  `ignore_paths`'d next to `$.timestamp` because its value depends on how many
  mutating scenarios ran before it, not on the contract.
- `import_owl_turtle_sniff` (`POST /import/owl`, also `/import/csv`):
  `checkpoint: "immediate" | "deferred"` reports whether the whole-world
  checkpoint ran inline or was deferred by `?checkpoint=defer` (GitHub #490,
  PR #497). The corpus never passes the flag, so it pins `"immediate"`.

Both capture scripts reproduce these fixtures unchanged against a fresh seed
(verified 2026-09-18 on a Develop build); the fleet showed exactly these three
scenarios red on all seven legs, nothing else in the replayed corpus moved.
Ten captured fixtures are documentation only (no scenario references them:
`schema_response`, `admin_memory`, `classify_response`, `explain*`,
`individual_similar`, `metrics_excerpt`, `ontology_response`, two
`query_response_*`); several of those have drifted from what the capture
scripts now emit and were left as they were.

**Collection lifecycle ([GitHub #528](https://github.com/vincentbrand/Oxid-DB/issues/528),
2026-09-21).** Two scenarios pin the pair every SDK used to call and throw away:

- `collection-create` (`POST /collections`) sends **only** `name` + `dimensions`,
  so `collection_create.json` pins the *server-resolved* defaults it echoes back:
  `metric: "cosine"`, `quantization: "none"`, `cold_f32: false` and the effective
  `hnsw` block `{m: 16, m_max0: 32, ef_construction: 200, ef_search: 64}` (#481).
  That echo is the whole reason the SDKs now return the response instead of
  discarding it (server test `create_collection_uses_server_defaults`).
- `collection-drop` (`DELETE /collections/contract_tmp`) pins the **200 JSON**
  `{ok, dropped}` answer (not a 204) and restores the seeded collection set, so
  the pair is re-runnable. `capture-fixtures.mjs` reproduces both.

**Deliberately not captured (do not add as failing scenarios):**

- `backup-lossy-refused` (422 `BACKUP_WOULD_LOSE_DATA`, 0.9.6): only fires when
  a legacy backup would drop paged documents / KGE. The seed has neither (the
  default in-memory document store, no trained model), so the server can never
  answer 422 here. Each SDK covers the 422 mapping in its unit tests against a
  mocked response instead.
- `GET /admin/export` + `POST /admin/import` (0.9.6 bundle export/restore):
  export requires the server to run with a durable `--data-dir`; the harness
  serves the single-file seed with `--db`, where export answers 500 today
  ([GitHub #406](https://github.com/vincentbrand/Oxid-DB/issues/406), verified
  live on 0.9.7). Without an export there is no valid `.oxdb-bundle` to feed
  import (a garbage body is a plain 400 "bundle is corrupt or truncated", not a
  shape worth pinning), and a valid one would stage a restore and **restart
  the server** (`?restart=exec` default), killing the replay. SDKs cover both
  in unit tests against mocked responses; a `--data-dir` variant of the
  capture is future work.
- **Orphan-vector routes (#407, merged to Develop 2026-09-13 via PRs #426/#429)** —
  `GET /collections/{name}/_orphans`, `DELETE /collections/{name}/_vectors/{iri}`,
  `DELETE /collections/{name}/_orphans` are server-side only: no scenario here yet
  and no SDK method in any of the seven clients (the CHANGELOG defers the SDK
  methods and the `oxd collection prune-orphans` CLI twin). Capture them in the
  next contract bump.

## Wire error codes SDKs must recognise (0.9.8)

Server 0.9.8 adds five error shapes to the shared `{"error", "code"}` envelope
(plus one readiness field). Every SDK's typed error must surface `status`,
`code` and `error` for all of them, and the retry guidance below is the
contract: a client must not turn a non-retryable refusal into a retry storm.

| HTTP | `code` | When it happens | Retry guidance |
|------|--------|-----------------|----------------|
| 408 | `REQUEST_TIMEOUT` (executor: `QUERY_TIMEOUT`) | `POST /query` or an `AS OF` read ran past `[server.limits].request_timeout_secs` (default 30 s) and was cancelled cooperatively mid-scan (HNSW search, OxQL stages, reasoner worklist check about every 1,024 iterations). The executor names it `QUERY_TIMEOUT` (`query exceeded its time budget`); the transport timeout layer, armed from the same setting with an earlier clock, names it `REQUEST_TIMEOUT` when its timer fires first. Either code can arrive on a 408 (the 0.9.8 tag additionally rewrote the executor code to `REQUEST_TIMEOUT`; fixed after 0.9.8). No partial rows; cancelled results are never cached. | Branch on the 408 status and accept either code. Do not retry blindly: the same query times out again. Retry only with a simpler query (smaller `LIMIT`, tighter `WHERE`, lower `EF`) or after the operator raises `request_timeout_secs`. A per-query limit distinct from the transport timeout is not yet available. |
| 499 | `CLIENT_CLOSED` | The client disconnected while its query was running; the detached blocking work stops at its next cancellation check. | Never seen by a client (the connection is already gone). Exists for server logs and metrics. SDKs need no mapping beyond "unknown 4xx stays a typed error". |
| 507 | `RESOURCE_EXHAUSTED` (disk) | `[storage].disk_min_free_bytes` is set and free space fell below the floor: the node is read-only, every write is refused, reads keep serving. Message: `disk free space N B is below the configured floor of M B ...` naming the remedy (free space or delete the `.oxd-ballast` file). Recovery is automatic once space is back. | Not retryable until the operator frees disk. Distinguish from the memory-admission 507 (message names the admission driver, `estimate` or `rss`) and the closure-budget 507 (message starts `reasoner closure budget exceeded`) by the message; the code is shared. `GET /ready` shows `checks.disk_read_only: true` + `degraded: true` at 200. |
| 507 | `RESOURCE_EXHAUSTED` (reasoner budget) | An on-demand classification (`/query` slow path, `POST /classify`, `/train`, `AS OF`, the `/predict-links` veto) overran the opt-in `[reasoner].max_derived_facts` / `max_millis` ceiling and was rejected whole (nothing partial installed). Message names the limit, the budget and the count reached. Never fires on load or reopen; both ceilings are unset (unbounded) by default. | Not retryable: the same TBox overruns again. The operator raises the budget (or sets it to `0` for unbounded) or simplifies the TBox. |
| 503 | `UNAVAILABLE` (durability poisoned) | Opt-in `[wal].on_fsync_error = "poison"`: a durability-critical WAL `fsync` failed, the process latched as poisoned, reads still serve, every write or commit is refused (`WAL durability is poisoned by a prior fsync failure, writes refused; restart the server to recover from the last durable record`). | Do not retry: only a restart clears the latch. Unlike the write-contention 503 it carries no `Retry-After`, so an SDK's 503 back-off must key on the header (retry when present, surface when absent). `GET /ready` shows `checks.durability_poisoned: true` + `durability_poison_errno` + `degraded: true` at 200. |
| 409 | `EMBEDDER_MODEL_MISMATCH` | `PUT /config/embedder` would switch to a different `provider:model` while the database already holds vectors from another model (`POST /config/apply` reports the same as `applied:false` + `reason` at 200). | Not retryable. Keep the current model or start a fresh collection for the new one. |

Readiness: `GET /ready` now carries `degraded: bool` plus
`checks.disk_read_only`, `checks.durability_poisoned` and
`checks.durability_poison_errno` (nullable integer). Both degraded states answer
**200 with `degraded: true`, not 503**; `status` stays `"ready" | "not_ready"`,
so a typed two-value enum keeps working and SDKs must tolerate the extra
fields (additive, never a breaking change). Since 0.9.9 `degraded` also folds in
`checks.write_admission_hard` (writes refused), `checks.classification_budget_exceeded`
and `checks.stalled_workers` (attention needed, writes still land) — so
`degraded` is an OR of checks with two different meanings; an SDK or control
plane that surfaces "writes refused" must branch on the three write-refusing
checks, never on the flag alone. `checks.workers` (array of
`{worker, enabled, expected_interval_secs, age_secs, beats, stalled,
waiting_on_lock, lock_wait_secs}`) and `checks.classification_budget`
(`{limit, budget, reached, at_boot}` or null) are additive too. The last two
worker fields are the newest addition: a worker queued on the database lock
behind a long writer (a bulk import holds it for its whole run) reports
`waiting_on_lock: true` with a climbing `lock_wait_secs` and is **not**
`stalled`, so it does not raise `degraded` — the holder surfaces instead, as a
`503` + `checks.probe_timeout` for as long as it holds. Neither `/ready` nor
`/metrics` has a `body_match` scenario (only status + content-type are
replayed), so these additions need no fixture or `ignore_paths` update.

**These are NOT replayable as `scenarios.json` entries.** Every one of them
needs fault injection or a server configuration the harness does not run with:
a deadline breach needs a scan slower than `request_timeout_secs`, a disconnect
cannot be observed by the client that caused it, the disk and reasoner 507s
need `[storage].disk_min_free_bytes` / `[reasoner].max_*` set plus a full disk
or an over-budget TBox, the poison 503 needs an injected `fsync` `EIO` through
the `oxd-io` seam, and the 409 needs stored vectors with a recorded model
identity (the seed writes manual 4-dim vectors, so the guard would allow the
switch with a warning). They are asserted by server-side tests instead:
`crates/oxd-server/src/tests/` `elapsed_deadline_maps_to_408_query_timeout` and
`aborted_query_maps_to_499_client_closed` (cancellation),
`disk_full_enters_read_only_refuses_writes_serves_reads_and_recovers` (disk
507), `ready_reports_disk_read_only_as_degraded_not_503` and
`ready_and_metrics_report_durability_poison` (degraded readiness, poison),
`crates/oxd-storage/src/lib.rs`
`classify_checked_rejects_over_budget_and_leaves_cache_untouched` (reasoner
507), plus the embedder model-guard tests around `EmbedderMixDecision`. Each SDK covers the *mapping* (status
+ code -> typed error, retry-vs-surface) in its unit tests against a mocked
response, the same way the 422 `BACKUP_WOULD_LOSE_DATA` case is handled above.

Fixture-backed scenarios reference them via `"value": "<see fixtures/NAME.json>"`.
Volatile or unstable fields (cursors, HashMap-ordered `inferred_classes`,
timings) are covered by `ignore_paths` / `list_order` / `float_tolerance` in the
scenario's `body_match`.

## License

The contract fixtures, the OpenAPI bundle and the scenario harness in this
repository are licensed under the **MIT License** — see [`LICENSE`](LICENSE).
They are the *wire interface* of Oxid-DB, shared by all seven client SDKs, and
they are MIT for the same reason the SDKs are: so anyone can replay the contract,
fork a client, or write a new one.

> [!IMPORTANT]
> **The Oxid-DB server is NOT MIT.** This repository holds only the
> *description* of the wire protocol — fixtures, an OpenAPI bundle and a
> harness. It neither contains the server nor licenses it to you. The
> engine is licensed under the **PolyForm Noncommercial License 1.0.0**
> ([terms](https://polyformproject.org/licenses/noncommercial/1.0.0)) —
> research, teaching, personal projects, experiments and evaluation are
> permitted with no time limit, but **commercial use of the server, including
> running it in production or offering it as a service, requires a separate
> licence.** The MIT grant above conveys no rights of any kind in the server.

Section 2 of [`NOTICE`](NOTICE) restates the split.

Commercial licences and pilots **for the server**: <https://oxiddb.com>
