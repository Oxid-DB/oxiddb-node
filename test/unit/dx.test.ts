import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OxidClient, OxidHttpError } from "../../src/index.js";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

let calls: Captured[];

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(response: () => Response = () => json({ ok: true })) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const i = (init ?? {}) as RequestInit;
    calls.push({
      url: String(url),
      method: i.method ?? "GET",
      headers: (i.headers ?? {}) as Record<string, string>,
      body: typeof i.body === "string" ? i.body : undefined,
    });
    return Promise.resolve(response());
  });
}

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  vi.restoreAllMocks();
});

const client = (cfg = {}) => new OxidClient({ baseUrl: "http://oxd.test", ...cfg });

describe("upsertEntity (POST /entities)", () => {
  it("sends the classes/properties/vector body verbatim and parses success", async () => {
    mockFetch(() =>
      json({
        ok: true,
        iri: "Heineken",
        asserted: { classes: 2, properties: 1, vector: true },
      }),
    );
    const res = await client().upsertEntity({
      iri: "Heineken",
      classes: ["Beer", "Lager"],
      properties: [{ property: "abv", kind: "data", value: 5 }],
      vector: { text: "a pale lager", collection: "beer_vecs" },
    });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/entities" });
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "Heineken",
      classes: ["Beer", "Lager"],
      properties: [{ property: "abv", kind: "data", value: 5 }],
      vector: { text: "a pale lager", collection: "beer_vecs" },
    });
    if (res.ok) {
      expect(res.iri).toBe("Heineken");
      expect(res.asserted).toEqual({ classes: 2, properties: 1, vector: true });
    } else {
      throw new Error("expected ok:true");
    }
  });

  it("forwards gate:true and parses a gate rejection (HTTP 200, ok:false)", async () => {
    mockFetch(() =>
      json({
        ok: false,
        committed: false,
        consistent: false,
        coherent: true,
        // ⚠️ apidx-11b — this mock used to send `violations: 1`, a body the server never
        // sends, and the assertion below pinned it. That is how `violations: number`
        // survived in four SDKs: the only coverage was a mock agreeing with the wrong
        // model. Copied verbatim from a live gate rejection.
        violations: [
          {
            individual: "Heineken",
            class_a: "Beer",
            class_b: "Wine",
            reason: "individual belongs to two disjoint classes",
          },
        ],
        unsatisfiable: ["Beer"],
      }),
    );
    const res = await client().upsertEntity({
      iri: "Heineken",
      classes: ["Beer", "Wine"],
      gate: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "Heineken",
      classes: ["Beer", "Wine"],
      gate: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.committed).toBe(false);
      expect(res.consistent).toBe(false);
      expect(res.violations).toHaveLength(1);
      expect(res.violations[0]).toEqual({
        individual: "Heineken",
        class_a: "Beer",
        class_b: "Wine",
        reason: "individual belongs to two disjoint classes",
      });
      expect(res.unsatisfiable).toEqual(["Beer"]);
    }
  });

  it("forwards require_refs under its WIRE key, and omits it when unset", async () => {
    // #1231 — the field is `require_refs`, not `requireRefs`. Every multi-word
    // wire field in this SDK is snake_case VERBATIM (`results_truncated`,
    // `store_inline`, `auto_type`) and the transport does no case conversion, so a
    // camelCase name would reach the server as `requireRefs` and be refused by
    // `deny_unknown_fields` with a 400 UNKNOWN_FIELD. This test pins that the body
    // goes out verbatim; `tsc --noEmit` is what pins the property NAME, so the two
    // checks are needed together.
    mockFetch(() => json({ ok: true, iri: "Duvel", asserted: { classes: 1, properties: 1, vector: false } }));
    await client().upsertEntity({
      iri: "Duvel",
      classes: ["Beer"],
      properties: [{ property: "brewedBy", kind: "object", value: "Moortgat" }],
      require_refs: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "Duvel",
      classes: ["Beer"],
      properties: [{ property: "brewedBy", kind: "object", value: "Moortgat" }],
      require_refs: true,
    });

    // Unset must be ABSENT, not `false` — the server's default is open-world, and
    // an explicit `false` would be a different (if equivalent) request body.
    calls.length = 0;
    mockFetch(() => json({ ok: true, iri: "Duvel", asserted: { classes: 1, properties: 0, vector: false } }));
    await client().upsertEntity({ iri: "Duvel", classes: ["Beer"] });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ iri: "Duvel", classes: ["Beer"] });
  });

  // #1232 — `resulting_classes`: the merge made visible at the call site.
  //
  // `POST /entities` MERGES on an IRI that already exists and the reply was
  // byte-identical under merge and replace, so a caller could not see that an
  // edit had left the individual in two classes at once. The request flag and the
  // response key share one snake_case name and the transport does no case
  // conversion — `resultingClasses` would reach the server verbatim and be
  // refused by `deny_unknown_fields`.
  it("forwards resulting_classes under its WIRE key and decodes the MERGED set", async () => {
    mockFetch(() =>
      json({
        ok: true,
        iri: "urn:probe#e1",
        asserted: { classes: 1, properties: 0, vector: false },
        // The server asserted ONE class and answers TWO: that disagreement is
        // the whole feature. A mock echoing the request's own `classes` back
        // would pass under replace semantics too and pin nothing.
        resulting_classes: ["urn:probe#Candidate", "urn:probe#Risky"],
      }),
    );
    const res = await client().upsertEntity({
      iri: "urn:probe#e1",
      classes: ["urn:probe#Risky"],
      resulting_classes: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "urn:probe#e1",
      classes: ["urn:probe#Risky"],
      resulting_classes: true,
    });
    if (res.ok) {
      expect(res.resulting_classes).toEqual(["urn:probe#Candidate", "urn:probe#Risky"]);
      expect(res.asserted.classes).toBe(1);
    } else {
      throw new Error("expected ok:true");
    }

    // Unset must be ABSENT on the wire, not `false`, and the response key is then
    // `undefined` — the server emits no key at all.
    calls.length = 0;
    mockFetch(() =>
      json({ ok: true, iri: "urn:probe#e1", asserted: { classes: 1, properties: 0, vector: false } }),
    );
    const plain = await client().upsertEntity({ iri: "urn:probe#e1", classes: ["urn:probe#Risky"] });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "urn:probe#e1",
      classes: ["urn:probe#Risky"],
    });
    if (plain.ok) {
      expect(plain.resulting_classes).toBeUndefined();
    } else {
      throw new Error("expected ok:true");
    }
  });

  // #1465 / schema-06 — `vectors[]` + `embed`: the two fields `POST /entities`
  // has accepted since 0.9.19 that no SDK exposed until this test's change.
  //
  // The transport does no case conversion, so the DECLARATION is the wire key:
  // `vectors` / `embed`, and per target `collection` / `values` / `text`
  // verbatim. A camelCase spelling would reach the server unchanged and be
  // refused by `deny_unknown_fields`. The two targets are deliberately one
  // `values`-form and one `text`-form — that is the branch the server's own
  // multi-target resolver takes per entry — and `embed` is `"off"`, which is
  // the legal token (NOT `"none"`; see `crate::declared_embed::EmbedMode`).
  //
  // ⚠️ TypeScript erases at runtime, so the body assertion below would pass on
  // its own against a `dx.ts` that declared neither field. The A/B that makes
  // this non-vacuous is `npm run typecheck:test`: deleting `vectors` / `embed`
  // from `EntityUpsertRequest` is TS2353 on the request literal, and deleting
  // `EntityAsserted.vectors` / the response's `warnings` is TS2339 below.
  it("forwards vectors[] and embed under their WIRE keys and decodes asserted.vectors", async () => {
    mockFetch(() =>
      json({
        ok: true,
        iri: "urn:probe#mv",
        // `asserted.vectors` is a collection -> outcome MAP, present only
        // because the request carried a `vectors` key. `declared` is the arm the
        // schema asked for rather than the caller.
        asserted: {
          classes: 1,
          properties: 0,
          vector: false,
          vectors: { narrow: "values", wide: "text", declared_only: "declared" },
        },
        warnings: ["a declared embedding for `missing` was skipped: no embedder"],
      }),
    );
    const res = await client().upsertEntity({
      iri: "urn:probe#mv",
      classes: ["urn:probe#Doc"],
      vectors: [
        { collection: "narrow", values: [0.1, 0.2, 0.3, 0.4] },
        { collection: "wide", text: "embed me server-side" },
      ],
      embed: "off",
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "urn:probe#mv",
      classes: ["urn:probe#Doc"],
      vectors: [
        { collection: "narrow", values: [0.1, 0.2, 0.3, 0.4] },
        { collection: "wide", text: "embed me server-side" },
      ],
      embed: "off",
    });
    if (res.ok) {
      expect(res.asserted.vectors).toEqual({
        narrow: "values",
        wide: "text",
        declared_only: "declared",
      });
      expect(res.warnings).toEqual([
        "a declared embedding for `missing` was skipped: no embedder",
      ]);
    } else {
      throw new Error("expected ok:true");
    }

    // Neither key is sent when the caller sets neither, and the server then
    // emits no `asserted.vectors` / `warnings` at all — the conditionality that
    // keeps every pre-schema-06 response byte-identical.
    calls.length = 0;
    mockFetch(() =>
      json({ ok: true, iri: "urn:probe#mv", asserted: { classes: 1, properties: 0, vector: false } }),
    );
    const plain = await client().upsertEntity({ iri: "urn:probe#mv", classes: ["urn:probe#Doc"] });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      iri: "urn:probe#mv",
      classes: ["urn:probe#Doc"],
    });
    if (plain.ok) {
      expect(plain.asserted.vectors).toBeUndefined();
      expect(plain.warnings).toBeUndefined();
    } else {
      throw new Error("expected ok:true");
    }
  });

  // #1465 — `vectors` is honoured PER ROW on `POST /entities/batch` (unlike
  // `resulting_classes`, which that door refuses with a 400 naming the row, and
  // unlike `gate` / `require_refs`, which it ignores there). Both SDKs reuse
  // `EntityUpsertRequest` as the batch element type, so the batch door inherits
  // the fields — this pins that the inherited keys actually reach the wire.
  it("carries per-row vectors[]/embed on the batch door", async () => {
    mockFetch(() =>
      json({
        ok: true,
        inserted: 1,
        errors: [],
        results: [{ index: 0, iri: "urn:probe#mv", ok: true }],
        results_truncated: false,
        warnings: ["entities[0]: a declared embedding was skipped: no embedder"],
      }),
    );
    const res = await client().upsertEntities({
      entities: [
        {
          iri: "urn:probe#mv",
          classes: ["urn:probe#Doc"],
          vectors: [{ collection: "narrow", values: [0.1, 0.2, 0.3, 0.4] }],
          embed: "off",
        },
      ],
      atomic: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      entities: [
        {
          iri: "urn:probe#mv",
          classes: ["urn:probe#Doc"],
          vectors: [{ collection: "narrow", values: [0.1, 0.2, 0.3, 0.4] }],
          embed: "off",
        },
      ],
      atomic: true,
    });
    if ("results" in res) {
      expect(res.warnings).toEqual([
        "entities[0]: a declared embedding was skipped: no embedder",
      ]);
    } else {
      throw new Error("expected the best-effort batch shape");
    }
  });

  it("carries committed:true on a gated commit", async () => {
    mockFetch(() =>
      json({
        ok: true,
        iri: "Heineken",
        asserted: { classes: 1, properties: 0, vector: false },
        committed: true,
      }),
    );
    const res = await client().upsertEntity({ iri: "Heineken", classes: ["Beer"], gate: true });
    if (res.ok) {
      expect(res.committed).toBe(true);
    } else {
      throw new Error("expected ok:true");
    }
  });
});

