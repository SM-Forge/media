import { z } from "zod";
import { replay } from "./helpers.js";
import { expect, test, vi } from "vitest";
import { ClaudeCliRunner, CodexCliRunner, type Exec } from "../src/index.js";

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
    return result;
  };
}
test("TC-5: Codex uses the job home with pipes and no terminal. Changed windows fail closed", async () => {
  const reading = await new CodexCliRunner(fixture()).readLimits(".", env);
  expect(reading?.fiveHours.used).toBe(36);
  expect(JSON.stringify(reading)).not.toContain("private");
  const fallback = new CodexCliRunner(async (request) => {
    expect(request.env.HOME).toBe("home");
    expect(request.env).not.toHaveProperty("CODEX_HOME");
    expect(request.env).not.toHaveProperty("TERM");
    return { ...result, timedOut: true };
  });
  expect(await fallback.readLimits(".", { HOME: "home" })).toBeNull();
  await expect(
    new CodexCliRunner(fixture(600)).readLimits(".", env),
  ).rejects.toThrow();
});
const task = {
  kind: "fixture",
  prompt: "fixture",
  cwd: ".",
  timeoutMs: 1000,
  outputSchema: z.object({ ok: z.boolean() }),
};
const reset = Math.floor(Date.now() / 1000) + 1800;
const window = (utilization: number) => ({
  utilization,
  resetsAt: reset,
  status: "allowed",
});
const event = (unifiedWindows?: unknown) =>
  JSON.stringify({
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      rateLimitType: "five_hour",
      resetsAt: reset,
      unifiedWindows,
    },
  });
const valid = (value: number) =>
  event({ five_hour: window(value), seven_day: window(0.06) });
const success = JSON.stringify({
  type: "result",
  structured_output: { ok: true },
});
test.each([0, 1])(
  "Claude reports the last valid event once, even on exit %i",
  async (code) => {
    const exec = replay({
      ...result,
      code,
      stdout: [valid(0.13), valid(0.29), event(), success].join("\n"),
    });
    const runner = new ClaudeCliRunner(exec);
    const observe = vi.fn();
    runner.onLimits = observe;
    expect((await runner.run(task)).ok).toBe(code === 0);
    expect(observe).toHaveBeenCalledExactlyOnceWith({
      at: expect.any(Number),
      fiveHours: { used: 29, reset: reset * 1000 },
      week: { used: 6, reset: reset * 1000 },
    });
    await runner.probe(".");
    expect(exec.calls).toHaveLength(1);
  },
);
test.each([
  "",
  event(),
  valid(1.01),
  valid(-0.02),
  event({ five_hour: window(0.3) }),
  event({ seven_day: window(0.1) }),
])("missing or malformed windows yield no reading %#", async (raw) => {
  const runner = new ClaudeCliRunner(replay({ ...result, stdout: raw }));
  const observe = vi.fn();
  runner.onLimits = observe;
  await runner.run(task);
  expect(observe).toHaveBeenCalledExactlyOnceWith(null);
});
test("only one short tool-free probe even without an event", async () => {
  const exec = replay(result);
  const runner = new ClaudeCliRunner(exec);
  await Promise.all([runner.probe("."), runner.probe(".")]);
  await runner.probe(".");
  expect(exec.calls).toHaveLength(1);
  const call = exec.calls[0]!;
  expect(call.args).toEqual(
    expect.arrayContaining([
      "--model",
      "claude-haiku-5-5",
      "stream-json",
      "--verbose",
    ]),
  );
  expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
  expect(call.stdin.split(/\s+/)).toHaveLength(1);
  expect(call.timeoutMs).toBeLessThanOrEqual(15000);
});
test("a known rejection prevents probes even without windows", async () => {
  const exec = replay({
    ...result,
    code: 1,
    stderr: "You've hit your limit",
    stdout: JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: reset },
    }),
  });
  const runner = new ClaudeCliRunner(exec);
  await runner.run(task);
  await runner.probe(".");
  expect(exec.calls).toHaveLength(1);
});
