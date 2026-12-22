import { defineConfig } from "vitest/config";

// One run covers every workspace (TRD §3); each workspace also runs alone
// with its own vitest.config.ts. Coverage is collected here, at the root, so
// CI and SonarCloud read a single coverage/ folder.
export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/*",
      { test: { name: "repo", include: ["test/**/*.test.ts"] } },
    ],
    coverage: {
      provider: "v8",
      include: ["apps/*/src/**", "packages/*/src/**"],
      exclude: ["**/main.ts", "**/*.d.ts"],
      reporter: ["text", "json-summary", "lcov"],
      thresholds: {
        // TRD TS-1: the Studio's pure domain logic is fully covered, branches included.
        "apps/studio/src/domain/**": {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
      },
    },
  },
});
