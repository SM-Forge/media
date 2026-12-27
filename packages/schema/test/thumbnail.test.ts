import { afterEach, describe, expect, test, vi } from "vitest";
import {
  agentAnswer,
  AGENT_WORK,
  ALL_STEP_KINDS,
  ASSET_KINDS,
  AssetKind,
  besideOf,
  chosenThumbnail,
  ClaimedJob,
  DEFAULT_AGENT_CHOICES,
  hasAgent,
  readsComments,
  SET_HOUR_MODES,
  STEP_KINDS,
  STEP_OUTPUTS,
  stepsAfter,
  stepsBefore,
  type StepKind,
  ThumbnailAction,
  ThumbnailInput,
  ThumbnailOutput,
  type ThumbnailIdea,
} from "../src/index.js";

// V12-99 (FR-PL-1): the contract of the thumbnail step.

const ID = "6f1c1b7e-0000-4000-8000-0000000000a1";
const idea = (over: Partial<ThumbnailIdea> = {}): ThumbnailIdea => ({
  idea: "A wanted poster",
  why: "A bird as an outlaw is funny at once.",
  layout: "poster",
  settings: { paper: "#e8dcc0" },
  pictures: [
    {
      from: { type: "visual", visual: ID },
      crop: { x: 0.1, y: 0, width: 0.8, height: 1 },
    },
  ],
  words: ["Wanted", "by the\narmy"],
  credit: "Photo: Jane Doe, CC BY 4.0",
  uses: { facts: ["It was 1932."], lines: ["The army lost."], scenes: ["s1"] },
  ...over,
});
const option = (over: Partial<ThumbnailIdea> = {}) => ({
  ...idea(over),
  firstWords: null,
  pngAssetId: ID,
  jpegAssetId: ID,
});
const output = {
  type: "options" as const,
  options: [option(), option({ layout: "two-halves" }), option()],
  tip: { option: 1, reason: "It reads at the smallest size." },
  choice: { option: 1, by: "agent" as const },
};

describe("what the step stores", () => {
  test("three options, the agent's tip, and who chose", () => {
    const made = ThumbnailOutput.parse(output);
    expect(chosenThumbnail(made)?.layout).toBe("two-halves");
    const owner = { ...output, choice: { option: 2, by: "owner" } };
    expect(ThumbnailOutput.safeParse(owner).success).toBe(true);
    for (const wrong of [
      { ...output, options: output.options.slice(1) },
      { ...output, choice: { option: 3, by: "owner" } },
      { ...output, choice: { option: 0, by: "agent" } },
    ])
      expect(ThumbnailOutput.safeParse(wrong).success).toBe(false);
  });

  test("a layout this version does not know is read as any other", () => {
    const later = {
      ...output,
      options: output.options.map((o) => ({ ...o, layout: "hologram-2" })),
    };
    expect(STEP_OUTPUTS.thumbnail.parse(later)).toEqual(later);
  });

  test("a crop shows something, and an option has words", () => {
    const picture = idea().pictures[0]!;
    const flat = { ...picture, crop: { ...picture.crop, width: 0 } };
    for (const wrong of [option({ pictures: [flat] }), option({ words: [] })])
      expect(
        ThumbnailOutput.safeParse({
          ...output,
          options: [wrong, option(), option()],
        }).success,
      ).toBe(false);
  });

  test("the plain title card has no option, and nothing for the agent to change", () => {
    const card = ThumbnailOutput.parse({ type: "title_card" });
    expect(chosenThumbnail(card)).toBeUndefined();
    expect(agentAnswer("thumbnail", card)).toBeUndefined();
    expect(agentAnswer("thumbnail", null)).toBeUndefined();
  });

  test("a revision gives the agent its ideas, without the files", () => {
    expect(agentAnswer("thumbnail", output)).toEqual([
      idea(),
      idea({ layout: "two-halves" }),
      idea(),
    ]);
    expect([hasAgent("thumbnail"), readsComments("thumbnail")]).toEqual([
      true,
      false,
    ]);
  });
});

