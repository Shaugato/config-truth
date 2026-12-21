import { defineConfig } from "vitest/config";

// Forge functions run in UTC, so the tests do too: code that reads Jira date-time text sees the same instants here as
// on Forge. Set before any worker starts, so every worker inherits it. UI tests that need a viewer's zone set one.
process.env.TZ = "UTC";

export default defineConfig({
  // .test.tsx suites use React's automatic JSX runtime without a per-file pragma.
  esbuild: { jsx: "automatic" },
  test: {
    include: ["apps/*/test/**/*.test.ts", "apps/*/test/**/*.test.tsx", "tools/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