describe("upsertEntities (POST /entities/batch)", () => {
  it("best-effort: sends entities + parses counts/results/results_truncated", async () => {
    mockFetch(() =>
      json({
        ok: true,
        inserted: 2,
        errors: [],
        results: [
          { index: 0, iri: "A", ok: true },
          { index: 1, iri: "B", ok: true },
        ],
        results_truncated: false,
      }),
    );
    const res = await client().upsertEntities({
      entities: [
        { iri: "A", classes: ["Beer"] },
        { iri: "B", classes: ["Beer"] },
      ],
    });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/entities/batch" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      entities: [
        { iri: "A", classes: ["Beer"] },
        { iri: "B", classes: ["Beer"] },
      ],
    });
    if ("results" in res) {
      expect(res.inserted).toBe(2);
      expect(res.results).toHaveLength(2);
      expect(res.results[0]).toEqual({ index: 0, iri: "A", ok: true });
      expect(res.results_truncated).toBe(false);
    } else {
      throw new Error("expected best-effort shape");
    }
  });

  it("forwards atomic + gate and parses an atomic gate rejection", async () => {
    mockFetch(() =>
      json({
        ok: false,
        committed: false,
        consistent: false,
        coherent: true,
        // Two clashes, as a LIST — see the single-entity test above (apidx-11b).
        violations: [
          {
            individual: "A",
            class_a: "Beer",
            class_b: "Wine",
            reason: "individual belongs to two disjoint classes",
          },
          {
            individual: "B",
            class_a: "Beer",
            class_b: "Wine",
            reason: "individual belongs to two disjoint classes",
          },
        ],
        unsatisfiable: [],
      }),
    );
    const res = await client().upsertEntities({
      entities: [{ iri: "A", classes: ["Beer", "Wine"] }],
      atomic: true,
      gate: true,
    });
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      entities: [{ iri: "A", classes: ["Beer", "Wine"] }],
      atomic: true,
      gate: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok && "committed" in res) {
      expect(res.committed).toBe(false);
      expect(res.violations).toHaveLength(2);
      expect(
        res.violations.map((v) => ("individual" in v ? v.individual : undefined)),
      ).toEqual(["A", "B"]);
    } else {
      throw new Error("expected atomic rejection shape");
    }
  });

  it("reports a per-entity error in best-effort mode", async () => {
    mockFetch(() =>
      json({
        ok: false,
        inserted: 1,
        errors: ["B: bad class"],
        results: [
          { index: 0, iri: "A", ok: true },
          { index: 1, iri: "B", ok: false, error: "bad class" },
        ],
        results_truncated: false,
      }),
    );
    const res = await client().upsertEntities({
      entities: [
        { iri: "A", classes: ["Beer"] },
        { iri: "B", classes: ["Nope"] },
      ],
    });
    if ("results" in res) {
      expect(res.ok).toBe(false);
      expect(res.errors).toEqual(["B: bad class"]);
      expect(res.results[1]).toEqual({ index: 1, iri: "B", ok: false, error: "bad class" });
    } else {
      throw new Error("expected best-effort shape");
    }
  });
});

