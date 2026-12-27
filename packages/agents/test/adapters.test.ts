import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { describe, expect, test, vi } from "vitest";
import {
  ClaudeCliRunner,
  CodexCliRunner,
  claudeActivity,
  cliEnv,
  codexActivity,
  runWithFallback,
  type AgentActivity,
  type AgentTask,
} from "../src/index.js";
import { fixture, replay } from "./helpers.js";

const schema = z.strictObject({ word: z.string(), letters: z.number().int() });
const task = (
  overrides: Partial<AgentTask<z.infer<typeof schema>>> = {},
): AgentTask<z.infer<typeof schema>> => ({
  kind: "fixture",
  prompt: "PROMPT-TEXT",
  cwd: mkdtempSync(join(tmpdir(), "agents-")),
  outputSchema: schema,
  timeoutMs: 60_000,
  ...overrides,
});

const runners = {
  claude: (exec: ReturnType<typeof replay>) => new ClaudeCliRunner(exec),
  codex: (exec: ReturnType<typeof replay>) => new CodexCliRunner(exec),
};

describe.each(["claude", "codex"] as const)(
  "%s adapter, recorded outputs",
  (agent) => {
    const id = `${agent}-cli`;

    test("success: the structured output validates", async () => {
      const exec = replay(`${agent}/success.json`);
      const result = await runners[agent](exec).run(task());
      expect(result).toEqual({
        ok: true,
        output: { word: "git", letters: 3 },
        agent: id,
        durationMs: expect.any(Number),
      });
      // The prompt goes through stdin, never in the arguments (TRD §4.1), and no secret reaches the CLI.
      const call = exec.calls[0]!;
      expect(call.stdin).toBe("PROMPT-TEXT");
      expect(call.args.join(" ")).not.toContain("PROMPT-TEXT");
      expect(Object.keys(call.env).sort()).toEqual(
        Object.keys(cliEnv()).sort(),
      );
    });

    test("invalid output: valid JSON that fails the full Zod schema", async () => {
      const strict = z.strictObject({
        word: z.string(),
        letters: z.number().int().min(5),
      });
      const result = await runners[agent](replay(`${agent}/success.json`)).run({
        ...task(),
        outputSchema: strict,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid_output",
        agent: id,
      });
      expect(
        result.ok === false && "detail" in result && result.detail,
      ).toMatch(/letters/);
    });

    test("error: the CLI's own error is reported", async () => {
      const result = await runners[agent](
        replay(`${agent}/bad-model.json`),
      ).run(task());
      expect(result).toMatchObject({ ok: false, reason: "error", agent: id });
      expect(
        result.ok === false && "detail" in result && result.detail,
      ).toMatch(/no-such-model/);
    });

    test("timeout", async () => {
      const timedOut = {
        ...fixture(`${agent}/success.json`),
        stdout: "",
        timedOut: true,
        code: null,
        lastMessage: null,
      };
      const result = await runners[agent](replay(timedOut)).run(
        task({ timeoutMs: 1234 }),
      );
      expect(result).toEqual({
        ok: false,
        reason: "timeout",
        agent: id,
        detail: "no result after 1234 ms",
      });
    });

    test("a CLI that cannot start is an error", async () => {
      const broken = Object.assign(
        async () => Promise.reject(new Error("spawn ENOENT")),
        { calls: [] },
      );
      const result = await runners[agent](broken).run(task());
      expect(result).toMatchObject({
        ok: false,
        reason: "error",
        detail: expect.stringMatching(/ENOENT/),
      });
    });

    test("output that is not JSON at all", async () => {
      const garbage = {
        ...fixture(`${agent}/success.json`),
        stdout: "Segmentation fault",
        code: 139,
        lastMessage: null,
      };
      const result = await runners[agent](replay(garbage)).run(task());
      expect(result).toMatchObject({ ok: false, reason: "error", agent: id });
    });
  },
);

describe("what a run took of the limits (V12-28)", () => {
  const withUsage = (
    agent: "claude" | "codex",
    type: string,
    usage: object,
  ) => {
    const f = fixture(`${agent}/success.json`);
    const lines = f.stdout.split("\n").map((line) => {
      const event = line ? (JSON.parse(line) as { type: string }) : undefined;
      return event?.type === type ? JSON.stringify({ ...event, usage }) : line;
    });
    return replay({ ...f, stdout: lines.join("\n") });
  };
  test("claude: what it wrote to its cache was read for the first time", async () => {
    const exec = withUsage("claude", "result", {
      input_tokens: 10,
      cache_creation_input_tokens: 200,
      cache_read_input_tokens: 3000,
      output_tokens: 40,
    });
    expect(await runners.claude(exec).run(task())).toMatchObject({
      usage: { input: 210, cached: 3000, output: 40 },
    });
  });
  test("codex: its input counts the cached tokens too", async () => {
    const exec = withUsage("codex", "turn.completed", {
      input_tokens: 3210,
      cached_input_tokens: 3000,
      output_tokens: 40,
    });
    expect(await runners.codex(exec).run(task())).toMatchObject({
      usage: { input: 210, cached: 3000, output: 40 },
    });
  });
});

