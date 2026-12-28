import { z } from "zod";
import { describe, expect, test } from "vitest";
import {
  cliEnv,
  cliJsonSchema,
  detectUsageLimit,
  execProcess,
  runWithFallback,
  withSignal,
  type AgentResult,
  type AgentRunner,
  type AgentTask,
} from "../src/index.js";

describe("execProcess", () => {
  test("captures output and exit code", async () => {
    const r = await execProcess({
      command: process.execPath,
      args: [
        "-e",
        "process.stdin.pipe(process.stdout); process.stderr.write('err')",
      ],
      stdin: "hello",
      cwd: process.cwd(),
      timeoutMs: 10_000,
      env: cliEnv(),
    });
    expect(r).toMatchObject({
      code: 0,
      stdout: "hello",
      stderr: "err",
      timedOut: false,
    });
  });
  test("tells each line as it comes, whole, also when a letter is cut in two", async () => {
    const lines: [string, number][] = [];
    const r = await execProcess({
      command: process.execPath,
      args: [
        "-e",
        `const b = Buffer.from("é one\\ntwo\\n");
         process.stdout.write(b.subarray(0, 1));
         setTimeout(() => process.stdout.write(b.subarray(1)), 50);
         setTimeout(() => process.stdout.write("last"), 400);`,
      ],
      stdin: "",
      cwd: process.cwd(),
      timeoutMs: 10_000,
      env: cliEnv(),
      onLine: (line) => lines.push([line, Date.now()]),
    });
    expect(lines.map(([line]) => line)).toEqual(["é one", "two", "last"]);
    expect(r.stdout).toBe("é one\ntwo\nlast");
    expect(lines[2]![1] - lines[0]![1]).toBeGreaterThan(200);
  });
  test("kills the process group on timeout", async () => {
    const r = await execProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      stdin: "",
      cwd: process.cwd(),
      timeoutMs: 300,
      env: cliEnv(),
    });
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(5_000);
  });
  test("an abort kills the command and what it started", async () => {
    const abort = new AbortController();
    const exec = withSignal(execProcess, abort.signal);
    // The grandchild keeps stdout open: only killing the group ends the call.
    const running = exec({
      command: "/bin/sh",
      args: ["-c", "sleep 60 & sleep 60"],
      stdin: "",
      cwd: process.cwd(),
      timeoutMs: 60_000,
      env: cliEnv(),
    });
    setTimeout(() => abort.abort(), 100);
    const r = await running;
    expect(r).toMatchObject({ code: null, timedOut: false });
    expect(r.durationMs).toBeLessThan(5_000);
    await expect(
      exec({
        command: "/bin/sh",
        args: ["-c", "exit 0"],
        stdin: "",
        cwd: process.cwd(),
        timeoutMs: 1_000,
        env: cliEnv(),
      }),
    ).rejects.toThrow(/cancelled before it started/);
  });
  test("rejects when the command does not exist", async () => {
    await expect(
      execProcess({
        command: "/nonexistent/cli",
        args: [],
        stdin: "",
        cwd: process.cwd(),
        timeoutMs: 1000,
        env: cliEnv(),
      }),
    ).rejects.toThrow(/ENOENT/);
  });
});

describe("cliEnv: the CLI gets no secret", () => {
  test("keeps what the CLI needs, drops everything else", () => {
    const env = cliEnv({
      PATH: "/bin",
      HOME: "/home/u",
      WORKER_TOKEN: "x",
      R2_SECRET_ACCESS_KEY: "y",
      DATABASE_URL: "z",
    });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/home/u",
      GIT_CONFIG_COUNT: "0",
      NO_COLOR: "1",
    });
  });
});

describe("cliJsonSchema", () => {
  test("strips keywords strict modes reject and closes every object", () => {
    const schema = z.strictObject({
      title: z.string().min(1).max(60),
      tags: z
        .array(z.string().regex(/^[a-z]+$/))
        .min(1)
        .max(3),
      nested: z.object({
        n: z.number().int().min(0).max(10),
        note: z.string().optional(),
      }),
    });
    const json = cliJsonSchema(schema);
    const text = JSON.stringify(json);
    for (const k of [
      "minLength",
      "maxLength",
      "minItems",
      "maxItems",
      "pattern",
      "minimum",
      "maximum",
      "$schema",
    ])
      expect(text).not.toContain(`"${k}"`);
    const nested = (json.properties as Record<string, Record<string, unknown>>)
      .nested!;
    expect(nested.additionalProperties).toBe(false);
    expect(nested.required).toEqual(["n", "note"]);
  });
});

