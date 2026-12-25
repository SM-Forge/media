import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  composeStoryboard,
  CUT_LEAD_MS,
  findCue,
  fitStarts,
  planIssues,
  PlannedScene,
  propsNamed,
  StoryboardOutput,
  storyboardAgentOutputFor,
  visualsShown,
  type ScriptOutput,
  type StoryboardInput,
  type StoryboardPlan,
  type Visual,
  type VoiceOutput,
} from "../src/index.js";

// V12-25: scenes start on a spoken word, and what is in them lands on one.

const CHANNEL = "6f1c1b7e-0000-4000-8000-0000000000c1";
const PHOTO = "6f1c1b7e-0000-4000-8000-0000000000b1";
const script = {
  sections: [
    { kind: "hook", text: "The tank burst." },
    {
      kind: "event",
      text: "The wave moved at 35 miles an hour. It brought down the houses.",
    },
  ],
} as unknown as ScriptOutput;
// Each word lasts 400 ms: "The" 0, "tank" 400, "burst." 800, "The" 1200, …
const words = script.sections
  .flatMap((s) => s.text.split(" "))
  .map((text, i) => ({
    text,
    startMs: i * 400,
    endMs: (i + 1) * 400,
    highlight: false,
  }));
const voice: VoiceOutput = {
  audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
  durationMs: words.length * 400 + 300,
  integratedLufs: -14,
  longestGapMs: 0,
  words,
};
const scene = (
  id: string,
  section: number,
  over: Partial<PlannedScene> = {},
): PlannedScene => ({
  id,
  scene: "photo@1",
  section,
  durationMs: 2000,
  props: {},
  ...over,
});
const plan = (
  scenes: PlannedScene[],
  over: Partial<StoryboardPlan> = {},
): StoryboardPlan => ({
  schemaVersion: 1,
  channelId: CHANNEL,
  language: "en",
  captions: { style: "pop" },
  scenes,
  ...over,
});
const bounds = { minMs: 1000, maxMs: 8000, propsSchema: z.unknown() };
const starts = (p: StoryboardPlan) =>
  composeStoryboard(p, script, voice, () => bounds).storyboard.scenes.map(
    (s) => s.startMs,
  );

describe("a cue", () => {
  const said = "The wave hit the wall, and the wave rose.".split(" ");
  test("is the exact word, whatever its case and punctuation", () => {
    expect(findCue(said, "Wall")).toBe(4);
    expect(findCue(said, "rose")).toBe(8);
    expect(findCue(said, "wal")).toBe(-1);
    expect(findCue(["the", "company’s", "tank"], "company's")).toBe(1);
  });
  test("can be several words, or the second time a word is said", () => {
    expect(findCue(said, "the wave")).toBe(0);
    expect(findCue(said, "the wave #2")).toBe(6);
    expect(findCue(said, "wave #3")).toBe(-1);
    expect(findCue(said, "...")).toBe(-1);
  });
  test("is found however deep it is in the props", () => {
    expect(
      propsNamed({ on: "a", cards: [{ on: "b" }, { on: null }] }, "on"),
    ).toEqual(["a", "b"]);
    expect(
      visualsShown([
        { props: { visual: "a", backdrop: null } },
        { props: { backdrop: "b", cards: [{ visual: "a" }] } },
      ]).sort(),
    ).toEqual(["a", "b"]);
  });
});

describe("scenes that start on a word", () => {
  test("change just before it, and the others keep their section's start", () => {
    // "35" is the 8th word, "It" the 12th.
    expect(
      starts(
        plan([
          scene("s1", 0),
          scene("s2", 1),
          scene("s3", 1, { from: "35" }),
          scene("s4", 1, { from: "It" }),
        ]),
      ),
    ).toEqual([0, 1200 - CUT_LEAD_MS, 2800 - CUT_LEAD_MS, 4400 - CUT_LEAD_MS]);
  });
  test("a scene without a word shares the time up to the next one that has one", () => {
    const [, second, third, fourth] = starts(
      plan([
        scene("s1", 0),
        scene("s2", 1, { durationMs: 1000 }),
        scene("s3", 1, { durationMs: 1000 }),
        scene("s4", 1, { from: "It" }),
      ]),
    );
    expect(third! - second!).toBeCloseTo((fourth! - second!) / 2, -1);
  });
  test("a plan without words or a look is timed as before", () => {
    const old = plan([scene("s1", 0), scene("s2", 1), scene("s3", 1)]);
    expect(starts(old)).toEqual([0, 1200, 3950]);
  });
  test("a scene that is too short moves its neighbour, not the whole video", () => {
    const b = { minMs: 1000, maxMs: 3000 };
    expect(fitStarts([0, 2000, 2400, 6000], [b, b, b, b], 8000)).toEqual([
      0, 2000, 3000, 6000,
    ]);
    // Too long: the next one comes earlier.
    expect(fitStarts([0, 2000, 6000], [b, b, b], 8000)).toEqual([
      0, 2000, 5000,
    ]);
    // Too short at the end: it starts earlier.
    expect(fitStarts([0, 2000, 4800], [b, b, b], 5000)).toEqual([
      0, 2000, 4000,
    ]);
  });
  test("the look, its sides and sober reach the storyboard", () => {
    const { storyboard } = composeStoryboard(
      plan(
        [scene("s1", 0, { side: "dark" }), scene("s2", 1, { side: "light" })],
        {
          look: "print",
          sober: true,
        },
      ),
      script,
      voice,
    );
    expect(storyboard).toMatchObject({
      look: "print",
      sober: true,
      scenes: [{ side: "dark" }, { side: "light" }],
    });
  });
});