describe("what an agent says it does (V12-14)", () => {
  const said = async (
    agent: "claude" | "codex",
    f: string | ReturnType<typeof fixture>,
  ) => {
    const activity: AgentActivity[] = [];
    const result = await runners[agent](replay(f)).run(
      task({ onActivity: (a) => activity.push(a) }),
    );
    return { activity, result };
  };

  test("claude: the search, the page, the answer, the check", async () => {
    const { activity, result } = await said("claude", "claude/web.json");
    expect(result.ok).toBe(true);
    expect(activity).toEqual([
      { doing: "searching" },
      { doing: "reading", url: "https://git-scm.com/" },
      { doing: "writing" },
      { doing: "checking" },
    ]);
  });
  test("codex: the same, but it does not say when it writes", async () => {
    const { activity, result } = await said("codex", "codex/web.json");
    expect(result.ok).toBe(true);
    expect(activity).toEqual([
      { doing: "searching" },
      { doing: "reading", url: "https://git-scm.com/" },
      { doing: "checking" },
    ]);
  });
  test("the local files it was given are read, with no address", () => {
    const claude = (name: string, input = {}) =>
      claudeActivity(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "tool_use", name, input }] },
        }),
      );
    expect(claude("Read", { file_path: "/repo/README.md" })).toEqual({
      doing: "reading",
    });
    expect(claude("WebFetch")).toEqual({ doing: "reading" });
    expect(claude("SomethingNew")).toBeUndefined();
    const codex = (item: object, type = "item.completed") =>
      codexActivity(JSON.stringify({ type, item }));
    expect(codex({ type: "command_execution" }, "item.started")).toEqual({
      doing: "reading",
    });
    expect(
      codex({ type: "web_search", action: { type: "other" } }),
    ).toBeUndefined();
  });
  test.each(["", "not json", '"tool_use"', '{"type":"user","x":"tool_use"}'])(
    "a line that says nothing: %s",
    (line) => {
      expect(claudeActivity(line)).toBeUndefined();
      expect(codexActivity(line)).toBeUndefined();
    },
  );
  test("a page that talks about limits does not make a failed run a usage limit", async () => {
    const page = "Error 429: too many requests, usage limit reached";
    const claude = fixture("claude/bad-model.json");
    const event = { type: "user", message: { content: [{ text: page }] } };
    claude.stdout = `${JSON.stringify(event)}\n${claude.stdout}`;
    expect((await said("claude", claude)).result).toMatchObject({
      reason: "error",
    });
    const codex = fixture("codex/bad-model.json");
    const item = { type: "item.completed", item: { text: page } };
    codex.stdout = `${JSON.stringify(item)}\n${codex.stdout}`;
    expect((await said("codex", codex)).result).toMatchObject({
      reason: "error",
    });
  });
});

describe("the CLI's environment", () => {
  test("only Claude gets CLAUDE_CODE_OAUTH_TOKEN (its login under launchd, V1-26b); no other secret passes", async () => {
    const before = { ...process.env };
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "claude-login";
    process.env.WORKER_TOKEN = "worker-secret";
    try {
      const envs: Record<string, Record<string, string>> = {};
      for (const agent of ["claude", "codex"] as const) {
        const exec = replay(`${agent}/success.json`);
        await runners[agent](exec).run(task());
        envs[agent] = exec.calls[0]!.env;
      }
      expect(envs.claude!.CLAUDE_CODE_OAUTH_TOKEN).toBe("claude-login");
      expect(envs.codex).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
      for (const env of Object.values(envs))
        expect(env).not.toHaveProperty("WORKER_TOKEN");
    } finally {
      process.env = before;
    }
  });
});

