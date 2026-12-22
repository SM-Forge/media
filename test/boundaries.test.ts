import { ESLint } from "eslint";
import { describe, expect, test } from "vitest";

// R0-02: a deliberate boundary violation must fail lint (TRD §3).
const eslint = new ESLint({ cwd: new URL("..", import.meta.url).pathname });

async function restrictedImportErrors(filePath: string, importPath: string) {
  const code = `import { x } from "${importPath}";\nexport const y = x;\n`;
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter(
    (m) => m.ruleId === "no-restricted-imports",
  );
}

describe("violations fail lint", () => {
  test.each([
    ["packages/schema/src/v.ts", "@media/studio"],
    ["packages/agents/src/v.ts", "../../../apps/worker/src/index.js"],
    ["packages/scenes/src/v.ts", "@media/worker"],
    ["apps/worker/src/v.ts", "@media/studio"],
    ["apps/worker/src/v.ts", "../../studio/src/app.js"],
    ["apps/studio/src/v.ts", "@media/worker"],
    ["apps/studio/src/v.ts", "../../../spikes/t4/render.js"],
    ["apps/studio/src/web/v.tsx", "../db/client.js"],
    ["apps/studio/src/web/v.tsx", "node:fs"],
    ["apps/studio/src/web/v.tsx", "drizzle-orm"],
    ["apps/studio/src/web/v.tsx", "@media/worker"],
  ])("%s importing %s", async (file, imported) => {
    expect(await restrictedImportErrors(file, imported)).toHaveLength(1);
  });
});

describe("allowed imports pass", () => {
  test.each([
    ["apps/worker/src/v.ts", "@media/agents"],
    ["apps/studio/src/v.ts", "@media/schema"],
    ["packages/agents/src/v.ts", "@media/schema"],
    ["apps/studio/src/web/v.tsx", "@media/schema"],
    ["apps/studio/src/web/v.tsx", "./api.js"],
    ["apps/studio/src/web/v.tsx", "@tanstack/react-router"],
  ])("%s importing %s", async (file, imported) => {
    expect(await restrictedImportErrors(file, imported)).toHaveLength(0);
  });
});