describe("provisionCollection (POST /collections/_provision)", () => {
  it("sends the vector + binding body and parses the provisioned names", async () => {
    mockFetch(() => json({ ok: true, vector_collection: "beer_vecs", binding: "beers" }));
    const res = await client().provisionCollection({
      vector: { name: "beer_vecs", dimensions: 384, metric: "cosine", quantization: "sq8" },
      binding: {
        document_collection: "beers",
        class: "Beer",
        field_mappings: [
          {
            field: "description",
            property: "hasDescription",
            type: { kind: "vector_property", collection: "beer_vecs", store_inline: false },
          },
        ],
        auto_type: true,
        embed: { text_field: "description", target_collection: "beer_vecs" },
      },
    });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/collections/_provision" });
    const body = JSON.parse(calls[0]!.body!);
    expect(body.vector).toEqual({
      name: "beer_vecs",
      dimensions: 384,
      metric: "cosine",
      quantization: "sq8",
    });
    expect(body.binding.document_collection).toBe("beers");
    expect(body.binding.class).toBe("Beer");
    expect(body.binding.field_mappings[0].type).toEqual({
      kind: "vector_property",
      collection: "beer_vecs",
      store_inline: false,
    });
    expect(res.vector_collection).toBe("beer_vecs");
    expect(res.binding).toBe("beers");
  });

  it("allows a vector-only provision (binding null in the response)", async () => {
    mockFetch(() => json({ ok: true, vector_collection: "vecs", binding: null }));
    const res = await client().provisionCollection({ vector: { name: "vecs", dimensions: 8 } });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ vector: { name: "vecs", dimensions: 8 } });
    expect(res.binding).toBeNull();
  });

  it("surfaces a 409 shape conflict as OxidHttpError with the server code", async () => {
    mockFetch(() =>
      json({ error: "collection shape differs", code: "COLLECTION_SHAPE_CONFLICT" }, 409),
    );
    await expect(
      client().provisionCollection({ vector: { name: "vecs", dimensions: 8 } }),
    ).rejects.toMatchObject({ status: 409, code: "COLLECTION_SHAPE_CONFLICT" });
    // And it is the SDK's normal HTTP error type.
    const err = await client()
      .provisionCollection({ vector: { name: "vecs", dimensions: 8 } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(OxidHttpError);
  });
});

