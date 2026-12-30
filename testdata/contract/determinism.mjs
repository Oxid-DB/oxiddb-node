// Make the fixture capture a PURE FUNCTION OF THE SEED (GitHub #1037).
//
// WHY THIS FILE EXISTS. `capture-fixtures.mjs` rewrote 19 of 70 fixtures the
// last three times someone ran it, and almost none of that was contract drift:
// it was list order the server never promised and scalars that measure the RUN
// rather than the wire. PR #1061's own README records the tax — that capture
// "rewrote 20 OTHER fixtures and all 20 were REVERTED rather than committed" —
// and hand-reverting twenty files is exactly the step that let four genuinely
// stale fixtures sit unnoticed for three releases, because a real drift is
// indistinguishable from noise in a 19-file diff you are about to throw away.
//
// So both capture scripts now pipe every body through `canonicalise()` before
// writing. Two transforms, and the difference between them matters:
//
//   SORT    — an array whose ORDER THE SERVER NEVER PROMISED. Sorting it is
//             information-preserving: the multiset is the contract, the
//             sequence is an artefact of a `HashSet`/`HashMap` iteration.
//   REDACT  — a scalar that measures THIS RUN (a duration, a wall clock, an
//             uptime, a server-wide counter) rather than the wire shape.
//
// ⛔ NEITHER IS APPLIED BY SHAPE OR BY KEY NAME. Both tables below are
// PER-FIXTURE JSON PATHS, because the same key name can be order-free in one
// response and load-bearing in another: `$.schemas` is a `HashMap` render in
// `GET /documents/{c}/_schema` and a PAGINATED list in `GET /classes/_schemas`.
// Sorting the second would assert a page order the server does not have.
//
// ⛔ WHAT IS DELIBERATELY NOT SORTED, because the order IS the contract:
//   * `$.results` / `$.hits` of any `/query` — `SORT`, `SORT DISTANCE(...)` and
//     scored top-k all put the ranking on the wire, and an unsorted page comes
//     back in extent order (apidx-02 / D20 as amended). The harness's
//     `list_order: "unordered"` exists for the cases where only the set is
//     promised; a capture-time sort would remove the choice.
//   * `$.plan.logical_stages` of `/explain` — a pipeline.
//   * `$.similar` of `/individuals/{iri}/_similar` — a score ranking.
//   * `$.schemas` of `/classes/_schemas` — a page (`limit`/`offset`/`total`).
//
// EVERY ENTRY WAS MEASURED, not guessed. The method: seed a DB, boot, capture,
// kill, restore the byte-identical seed, boot, capture again, diff. Anything
// that differs between those two runs is noise by construction — the server saw
// the same state and the same request sequence. Entries carry the reading that
// put them here. An entry that matches NOTHING is a hard error (see
// `assertAllRulesFired`), so a rule cannot rot into a silent no-op after the
// response it referred to changes shape.
//
// ── THE REDACTION CONVENTION ────────────────────────────────────────────────
// A redacted value keeps its KEY and its JSON TYPE and loses only its value, so
// the fixture still documents the shape and `openapi/gate-g4.mjs` still validates
// it against the declared response schema. Three forms, by type:
//
//   number  → `0`             a type-preserving sentinel. NOT `"<redacted>"`:
//                             a string where an integer is declared would red G4,
//                             which is the gate that reads these files.
//   string  → `"<ignored>"`   the token ALREADY IN THE TREE — the committed
//                             `txn_bulk_insert_documents.json` has carried it on
//                             `$.results[*].iri` since apidx-07, hand-written,
//                             with the reason in that scenario's comment. Reused
//                             rather than replaced so the directory has ONE token.
//   prose   → `0 µs`          only the `N µs` run inside a longer string; the rest
//                             of the string is contract. One field uses this.
//
// A reader must not take any of the three for a measurement.
//
// ⚠️ A REDACTED PATH MUST ALREADY BE UNDER THE SCENARIO'S `ignore_paths` if the
// fixture is deep-compared, or the replay reds on the sentinel. That holds for
// every entry below and was checked against `fixtures.lock.json`'s recorded
// ignores: all the redactions in a deep-compared fixture (`$.txn_id`,
// `$.commit_ts`, `$.elapsed_micros`) are already ignored, and the rest live in
// documentation-class fixtures that no scenario compares.