test("the job makes new ideas, variants of one, or draws changed words again", () => {
  const { task } = ThumbnailInput.shape;
  const design = { ...idea(), firstWords: ["Dangerous"] };
  for (const good of [
    { type: "ideas" },
    { type: "variants", of: idea() },
    {
      type: "redraw",
      options: [design, design, design],
      tip: output.tip,
      choice: { option: 0, by: "owner" },
      approve: true,
    },
  ])
    expect(task.parse(good)).toEqual(good);
  expect(task.safeParse({ type: "variants" }).success).toBe(false);
});

test("the owner chooses, changes words, asks for others, or goes on without", () => {
  for (const action of [
    { action: "choose", option: 2 },
    { action: "words", option: 0, words: ["Wanted"], approve: true },
    { action: "others", comment: "Closer to the bird", variantsOf: 1 },
    { action: "others", comment: "Less of a joke", variantsOf: null },
    { action: "title_card" },
  ])
    expect(ThumbnailAction.parse(action)).toEqual(action);
  expect(
    ThumbnailAction.safeParse({ action: "others", comment: " ", variantsOf: 1 })
      .success,
  ).toBe(false);
});

test("the step stands beside the preview, and only the pack waits for it", () => {
  expect(STEP_KINDS).toEqual(ALL_STEP_KINDS);
  expect(stepsBefore("thumbnail")).toEqual([
    "topic",
    "research",
    "script",
    "storyboard",
  ]);
  expect(stepsAfter("thumbnail")).toEqual(["publish_pack"]);
  expect(stepsBefore("final")).not.toContain("thumbnail");
  expect(AGENT_WORK).toContain("thumbnail");
  expect(SET_HOUR_MODES.thumbnail).toBe("auto");
  expect(ASSET_KINDS).toEqual(AssetKind.options);
  expect(
    ["storyboard", "preview", "thumbnail", "final"].map((k) =>
      besideOf(k as StepKind),
    ),
  ).toEqual(["voice", "thumbnail", "preview", undefined]);
});

test("a worker keeps the owner's choices when the Studio knows other work than it does", () => {
  const job = { id: "j", attempt: 1, input: {}, kind: "pictures" };
  const mine = structuredClone(DEFAULT_AGENT_CHOICES);
  mine.script["claude-cli"].effort = "max";
  const fewer: Partial<typeof mine> = { ...mine };
  delete fewer.style;
  for (const agents of [{ ...mine, dance: mine.script }, fewer])
    expect(ClaimedJob.parse({ ...job, agents }).agents).toEqual(mine);
  for (const agents of [null, "none"])
    expect(ClaimedJob.parse({ ...job, agents }).agents).toBeUndefined();
});

describe("switched off, in the one place: as the version before reads it", () => {
  afterEach(() => {
    vi.doUnmock("../src/thumbnail-switch.js");
    vi.resetModules();
  });

  test("it is a kind that can be read, in no list that is shown, needed or written", async () => {
    vi.resetModules();
    vi.doMock("../src/thumbnail-switch.js", () => ({ THUMBNAIL_STEP: false }));
    const off = await import("../src/index.js");
    expect(off.ALL_STEP_KINDS).toContain("thumbnail");
    expect(off.STEP_KINDS).toEqual(
      ALL_STEP_KINDS.filter((k) => k !== "thumbnail"),
    );
    expect(off.STEP_NEEDS.publish_pack).toEqual(["final"]);
    expect(off.besideOf("preview")).toBeUndefined();
    expect(off.ASSET_KINDS.filter((k) => k.startsWith("thumbnail"))).toEqual(
      [],
    );
    expect(off.AGENT_WORK).not.toContain("thumbnail");
    expect(off.DEFAULT_AGENT_CHOICES).not.toHaveProperty("thumbnail");
    expect(off.SET_HOUR_MODES).not.toHaveProperty("thumbnail");
    // What a later version left is out of date after a change there too.
    expect(off.stepsAfter("script")).toContain("thumbnail");
  });
});
