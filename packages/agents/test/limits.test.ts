import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  ClaudeCliRunner,
  CodexCliRunner,
  readAiLimits as collect,
  type Exec,
} from "../src/index.js";

const env = {
  HOME: "home",
  CODEX_HOME: "custom",
  CLAUDE_CONFIG_DIR: "unrelated",
  CLAUDE_CODE_OAUTH_TOKEN: "fixture",
  WORKER_TOKEN: "private",
};
const result = {
  code: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  durationMs: 3,
};
function fixture(minutes = 300): Exec {
  return async (request) => {
    expect(request.timeoutMs).toBeLessThanOrEqual(20000);
    expect(request.env).not.toHaveProperty("WORKER_TOKEN");
    expect(request.env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    if (request.command === "claude") {
      expect(request.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(
        env.CLAUDE_CODE_OAUTH_TOKEN,
      );
      expect(request.args.slice(0, 2)).toEqual(["-p", "/usage"]);
    } else {
      expect(request.env.CODEX_HOME).toBe(env.CODEX_HOME);
      expect(request.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE).toBe("disabled:");
      expect(request.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
      const send = vi.fn();
      const finish = vi.fn();
      request.rpc?.('{"id":1,"result":{}}', send, finish);
      expect(send).toHaveBeenCalledWith(
        expect.stringContaining("account/rateLimits/read"),
      );
      const window = (windowDurationMins: number) => ({
        usedPercent: 36,
        windowDurationMins,
        resetsAt: Math.floor(Date.now() / 1000) + 800,
      });
      request.rpc?.(
        JSON.stringify({
          id: 2,
          result: {
            rateLimits: { primary: window(minutes), secondary: window(10080) },
            account: "private",
          },
        }),
        send,
        finish,
      );
      expect(finish).toHaveBeenCalledOnce();
    }
    return result;
  };
}
function cache(at = Date.now(), used = 17) {
  const row = {
    utilization: used,
    resets_at: new Date(at + 900000).toISOString(),
  };
  return JSON.stringify({
    cachedUsageUtilization: {
      fetchedAtMs: at,
      utilization: { five_hour: row, seven_day: row },
    },
    account: "private",
  });
}
test("TC-5: both windows from the job logins, no other CLI fields", async () => {
  const read = vi.fn(async () => cache());
  const report = await readAiLimits(".", fixture(), env, read);
  expect(read).toHaveBeenCalledWith(join(env.HOME, ".claude.json"));
  expect(report["claude-cli"]?.week.used).toBe(17);
  expect(report["codex-cli"]?.fiveHours.used).toBe(36);
  expect(JSON.stringify(report)).not.toContain("private");
});
test("changed window, stale cache, invalid number, missing credential and timeouts fail closed", async () => {
  const report = await readAiLimits(".", fixture(600), env, async () =>
    cache(Date.now() - 60000),
  );
  expect(report["codex-cli"]).toBeNull();
  expect(report["claude-cli"]).toBeNull();
  for (const raw of [
    () => cache(Date.now(), 101),
    () => "{}",
    () => "not json",
  ]) {
    expect(
      (await readAiLimits(".", fixture(), env, async () => raw()))[
        "claude-cli"
      ],
    ).toBeNull();
  }
  const failed = vi.fn(async () => ({ ...result, timedOut: true }));
  expect(await readAiLimits(".", failed, {})).toMatchObject({
    "claude-cli": null,
    "codex-cli": null,
  });
  expect(failed).toHaveBeenCalledOnce();
  expect((await readAiLimits(".", failed, env))["claude-cli"]).toBeNull();
});

function readAiLimits(
  cwd: string,
  exec: Exec,
  source: NodeJS.ProcessEnv,
  read?: (path: string) => Promise<string>,
) {
  const first = new ClaudeCliRunner(exec);
  const second = new CodexCliRunner(exec);
  return collect(cwd, {
    "claude-cli": { readLimits: () => first.readLimits(cwd, source, read) },
    "codex-cli": { readLimits: () => second.readLimits(cwd, source) },
  });
}