/**
 * Which of the two capture scripts owns each table entry, so neither script
 * reports the other's rules as dead. Declared ONCE here rather than as a skip
 * list in each script: the first version duplicated it and the copies drifted
 * within one session — `capture-fixtures.mjs` reported
 * `txn_bulk_insert_documents.json`'s rule dead because only the sibling writes it.
 */
export const TXN_CAPTURE_OWNS = [
  "txn_begin.json",
  "txn_savepoint.json",
  "txn_bulk_insert_documents.json",
  "txn_rollback.json",
  "txn_commit.json",
  "admin_compact.json",
];

/** Replace a volatile number with this. Type-preserving on purpose. */
export const REDACTED_NUMBER = 0;

/**
 * Arrays whose order the server never promised, per fixture.
 * `name → [[path, why]]`.
 */
export const ORDER_FREE = {
  "individual_detail.json": [
    ["$.inferred_classes", "the SET of classes the reasoner inferred. MEASURED stable WITHIN a process (`[Lager, Beer, AlcoholicBeverage, Beverage]` on 25 of 25 consecutive requests — hierarchy order, not sorted) and unstable ACROSS processes (`[Beer,Lager,Beverage]` vs `[Lager,Beverage,Beer]` on two runs of the same seed), which is a per-process HashSet seed. Safe to sort because the `individual-detail-fixture` scenario ALREADY has `$.inferred_classes` under `ignore_paths` — the array is stripped from both sides, so sorting changes nothing the replay reads and removes the churn. ⚠️ Note what sorting CANNOT be here: this response also carries `$.vectors.default`, a 4-component embedding whose order IS the contract, so the harness's whole-response `list_order: \"unordered\"` is NOT an option for this scenario."],
  ],
  "ontology_response.json": [
    ["$.individuals.*.inferred_classes", "same set, same HashSet, once per individual. MEASURED: 16 of 23 individuals reordered between two runs on the same seed."],
    ["$.subclass_of", "the TBox is a SET of axioms; `/ontology` renders it as an array of [sub, sup] pairs and promises no order. MEASURED unstable."],
    ["$.disjoint_with", "ditto — a set of unordered pairs. MEASURED unstable."],
  ],
  "collection_schema.json": [
    // `fields` FIRST — see `sortShallow`: the outer sort is only reproducible
    // once each element's own array is canonical.
    ["$.schemas[*].fields", "the discovered field set of one document shape. MEASURED unstable."],
    ["$.schemas", "a HISTOGRAM of the distinct document shapes in the collection (`distinct_schemas` counts them, each row carries its own `frequency`), so the row order carries nothing. MEASURED unstable WITHIN a single process — `GET /documents/people/_schema` answered the two rows in one order 12 times and the other order 13 times across 25 consecutive requests, i.e. a coin flip per request. Safe to sort because `collection-schema` already has `$.schemas` under `ignore_paths` (which is presumably why: the array is a coin flip). Note the symptom an index-wise diff produces: `frequency: 1 → 2`, which reads like a changed count and is two rows swapping."],
  ],
  // ⚠️ NOT SORTED, and the measurement is why — #1037 names `document_collections`
  // as reordering run to run and it does NOT, within a build. `GET /documents`
  // answered `["people", "places"]` on 25 of 25 consecutive requests and
  // `GET /collections` `["default"]` on 25 of 25; what actually changed was the
  // order BETWEEN the 0.9.12 capture and this one, which is a build difference, not
  // run noise. Both scenarios (`documents-list`, `collections-list-fixture`) carry
  // NO `ignore_paths` and no `list_order`, so they compare order — sorting
  // `$.collections` here made `documents-list` RED in the replay
  // (`["places","people"]` expected, `["people","places"]` served). A capture-time
  // sort is only safe where nothing order-compares the fixture.
  //   "collections_list.json":    $.collections  — measured stable, order compared
  //   "document_collections.json": $.collections — measured stable, order compared
  "admin_memory.json": [
    ["$.document_collections", "per-collection rows from a map keyed by `name` (#1037 names this array)."],
    ["$.vector_collections", "same shape, same reason, same response."],
  ],
  "query_stats.json": [
    ["$.entries", "⚠️ THE ONE HONEST CONFLICT IN THIS TABLE. `$.sort` says `total_time`, so the server's order IS semantic — but it orders by `total_micros`, which this file REDACTS, so preserving it would make the fixture a recording of which of five queries happened to be slowest on the capture host. Sorted by canonical serialisation (effectively by `query`) instead. Nothing about the contract is lost: `$.sort` still states the server's promise, and this fixture is documentation-class — no scenario compares it."],
  ],
};