describe("detectUsageLimit", () => {
  const now = new Date("2027-01-01T10:00:00Z");
  test.each([
    ["Claude AI usage limit reached|1798128000", "2026-12-24T16:00:00.000Z"],
    [
      "You've hit your usage limit. … try again in 2 hours 13 minutes.",
      "2027-01-01T12:13:00.000Z",
    ],
    [
      "You've hit your usage limit, try again in 45 minutes",
      "2027-01-01T10:45:00.000Z",
    ],
    ["weekly limit reached, try again in 3 days", "2027-01-04T10:00:00.000Z"],
    [
      '{"error":{"type":"usage_limit_reached","resets_at":"2027-01-01T15:00:00Z"}}',
      "2027-01-01T15:00:00.000Z",
    ],
  ])("%s", (text, resetsAt) => {
    expect(detectUsageLimit(text, now)).toEqual({ resetsAt });
  });
  test.each(["429 Too Many Requests", "rate_limit_exceeded"])(
    "%s (no reset time)",
    (text) => {
      expect(detectUsageLimit(text, now)).toEqual({});
    },
  );
  test.each([
    ["9:40pm (Europe/Paris)", "2026-12-27T20:40:00.000Z"],
    ["3pm (Europe/Paris)", "2026-12-27T14:00:00.000Z"],
    ["8am (Europe/Paris)", "2026-12-28T07:00:00.000Z"],
    ["Dec 29 at 8am (Europe/Paris)", "2026-12-29T07:00:00.000Z"],
    ["Dec 29, 8am (Europe/Paris)", "2026-12-29T07:00:00.000Z"],
    ["Jan 2 at 12am (UTC)", "2027-01-02T00:00:00.000Z"],
    ["December 29 at 12pm (Asia/Kolkata)", "2026-12-29T06:30:00.000Z"],
  ])("reads Claude's clock: %s", (clock, resetsAt) => {
    const date = new Date("2026-12-27T11:00:00Z");
    expect(
      detectUsageLimit(`weekly limit reached ∙ resets ${clock}`, date),
    ).toEqual({
      resetsAt,
    });
  });
  test("a time with no zone uses the worker's local clock", () => {
    const localNow = new Date(2026, 11, 27, 16);
    expect(
      detectUsageLimit("5-hour limit reached ∙ resets 3pm", localNow),
    ).toEqual({
      resetsAt: new Date(2026, 11, 28, 15).toISOString(),
    });
  });
  test.each([
    ["2027-03-27T15:00:00Z", "8am", "2027-03-28T06:00:00.000Z"],
    ["2027-10-31T00:00:00Z", "2:30am", "2027-10-31T00:30:00.000Z"],
    ["2027-10-31T00:45:00Z", "2:30am", "2027-10-31T01:30:00.000Z"],
  ])("reads Paris clock changes at %s", (instant, clock, resetsAt) => {
    const text = `5-hour limit reached ∙ resets ${clock} (Europe/Paris)`;
    expect(detectUsageLimit(text, new Date(instant))).toEqual({ resetsAt });
  });
  test.each([
    ["2027-03-28T00:00:00Z", "2:30am (Europe/Paris)"],
    ["2026-12-27T11:00:00Z", "Dec 24 at 8am (Europe/Paris)"],
    ["2026-12-27T11:00:00Z", "Nov 31, 8am (UTC)"],
    ["2026-12-27T11:00:00Z", "Unknown 29, 8am (UTC)"],
    ["2026-12-27T11:00:00Z", "3pm (Unknown/Zone)"],
    ["2026-12-27T11:00:00Z", "3pm (Central European Time)"],
    ["2026-12-27T11:00:00Z", "3:65pm"],
    ["2026-12-27T11:00:00Z", "13pm"],
    ["2026-12-27T11:00:00Z", "sometime tomorrow"],
  ])("returns no reset for %s / %s", (instant, clock) => {
    expect(
      detectUsageLimit(
        `weekly limit reached ∙ resets ${clock}`,
        new Date(instant),
      ),
    ).toEqual({});
  });
  test.each(["model not found", "The 'x' model is not supported", ""])(
    "not a limit: %s",
    (text) => {
      expect(detectUsageLimit(text, now)).toBeUndefined();
    },
  );
});