describe("the plan's rules", () => {
  const visual = { assetId: PHOTO } as Visual;
  const issues = (p: StoryboardPlan, visuals: Visual[] = [visual]) =>
    planIssues(
      { plan: p, sceneRequests: [] },
      {
        channelId: CHANNEL,
        language: "en",
        script,
        captionStyle: "pop",
        visuals,
      },
    ).map((i) => i.message);

  test("a scene starts on a word of its section, after the scene before it", () => {
    expect(
      issues(plan([scene("s1", 0), scene("s2", 1, { from: "35" })])),
    ).toEqual([]);
    expect(
      issues(plan([scene("s1", 0), scene("s2", 1, { from: "tank" })])),
    ).toEqual([expect.stringContaining('starts on "tank"')]);
    expect(
      issues(
        plan([
          scene("s1", 0),
          scene("s2", 1, { from: "It" }),
          scene("s3", 1, { from: "wave" }),
        ]),
      ),
    ).toEqual([expect.stringContaining('scene s3 starts on "wave"')]);
  });
  test("a scene only waits for words spoken while it is on screen", () => {
    const at = (on: string) =>
      issues(
        plan([
          scene("s1", 0),
          scene("s2", 1, { props: { on } }),
          scene("s3", 1, { from: "It" }),
        ]),
      );
    expect(at("35")).toEqual([]);
    expect(at("houses")).toEqual([
      expect.stringContaining('waits for "houses"'),
    ]);
  });
  test("only the research's visuals can be shown", () => {
    const p = plan([
      scene("s1", 0, { props: { visual: PHOTO } }),
      scene("s2", 1, { props: { backdrop: PHOTO } }),
    ]);
    expect(issues(p)).toEqual([]);
    expect(issues(p, [])).toHaveLength(2);
  });
  test("a look gives every scene a side, and changes it at least every fourth", () => {
    const sides = (list: ("dark" | "light" | undefined)[]) =>
      issues(
        plan(
          list.map((side, i) =>
            scene(`s${i}`, i === 0 ? 0 : 1, side ? { side } : {}),
          ),
          { look: "night" },
        ),
      );
    expect(sides(["dark", "dark", "dark", "light"])).toEqual([]);
    expect(sides(["dark", "dark", "dark", "dark"])).toEqual([
      expect.stringContaining("more than 3 scenes in a row are dark"),
    ]);
    expect(sides(["dark", undefined])).toEqual([
      expect.stringContaining("needs a side"),
    ]);
    expect(
      issues(plan([scene("s1", 0, { side: "dark" }), scene("s2", 1)])),
    ).toEqual([expect.stringContaining("no look")]);
  });
  test("a sober video has no stamp", () => {
    const p = (sober: boolean) =>
      plan(
        [
          scene("s1", 0, { props: { stamp: { text: "GONE", on: null } } }),
          scene("s2", 1, { props: { stamp: null } }),
        ],
        { sober },
      );
    expect(issues(p(false))).toEqual([]);
    expect(issues(p(true))).toEqual([
      expect.stringContaining("a sober video has none"),
    ]);
  });
});

test("the agent is not asked for what it is not taught yet", () => {
  const schema = JSON.stringify(
    z.toJSONSchema(
      storyboardAgentOutputFor({
        presenter: false,
      } as StoryboardInput),
      { io: "input", unrepresentable: "any" },
    ),
  );
  for (const field of ['"from"', '"side"', '"look"', '"sober"'])
    expect(schema).not.toContain(field);
  expect(
    JSON.stringify(
      z.toJSONSchema(StoryboardOutput, { io: "input", unrepresentable: "any" }),
    ),
  ).toContain('"look"');
});
