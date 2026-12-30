import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Repo root, derived from this file's location (cwd-independent so the suite
 * runs the same from the package dir or the repo root):
 * sdk/oxiddb-nodejs-sdk/test/helpers → up 4 → repo root.
 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
// The shared `_contract/` is a SIBLING of this SDK folder, so the fallback
// resolves in BOTH the engine monorepo (`sdk/_contract`) and the extracted
// `Oxid-DB-SDK` repo (`./_contract`). Env overrides win — `OXD_BINARY` points at
// a downloaded/built `oxd` and `OXD_CONTRACT_DIR` at the copied `_contract/`, so
// the suite runs unchanged after the git-split.
export const OXD_BIN =
  process.env.OXD_BINARY ?? join(REPO_ROOT, "target", "release", "oxd");
export const CONTRACT_DIR =
  process.env.OXD_CONTRACT_DIR ??
  resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "_contract");
export const SEED_SH = join(CONTRACT_DIR, "seed", "seed.sh");

export function assertBinary(): void {
  if (!existsSync(OXD_BIN)) {
    throw new Error(
      `oxd binary not found at ${OXD_BIN}. Build it: cargo build --release -p oxd-cli`,
    );
  }
}

/** Ask the OS for an unused TCP port. */
export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const { port } = addr;
        srv.close(() => res(port));
      } else {
        srv.close(() => rej(new Error("could not determine free port")));
      }
    });
  });
}

export interface RunningServer {
  url: string;
  port: number;
  dbPath: string;
  stop: () => Promise<void>;
}

interface StartOptions {
  /** "init": fresh `init --dim 4` DB. "seed": run seed.sh (beverage ontology + vectors). */
  prepare: "init" | "seed";
  /** Dimensionality for the `init` path. Default 4. */
  dim?: number;
  /**
   * Serve with a durable `--data-dir` (the acid-01 engine) instead of the
   * legacy single-file `--db`. The prepared DB file is copied in as the dir's
   * `oxd.db` checkpoint. Needed by the bundle routes (`POST /backup
   * {format:"bundle"}`, `GET /admin/export`, `POST /admin/import`), which
   * answer `IN_MEMORY_NO_BUNDLE` / 500 (GitHub #406) on a `--db` server.
   */
  durable?: boolean;
}

/** Build the `oxd` argv with `--db` BEFORE the subcommand (it is a non-global arg). */
function oxd(dbPath: string, ...args: string[]): string[] {
  return ["--db", dbPath, ...args];
}

/**
 * Throw when the server runs on the free tier. A server without a valid licence
 * boots and serves `core` up to the free-tier limits, then refuses a paid
 * feature or the 6th collection with a 403, which reads like a client bug. A
 * server that predates the licence has no `mode`.
 */
async function assertLicensed(url: string): Promise<void> {
  const res = await fetch(`${url}/api/v1/instance`);
  if (!res.ok) return;
  const { licence } = (await res.json()) as {
    licence?: { mode?: string; message?: string | null };
  };
  if (licence?.mode !== "free") return;
  throw new Error(
    `the oxd server runs on the free tier: it has no valid licence (${licence.message ?? "no reason given"}). ` +
      `Set OXD_LICENSE_PATH or OXD_LICENSE. With a debug build (OXD_BINARY=target/debug/oxd): ` +
      `export OXD_LICENSE_PATH="$(bash scripts/dev-licence.sh)"`,
  );
}

/**
 * Boot a real oxd-server on a free port over a fresh temp DB, poll `/health`
 * until reachable, and return a handle with a `stop()` that kills the process
 * and removes the temp dir.
 *
 * Polls `/health` (always 200), NOT `/ready` — `/ready` is 503 until the DB is
 * classified, so a fresh DB would never become reachable there.
 */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  assertBinary();
  const dir = mkdtempSync(join(tmpdir(), "oxd-sdk-it-"));
  const dbPath = join(dir, "test.db");

  if (opts.prepare === "seed") {
    execFileSync("bash", [SEED_SH], {
      env: { ...process.env, OXD: OXD_BIN, DB: dbPath },
      stdio: "inherit",
    });
  } else {
    const dim = opts.dim ?? 4;
    execFileSync(OXD_BIN, oxd(dbPath, "init", "--dim", String(dim)), {
      stdio: "inherit",
    });
    // defcoll-03 — a fresh DB ships EMPTY (no forced `default` collection). The
    // init-path integration suites insert into the implicit `default`, so create
    // it here (cosine, matching the historical starter default), mirroring
    // sdk/_contract/seed/seed.sh and examples/_demo_common.sh.
    execFileSync(OXD_BIN, oxd(dbPath, "collection", "create", "default", "--dim", String(dim)), {
      stdio: "inherit",
    });
  }

  const port = await freePort();
  // A durable data dir is the seeded checkpoint copied in as `<dir>/oxd.db`
  // (`Database::open` loads the plain checkpoint when no manifest exists).
  let serveArgs: string[];
  if (opts.durable) {
    const dataDir = join(dir, "data");
    mkdirSync(dataDir);
    copyFileSync(dbPath, join(dataDir, "oxd.db"));
    serveArgs = ["serve", "--data-dir", dataDir, "--bind", `127.0.0.1:${port}`, "--no-ui"];
  } else {
    serveArgs = oxd(dbPath, "serve", "--bind", `127.0.0.1:${port}`, "--no-ui");
  }
  const child: ChildProcess = spawn(OXD_BIN, serveArgs, {
    stdio: ["ignore", "inherit", "inherit"],
  });

  const url = `http://127.0.0.1:${port}`;
  let exited: { code: number | null; signal: string | null } | undefined;
  child.once("exit", (code, signal) => {
    exited = { code, signal };
  });

  // Poll /health for up to ~10s.
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (exited) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`oxd exited early (code=${exited.code}, signal=${exited.signal})`);
    }
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`server did not become healthy within 10s at ${url}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    await assertLicensed(url);
  } catch (e) {
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }

  const stop = async (): Promise<void> => {
    if (!exited) {
      child.kill("SIGTERM");
      const killed = await Promise.race([
        new Promise<boolean>((r) => child.once("exit", () => r(true))),
        new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
      ]);
      if (!killed) child.kill("SIGKILL");
    }
    rmSync(dir, { recursive: true, force: true });
  };

  return { url, port, dbPath, stop };
}
