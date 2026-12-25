import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  PlannedScene,
  planIssues,
  ScriptOutput,
  STEP_OUTPUTS,
  StoryboardInput,
  StoryboardOutput,
  storyboardAgentOutputFor,
  storyboardOutputFor,
  wordsDuring,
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
    const posed = structuredClone(p);
    for (const s of posed.plan.scenes)
      s.presenter = { pose: "idle", expression: "neutral" };
    expect(
      planIssues(
        posed,
        { ...input, avatar: true, presenter: true },
        withAvatar,
      ).map((i) => i.message),
    ).toEqual([
      "scene s3 uses avatar-talk@1, an avatar scene; the presenter is already on screen for the whole video",
    ]);
  });

  test("with a presenter, every scene gives its pose and expression; without one, none does (V11-02f)", () => {
    const p = plan();
    const posed = structuredClone(p);
    posed.plan.scenes.forEach((s, i) => {
      s.presenter = {
        pose: i === 0 ? "wave" : "point-content",
        expression: "smile",
      };
    });
    const presenter = { ...input, avatar: true, presenter: true };
    expect(planIssues(posed, presenter, library)).toEqual([]);
    expect(planIssues(p, input, library)).toEqual([]);
    // One scene without: the agent is told which.
    delete posed.plan.scenes[1]!.presenter;
    expect(
      planIssues(posed, presenter, library).map((i) => [i.path, i.message]),
    ).toEqual([
      [
        ["plan", "scenes", 1, "presenter"],
        "scene s2 needs the presenter's pose and expression: the presenter is on screen for the whole video",
      ],
    ]);
    // A pose without a presenter on screen.
    const stray = structuredClone(p);
    stray.plan.scenes[0]!.presenter = { pose: "shrug", expression: "worried" };
    expect(planIssues(stray, input, library).map((i) => i.message)).toEqual([
      "scene s1 has a presenter pose, but no presenter is on screen: leave out presenter",
    ]);
    // Unknown poses and expressions are refused by the schema.
    for (const bad of [
      { pose: "dab", expression: "smile" },
      { pose: "wave", expression: "angry" },
    ])
      expect(
        PlannedScene.safeParse({ ...p.plan.scenes[0], presenter: bad }).success,
      ).toBe(false);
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

describe("the agent's answer (V11-02f fix)", () => {
  const full = StoryboardInput.parse({
    ...input,
    styleMd: "",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  const withPresenter = { ...full, avatar: true, presenter: true };
  /** The scene and plan objects of the JSON Schema the agent is given. */
  const shape = (i: StoryboardInput) => {
    const json = z.toJSONSchema(storyboardAgentOutputFor(i), {
      io: "output",
      unrepresentable: "any",
    }) as unknown as {
      properties: {
        plan: {
          properties: Record<string, unknown> & {
            scenes: {
              items: { properties: object; required: string[] };
            };
          };
        };
      };
    };
    const plan = json.properties.plan.properties;
    return { plan, scene: plan.scenes.items };
  };

  test("the agent is given no field it should leave out", () => {
    // The CLIs' strict mode requires every property: an optional field would be filled.
    const none = shape(full);
    expect(Object.keys(none.scene.properties)).not.toContain("presenter");
    expect(Object.keys(none.plan)).not.toContain("music");
    const posed = shape(withPresenter);
    expect(posed.scene.required).toContain("presenter");
    expect(Object.keys(posed.plan)).not.toContain("music");
  });

  test("its answer is a storyboard output, with the same rules", () => {
    const p = plan();
    expect(storyboardAgentOutputFor(full, library).safeParse(p).success).toBe(
      true,
    );
    expect(storyboardOutputFor(full, library).safeParse(p).success).toBe(true);
    // Without a presenter, a pose is not part of the answer at all.
    const stray = structuredClone(p);
    stray.plan.scenes[0]!.presenter = { pose: "shrug", expression: "worried" };
    expect(storyboardAgentOutputFor(full).safeParse(stray).success).toBe(false);
    // With one, every scene needs its pose.
    expect(storyboardAgentOutputFor(withPresenter).safeParse(p).success).toBe(
      false,
    );
    const posed = structuredClone(p);
    for (const s of posed.plan.scenes)
      s.presenter = { pose: "present", expression: "smile" };
    expect(
      storyboardAgentOutputFor(withPresenter, library).safeParse(posed).success,
    ).toBe(true);
    // Music is never asked for.
    const music = structuredClone(p);
    music.plan.music = { item: "", gainDb: -12 };
    expect(storyboardAgentOutputFor(full).safeParse(music).success).toBe(false);
  });
});

describe("drawings in a plan (V12-27, FR-SB-6)", () => {
  const BRIEF = "The inside of a lock while its key turns";
  const planned = (instead: unknown, more: object = {}) => {
    const p = plan();
    const at = p.plan.scenes.findIndex((s) => s.scene !== "bullet-list@1");
    Object.assign(p.plan.scenes[at]!, {
      scene: "drawing@1",
      durationMs: 3000,
      props: { brief: BRIEF, instead, ...more },
    });
    return p;
  };
  const card = { scene: "kinetic-text@1", props: { words: "a lock" } };

  test("one with a scene to take its place is fine", () => {
    expect(messages(planned(card), library)).toEqual([]);
    // Drawn: the other scene is no longer needed.
    expect(messages(planned(null, { drawing: {} }), library)).toEqual([]);
  });

  test.each([
    ["none", null, "name the scene that is shown"],
    ["unknown", { ...card, scene: "terminal-graph@1" }, "is not a scene"],
    ["a drawing", { ...card, scene: "drawing@2" }, "is not a scene"],
    ["wrong props", { ...card, props: {} }, "props that are not valid"],
    ["too long", { scene: "short@1", props: {} }, "cannot last 3000 ms"],
  ])("the scene instead: %s", (_, instead, why) => {
    const found = messages(planned(instead), (ref) =>
      ref === "short@1"
        ? { minMs: 500, maxMs: 2000, propsSchema: z.unknown() }
        : library(ref),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(why);
  });

  test("at most two in a video", () => {
    const p = plan();
    for (const s of p.plan.scenes.slice(0, 3))
      Object.assign(s, {
        scene: "drawing@1",
        props: { brief: BRIEF, instead: card },
      });
    expect(messages(p)).toContain("3 drawings: a video has at most 2");
  });

  test("the words of a scene go from its own to the next one's", () => {
    const p = plan().plan;
    const text = script.sections[p.scenes[0]!.section]!.text.split(/\s+/);
    p.scenes = [
      { ...p.scenes[0]!, from: text[1]! },
      { ...p.scenes[0]!, id: "b", from: text[3]! },
    ];
    expect(wordsDuring(p, script, 0)).toEqual(text.slice(1, 3));
    expect(wordsDuring(p, script, 1)).toEqual(text.slice(3));
  });
});
