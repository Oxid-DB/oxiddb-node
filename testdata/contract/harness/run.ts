/**
 * Reference contract-scenario harness (sdk-00 §6).
 *
 * Replays `scenarios.json` against a running oxd-server over raw HTTP and diffs
 * each response against its fixture under the comparison rules in
 * `expect.body_match` (ignore_paths / float_tolerance / list_order). This proves
 * the *server's wire shape* matches the captured fixtures; each SDK additionally
 * has its own contract test that the typed methods parse those same responses.
 *
 * sdk-02 reuses this file unchanged; sdk-03 ports it to Python (the Python port
 * must mirror the `capture` / `{var}`-substitution feature below, which the
 * stateful `/txn/*` scenarios depend on).
 *
 * Run (after seeding a server, against the port it bound):
 *   OXD_CONTRACT_URL=http://127.0.0.1:$PORT npx tsx sdk/_contract/harness/run.ts
 *
 * apidx-09 — there is deliberately NO default. This replay ENDS with a
 * destructive `POST /admin/reset`, so defaulting to the conventional 127.0.0.1:7878
 * aims a data-destroying run at whatever is listening there; on this project's dev
 * machines that is a long-lived seeded server. Six ports copy this file — the
 * default was copied with it.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SCENARIO_FLOOR = 60;
const BASE_URL = process.env.OXD_CONTRACT_URL ?? "";
if (!BASE_URL && process.argv[1]?.endsWith("run.ts")) {
  console.error("set OXD_CONTRACT_URL to the seeded server's URL — this replay is destructive and has no default");
  process.exit(2);
}

interface BodyMatch {
  /** Reference fixture filename under fixtures/, or an inline JSON value. */
  value: string | unknown;
  ignore_paths?: string[];
  float_tolerance?: number;
  /**
   * `"preserve"` (default) — list order is part of the contract, because the query
   * asked for it (`SORT`, `SORT DISTANCE`, a scored top-k).
   *
   * `"unordered"` — compare every list as a multiset. apidx-09 replaced
   * `"sorted_by:iri"` with this: IRI order was never a server promise, and D20 as
   * amended makes an unsorted page come back in extent order.
   */
  list_order?: "preserve" | "unordered";
}

interface Scenario {
  id: string;
  request: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
    /** Raw text body (CSV / OWL / NDJSON) — sent verbatim. */
    raw_body?: string;
    content_type?: string;
  };
  expect: {
    status: number;
    headers?: Record<string, string>;
    /** Omit for endpoints whose body is non-deterministic or non-JSON. */
    body_match?: BodyMatch;
  };
  /**
   * Extract values from *this* scenario's response into the run-wide variable
   * bag for later scenarios to interpolate. Maps `varName → $.json.path`. Used
   * by the stateful `/txn/*` family: the begin scenario captures its
   * server-assigned `txn_id` (which is NOT deterministic — autocommit writes
   * share the counter), and subsequent scenarios reference it as `{varName}` in
   * their `request.path` or `request.body`. See `substitutePath` / `substituteBody`.
   */
  capture?: Record<string, string>;
}

/** Replace `{var}` tokens in a URL path with captured values (left intact if unbound). */
function substitutePath(path: string, vars: Record<string, unknown>): string {
  return path.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/**
 * Replace `{var}` tokens inside a request body. A string that is *exactly*
 * `"{var}"` becomes the captured value with its original type (so a numeric
 * `Term` id lands as a JSON number, e.g. `delete-document`'s `id`); tokens
 * embedded in longer strings are left untouched.
 */
function substituteBody(body: unknown, vars: Record<string, unknown>): unknown {
  if (typeof body === "string") {
    // Hoisted to a local because `noUncheckedIndexedAccess` types
    // `RegExpMatchArray[1]` as `string | undefined`. Capture group 1 of
    // `/^\{(\w+)\}$/` is non-optional and so always participates in a
    // successful match — this is a type-level narrowing with provably identical
    // runtime behaviour, not a behaviour change. Until #1275 nothing
    // typechecked this file at all (the two TS SDKs' `typecheck:test` excluded
    // every test, and this helper is only reached through them), so it is worth
    // saying out loud: the five non-TS SDKs hold independent ports of this
    // harness and none of them observes this edit.
    const key = body.match(/^\{(\w+)\}$/)?.[1];
    if (key !== undefined && key in vars) return vars[key];
    return body;
  }
  if (Array.isArray(body)) return body.map((v) => substituteBody(v, vars));
  if (body && typeof body === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) out[k] = substituteBody(v, vars);
    return out;
  }
  return body;
}