/**
 * Scalars that measure THIS RUN rather than the wire, per fixture.
 * `name → [[path, why]]`.
 */
export const VOLATILE = {
  "query_response_basic.json": [["$.elapsed_micros", "wall-clock duration. MEASURED 1053 → 368."]],
  "query_response_isa_beer.json": [["$.elapsed_micros", "MEASURED 232 → 160."]],
  "query_classes_inferred.json": [["$.elapsed_micros", "wall-clock duration, same field as its un-flagged sibling `query_response_basic.json` (0.9.16 fleet sync)."]],
  "query_response_hydrate_true.json": [["$.elapsed_micros", "MEASURED 178 → 170."]],
  "query_response_hydrate_whitelist.json": [["$.elapsed_micros", "MEASURED 210 → 176."]],
  "query_response_paginated.json": [["$.elapsed_micros", "MEASURED 209 → 122."]],
  "query_within_sort_distance.json": [["$.elapsed_micros", "MEASURED 245 → 265."]],
  // ⚠️ DELIBERATELY ABSENT: `query_aggregate_group_having.json` and
  // `collection_patch.json`. Both are DEEP-COMPARED and both are written by NO
  // capture script and no test — the dead-rule assert below is what found it,
  // when a rule for the first one selected nothing on a full run. They are
  // hand-authored goldens with no re-bless path, so a determinism rule here could
  // never fire. `validate_contract.py` now reports every fixture's WRITER for
  // exactly this reason.
  "explain_analyze_response.json": [
    ["$.plan.logical_stages[*].elapsed_micros", "per-stage measured duration. MEASURED 0 → 1."],
    ["$.plan.display", "⚠️ A DURATION INSIDE PROSE, which #1037's list of volatile scalars does not name and no key-based redaction would reach: the pretty-printed plan embeds `(est. 12, actual 12, 0 µs)`. MEASURED `0 µs` → `1 µs`. Only the `N µs` run is rewritten; the rest of the string is contract.", "prose-micros"],
  ],
  "query_stats.json": [
    ["$.since_unix_ms", "wall clock. MEASURED 1791499698899 → 1791499858943."],
    ["$.entries[*].last_seen_unix_ms", "wall clock. MEASURED."],
    ["$.entries[*].total_micros", "measured duration. MEASURED 1231 → 538."],
    ["$.entries[*].min_micros", "measured duration. MEASURED."],
    ["$.entries[*].max_micros", "measured duration. MEASURED."],
    ["$.entries[*].mean_micros", "measured duration. MEASURED."],
    ["$.entries[*].p50_micros", "measured duration. MEASURED."],
    ["$.entries[*].stages.*", "every per-stage duration in the breakdown (logical/vector/document/aggregation µs). MEASURED."],
  ],
  // `GET /api/v1/instance`. `$.version` is NOT here, on purpose
  // and for the same reason `version_response.json` keeps its own: it is the
  // crate version, a deliberate per-release diff line, not run noise. The two
  // `build` fields are a different thing entirely — they are set by
  // `crates/oxd-server/build.rs` from the CHECKOUT, so they differ between any
  // two builds of the same source and would churn this fixture on every commit.
  "instance_response.json": [
    ["$.build.commit", "the git sha `build.rs` stamps into the binary — a property of the checkout that built it, not of the wire. Differs on every commit."],
    ["$.build.date", "the build timestamp from the same build script. Differs on every build of the same source."],
    ["$.licence.usage.cores", "pkg-05: the cores THIS HOST has (`usage.cores` is detected, not counted from the seed). MEASURED 18 on the capturing Mac."],
  ],
  "ready_response.json": [
    ["$.uptime_seconds", "how long THIS server has been up. MEASURED 15 → 7."],
    ["$.checks.workers[*].age_secs", "seconds since each worker last beat. MEASURED 15 → 7."],
    ["$.checks.workers[*].beats", "heartbeat count since boot — #1037's list does not name it. MEASURED 15 → 7."],
  ],
  "txn_detail.json": [
    ["$.opened_at", "wall clock. MEASURED 1791499699024 → 1791499859060."],
    ["$.txn_id", "a SERVER-WIDE counter shared with autocommit writes, so it depends on how much traffic preceded the capture, not on the seed."],
  ],
  // ── capture-txn-fixtures.mjs ───────────────────────────────────────────────
  "txn_begin.json": [["$.txn_id", "server-wide counter (see above). Already under the `txn-begin` scenario's `ignore_paths`."]],
  "txn_commit.json": [
    ["$.txn_id", "server-wide counter. Already ignored by `txn-commit`."],
    ["$.commit_ts", "the commit's logical stamp, which advances with every preceding write. Already ignored by `txn-commit`."],
  ],
  "txn_rollback.json": [["$.txn_id", "server-wide counter. Already ignored by `txn-rollback`."]],
  "txn_savepoint.json": [],
  "txn_bulk_insert_documents.json": [
    ["$.results[*].iri", "the per-row IRIs are synthesized from the collection's `next_local_id`, so they depend on every earlier write in the run — the `txn-bulk-insert-documents` scenario has ignored them since apidx-07 and the committed fixture already carried the hand-written `\"<ignored>\"` token here. Made a RULE so a re-capture restores the token instead of baking in `people#0`/`people#1`, which is what a blanket re-record did."],
  ],
  "admin_compact.json": [
    ["$.before_bytes", "the on-disk size before compaction — a function of the filesystem and of every preceding write, not of the wire. Already ignored by `admin-compact`."],
    ["$.after_bytes", "ditto. Already ignored by `admin-compact`."],
    ["$.reclaimed_bytes", "the difference of the two above. Already ignored by `admin-compact`."],
  ],
};

