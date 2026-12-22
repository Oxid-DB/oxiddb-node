import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OxidClient } from "../../src/index.js";
import { startServer, type RunningServer } from "../helpers/server.js";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ prepare: "seed" });
});
afterAll(async () => {
  await server?.stop();
});

describe("/export streaming (sdk-00 §4.4c / §8.2 row 6)", () => {
  it("does not apply the overall timeout to the stream — slow drain still completes", async () => {
    // Overall timeout is tiny; chunkTimeout is generous. A correct client
    // suspends the overall budget for the stream and only enforces chunkTimeout,
    // so a deliberately slow consumer (longer than `timeout`) must still finish.
    const db = new OxidClient({ baseUrl: server.url, timeout: 300, chunkTimeout: 5_000 });
    const stream = await db.exportStream();

    let bytes = 0;
    let firstChunk = true;
    for await (const chunk of stream) {
      if (firstChunk) {
        // Stall longer than the 300ms overall timeout before reading on.
        await new Promise((r) => setTimeout(r, 600));
        firstChunk = false;
      }
      bytes += (chunk as Buffer).length;
    }
    expect(bytes).toBeGreaterThan(0);
  });
});
