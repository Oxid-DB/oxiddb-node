// Dual-package marker fixup.
//
// The package root declares "type": "module", so every emitted `.js` is ESM by
// default. The CJS build in dist/cjs must be re-tagged as CommonJS, and we tag
// dist/esm explicitly for symmetry. This lets the `exports` map's
// import → dist/esm and require → dist/cjs both resolve correctly under Node.
import { writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const targets = [
  ["dist/cjs", '{\n  "type": "commonjs"\n}\n'],
  ["dist/esm", '{\n  "type": "module"\n}\n'],
];

for (const [dir, contents] of targets) {
  const abs = join(root, dir);
  if (!existsSync(abs)) {
    console.error(`postbuild: expected ${dir} to exist (did tsc run?)`);
    process.exit(1);
  }
  writeFileSync(join(abs, "package.json"), contents);
}
console.log("postbuild: wrote dist/{cjs,esm}/package.json type markers");
