import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner } from "@media/agents";
import { catalogueForAgent, resolveScene } from "@media/scenes";
import {
  planIssues,
  StoryboardOutput,
  type ClaimedJob,
  type ScriptOutput,
  type StoryboardInput,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  JobFailure,
  STORYBOARD_TIMEOUT_MS,
  createHandlers,
  storyboardHandler,
  storyboardPrompt,
  withLastFailure,
  type JobContext,
  type StudioClient,
} from "../src/index.js";
import { claudeReplay, fixture } from "./helpers.js";

// V1-16: the storyboard plan (ADR-M10) uses library scenes only, within
// their bounds and with valid props; an invalid plan fails the attempt, and
// the next attempt is told why.

const CHANNEL = "6f1c1b7e-0000-4000-8000-0000000000c1";
let script: ScriptOutput;
let workdir: string;
beforeAll(async () => {
  script = (await fixture("script/en-script")) as ScriptOutput;
  workdir = await mkdtemp(join(tmpdir(), "storyboard-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const input = (over: Partial<StoryboardInput> = {}): StoryboardInput => ({
  channelId: CHANNEL,
  language: "en",
  script,
  styleMd: "",
  captionStyle: "pop",
  agentOrder: ["claude-cli"],
  avatar: false,
  presenter: false,
  visuals: [],
  facts: [],
  comment: null,
  ...over,
});
const job = (payload: unknown, lastFailure?: string): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000021",
  kind: "storyboard",
  stepId: "6f1c1b7e-0000-4000-8000-000000000022",
  stepVersion: 1,
  attempt: lastFailure ? 2 : 1,
  input: payload,
  ...(lastFailure ? { lastFailure } : {}),
});
const ctx = (): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal: new AbortController().signal,
  report: () => {},
  studio: {} as StudioClient,
});

async function run(output: unknown, claimed: ClaimedJob) {
  const exec = claudeReplay(output);
  const result = await storyboardHandler({
    "claude-cli": new ClaudeCliRunner(exec),
  })(claimed, ctx()).then(
    (r) => ({ ok: true as const, r }),
    (e: unknown) => ({ ok: false as const, e: e as JobFailure }),
  );
  return { result, exec };
}

