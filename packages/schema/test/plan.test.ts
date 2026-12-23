import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  planIssues,
  ScriptOutput,
  STEP_OUTPUTS,
  StoryboardInput,
  StoryboardOutput,
  storyboardOutputFor,
  type SceneResolver,
} from "../src/index.js";

// ADR-M10: the storyboard plan rules (PRD FR-SB-1, FR-SB-2). The fixtures are
// the worker's; a stand-in resolver plays the scene library.
const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../apps/worker/test/fixtures/${path}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
const CHANNEL = "6f1c1b7e-0000-4000-8000-0000000000c1";
const script = ScriptOutput.parse(worker("script/en-script"));
const input = {
  channelId: CHANNEL,
  language: "en",
  script,
  captionStyle: "pop",
} as const;
const plan = (): StoryboardOutput =>
  StoryboardOutput.parse(structuredClone(worker("storyboard/plan")));
const library: SceneResolver = (ref) =>
  ref === "terminal-graph@1"
    ? undefined
    : {
        minMs: ref === "bullet-list@1" ? 3000 : 1500,
        maxMs: 6000,
        propsSchema:
          ref === "kinetic-text@1"
            ? z.object({ words: z.string() }).loose()
            : z.unknown(),
      };
const messages = (p: StoryboardOutput, resolve?: SceneResolver) =>
  planIssues(p, input, resolve).map((i) => i.message);

describe("storyboard plan rules", () => {
  test("the fixture plan meets them, with or without the library", () => {
    expect(messages(plan())).toEqual([]);
    expect(messages(plan(), library)).toEqual([]);
    expect(STEP_OUTPUTS.storyboard.safeParse(plan()).success).toBe(true);
  });

  test("the plan is the channel's, in its language and caption style", () => {
    const p = plan();
    p.plan.channelId = "6f1c1b7e-0000-4000-8000-0000000000c2";
    p.plan.language = "fr";
    p.plan.captions.style = "plain";
    expect(messages(p)).toEqual([
      "the plan belongs to another channel",
      "the plan is in fr; the channel writes en",
      "the caption style is the channel's: pop",
    ]);
  });

  test("scenes follow the sections in order, cover each, and have unique ids", () => {
    const p = plan();
    p.plan.scenes[1]!.id = "s1";
    p.plan.scenes[4]!.section = 0;
    p.plan.scenes[11]!.section = 9;
    expect(messages(p)).toEqual([
      "the scene id s1 is used twice",
      "scene s5 goes back to section 0: scenes follow the script in order",
      "scene s12 points to section 9; the script has 7",
      "no scene covers section 6 (cta)",
    ]);
  });

  test("with the library: scenes exist, last within their bounds and get valid props", () => {
    const p = plan();
    p.plan.scenes[8]!.scene = "terminal-graph@1";
    p.plan.scenes[9]!.durationMs = 1000;
    p.plan.scenes[0]!.props = { words: 42 };
    expect(messages(p, library)).toEqual([
      "scene s1 (kinetic-text@1) props are invalid: words: Invalid input: expected string, received number",
      "scene s9 uses terminal-graph@1, which is not in the library",
      "scene s10 (bullet-list@1) lasts 1000 ms, allowed 3000–6000 ms",
      "the request's closest scene code-snippet@1 must be used in section 4",
    ]);
  });

  test("avatar scenes only for a channel with an avatar (FR-AV-2, V11-02c)", () => {
    const withAvatar: SceneResolver = (ref) =>
      ref === "avatar-talk@1"
        ? {
            minMs: 1500,
            maxMs: 6000,
            propsSchema: z.unknown(),
            requires: "avatar",
          }
        : library(ref);
    const p = plan();
    p.plan.scenes[2]!.scene = "avatar-talk@1";
    expect(planIssues(p, input, withAvatar).map((i) => i.message)).toEqual([
      "scene s3 uses avatar-talk@1, an avatar scene; the channel has no avatar",
    ]);
    expect(planIssues(p, { ...input, avatar: true }, withAvatar)).toEqual([]);
    // A presenter on screen for the whole video replaces them (V11-02e).
    expect(
      planIssues(
        p,
        { ...input, avatar: true, presenter: true },
        withAvatar,
      ).map((i) => i.message),
    ).toEqual([
      "scene s3 uses avatar-talk@1, an avatar scene; the presenter is already on screen for the whole video",
    ]);
  });

  test("a scene request's closest scene is used in its section", () => {
    const p = plan();
    p.sceneRequests[0]!.section = 5;
    expect(messages(p)).toEqual([
      "the request's closest scene code-snippet@1 must be used in section 5",
    ]);
  });

  test("storyboardOutputFor reports the rules as schema issues", () => {
    const full = StoryboardInput.parse({
      ...input,
      styleMd: "",
      agentOrder: ["claude-cli"],
      comment: null,
    });
    expect(storyboardOutputFor(full, library).safeParse(plan()).success).toBe(
      true,
    );
    const r = storyboardOutputFor(full).safeParse(
      worker("storyboard/missing-section"),
    );
    expect(r.error?.issues.map((i) => i.message)).toEqual([
      "no scene covers section 5 (outcome)",
    ]);
  });
});