/** Read a `$.a.b` path out of a parsed response (no wildcards; capture targets are scalars). */
function extractJsonPath(obj: unknown, jsonpath: string): unknown {
  const segs = jsonpath.replace(/^\$\.?/, "").split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const s of segs) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[s];
  }
  return cur;
}

function loadFixture(ref: string | unknown): unknown {
  if (typeof ref === "string" && ref.startsWith("<see fixtures/")) {
    const file = ref.replace("<see fixtures/", "").replace(">", "").trim();
    return JSON.parse(readFileSync(join(ROOT, "fixtures", file), "utf8"));
  }
  return ref;
}

/** Recursively strip ignored paths. Supports `$..key`, `$.a.b`, and `$.a[*].b`. */
function stripIgnored(value: unknown, paths: string[]): unknown {
  let out = structuredClone(value);
  for (const path of paths) {
    if (path.startsWith("$..")) {
      const key = path.slice(3);
      out = removeKeyDeep(out, key);
    } else {
      out = removeAtPath(out, path.replace(/^\$\.?/, "").split("."));
    }
  }
  return out;
}

function removeKeyDeep(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.map((v) => removeKeyDeep(v, key));
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (k === key) delete obj[k];
      else obj[k] = removeKeyDeep(obj[k], key);
    }
  }
  return value;
}

function removeAtPath(value: unknown, segs: string[]): unknown {
  if (segs.length === 0 || value == null) return value;
  const [head, ...rest] = segs;
  if (head === undefined) return value;
  // `key[*]` — descend into every array element.
  const wildcard = head.endsWith("[*]");
  const key = wildcard ? head.slice(0, -3) : head;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (!(key in obj)) return value;
    if (rest.length === 0) {
      delete obj[key];
      return value;
    }
    const child = obj[key];
    if (wildcard && Array.isArray(child)) {
      obj[key] = child.map((el) => removeAtPath(el, rest));
    } else {
      obj[key] = removeAtPath(child, rest);
    }
  }
  return value;
}

/**
 * Canonicalise EVERY list in `value` into a deterministic order, so two responses
 * that differ only in list order compare equal.
 *
 * ## Why this replaced `sortByIri` (apidx-09)
 *
 * The old helper sorted lists of `{iri, …}` objects by `iri`, which encoded a
 * promise the server never made. apidx-02 (D20 as amended) settled that an
 * unsorted, non-scored `/query` page comes back in **extent order** — term id, i.e.
 * insertion order — and the server no longer re-sorts a page by IRI on the way out.
 * The `sorted_by:iri` fixtures were therefore asserting an accidental artefact of
 * one seed: `query-aggregate-group-having` started answering `[Carol, Bob, Alice]`
 * for a fixture that said `[Alice, Bob, Carol]`, and it was RIGHT to.
 *
 * Sorting by a canonical serialisation rather than by `iri` is also strictly more
 * general: it works for a list whose elements have no `iri` at all (the aggregate
 * `groups` array), which the old helper silently left in server order.
 *
 * 🚫 Never "fix" an order failure by sorting inside an SDK. That hides a real server
 * semantic behind the client and re-creates the drift class this harness exists to
 * close. A caller who needs a fixed order writes `SORT`.
 */
function canonicaliseLists(value: unknown): unknown {
  if (Array.isArray(value)) {
    const mapped = value.map(canonicaliseLists);
    // Stable, total, and independent of element shape.
    mapped.sort((a, b) => {
      const sa = JSON.stringify(a) ?? "";
      const sb = JSON.stringify(b) ?? "";
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
    return mapped;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) obj[k] = canonicaliseLists(obj[k]);
  }
  return value;
}


function deepEqual(a: unknown, b: unknown, tol: number): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return tol > 0 ? Math.abs(a - b) <= tol : Object.is(a, b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i], tol));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (ka.length !== kb.length || !ka.every((k, i) => k === kb[i])) return false;
    return ka.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol),
    );
  }
  return Object.is(a, b);
}