describe("storyboard job (FR-SB-1, FR-SB-2)", () => {
  test("a plan of library scenes that follows the script comes back, with its scene request", async () => {
    const expected = await fixture("storyboard/plan");
    const { result, exec } = await run(expected, job(input()));
    expect(result.ok && result.r).toEqual({ output: expected, assetIds: [] });
    const out = StoryboardOutput.parse(expected);
    expect(planIssues(out, input(), resolveScene)).toEqual([]);
    expect(out.sceneRequests).toHaveLength(1);
    const call = exec.calls[0]!;
    expect(call.timeoutMs).toBe(STORYBOARD_TIMEOUT_MS);
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
    // The catalogue, never the code (TRD §4.4).
    expect(call.stdin).toContain('"scene": "code-snippet@1"');
    expect(call.stdin).not.toContain("useCurrentFrame");
    // No avatar: its scenes are not offered (FR-AV-2).
    expect(call.stdin).not.toContain("avatar-talk@");
  });

  test("the answer's format names the props of every scene offered, so Codex takes it", async () => {
    const { exec } = await run(await fixture("storyboard/plan"), job(input()));
    const { args } = exec.calls[0]!;
    const format = JSON.parse(args[args.indexOf("--json-schema") + 1]!);
    expect(
      format.properties.plan.properties.scenes.items.properties.props.anyOf,
    ).toHaveLength(catalogueForAgent().length);
  });

  test("a channel with an avatar is offered its scenes (FR-AV-2, V11-02c)", async () => {
    const { exec } = await run(
      await fixture("storyboard/plan"),
      job(input({ avatar: true })),
    );
    const prompt = exec.calls[0]!.stdin;
    // The latest version only (V11-02d): @1 let the captions cover the mouth.
    expect(prompt).toContain('"scene": "avatar-talk@2"');
    expect(prompt).not.toContain("avatar-talk@1");
    expect(prompt).toContain("The channel has an avatar, its presenter");
  });

  test("with a presenter for the whole video, no avatar scenes (V11-02e)", async () => {
    const { exec } = await run(
      await fixture("storyboard/plan"),
      job(input({ avatar: true, presenter: true })),
    );
    const prompt = exec.calls[0]!.stdin;
    expect(prompt).not.toContain("avatar-talk@");
    expect(prompt).toContain("presenter is on screen for the whole video");
    expect(prompt).not.toContain("The channel has an avatar, its presenter");
    // V11-02f: a pose and an expression for every scene, from the lists.
    expect(prompt).toContain(
      "Give every scene `presenter: {pose, expression}`",
    );
    expect(prompt).toContain("point-content, present, hands-up");
    expect(prompt).toContain("neutral, smile, excited, thinking");
  });

  test("without a presenter on screen, the prompt asks for no pose (V11-02f)", async () => {
    const { exec } = await run(
      await fixture("storyboard/plan"),
      job(input({ avatar: true })),
    );
    expect(exec.calls[0]!.stdin).not.toContain("presenter: {pose");
  });

  test("the CLI's schema asks for a pose only with a presenter, and never for music (V11-02f fix)", async () => {
    // Strict structured output requires every property it is given.
    type Schema = {
      properties: {
        plan: {
          properties: Record<string, unknown> & {
            scenes: { items: { properties: object; required: string[] } };
          };
          required: string[];
        };
      };
    };
    const schemaFor = async (over: Partial<StoryboardInput>) => {
      const posed = (await fixture("storyboard/plan")) as StoryboardOutput;
      if (over.presenter)
        for (const s of posed.plan.scenes)
          s.presenter = { pose: "present", expression: "smile" };
      const { result, exec } = await run(posed, job(input(over)));
      expect(result.ok).toBe(true);
      const args = exec.calls[0]!.args;
      return JSON.parse(args[args.indexOf("--json-schema") + 1]!) as Schema;
    };
    const none = (await schemaFor({ avatar: true })).properties.plan;
    expect(Object.keys(none.properties.scenes.items.properties)).not.toContain(
      "presenter",
    );
    expect(none.required).not.toContain("music");
    const posed = (await schemaFor({ avatar: true, presenter: true }))
      .properties.plan;
    expect(posed.properties.scenes.items.required).toContain("presenter");
    expect(Object.keys(posed.properties)).not.toContain("music");
  });

  for (const [name, message] of [
    ["unknown-scene", "uses terminal-graph@1, which is not in the library"],
    ["out-of-bounds", "lasts 1000 ms, allowed 3000–6000 ms"],
    ["missing-section", "no scene covers section 5 (outcome)"],
  ] as const)
    test(`${name}: invalid output`, async () => {
      const { result } = await run(
        await fixture(`storyboard/${name}`),
        job(input()),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.e.reason).toBe("invalid_output");
        expect(result.e.message).toContain(message);
      }
    });

  test("invalid props are invalid output", async () => {
    const plan = structuredClone(
      (await fixture("storyboard/plan")) as StoryboardOutput,
    );
    plan.plan.scenes[0]!.props = { words: 42 };
    const { result } = await run(plan, job(input()));
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.e.message).toContain("kinetic-text@1) props are invalid");
  });

  test("on a retry the agent is told why the previous answer was refused", async () => {
    const expected = await fixture("storyboard/plan");
    const { exec } = await run(
      expected,
      job(input(), "scene s10 (bullet-list@1) lasts 1000 ms"),
    );
    expect(exec.calls[0]!.stdin).toContain(
      "Your previous answer was refused for this reason; fix it:\nscene s10 (bullet-list@1) lasts 1000 ms",
    );
  });

  test("invalid input fails before any agent runs", async () => {
    const { result, exec } = await run({}, job({ script: "none" }));
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.e.message).toMatch(/^invalid storyboard input/);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("storyboard prompt", () => {
  test("sections with their estimates, the catalogue, the channel's values, STYLE.md and the comment", () => {
    const text = storyboardPrompt(
      input({ styleMd: "Cut every 2 s.", comment: "More code on screen." }),
      catalogueForAgent(),
    );
    expect(text).toContain('"kind": "context"');
    expect(text).toContain('"estimatedMs": 12400');
    expect(text).toContain(`\`plan.channelId\` is "${CHANNEL}"`);
    expect(text).toContain('`plan.captions.style` is "pop"');
    expect(text).toContain('"scene": "cta-end@1"');
    expect(text).toContain("Cut every 2 s.");
    expect(text).toContain("More code on screen.");
    expect(storyboardPrompt(input(), [])).not.toContain("STYLE.md");
  });

  test("withLastFailure leaves a first attempt's prompt alone", () => {
    expect(withLastFailure("p", {})).toBe("p");
  });

  test("the production registry handles storyboard jobs", () => {
    expect(Object.keys(createHandlers({}))).toEqual([
      "research",
      "script",
      "storyboard",
    ]);
  });
});
