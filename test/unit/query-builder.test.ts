import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OxidUsageError } from "../../src/errors.js";
import { QueryBuilder, queryBuilder } from "../../src/index.js";

// W8d — drift gate: the builder MUST emit byte-identical OxQL for every case in
// the shared cross-SDK corpus (sdk/_contract/query-builder-corpus.json).
interface Case {
  name: string;
  chain: unknown[][];
  expected_oxql: string;
}
const corpusPath = fileURLToPath(
  new URL("../../../_contract/query-builder-corpus.json", import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, "utf8")) as { cases: Case[] };

describe("query builder — corpus drift gate", () => {
  for (const c of corpus.cases) {
    it(c.name, () => {
      const b = new QueryBuilder();
      for (const [method, ...args] of c.chain) {
        const dispatch = b as unknown as Record<
          string,
          ((...a: unknown[]) => unknown) | undefined
        >;
        const fn = dispatch[method as string];
        if (!fn) {
          throw new Error(
            `corpus case ${c.name} chains QueryBuilder.${String(method)}, which does not exist`,
          );
        }
        fn.call(b, ...args);
      }
      expect(b.toOxql()).toBe(c.expected_oxql);
    });
  }
});

describe("query builder — ergonomics", () => {
  it("factory + chaining produce the expected OxQL", () => {
    const oxql = queryBuilder().find("x").isA("Beer").near([0.9, 0.1, 0.5]).limit(5).toOxql();
    expect(oxql).toBe("FIND ?x WHERE ?x IS-A Beer AND NEAR ?x TO [0.9, 0.1, 0.5] LIMIT 5");
  });
});

// #1888 — the half the corpus cannot express: a name with no OxQL spelling at all.
describe("query builder — names that cannot be written (#1888)", () => {
  it("an empty or `>`-bearing name that needs brackets is a usage error at toOxql()", () => {
    expect(() => new QueryBuilder().where("a>b", "=", 1).toOxql()).toThrow(OxidUsageError);
    expect(() => new QueryBuilder().where("", "=", 1).toOxql()).toThrow(OxidUsageError);
    expect(() => new QueryBuilder().isA("http://ex.org/a>b").toOxql()).toThrow(OxidUsageError);
    expect(() => new QueryBuilder().isA("").toOxql()).toThrow(OxidUsageError);
    // The class is bracketed with or without a FROM, so FROM does not rescue it.
    expect(() => new QueryBuilder().from("c").isA("a>b").toOxql()).toThrow(OxidUsageError);
  });

  it("under FROM the field is emitted exactly as given, as before", () => {
    expect(new QueryBuilder().from("c").where("a>b", "=", 1).toOxql()).toBe(
      "FIND ?x FROM c WHERE ?x.a>b = 1",
    );
  });
});