function compareBody(actual: unknown, match: BodyMatch): string | null {
  const tol = match.float_tolerance ?? 0;
  let expected = loadFixture(match.value);
  let got = actual;
  if (match.ignore_paths?.length) {
    expected = stripIgnored(expected, match.ignore_paths);
    got = stripIgnored(got, match.ignore_paths);
  }
  if (match.list_order === "unordered") {
    expected = canonicaliseLists(expected);
    got = canonicaliseLists(got);
  }
  return deepEqual(got, expected, tol)
    ? null
    : `body mismatch\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(got)}`;
}

async function runScenario(s: Scenario, vars: Record<string, unknown>): Promise<string | null> {
  const path = substitutePath(s.request.path, vars);
  const headers: Record<string, string> = { accept: "application/json", ...s.request.headers };
  let body: string | undefined;
  if (s.request.raw_body !== undefined) {
    body = s.request.raw_body;
    headers["content-type"] = s.request.content_type ?? "text/plain";
  } else if (s.request.body !== undefined) {
    body = JSON.stringify(substituteBody(s.request.body, vars));
    headers["content-type"] = "application/json";
  }

  const res = await fetch(BASE_URL + path, { method: s.request.method, headers, body });
  if (res.status !== s.expect.status) {
    return `status ${res.status}, expected ${s.expect.status}`;
  }
  for (const [k, v] of Object.entries(s.expect.headers ?? {})) {
    const got = res.headers.get(k) ?? "";
    if (!got.includes(v)) return `header ${k}="${got}" does not contain "${v}"`;
  }

  // Parse the body once if either a capture or a comparison needs it.
  let json: unknown;
  if (s.capture || s.expect.body_match) {
    const text = await res.text();
    try {
      json = JSON.parse(text);
    } catch {
      return `expected JSON body, got: ${text.slice(0, 120)}`;
    }
  }
  if (s.capture) {
    for (const [name, jp] of Object.entries(s.capture)) {
      const captured = extractJsonPath(json, jp);
      if (captured === undefined) return `capture "${name}" (${jp}) resolved to undefined`;
      vars[name] = captured;
    }
  }
  if (s.expect.body_match) {
    return compareBody(json, s.expect.body_match);
  }
  return null;
}

async function main(): Promise<void> {
  const scenarios = JSON.parse(readFileSync(join(ROOT, "scenarios.json"), "utf8")) as Scenario[];
  // apidx-09 — a FLOOR, because "0 failed" is also what a run of zero scenarios
  // reports. The .NET port made this concrete: its soft-skip was a bare `return`, so
  // "112 passed, 0 skipped" was the same output whether it replayed or did nothing.
  // Raise the floor when the suite grows; never lower it to make a red run green.
  if (scenarios.length < SCENARIO_FLOOR) {
    console.error(
      `only ${scenarios.length} scenarios loaded (floor ${SCENARIO_FLOOR}) — the file is truncated or the path is wrong`,
    );
    process.exit(2);
  }
  const vars: Record<string, unknown> = {};
  let failed = 0;
  for (const s of scenarios) {
    try {
      const err = await runScenario(s, vars);
      if (err) {
        failed++;
        console.error(`✗ ${s.id}: ${err}`);
      } else {
        console.log(`✓ ${s.id}`);
      }
    } catch (e) {
      failed++;
      console.error(`✗ ${s.id}: threw ${(e as Error).message}`);
    }
  }
  console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios passed`);
  process.exit(failed === 0 ? 0 : 1);
}

// Exports for unit-testing the comparator + substitution without hitting the network.
export { compareBody, stripIgnored, canonicaliseLists, deepEqual, substitutePath, substituteBody, extractJsonPath };

// Only replay scenarios when run directly (`tsx harness/run.ts`), not on import.
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) void main();
