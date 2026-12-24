import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner } from "@media/agents";
import {
  scriptIssues,
  ScriptOutput,
  type ClaimedJob,
  type ResearchBrief,
  type ScriptInput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  JobFailure,
  SCRIPT_TIMEOUT_MS,
  createHandlers,
  scriptHandler,
  scriptPrompt,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { claudeReplay, fixture } from "./helpers.js";

// V1-15 Done when: default structure respected; channel language respected.
// Scripts replay through the real ClaudeCliRunner, whose schema check is the
// script rules for the job's input.

let brief: ResearchBrief;
let workdir: string;
beforeAll(async () => {
  brief = (await fixture("research/text-brief")) as ResearchBrief;
  workdir = await mkdtemp(join(tmpdir(), "script-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const input = (over: Partial<ScriptInput> = {}): ScriptInput => ({
  title: "Git aliases",
  language: "en",
  brief,
  styleMd: "",
  ctaKeyword: "GIT",
  agentOrder: ["claude-cli"],
  comment: null,
  ...over,
});
const job = (payload: unknown): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000011",
  kind: "script",
  stepId: "6f1c1b7e-0000-4000-8000-000000000012",
  stepVersion: 1,
  attempt: 1,
  input: payload,
});
const ctx = (): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal: new AbortController().signal,
  report: () => {},
  studio: {} as StudioClient,
});

async function run(output: unknown, payload: unknown) {
  const exec = claudeReplay(output);
  const result = await scriptHandler({
    "claude-cli": new ClaudeCliRunner(exec),
  })(job(payload), ctx()).then(
    (r) => ({ ok: true as const, r }),
    (e: unknown) => ({ ok: false as const, e: e as JobFailure }),
  );
  return { result, exec };
}

describe("script job (FR-SC-1…3)", () => {
  test("an English script in the default structure comes back as is", async () => {
    const expected = await fixture("script/en-script");
    const { result, exec } = await run(expected, input());
    expect(result.ok && result.r).toEqual({ output: expected, assetIds: [] });
    const script = ScriptOutput.parse(expected);
    expect(script.sections.map((s) => s.kind)).toEqual([
      "hook",
      "context",
      "point",
      "point",
      "point",
      "outcome",
      "cta",
    ]);
    expect(script.hooks.length).toBeGreaterThanOrEqual(2);
    const call = exec.calls[0]!;
    expect(call.cwd).toBe(workdir);
    expect(call.timeoutMs).toBe(SCRIPT_TIMEOUT_MS);
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
  });

  test("a French channel gets a French script", async () => {
    const expected = await fixture("script/fr-script");
    const { result, exec } = await run(expected, input({ language: "fr" }));
    expect(result.ok).toBe(true);
    expect(exec.calls[0]!.stdin).toContain(
      "write everything in French, and only in French",
    );
    expect(
      scriptIssues(ScriptOutput.parse(expected), input({ language: "fr" })),
    ).toEqual([]);
  });

  test("a script that leaves the default structure is invalid output", async () => {
    const { result } = await run(
      await fixture("script/missing-sections"),
      input(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.e.reason).toBe("invalid_output");
      expect(result.e.message).toContain("the default structure is hook");
    }
  });

  test("a script that mixes languages is invalid output", async () => {
    const { result } = await run(
      await fixture("script/mixed-language"),
      input(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.e.reason).toBe("invalid_output");
      expect(result.e.message).toContain(
        "this reads as French; the channel writes English",
      );
    }
  });

  test("an English script for a French channel is invalid output", async () => {
    const { result } = await run(
      await fixture("script/en-script"),
      input({ language: "fr" }),
    );
    expect(result.ok).toBe(false);
  });

  test("invalid input fails before any agent runs", async () => {
    const { result, exec } = await run({}, { brief: "none" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.e.message).toMatch(/^invalid script input/);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("script prompt", () => {
  test("names the structure, the budgets, the keyword, the brief and the owner's comment", () => {
    const text = scriptPrompt(input({ comment: "Shorter points." }));
    expect(text).toContain(
      "in exactly this order: hook, context, point, point, point, outcome, cta",
    );
    expect(text).toContain("at most 8 words");
    expect(text).toContain("names the keyword GIT");
    expect(text).toContain("75–225 words");
    expect(text).toContain('"claim": "A developer runs git status');
    expect(text).toContain("Shorter points.");
    expect(text).not.toContain("STYLE.md (its rules");
  });

  test("a STYLE.md with a Structure section replaces the default order", () => {
    const text = scriptPrompt(
      input({ styleMd: "## Structure\n\nHook, 2 tips, CTA." }),
    );
    expect(text).toContain("follow the Structure section");
    expect(text).not.toContain("in exactly this order");
    expect(text).toContain("Hook, 2 tips, CTA.");
  });

  test("the production registry handles script jobs", () => {
    expect(Object.keys(createHandlers({}))).toContain("script");
  });
});
