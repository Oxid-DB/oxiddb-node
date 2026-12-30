import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OxidClient, type WhyRequest, type WhyResponse } from "../../src/index.js";

const CONTRACT_DIR = process.env.OXD_CONTRACT_DIR ?? join(process.cwd(), "..", "_contract");
const fixture = (name: string): WhyResponse =>
  JSON.parse(readFileSync(join(CONTRACT_DIR, "fixtures", name), "utf8")) as WhyResponse;

let calls: { url: string; init: RequestInit }[];

function mockFetch(body: unknown) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit });
    const answer = String(url).endsWith("/txn") ? { txn_id: 7 } : body;
    return Promise.resolve(
      new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }),
    );
  });
}

const client = () => new OxidClient({ baseUrl: "http://oxd.test" });

/** The shapes no recorded fixture has: a role chain, class expressions, an RL rule, an unnamed term. */
const shapes: WhyResponse = {
  classified: true,
  entailed: true,
  explainable: true,
  tier: "minimal_axioms",
  minimal: true,
  complete_set: false,
  conclusion: { kind: "RoleEdge", subject: "a", property: null, object: "c" },
  axioms: [
    { kind: "SubObjectPropertyOf", sub: ["r", "s"], sup: "t" },
    {
      kind: "Complex",
      sub: { kind: "Some", property: "r", filler: { kind: "Named", iri: "C" } },
      sup: { kind: "Named", iri: "D" },
    },
  ],
  steps: [
    {
      conclusion: { kind: "RoleEdge", subject: "a", property: "t", object: "c" },
      rule: { kind: "Rl", value: "prp-symp" },
      premises: [],
    },
  ],
  uncitable: [{ family: "AsymmetricObjectProperty" }],
};

describe("why", () => {
  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("individualWhy: GET with both IRIs encoded; decodes the fixture", async () => {
    mockFetch(fixture("individual_why.json"));
    const r = await client().individualWhy("ex#a/b", "ex#Beer & Ale");
    const url = new URL(calls[0]!.url);
    expect(calls[0]!.init.method).toBe("GET");
    expect(url.pathname).toBe("/individuals/ex%23a%2Fb/_why");
    expect([...url.searchParams]).toEqual([["class", "ex#Beer & Ale"]]);
    expect(r.tier).toBe("subclass_path");
    expect(r.axioms).toHaveLength(3);
    expect(r.steps!.at(-1)!.rule).toEqual({ kind: "Cr", value: 1 });
  });

  it("why: POST /why sends each of the four kinds verbatim", async () => {
    mockFetch(fixture("why_membership.json"));
    const reqs: WhyRequest[] = [
      { kind: "membership", individual: "Heineken", class: "Beer" },
      { kind: "subsumption", sub: "Lager", sup: "Beer" },
      { kind: "role_edge", subject: "a", property: "p", object: "b" },
      { kind: "inconsistency" },
    ];
    for (const req of reqs) await client().why(req);
    expect(calls.map((c) => [c.init.method, c.url])).toEqual(
      reqs.map(() => ["POST", "http://oxd.test/why"]),
    );
    expect(calls.map((c) => JSON.parse(c.init.body as string) as unknown)).toEqual(reqs);
  });

  it("decodes the inconsistency form", async () => {
    mockFetch(fixture("why_inconsistency.json"));
    const r = await client().why({ kind: "inconsistency" });
    expect(r.conclusion).toBeUndefined();
    expect(r.violations_total).toBeGreaterThanOrEqual(r.violations!.length);
    const c = r.violations![0]!.conclusion;
    if (c.kind !== "Inconsistent" || c.witness.kind !== "DisjointClasses") throw new Error("wrong witness");
    expect(c.witness.class_a).toBe("Beer");
  });

  it("the axiom kinds narrow `sub` to a string, a list or a class expression", async () => {
    mockFetch(shapes);
    const r = await client().why({ kind: "role_edge", subject: "a", property: "t", object: "c" });
    expect(r).toEqual(shapes);
    const [chain, complex] = r.axioms!;
    if (chain!.kind !== "SubObjectPropertyOf" || complex!.kind !== "Complex") throw new Error("wrong kinds");
    expect(chain!.sub).toEqual(["r", "s"]);
    expect(complex!.sub.kind).toBe("Some");
  });

  it("inside a transaction: ?txn=, refused once settled, and no GET form", async () => {
    mockFetch(fixture("why_membership.json"));
    const txn = await client().begin();
    const req: WhyRequest = { kind: "membership", individual: "Heineken", class: "Beer" };
    await txn.why(req);
    expect(calls[1]!.url).toBe("http://oxd.test/why?txn=7");
    expect(calls[1]!.init.method).toBe("POST");
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual(req);
    await txn.rollback();
    const sent = calls.length;
    await expect(txn.why(req)).rejects.toThrow();
    expect(calls).toHaveLength(sent);
    expect("individualWhy" in txn).toBe(false);
  });
});