describe("equivalent axiom (POST /actions/add-axiom)", () => {
  it("addAxiom: accepts kind:'equivalent' with a/b", async () => {
    mockFetch(() => json({ committed: true, provenance: { client_txn: null, action: "add_axiom" } }));
    await client().addAxiom({ kind: "equivalent", a: "Lager", b: "PaleLager" });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/actions/add-axiom" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ kind: "equivalent", a: "Lager", b: "PaleLager" });
  });

  it("addEquivalent: convenience posts the equivalent kind", async () => {
    mockFetch(() => json({ committed: true, provenance: { client_txn: null, action: "add_axiom" } }));
    const res = await client().addEquivalent("Lager", "PaleLager");
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/actions/add-axiom" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ kind: "equivalent", a: "Lager", b: "PaleLager" });
    expect(res.committed).toBe(true);
  });

  it("addEquivalent: parses a gate rejection (committed:false + verdict)", async () => {
    mockFetch(() =>
      json({
        committed: false,
        provenance: { client_txn: null, action: "add_axiom" },
        consistent: false,
        coherent: true,
        violations: [{ individual: "x", class_a: "Beer", class_b: "Wine", reason: "disjoint" }],
        unsatisfiable: [],
      }),
    );
    const res = await client().addEquivalent("Beer", "Wine");
    expect(res.committed).toBe(false);
    if (!res.committed) {
      expect(res.consistent).toBe(false);
      const witness = res.violations?.[0];
      expect(witness && "class_a" in witness ? witness.class_a : undefined).toBe("Beer");
    }
  });
});

