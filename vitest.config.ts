import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Integration/contract tests spawn a real oxd-server, seed it, and tear it
    // down — give hooks and cases generous budgets.
    testTimeout: 30_000,
    hookTimeout: 90_000,
    // Each server-backed test file picks its own free port + tmp DB, so files
    // are independent; keep the default file parallelism.
  },
});