describe("usage limits (recorded formats, reconstructed)", () => {
  test("claude: epoch reset time", async () => {
    const result = await new ClaudeCliRunner(
      replay("claude/usage-limit-epoch.json"),
    ).run(task());
    expect(result).toEqual({
      ok: false,
      reason: "usage_limit",
      agent: "claude-cli",
      resetsAt: "2026-12-24T16:00:00.000Z",
    });
  });
  test("claude: session limit with a local clock in a named zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-27T11:00:00Z"));
    try {
      const result = await new ClaudeCliRunner(
        replay("claude/usage-limit-session.json"),
      ).run(task());
      expect(result).toEqual({
        ok: false,
        reason: "usage_limit",
        agent: "claude-cli",
        resetsAt: "2026-12-27T14:00:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });
  test("claude: the last rejected window beats the allowed window and text", async () => {
    const result = await new ClaudeCliRunner(
      replay("claude/usage-limit-stream.json"),
    ).run(task());
    expect(result).toEqual({
      ok: false,
      reason: "usage_limit",
      agent: "claude-cli",
      resetsAt: new Date(1798531200 * 1000).toISOString(),
    });
  });
  test("claude: a terminal API rate-limit error can use the event without reset text", async () => {
    const f = fixture("claude/usage-limit-stream.json");
    const stdout = f.stdout.replace(
      "You've hit your weekly limit · resets Dec 29 at 8am (Europe/Paris)",
      "Request refused",
    );
    const result = await new ClaudeCliRunner(replay({ ...f, stdout })).run(
      task(),
    );
    expect(result).toMatchObject({
      reason: "usage_limit",
      resetsAt: new Date(1798531200 * 1000).toISOString(),
    });
  });
  test.each(["missing", "invalid", "allowed"] as const)(
    "claude: a %s rejected reset leaves the weekly date to text and fallback",
    async (variant) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-26T11:00:00Z"));
      try {
        const f = fixture("claude/usage-limit-stream.json");
        const [earlier, stopped, allowed, terminal] = f.stdout.split("\n");
        const changed = stopped!
          .replace("1798531200", '"invalid"')
          .replace(
            '"rejected"',
            variant === "allowed" ? '"allowed"' : '"rejected"',
          );
        const stdout =
          variant === "missing"
            ? [allowed, terminal].join("\n")
            : [
                variant === "invalid" ? earlier : "",
                changed,
                allowed,
                terminal,
              ].join("\n");
        const claude = new ClaudeCliRunner(replay({ ...f, stdout }));
        const result = await runWithFallback(
          ["claude-cli"],
          { "claude-cli": claude },
          task(),
        );
        expect(result).toEqual({
          ok: false,
          reason: "usage_limit",
          agent: "claude-cli",
          resetsAt: "2026-12-29T07:00:00.000Z",
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );
  test.each([
    ["success", true, undefined],
    ["bad-model", false, "error"],
  ] as const)(
    "claude: a rejection event and assistant prose cannot change a %s run",
    async (name, ok, reason) => {
      const f = fixture(`claude/${name}.json`);
      const rejected = fixture("claude/usage-limit-stream.json").stdout.split(
        "\n",
      )[1];
      const assistant = JSON.stringify({
        type: "assistant",
        message: {
          content: [{ text: "Weekly limit reached · resets 9:40pm" }],
        },
      });
      const stdout = [rejected, assistant, f.stdout].join("\n");
      const result = await new ClaudeCliRunner(replay({ ...f, stdout })).run(
        task(),
      );
      expect(result.ok).toBe(ok);
      if (!result.ok) expect(result.reason).toBe(reason);
    },
  );
  test("codex: relative reset time", async () => {
    const before = Date.now();
    const result = await new CodexCliRunner(
      replay("codex/usage-limit-relative.json"),
    ).run(task());
    expect(result).toMatchObject({
      ok: false,
      reason: "usage_limit",
      agent: "codex-cli",
    });
    const resetsAt = Date.parse((result as { resetsAt: string }).resetsAt);
    expect(resetsAt - before).toBeGreaterThanOrEqual(
      (2 * 3600 + 13 * 60) * 1000,
    );
    expect(resetsAt - before).toBeLessThan((2 * 3600 + 14 * 60) * 1000);
  });
  test("a successful output that talks about rate limits is not a usage limit", async () => {
    const f = fixture("claude/success.json");
    const json = {
      type: "result",
      structured_output: { word: "rate limit reached", letters: 3 },
    };
    const result = await new ClaudeCliRunner(
      replay({ ...f, stdout: JSON.stringify(json) }),
    ).run(task());
    expect(result.ok).toBe(true);
  });
});

describe("arguments", () => {
  test("claude: no tools without read-only paths; read tools and --add-dir with them", async () => {
    const exec = replay("claude/success.json");
    await new ClaudeCliRunner(exec).run(task());
    await new ClaudeCliRunner(exec).run(task({ readOnlyPaths: ["/repo/app"] }));
    const [plain, withRepo] = exec.calls.map((c) => c.args);
    expect(plain!.slice(-2)).toEqual(["--tools", ""]);
    expect(withRepo).toEqual(
      expect.arrayContaining([
        "--tools",
        "Read,Glob,Grep",
        "--add-dir",
        "/repo/app",
      ]),
    );
    expect(plain).toEqual(
      expect.arrayContaining([
        "--no-session-persistence",
        "--strict-mcp-config",
      ]),
    );
  });
  test("images: Claude reads their folders with its read-only tools; Codex gets each one with --image", async () => {
    const images = ["/work/sheets/a.jpg", "/work/sheets/b.jpg"];
    const claude = replay("claude/success.json");
    await new ClaudeCliRunner(claude).run(task({ images }));
    const args = claude.calls[0]!.args;
    expect(args.slice(args.indexOf("--tools"))).toEqual([
      "--tools",
      "Read,Glob,Grep",
      "--add-dir",
      "/work/sheets",
    ]);
    const codex = replay("codex/success.json");
    await new CodexCliRunner(codex).run(task({ images }));
    const c = codex.calls[0]!.args;
    expect(c.slice(c.indexOf("--image"), c.indexOf("--image") + 4)).toEqual([
      "--image",
      "/work/sheets/a.jpg",
      "--image",
      "/work/sheets/b.jpg",
    ]);
    // The prompt still comes last, from stdin.
    expect(c.at(-1)).toBe("-");
  });
  test("the model and the effort (FR-PL-11): each CLI gets its own; without a choice, none", async () => {
    const choices = {
      "claude-cli": { model: "claude-sonnet-5-6", effort: "medium" },
      "codex-cli": { model: "gpt-6-luna", effort: "low" },
    } as const;
    const claude = replay("claude/success.json");
    await new ClaudeCliRunner(claude).run(task({ choices }));
    await new ClaudeCliRunner(claude).run(task());
    const codex = replay("codex/success.json");
    await new CodexCliRunner(codex).run(task({ choices }));
    await new CodexCliRunner(codex).run(task());
    const said = [...claude.calls, ...codex.calls].map(({ args }) => {
      const at = args.indexOf("--model");
      return at < 0 ? [] : args.slice(at, at + 4);
    });
    expect(said).toEqual([
      ["--model", "claude-sonnet-5-6", "--effort", "medium"],
      [],
      ["--model", "gpt-6-luna", "--effort", "low"],
      [],
    ]);
  });
  test("web (AR-2): fetch and search only, pre-approved; never a shell or a write tool", async () => {
    const claude = replay("claude/success.json");
    await new ClaudeCliRunner(claude).run(task({ web: true }));
    await new ClaudeCliRunner(claude).run(
      task({ web: true, readOnlyPaths: ["/repo/app"] }),
    );
    const [webOnly, withRepo] = claude.calls.map((c) => c.args);
    expect(webOnly!.slice(webOnly!.indexOf("--tools"))).toEqual([
      "--tools",
      "WebFetch,WebSearch",
      "--allowedTools",
      "WebFetch,WebSearch",
    ]);
    expect(withRepo!.slice(withRepo!.indexOf("--tools"))).toEqual([
      "--tools",
      "Read,Glob,Grep,WebFetch,WebSearch",
      "--allowedTools",
      "WebFetch,WebSearch",
      "--add-dir",
      "/repo/app",
    ]);
    for (const args of [webOnly!, withRepo!])
      expect(args.join(" ")).not.toMatch(
        /Bash|Edit|Write|skip-permissions|bypassPermissions/,
      );

    const codex = replay("codex/success.json");
    await new CodexCliRunner(codex).run(task({ web: true }));
    await new CodexCliRunner(codex).run(task());
    const [codexWeb, codexPlain] = codex.calls.map((c) => c.args);
    expect(codexWeb!.slice(0, 4)).toEqual([
      "--search",
      "exec",
      "--sandbox",
      "read-only",
    ]);
    expect(codexPlain).not.toContain("--search");
  });
  test("codex: read-only sandbox, no approval prompts, and its temporary files are cleaned up", async () => {
    const exec = replay("codex/success.json");
    const t = task({ readOnlyPaths: ["/repo/app"] });
    await new CodexCliRunner(exec).run(t);
    const args = exec.calls[0]!.args;
    expect(args).toEqual(
      expect.arrayContaining([
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--add-dir",
        "/repo/app",
        'approval_policy="never"',
      ]),
    );
    expect(readdirSync(t.cwd)).toEqual([]);
  });
});
