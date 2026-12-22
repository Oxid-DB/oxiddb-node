import { describe, expect, it } from "vitest";
import { compareBody, canonicaliseLists } from "../../../_contract/harness/run.js";

/**
 * apidx-09 — the order contract of the shared fixture harness.
 *
 * Five scenarios used to declare `list_order: "sorted_by:iri"`, which encoded a
 * promise the server never made. apidx-02 (D20 as amended) settled that an
 * unsorted, non-scored `/query` page comes back in **extent order** (term id, i.e.
 * insertion order) and the server no longer re-sorts a page by IRI on the way out.
 * `query-aggregate-group-having` duly started answering `[Carol, Bob, Alice]` for a
 * fixture that said `[Alice, Bob, Carol]`.
 *
 * The mode is now `"unordered"`: every list is compared as a multiset. These tests
 * are the proof that the harness no longer depends on order — including the
 * deliberately-shuffled case the card asks for — and, just as importantly, that
 * `"preserve"` still catches a reordering where order IS the contract (`SORT`,
 * `SORT DISTANCE`, a scored top-k).
 */
describe("canonicaliseLists", () => {
  it("makes two shuffles of the same list compare equal", () => {
    const a = canonicaliseLists({ results: [{ iri: "C" }, { iri: "A" }, { iri: "B" }] });
    const b = canonicaliseLists({ results: [{ iri: "A" }, { iri: "B" }, { iri: "C" }] });
    expect(a).toEqual(b);
  });

  it("handles a list whose elements have NO iri — which sortByIri could not", () => {
    // The aggregate `groups` array. The old helper required every element to have
    // an `iri` and silently left everything else in server order.
    const a = canonicaliseLists({
      groups: [{ key: { m: "B" }, values: { n: 1 } }, { key: { m: "A" }, values: { n: 2 } }],
    });
    const b = canonicaliseLists({
      groups: [{ key: { m: "A" }, values: { n: 2 } }, { key: { m: "B" }, values: { n: 1 } }],
    });
    expect(a).toEqual(b);
  });

  it("is not a set: a repeated element still counts", () => {
    const a = canonicaliseLists({ r: [{ iri: "A" }, { iri: "A" }] });
    const b = canonicaliseLists({ r: [{ iri: "A" }] });
    expect(a).not.toEqual(b);
  });

  it("recurses into nested lists", () => {
    const a = canonicaliseLists({ r: [{ iri: "A", tags: ["y", "x"] }] });
    const b = canonicaliseLists({ r: [{ iri: "A", tags: ["x", "y"] }] });
    expect(a).toEqual(b);
  });
});

describe("compareBody list_order", () => {
  const fixture = { results: [{ iri: "Alice" }, { iri: "Bob" }, { iri: "Carol" }] };

  it('"unordered": a SHUFFLED server response passes', () => {
    const shuffled = { results: [{ iri: "Carol" }, { iri: "Alice" }, { iri: "Bob" }] };
    expect(compareBody(shuffled, { value: fixture, list_order: "unordered" })).toBeNull();
  });

  it('"unordered": a DIFFERENT set still fails', () => {
    // The relaxation must not be a blanket "any list matches any list".
    const wrong = { results: [{ iri: "Carol" }, { iri: "Alice" }, { iri: "Dave" }] };
    expect(compareBody(wrong, { value: fixture, list_order: "unordered" })).not.toBeNull();
  });

  it('"unordered": a MISSING element still fails', () => {
    const short = { results: [{ iri: "Alice" }, { iri: "Bob" }] };
    expect(compareBody(short, { value: fixture, list_order: "unordered" })).not.toBeNull();
  });

  it('"preserve" (the default) still catches a reordering', () => {
    // `geo-search-radius` and `query-within-sort-distance` rely on this: the query
    // asked for an order, so a reordered answer is a real regression.
    const shuffled = { results: [{ iri: "Carol" }, { iri: "Alice" }, { iri: "Bob" }] };
    expect(compareBody(shuffled, { value: fixture })).not.toBeNull();
    expect(compareBody(shuffled, { value: fixture, list_order: "preserve" })).not.toBeNull();
  });
});