// ── the path matcher ─────────────────────────────────────────────────────────
//
// A deliberately small grammar, and NOT the one `ignore_paths` uses: no `$..key`
// recursive descent. A recursive rule is how a redaction table grows a blast
// radius nobody reviewed — `$..timestamp` would silently reach a field added to
// a nested object next release. Every rule here names its depth.
//
//   $            the root
//   .key         that object key
//   .*           every object key at this level
//   [*]          every element of this array
//
// A trailing segment selects the value the transform applies to.

/** @returns {string[]} the segments of a `$.a.*.b[*].c` path. */
function segments(path) {
  const body = path.replace(/^\$\.?/, "");
  if (body === "") return [];
  const out = [];
  for (const raw of body.split(".")) {
    let seg = raw;
    let stars = 0;
    while (seg.endsWith("[*]")) {
      stars++;
      seg = seg.slice(0, -3);
    }
    if (seg !== "") out.push(seg);
    for (let i = 0; i < stars; i++) out.push("[*]");
  }
  return out;
}

/** Canonical, total, shape-independent order — the same rule `harness/run.ts` uses. */
function canonicalOrder(a, b) {
  const sa = JSON.stringify(a) ?? "";
  const sb = JSON.stringify(b) ?? "";
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Apply `fn` to every value `path` selects inside `root`, returning the number
 * of values touched (0 means the rule matched nothing — see `assertAllRulesFired`).
 */
function applyAt(root, path, fn) {
  let hits = 0;
  const segs = segments(path);
  const walk = (node, i) => {
    if (node === null || node === undefined) return;
    const seg = segs[i];
    if (i === segs.length - 1) {
      // Last segment: `seg` names the slot whose VALUE the transform rewrites.
      if (seg === "[*]") {
        if (!Array.isArray(node)) return;
        for (let k = 0; k < node.length; k++) {
          node[k] = fn(node[k]);
          hits++;
        }
      } else if (seg === "*") {
        if (typeof node !== "object" || Array.isArray(node)) return;
        for (const k of Object.keys(node)) {
          node[k] = fn(node[k]);
          hits++;
        }
      } else if (typeof node === "object" && !Array.isArray(node) && seg in node) {
        node[seg] = fn(node[seg]);
        hits++;
      }
      return;
    }
    if (seg === "[*]") {
      if (Array.isArray(node)) for (const el of node) walk(el, i + 1);
    } else if (seg === "*") {
      if (typeof node === "object" && !Array.isArray(node)) {
        for (const k of Object.keys(node)) walk(node[k], i + 1);
      }
    } else if (typeof node === "object" && !Array.isArray(node)) {
      walk(node[seg], i + 1);
    }
  };
  walk(root, 0);
  return hits;
}

/** The string sentinel, pre-existing in the tree. See the convention block. */
export const REDACTED_STRING = "<ignored>";

/**
 * `mode` is a rule's optional third element:
 *   undefined       — by type: number → `0`, string → `"<ignored>"`.
 *   "prose-micros"  — rewrite only the `N µs` run inside a longer string.
 *
 * `null` passes through UNCHANGED on purpose. A field the server answers as
 * `null` is saying "not measured", and `0` would say "measured, and it was
 * zero" — a different claim. (`$.budget.usage_ratio` is `null` on this seed.)
 */
function redactWith(mode) {
  return (value) => {
    if (mode === "prose-micros") {
      return typeof value === "string" ? value.replace(/\b\d+ µs\b/g, `${REDACTED_NUMBER} µs`) : value;
    }
    if (typeof value === "number") return REDACTED_NUMBER;
    if (typeof value === "string") return REDACTED_STRING;
    return value;
  };
}

/**
 * Sort THIS array and nothing inside it.
 *
 * ⚠️ SHALLOW ON PURPOSE, and this is the subtlest decision in the file. A
 * recursive sort looks tidier and would have been WRONG here: `/ontology`'s
 * `subclass_of` is an array of `[sub, sup]` PAIRS, and the pair's order is the
 * direction of the axiom. A deep sort turns `["Lager", "Beer"]` into
 * `["Beer", "Lager"]` — it inverts every subclass axiom in the fixture while
 * leaving a diff that looks like harmless reordering. Shallow means a rule's
 * blast radius is exactly the array its path names.
 *
 * CONSEQUENCE FOR THE TABLES: an inner array must be listed BEFORE its outer
 * one, or the outer sort is not reproducible — two runs would compute different
 * canonical strings for the same element. `collection_schema.json` lists
 * `$.schemas[*].fields` above `$.schemas` for exactly that reason.
 */
function sortShallow(value) {
  if (Array.isArray(value)) return [...value].sort(canonicalOrder);
  return value;
}

/** Tally of `fixture → path → hits`, so a never-firing rule can be reported. */
const fired = new Map();

function tally(name, path, hits) {
  if (!fired.has(name)) fired.set(name, new Map());
  const m = fired.get(name);
  m.set(path, (m.get(path) ?? 0) + hits);
}

/**
 * The single entry point. Returns `value` made deterministic for `name`.
 * Non-objects (the `metrics_excerpt.txt` text) pass straight through —
 * `canonicaliseMetrics` handles that one.
 */
export function canonicalise(name, value) {
  if (value === null || typeof value !== "object") return value;
  // ⚠️ CLONE FIRST. The first version of this transformed the response IN PLACE,
  // and that is a real bug with a very quiet symptom: `capture-txn-fixtures.mjs`
  // does `write("txn_begin.json", begin.json)` and only THEN reads
  // `begin.json.txn_id` to drive the rest of the transaction — so redacting
  // `$.txn_id` handed the script a transaction id of `0` and every following step
  // answered 404 while the script carried on and recorded the 404 bodies as
  // fixtures. A capture-time transform must never be observable by the capture.
  const out = structuredClone(value);
  for (const [path, _why] of ORDER_FREE[name] ?? []) {
    tally(name, `sort ${path}`, applyAt(out, path, sortShallow));
  }
  for (const [path, _why, mode] of VOLATILE[name] ?? []) {
    tally(name, `redact ${path}`, applyAt(out, path, redactWith(mode)));
  }
  return out;
}

/**
 * `/metrics` is a TEXT exposition whose line order is the registry's map order,
 * so the old `filter(...).slice(0, 12)` kept a DIFFERENT TWELVE LINES each run —
 * not just different values. MEASURED: 9 of 12 lines changed identity between
 * two runs on the same seed.
 *
 * Sorted by metric name, with each `# HELP` immediately before its own samples,
 * then sliced. The excerpt documents the exposition FORMAT; which metrics it
 * samples is arbitrary, so the only property that matters is that it is the same
 * arbitrary choice every time.
 */
export function canonicaliseMetrics(body, limit = 12) {
  const lines = body.split("\n").filter((l) => l.startsWith("oxdb_") || l.startsWith("# HELP oxdb_"));
  // Sort key: metric name, then `!` for the `# HELP` line and `~` for its
  // samples, so each HELP lands immediately above the metric it documents.
  // `!` (0x21) and `~` (0x7e) bracket the metric-name charset
  // (`[a-zA-Z_:][a-zA-Z0-9_:]*`), so neither can collide with a name — and
  // neither is a control byte. A NUL separator would work too and was the first
  // version of this line; it also made the file INVISIBLE to `grep`, which is a
  // hazard this repo has already paid for once (`web-next/src/stores/ontology.ts`).
  const key = (l) =>
    l.startsWith("# HELP ")
      ? `${l.slice(7).split(/\s/)[0]}!`
      : `${l.split(/[\s{]/)[0]}~${l}`;
  return lines
    .map((l) => [key(l), redactMetricSample(l)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, limit)
    .map(([, l]) => l)
    .join("\n") + "\n";
}

/**
 * Redact a Prometheus SAMPLE VALUE when the metric is a duration.
 *
 * Sorting alone left this excerpt unstable, and the residue is why this file
 * measures instead of reasoning: `oxdb_classification_duration_seconds` records
 * how long the seed's classification took on the capture host — MEASURED
 * 0.05711925 -> 0.067349959 between two runs on a restored seed. A `_total`
 * counter in the same excerpt is NOT redacted, because it is a pure function of
 * this script's fixed request sequence and is real evidence the capture ran the
 * requests it claims to have run.
 *
 * Narrow by construction: only `<name>_seconds` and a summary's `<name>_seconds_sum`,
 * and only the value after the last space, so the name, the labels and every
 * `# HELP` text survive verbatim. `_seconds_count` is deliberately NOT redacted —
 * it is how many times the thing was measured, not how long it took, and it is a
 * function of the seed.
 *
 * Found by iteration, which is the honest record of how narrow a redaction has to
 * be: run 2 of this experiment still differed on the `{quantile=...}` samples, and
 * run 3 still differed on `_seconds_sum`, because `_sum` does not end in
 * `_seconds`. A broader "redact anything that looks like a number" rule would have
 * passed on the first try and taken the `_total` counters with it.
 */
function redactMetricSample(line) {
  if (line.startsWith("# HELP ")) return line;
  const name = line.split(/[\s{]/)[0];
  if (!/_seconds(_sum)?$/.test(name)) return line;
  return line.replace(/ [-+0-9.eE]+$/, ` ${REDACTED_NUMBER}`);
}

/**
 * A rule that selects nothing is a rule that has rotted, and a rotted rule is
 * indistinguishable from a working one in a green run — which is the whole
 * failure class #1037 is about, one level up. So: fail the capture.
 *
 * Call AFTER every `write()`. `skip` names fixtures this capture did not write
 * (the two scripts split the corpus between them).
 */
export function assertAllRulesFired(skip = []) {
  const dead = [];
  for (const [table, label] of [[ORDER_FREE, "sort"], [VOLATILE, "redact"]]) {
    for (const [name, rules] of Object.entries(table)) {
      if (skip.includes(name)) continue;
      for (const [path] of rules) {
        if ((fired.get(name)?.get(`${label} ${path}`) ?? 0) === 0) {
          dead.push(`${name}  ${label} ${path}`);
        }
      }
    }
  }
  if (dead.length) {
    console.error(
      `\n✗ ${dead.length} determinism rule(s) in determinism.mjs matched NOTHING — the response ` +
        `changed shape and the rule is now a silent no-op. Fix the path or delete the rule:`,
    );
    for (const d of dead) console.error(`     ${d}`);
    process.exit(1);
  }
  const n = [...fired.values()].reduce((a, m) => a + [...m.values()].filter((v) => v > 0).length, 0);
  console.log(`\ndeterminism: ${n} rule(s) fired, 0 dead (determinism.mjs).`);
}
