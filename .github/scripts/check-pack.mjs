// Inspect a packed @oxiddb/node tarball before it can be published.
//
//   node check-pack.mjs <path/to/oxiddb-node-X.Y.Z.tgz> [expected-version]
//
// Fails unless:
//   - every file is on the allow-list (dist/**, README.md, LICENSE, NOTICE, package.json)
//   - LICENSE, NOTICE, README.md and both ESM + CJS entry points and typings are present
//   - package.json version matches <expected-version> (when given)
//   - the package resolves and loads via BOTH `require` and `import` from a
//     scratch consumer, and both report SDK_VERSION == package version
//
// Lives under .github/ because that is the only path in this repo that
// survives `make sync` (the SDK sources are generated from the engine).
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tgz = resolve(process.argv[2] ?? "");
const expected = process.argv[3];
if (!process.argv[2]) {
  console.error("usage: check-pack.mjs <tarball> [expected-version]");
  process.exit(2);
}

const fail = (msg) => {
  console.error(`::error::check-pack: ${msg}`);
  process.exitCode = 1;
};

const files = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .map((f) => f.replace(/^package\//, ""));

const allowed = (f) =>
  f.startsWith("dist/") || ["README.md", "LICENSE", "NOTICE", "package.json"].includes(f);
const stray = files.filter((f) => !allowed(f));
if (stray.length) fail(`files outside the allow-list: ${stray.join(", ")}`);

for (const req of [
  "LICENSE",
  "NOTICE",
  "README.md",
  "package.json",
  "dist/esm/index.js",
  "dist/esm/index.d.ts",
  "dist/esm/package.json",
  "dist/cjs/index.js",
  "dist/cjs/index.d.ts",
  "dist/cjs/package.json",
]) {
  if (!files.includes(req)) fail(`missing required file: ${req}`);
}

const pkg = JSON.parse(
  execFileSync("tar", ["-xOzf", tgz, "package/package.json"], { encoding: "utf8" }),
);
if (expected && pkg.version !== expected) {
  fail(`tarball version ${pkg.version} != expected ${expected}`);
}
for (const s of ["preinstall", "install", "postinstall"]) {
  if (pkg.scripts?.[s]) fail(`package declares a consumer-side '${s}' script`);
}

// Smoke-test both module systems from a clean consumer.
const dir = mkdtempSync(join(tmpdir(), "oxd-pack-check-"));
try {
  writeFileSync(join(dir, "package.json"), '{"name":"consumer","private":true}\n');
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", tgz], {
    cwd: dir,
    stdio: "inherit",
  });
  const cjs = execFileSync(
    "node",
    ["-e", "const m=require('@oxiddb/node');if(typeof m.OxidClient!=='function')throw new Error('no OxidClient');process.stdout.write(m.SDK_VERSION)"],
    { cwd: dir, encoding: "utf8" },
  );
  const esm = execFileSync(
    "node",
    ["--input-type=module", "-e", "import {OxidClient,SDK_VERSION} from '@oxiddb/node';if(typeof OxidClient!=='function')throw new Error('no OxidClient');process.stdout.write(SDK_VERSION)"],
    { cwd: dir, encoding: "utf8" },
  );
  if (cjs !== pkg.version) fail(`require(): SDK_VERSION ${cjs} != package ${pkg.version}`);
  if (esm !== pkg.version) fail(`import: SDK_VERSION ${esm} != package ${pkg.version}`);
  console.log(`check-pack: require OK (${cjs}), import OK (${esm})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`check-pack: ${files.length} files, version ${pkg.version}`);
