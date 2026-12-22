import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient, queryBuilder } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;
let db: OxidClient;

beforeAll(async () => {
  server = await startServer({ prepare: "init", dim: 4 });
  db = new OxidClient({ baseUrl: server.url });
  await db.registerMapping({
    collection: "beers",
    class: "Beer",
    field_mappings: [{ field: "brewery", property: "brewery", type: { kind: "data_property" } }],
    auto_type: true,
  });
  // A mapping alone does NOT create the document collection — `FROM beers` is then
  // `404 document collection not found`. One row is enough, and it deliberately CONTAINS
  // a quote so the round-trip has something real to match rather than only parsing.
  await db.insertDocument("beers", { _iri: "zot", brewery: 'Brouwerij "De Halve Maan"' });
});
afterAll(async () => {
  await server?.stop();
});

/**
 * apidx-11b — the builder's string escaping, checked against the REAL parser.
 *
 * The cross-SDK corpus (`sdk/_contract/query-builder-corpus.json`) pins that all seven
 * builders emit the same bytes, which is necessary but not sufficient: seven SDKs can
 * agree on an escape the server rejects. These tests are the other half — they assert the
 * emitted OxQL actually PARSES, so the escape set is validated against
 * `unescape_string_lit` rather than against the other six SDKs' opinion of it.
 *
 * Only Node carries them. What is language-specific (does THIS builder escape?) is the
 * corpus's job; what is universal (is THIS escape set the one the grammar accepts?) needs
 * one live check, not seven.
 */
describe("query builder string escaping round-trips through the parser (apidx-11b)", () => {
  it("a value containing a double quote parses — it used to be a 400", async () => {
    // The exact value that broke it: before this fix `fmtValue` emitted
    //   FIND ?x FROM beers WHERE ?x.brewery = "Brouwerij "De Halve Maan"" LIMIT 5
    // and the server answered `400 BAD_REQUEST parse error … expected EOI`, because the
    // literal ended at the second quote and the grammar read the rest as more query.
    const oxql = queryBuilder()
      .find("x")
      .from("beers")
      .where("brewery", "=", 'Brouwerij "De Halve Maan"')
      .limit(5)
      .toOxql();

    expect(oxql).toContain('\\"De Halve Maan\\"');

    // `query` throws on a 4xx, so before this fix the call itself raised.
    const res = await db.query({ query: oxql });
    // The row IS there and its brewery contains the quote, so this also proves the
    // escaped literal compares equal to the stored value — an escape that parsed but
    // compared against the wrong string would return 0 rows and pass a parse-only check.
    expect(res.results.map((r) => r.iri)).toContain("zot");
  });

  it("all five escapes the grammar accepts survive a round trip", async () => {
    // `unescape_string_lit` accepts exactly \" \\ \n \t \r and treats any OTHER escape as
    // a parse error — so a formatter that escaped, say, `\b` would produce a query the
    // server refuses. Sending all five in one value is the cheapest way to pin the set as
    // a set: adding a sixth escape to a builder fails here rather than in a user's logs.
    const nasty = 'q"uote back\\slash new\nline tab\tsep ret\rurn';
    const oxql = queryBuilder().find("x").from("beers").where("brewery", "=", nasty).limit(1).toOxql();

    // Every special character is escaped, and the literal is therefore balanced: exactly
    // two UNESCAPED quotes, the ones the builder itself opened and closed with.
    const unescapedQuotes = (oxql.match(/(^|[^\\])"/g) ?? []).length;
    expect(unescapedQuotes).toBe(2);

    const res = await db.query({ query: oxql });
    expect(Array.isArray(res.results)).toBe(true);
  });

  it("a bound parameter is the OTHER safe path, and needs no escaping at all", async () => {
    // D25 keeps raw literals legal and adds `$params`; apidx-04 shipped the binding. A
    // parameter travels as JSON, so the value never passes through OxQL lexing and the
    // quote needs no treatment. Pinned here so the two paths cannot silently diverge —
    // if escaping ever regresses, this test still passes and the two above fail, which
    // localises the fault to the builder rather than the server.
    const res = await db.query({
      query: "FIND ?x FROM beers WHERE ?x.brewery = $b LIMIT 5",
      params: { b: 'Brouwerij "De Halve Maan"' },
    });
    expect(res.results.map((r) => r.iri)).toContain("zot");
  });
});
