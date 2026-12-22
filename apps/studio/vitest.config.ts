import { mergeConfig } from "vitest/config";
import { workspaceProject } from "../../vitest.workspace-preset.js";

export default mergeConfig(workspaceProject("studio"), {
  test: {
    globalSetup: ["test/setup/postgres.ts"],
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
