import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, CONTRACT_DIR, type RunningServer } from "../helpers/server.js";
// Reuse the shared reference comparator + variable-capture helpers
// (sdk-02 reuses, sdk-03 ports them).
import {
  compareBody,
  substitutePath,
  substituteBody,
  extractJsonPath,
} from "../../../_contract/harness/run.js";

interface Scenario {
  id: string;
  request: { method: string; path: string; headers?: Record<string, string>; body?: unknown; raw_body?: string; content_type?: string };
  expect: { status: number; headers?: Record<string, string>; body_match?: Parameters<typeof compareBody>[1] };
  /** Capture response values into the run-wide bag for later `{var}` interpolation (stateful /txn/* family). */
  capture?: Record<string, string>;
}

const scenarios = JSON.parse(
  readFileSync(join(CONTRACT_DIR, "scenarios.json"), "utf8"),
) as Scenario[];

let server: RunningServer;
beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
});
afterAll(async () => {
  await server?.stop();
});

// Run-wide variable bag for the stateful /txn/* scenarios. vitest runs the
// `it.each` cases in a file sequentially and in declaration order, so a value
// captured in one scenario (e.g. a begin's txn_id) is visible to later ones —
// the same contract the reference harness (run.ts) relies on.
const vars: Record<string, unknown> = {};

describe("contract scenarios (sdk/_contract/scenarios.json)", () => {
  it.each(scenarios.map((s) => [s.id, s] as const))("%s", async (_id, s) => {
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

    const res = await fetch(server.url + path, { method: s.request.method, headers, body });
    expect(res.status, `${s.id} status`).toBe(s.expect.status);

    for (const [k, v] of Object.entries(s.expect.headers ?? {})) {
      expect(res.headers.get(k) ?? "", `${s.id} header ${k}`).toContain(v);
    }

    // Parse the body once if either a capture or a comparison needs it.
    let json: unknown;
    if (s.capture || s.expect.body_match) {
      json = JSON.parse(await res.text());
    }
    if (s.capture) {
      for (const [name, jp] of Object.entries(s.capture)) {
        const captured = extractJsonPath(json, jp);
        if (captured === undefined) throw new Error(`${s.id} capture "${name}" (${jp}) resolved to undefined`);
        vars[name] = captured;
      }
    }
    if (s.expect.body_match) {
      const diff = compareBody(json, s.expect.body_match);
      if (diff !== null) throw new Error(`${s.id} body — ${diff}`);
    }
  });
});