type WithoutAgent<U> = U extends unknown ? Omit<U, "agent"> : never;

describe("runWithFallback (TRD §4.1)", () => {
  const task = {
    kind: "t",
    prompt: "p",
    cwd: "/tmp",
    outputSchema: z.string(),
    timeoutMs: 1,
  } as AgentTask<string>;
  const runner = (
    id: AgentRunner["id"],
    result: WithoutAgent<AgentResult<string>>,
  ): AgentRunner & { runs: number } => {
    const r = {
      id,
      runs: 0,
      async run<T>() {
        r.runs += 1;
        return { ...result, agent: id } as AgentResult<T>;
      },
    };
    return r;
  };

  test("the first agent's result is final when it is not a usage limit", async () => {
    const claude = runner("claude-cli", {
      ok: false,
      reason: "invalid_output",
      detail: "x",
    });
    const codex = runner("codex-cli", { ok: true, output: "y", durationMs: 1 });
    expect(
      await runWithFallback(
        ["claude-cli", "codex-cli"],
        { "claude-cli": claude, "codex-cli": codex },
        task,
      ),
    ).toMatchObject({
      reason: "invalid_output",
    });
    expect(codex.runs).toBe(0);
  });
  test("a usage limit falls back to the next agent, which knows whom it replaces", async () => {
    const claude = runner("claude-cli", { ok: false, reason: "usage_limit" });
    const codex = runner("codex-cli", { ok: true, output: "y", durationMs: 1 });
    const started: unknown[] = [];
    expect(
      await runWithFallback(
        ["claude-cli", "codex-cli"],
        { "claude-cli": claude, "codex-cli": codex },
        { ...task, onAgent: (agent, after) => started.push([agent, after]) },
      ),
    ).toMatchObject({
      ok: true,
      agent: "codex-cli",
    });
    expect(started).toEqual([
      ["claude-cli", undefined],
      ["codex-cli", "claude-cli"],
    ]);
  });
  test("the channel's order is respected", async () => {
    const claude = runner("claude-cli", {
      ok: true,
      output: "c",
      durationMs: 1,
    });
    const codex = runner("codex-cli", { ok: true, output: "x", durationMs: 1 });
    expect(
      await runWithFallback(
        ["codex-cli", "claude-cli"],
        { "claude-cli": claude, "codex-cli": codex },
        task,
      ),
    ).toMatchObject({
      agent: "codex-cli",
    });
  });
  test("all limited: the earliest known reset wins", async () => {
    const claude = runner("claude-cli", {
      ok: false,
      reason: "usage_limit",
      resetsAt: "2027-01-01T15:00:00.000Z",
    });
    const codex = runner("codex-cli", {
      ok: false,
      reason: "usage_limit",
      resetsAt: "2027-01-01T12:00:00.000Z",
    });
    expect(
      await runWithFallback(
        ["claude-cli", "codex-cli"],
        { "claude-cli": claude, "codex-cli": codex },
        task,
      ),
    ).toEqual({
      ok: false,
      reason: "usage_limit",
      agent: "codex-cli",
      resetsAt: "2027-01-01T12:00:00.000Z",
    });
  });
  test("all limited, no reset time known", async () => {
    const claude = runner("claude-cli", { ok: false, reason: "usage_limit" });
    expect(
      await runWithFallback(["claude-cli"], { "claude-cli": claude }, task),
    ).toEqual({
      ok: false,
      reason: "usage_limit",
      agent: "claude-cli",
    });
  });
  test("no runner for the channel's agents", async () => {
    expect(await runWithFallback(["codex-cli"], {}, task)).toMatchObject({
      ok: false,
      reason: "error",
    });
    expect(await runWithFallback([], {}, task)).toMatchObject({
      ok: false,
      reason: "error",
      agent: "claude-cli",
    });
  });
});

test("TC-5: a local RPC answers one line at a time and closes on reply", async () => {
  const result = await execProcess({
    command: process.execPath,
    args: ["-e", "process.stdin.pipe(process.stdout)"],
    env: cliEnv(),
    cwd: process.cwd(),
    timeoutMs: 10000,
    stdin: "first\n",
    rpc(line, send, finish) {
      if (line === "first") send("second\n");
      else finish();
    },
  });
  expect(result).toMatchObject({ timedOut: false, stdout: "first\nsecond\n" });
});
