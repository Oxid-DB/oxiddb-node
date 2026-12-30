import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OxidClient, OxidHttpError, type LicenseInfo, type LicenseFree, type OxidErrorCode } from "../../src/index.js";

const info: LicenseInfo = {
  "status": "valid",
  "mode": "licensed",
  "fmt": 1,
  "plan": "full",
  "customer": "Acme Hospital",
  "sub": "acme-hospital",
  "env": "production",
  "expires_at": "2027-12-23T00:00:00Z",
  "grace_until": "2028-01-22T00:00:00Z",
  "limits": {
    "max_cores": 8,
    "max_nodes": null,
    "max_entities": 5000000000,
    "max_collections": null,
    "max_users": null
  },
  "features": [
    "users",
    "backup"
  ],
  "jti": "01JG0000000000000000000000",
  "kid": "oxid-2026",
  "source": "/etc/oxid/oxid.license",
  "cluster": {
    "licensed": true,
    "max_voters": 3
  },
  "usage": {
    "cores": null,
    "nodes": null,
    "entities": 12,
    "collections": null,
    "users": null
  },
  "restart_required": false
};
const free: LicenseFree = {
  "status": "missing",
  "mode": "free",
  "expected_path": "/data/oxid.license",
  "limits": {
    "max_cores": 4,
    "max_nodes": 1,
    "max_entities": 100000,
    "max_collections": 5,
    "max_users": 1
  },
  "features": ["core"],
  "cluster": { "licensed": false, "max_voters": null },
  "usage": { "cores": 4, "nodes": null, "entities": 12, "collections": 1, "users": 1 },
  "restart_required": false
};

let calls: { url: string; init: RequestInit }[];

function mockFetch(status: number, body: unknown) {
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit });
    return Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
    );
  });
}

const client = () => new OxidClient({ baseUrl: "http://oxd.test" });

describe("licence", () => {
  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("getLicense: GET, and mode narrows the two bodies", async () => {
    mockFetch(200, info);
    const got = await client().getLicense();
    expect(calls[0]!.url).toBe("http://oxd.test/license");
    expect(calls[0]!.init.method).toBe("GET");
    expect(got).toEqual(info);

    mockFetch(200, free);
    const tier = await client().getLicense();
    if (tier.mode !== "free") throw new Error("expected the free-tier body");
    expect(tier.status).toBe("missing");
    expect(tier.expected_path).toBe("/data/oxid.license");
    expect(tier.limits.max_collections).toBe(5);
    expect(tier.reason).toBeUndefined();
  });

  it("putLicense: PUT, the token verbatim as text", async () => {
    mockFetch(200, info);
    const got = await client().putLicense("aaa.bbb.ccc\n");
    expect(calls[0]!.url).toBe("http://oxd.test/license");
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.body).toBe("aaa.bbb.ccc\n");
    expect(new Headers(calls[0]!.init.headers).get("content-type")).toMatch(/^text\/plain/);
    expect(got.limits.max_entities).toBe(5_000_000_000);
    expect(got.cluster).toEqual({ licensed: true, max_voters: 3 });
  });

  it("a licence 403 is told apart from a permission 403 by code", async () => {
    const refusal = { error: "license_limit_reached", code: "LICENSE_LIMIT_REACHED", limit: "collections", max: 5, current: 5, message: "m", docs: "d" };
    mockFetch(403, refusal);
    const licence = await client().snapshot().catch((e: unknown) => e);
    expect(licence).toBeInstanceOf(OxidHttpError);
    expect(licence).toMatchObject({ status: 403, code: "LICENSE_LIMIT_REACHED" satisfies OxidErrorCode });
    expect(JSON.parse((licence as OxidHttpError).rawBody)).toEqual(refusal);

    mockFetch(403, { error: "requires RunQuery", code: "FORBIDDEN" });
    const permission = await client().snapshot().catch((e: unknown) => e);
    expect(permission).toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("a refused feature carries its code, and names the feature in the body", async () => {
    const refusal = { error: "feature_not_licensed", code: "FEATURE_NOT_LICENSED", feature: "training", message: "m", docs: "d" };
    mockFetch(403, refusal);
    const e = await client().snapshot().catch((e: unknown) => e);
    expect(e).toMatchObject({ status: 403, code: "FEATURE_NOT_LICENSED" satisfies OxidErrorCode });
    expect(JSON.parse((e as OxidHttpError).rawBody)).toEqual(refusal);
  });

  it("a limit reached carries its code, and the figures in the body", async () => {
    const refusal = { error: "license_limit_reached", code: "LICENSE_LIMIT_REACHED", limit: "entities", max: 5, current: 5, message: "m", docs: "d" };
    mockFetch(403, refusal);
    const e = await client().snapshot().catch((e: unknown) => e);
    expect(e).toMatchObject({ status: 403, code: "LICENSE_LIMIT_REACHED" satisfies OxidErrorCode });
    expect(JSON.parse((e as OxidHttpError).rawBody)).toEqual(refusal);
  });

  it.each<[number, OxidErrorCode]>([
    [400, "LICENSE_REFUSED"],
    [409, "LICENSE_SOURCE_ENV"],
    [409, "LICENSE_PATH_NOT_WRITABLE"],
  ])("putLicense refused: %i %s", async (status, code) => {
    mockFetch(status, { error: code.toLowerCase(), code, message: "m", docs: "d" });
    await expect(client().putLicense("x")).rejects.toMatchObject({ status, code });
  });
});
