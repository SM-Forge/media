import { defineConfig } from "vitest/config";
import { ByTime } from "./vitest.shards.js";

// One part of the tests (CI, `--shard`) covers only a part of the code: the
// thresholds are checked where the parts come together (`--merge-reports`).
const part = process.argv.some((a) => a.startsWith("--shard"));

// One run covers every workspace (TRD §3); each workspace also runs alone
// with its own vitest.config.ts. Coverage is collected here, at the root, so
// CI and SonarCloud read a single coverage/ folder.
export default defineConfig({
  test: {
    sequence: { sequencer: ByTime },
    projects: [
      "packages/*",
      "apps/*",
      {
        test: {
          name: "repo",
          include: ["test/**/*.test.ts"],
          exclude: ["test/e2e/**"],
        },
      },
      {
        // Studio and worker together, across the app boundary (only tests may do this).
        resolve: { conditions: ["source"] },
        ssr: { resolve: { conditions: ["source"] } },
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          globalSetup: ["apps/studio/test/setup/services.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["apps/*/src/**", "packages/*/src/**"],
      exclude: ["**/main.{ts,tsx}", "**/*.d.ts"],
      reporter: ["text", "json-summary", "lcov"],
      thresholds: part
        ? undefined
        : {
            // TRD TS-1: the Studio's pure domain logic is fully covered, branches included.
            "apps/studio/src/domain/**": {
              statements: 100,
              branches: 100,
              functions: 100,
              lines: 100,
            },
            // What each step needs: the domain's table, which the pages read too.
            "packages/schema/src/step-order.ts": {
              statements: 100,
              branches: 100,
              functions: 100,
              lines: 100,
            },
          },
    },
  },
});
