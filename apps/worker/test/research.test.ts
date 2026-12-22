import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClaudeCliRunner,
  type AgentRunner,
  type Exec,
  type ProcessRequest,
} from "@media/agents";
import {
  ResearchBrief,
  unsourcedNumbers,
  type ClaimedJob,
  type ResearchInput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  JobFailure,
  RESEARCH_TIMEOUT_MS,
  createHandlers,
  researchHandler,
  researchPrompt,
  type JobContext,
  type StudioClient,
} from "../src/index.js";

// V1-14 Done when: each number in a brief has a source URL (fixture tests).
// The briefs replay through the real ClaudeCliRunner, so its argument list
// (no web tools) and its schema validation are part of what is tested.

async function brief(name: string): Promise<unknown> {
  return JSON.parse(
    await readFile(
      new URL(`./fixtures/research/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
}

/** Replays one `claude -p --output-format json` run that returned `output`. */
function claudeReplay(output: unknown): Exec & { calls: ProcessRequest[] } {
  const calls: ProcessRequest[] = [];
  const exec: Exec = async (request) => {
    calls.push(request);
    return {
      code: 0,
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "",
        structured_output: output,
      }),
      stderr: "",
      timedOut: false,
      durationMs: 1200,
    };
  };
  return Object.assign(exec, { calls });
}

const input = (over: Partial<ResearchInput> = {}): ResearchInput => ({
  title: "Git aliases",
  topic: { type: "text", text: "git aliases that save typing" },
  language: "en",
  agentOrder: ["claude-cli", "codex-cli"],
  comment: null,
  ...over,
});

const job = (payload: unknown): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000001",
  kind: "research",
  stepId: "6f1c1b7e-0000-4000-8000-000000000002",
  stepVersion: 1,
  attempt: 1,
  input: payload,
});

let workdir: string;
let repo: string;
const ctx = (): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal: new AbortController().signal,
  studio: {} as StudioClient,
});

beforeAll(async () => {
  workdir = await mkdtemp(join(tmpdir(), "research-job-"));
  repo = await mkdtemp(join(tmpdir(), "research-repo-"));
  await writeFile(join(repo, "README.md"), "# Tasklet\n");
});
afterAll(async () => {
  await rm(workdir, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(JobFailure);
  return error as JobFailure;
}

describe("research job (FR-RS-1)", () => {
  test("a text topic: the brief comes back, every number backed by a sourced fact", async () => {
    const expected = await brief("text-brief");
    const exec = claudeReplay(expected);
    const handler = researchHandler({
      "claude-cli": new ClaudeCliRunner(exec),
    });
    const result = await handler(job(input()), ctx());

    expect(result).toEqual({ output: expected, assetIds: [] });
    const out = ResearchBrief.parse(result.output);
    expect(unsourcedNumbers(out)).toEqual([]);
    for (const fact of out.facts) expect(fact.source).toMatch(/^https:\/\//);

    const [call] = exec.calls;
    expect(call!.cwd).toBe(workdir);
    expect(call!.timeoutMs).toBe(RESEARCH_TIMEOUT_MS);
    // No web access until V1-26: no tools at all for a text topic.
    expect(call!.args).toContain("--tools");
    expect(call!.args[call!.args.indexOf("--tools") + 1]).toBe("");
    expect(call!.args).not.toContain("--add-dir");
    expect(call!.stdin).toContain("Topic: git aliases that save typing");
    expect(call!.stdin).toContain("in English");
    expect(call!.stdin).toContain("no web access");
    // The agent is not asked for an app profile on a text topic.
    expect(call!.args.join(" ")).not.toContain("targetUser");
  });

  test("a number in the angle that no fact backs fails the run as invalid output", async () => {
    const handler = researchHandler({
      "claude-cli": new ClaudeCliRunner(
        claudeReplay(await brief("unsourced-number")),
      ),
    });
    const error = await failure(handler(job(input()), ctx()));
    expect(error.reason).toBe("invalid_output");
    expect(error.message).toContain("the number 45 is not in any sourced fact");
  });

  test("a fact without a source fails the run as invalid output", async () => {
    const handler = researchHandler({
      "claude-cli": new ClaudeCliRunner(
        claudeReplay(await brief("missing-source")),
      ),
    });
    const error = await failure(handler(job(input()), ctx()));
    expect(error.reason).toBe("invalid_output");
  });

  test("the prompt carries the channel's language and the owner's comment", async () => {
    const exec = claudeReplay(await brief("text-brief"));
    await researchHandler({ "claude-cli": new ClaudeCliRunner(exec) })(
      job(input({ language: "fr", comment: "Focus on beginners." })),
      ctx(),
    );
    expect(exec.calls[0]!.stdin).toContain("in French");
    expect(exec.calls[0]!.stdin).toContain("Focus on beginners.");
  });

  test("a URL topic names the page but the agent still gets no tools to open it", async () => {
    const exec = claudeReplay(await brief("text-brief"));
    await researchHandler({ "claude-cli": new ClaudeCliRunner(exec) })(
      job(
        input({
          topic: { type: "url", url: "https://example.org/article" },
        }),
      ),
      ctx(),
    );
    const call = exec.calls[0]!;
    expect(call.stdin).toContain(
      "Topic: the page at https://example.org/article",
    );
    expect(call.stdin).toContain("You cannot open the page");
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
  });

  test("invalid input fails before any agent runs", async () => {
    const exec = claudeReplay({});
    const error = await failure(
      researchHandler({ "claude-cli": new ClaudeCliRunner(exec) })(
        job({ topic: "no" }),
        ctx(),
      ),
    );
    expect(error.reason).toBe("error");
    expect(error.message).toMatch(/^invalid research input/);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("app promo (FR-TP-3)", () => {
  test("the repo is given read-only and the brief has the app profile with repo sources", async () => {
    const expected = await brief("app-brief");
    const exec = claudeReplay(expected);
    const result = await researchHandler({
      "claude-cli": new ClaudeCliRunner(exec),
    })(job(input({ topic: { type: "app", repo } })), ctx());

    expect(result.output).toEqual(expected);
    const out = ResearchBrief.parse(result.output);
    expect(out.app?.keyScreens).toEqual(["Board", "Planner"]);
    expect(unsourcedNumbers(out)).toEqual([]);
    for (const fact of out.facts) expect(fact.source).toMatch(/^repo:/);

    const call = exec.calls[0]!;
    // Read-only file tools, on the repo only; no web tool, no write tool.
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
    expect(call.args[call.args.indexOf("--add-dir") + 1]).toBe(repo);
    expect(call.stdin).toContain(`repository is the folder ${repo}`);
    expect(call.stdin).toContain("never change, create or delete anything");
    expect(call.args.join(" ")).toContain("targetUser");
  });

  test("an app brief without its app profile is invalid output", async () => {
    const handler = researchHandler({
      "claude-cli": new ClaudeCliRunner(
        claudeReplay(await brief("text-brief")),
      ),
    });
    const error = await failure(
      handler(job(input({ topic: { type: "app", repo } })), ctx()),
    );
    expect(error.reason).toBe("invalid_output");
  });

  test("a repository URL is refused until V1-26, without running an agent", async () => {
    const exec = claudeReplay(await brief("app-brief"));
    const error = await failure(
      researchHandler({ "claude-cli": new ClaudeCliRunner(exec) })(
        job(
          input({
            topic: { type: "app", repo: "https://github.com/example/tasklet" },
          }),
        ),
        ctx(),
      ),
    );
    expect(error.reason).toBe("error");
    expect(error.message).toContain("V1-26");
    expect(exec.calls).toHaveLength(0);
  });

  test("a repository path that is not a folder is refused", async () => {
    const error = await failure(
      researchHandler({})(
        job(
          input({
            topic: { type: "app", repo: join(repo, "README.md") },
          }),
        ),
        ctx(),
      ),
    );
    expect(error.message).toContain("is not a folder");
  });
});

describe("agent results become job failures", () => {
  const limited = (
    agent: AgentRunner["id"],
    resetsAt?: string,
  ): AgentRunner => ({
    id: agent,
    run: async () => ({
      ok: false,
      reason: "usage_limit",
      agent,
      ...(resetsAt ? { resetsAt } : {}),
    }),
  });

  test("a usage limit falls back to the next agent", async () => {
    const expected = await brief("text-brief");
    const result = await researchHandler({
      "claude-cli": limited("claude-cli", "2026-12-23T08:00:00.000Z"),
      "codex-cli": {
        id: "codex-cli",
        run: async () => ({
          ok: true,
          output: expected as never,
          agent: "codex-cli",
          durationMs: 5,
        }),
      },
    })(job(input()), ctx());
    expect(result.output).toEqual(expected);
  });

  test("every agent limited: a usage-limit failure that resumes at the earliest reset", async () => {
    const error = await failure(
      researchHandler({
        "claude-cli": limited("claude-cli", "2026-12-23T08:00:00.000Z"),
        "codex-cli": limited("codex-cli", "2026-12-23T06:00:00.000Z"),
      })(job(input()), ctx()),
    );
    expect(error.reason).toBe("usage_limit");
    expect(error.retryAt).toBe("2026-12-23T06:00:00.000Z");
  });

  test("a timeout is reported as a timeout", async () => {
    const error = await failure(
      researchHandler({
        "claude-cli": {
          id: "claude-cli",
          run: async () => ({
            ok: false,
            reason: "timeout",
            agent: "claude-cli",
            detail: "no answer in 600 s",
          }),
        },
      })(job(input()), ctx()),
    );
    expect(error.reason).toBe("timeout");
    expect(error.message).toBe("claude-cli: no answer in 600 s");
  });
});

describe("registry and prompt", () => {
  test("the production registry handles research jobs", () => {
    expect(Object.keys(createHandlers({}))).toEqual(["research"]);
  });

  test("the prompt never names a path other than the app repo", () => {
    const text = researchPrompt(input());
    expect(text).not.toMatch(/\/(Users|home|tmp|var)\//);
    expect(text).toContain("Never invent a URL.");
  });
});