describe("additive response fields on existing methods", () => {
  it("classify: parses violation_witnesses alongside the integer violations count", async () => {
    mockFetch(() =>
      json({
        ok: true,
        consistent: false,
        violations: 1,
        violation_witnesses: [
          { individual: "Heineken", class_a: "Beer", class_b: "Wine", reason: "disjoint" },
        ],
      }),
    );
    const res = await client().classify();
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/classify" });
    expect(res.violations).toBe(1);
    expect(res.violation_witnesses).toHaveLength(1);
    expect(res.violation_witnesses![0]).toEqual({
      individual: "Heineken",
      class_a: "Beer",
      class_b: "Wine",
      reason: "disjoint",
    });
  });

  it("insertBatch: parses results + results_truncated when present", async () => {
    mockFetch(() =>
      json({
        ok: true,
        inserted: 1,
        errors: [],
        results: [{ index: 0, iri: "Heineken", ok: true }],
        results_truncated: false,
      }),
    );
    const res = await client().insertBatch({
      entities: [{ iri: "Heineken", class: "Beer" }],
    });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/insert/batch" });
    expect(res.results).toEqual([{ index: 0, iri: "Heineken", ok: true }]);
    expect(res.results_truncated).toBe(false);
  });

  it("insertBatch: still parses older servers that omit results", async () => {
    mockFetch(() => json({ ok: true, inserted: 1, errors: [] }));
    const res = await client().insertBatch({ entities: [{ iri: "Heineken", class: "Beer" }] });
    expect(res.inserted).toBe(1);
    expect(res.results).toBeUndefined();
  });

  it("bulkInsertDocuments: parses results + results_truncated", async () => {
    mockFetch(() =>
      json({
        ok: true,
        collection: "beers",
        inserted: 2,
        upserts: 0,
        indexes_built: 1,
        results: [
          { index: 0, iri: "beers#1", ok: true },
          { index: 1, iri: "beers#2", ok: true },
        ],
        results_truncated: false,
      }),
    );
    const res = await client().bulkInsertDocuments("beers", [{ a: 1 }, { a: 2 }]);
    expect(calls[0]!.url).toBe("http://oxd.test/documents/beers/_bulk");
    expect(res.results).toHaveLength(2);
    expect(res.results![0]).toEqual({ index: 0, iri: "beers#1", ok: true });
    expect(res.results_truncated).toBe(false);
  });

  it("insert: accepts the iri + classes aliases", async () => {
    mockFetch();
    await client().insert({ iri: "Heineken", classes: ["Beer", "Lager"] });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://oxd.test/insert" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ iri: "Heineken", classes: ["Beer", "Lager"] });
  });

  it("insert: existing individual + class spelling still works", async () => {
    mockFetch();
    await client().insert({ individual: "Heineken", class: "Beer" });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ individual: "Heineken", class: "Beer" });
  });
});
