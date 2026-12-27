import { readFileSync } from "node:fs";
import {
  generateLook,
  hasJob,
  STEP_KINDS,
  type ChannelAvatar,
} from "@media/schema";
import { describe, expect, test } from "vitest";
import type { channel } from "../src/db/schema.js";
import {
  finalInput,
  INPUT_BUILDERS,
  storyboardInput,
  voiceInput,
  type InputContext,
} from "../src/pipeline/inputs.js";
import { STEP_USES } from "../src/domain/index.js";
import { channelInput } from "./helpers/fixtures.js";
import { thumbnailOutput } from "./helpers/thumbnail.js";

// V11-02c (FR-AV-1, FR-AV-2): a channel's avatar reaches the storyboard (its
// scenes are offered), the voice (mouth shapes) and the final render (the look).

const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );

const CHANNEL = "6f1c1b7e-0000-4000-8000-0000000000c1";
const AVATAR: ChannelAvatar = {
  seed: "presenter",
  look: generateLook("presenter", { accent: "#7ee787", fg: "#f5f7fa" }),
  presence: "scenes",
};

function context(avatar: ChannelAvatar | null): InputContext {
  const row = {
    ...channelInput(),
    id: CHANNEL,
    topicSources: [],
    avatar,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as typeof channel.$inferSelect;
  const plan = worker("storyboard/plan") as { plan: object };
  return {
    video: {
      id: "6f1c1b7e-0000-4000-8000-0000000000f1",
      channelId: CHANNEL,
      title: "Git aliases",
      topic: { type: "text", text: "git aliases" },
      voice: null,
    },
    channel: row,
    approved: {
      script: { version: 1, output: worker("script/en-script") },
      storyboard: {
        version: 1,
        output: { ...plan, plan: { ...plan.plan, channelId: CHANNEL } },
      },
      voice: {
        version: 1,
        output: {
          audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
          durationMs: 42_106,
          integratedLufs: -14.3,
          longestGapMs: 357,
          words: [{ text: "Three", startMs: 10, endMs: 340, highlight: false }],
        },
      },
    },
  };
}

describe("step inputs and the channel's avatar (V11-02c)", () => {
  test("with an avatar: avatar scenes offered, a lip-synced take, the look rendered", () => {
    const ctx = context(AVATAR);
    expect(storyboardInput(ctx).avatar).toBe(true);
    expect(voiceInput(ctx).lipSync).toBe(true);
    expect(finalInput(ctx).avatar).toEqual(AVATAR.look);
    // V12-46: this Studio shows what the finished film is checked for.
    expect(finalInput(ctx).check).toBe(true);
  });

  test("a presenter for the whole video (V11-02e): no avatar scenes, the presenter rendered", () => {
    const ctx = context({ ...AVATAR, presence: "always" });
    expect(storyboardInput(ctx)).toMatchObject({
      avatar: true,
      presenter: true,
    });
    expect(finalInput(ctx)).toMatchObject({
      avatar: AVATAR.look,
      presenter: true,
    });
    expect(storyboardInput(context(AVATAR)).presenter).toBe(false);
  });

  test("the research's pictures reach the storyboard and the final render (V12-25)", () => {
    const brief = worker("research/text-brief") as object;
    const photo = {
      kind: "image",
      assetId: "6f1c1b7e-0000-4000-8000-0000000000b1",
      shows: "The tank",
      source: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
      licence: "CC0",
      credit: null,
      width: 1600,
      height: 2400,
    };
    const ctx = context(null);
    expect(storyboardInput(ctx).visuals).toEqual([]);
    ctx.approved.research = {
      version: 1,
      output: { ...brief, visuals: [photo] },
    };
    expect(storyboardInput(ctx).visuals).toEqual([photo]);
    expect(finalInput(ctx).visuals).toEqual([photo]);
    // A brief from before has none.
    ctx.approved.research = { version: 1, output: brief };
    expect(finalInput(ctx).visuals).toEqual([]);
  });

  test("without one: none of it", () => {
    const ctx = context(null);
    expect(storyboardInput(ctx).avatar).toBe(false);
    expect(voiceInput(ctx)).not.toHaveProperty("lipSync");
    expect(finalInput(ctx).avatar).toBeNull();
    expect(storyboardInput(ctx).presenter).toBe(false);
    expect(finalInput(ctx).presenter).toBe(false);
  });
});

test("every step that is on can be started: one without a builder would hold its video for ever", () => {
  expect(Object.keys(INPUT_BUILDERS).toSorted()).toEqual(
    STEP_KINDS.filter(hasJob).toSorted(),
  );
});

test("every part of an input is either compared when an earlier step changes, or left out on purpose (FR-PL-6)", () => {
  // The channel's settings, version numbers, comments, the memory of other
  // videos, and what the Studio knows. A new part goes here or in STEP_USES.
  const leftOut = [
    ...["language", "agentOrder", "styleMd", "ctaKeyword", "channelId"],
    ...["captionStyle", "avatar", "presenter", "brandKit", "zone", "platforms"],
    ...["voice", "pace", "lipSync", "check", "comment"],
    ...["storyboardStepVersion", "voiceStepVersion"],
    ...["banned", "recent", "kept", "mostDrawings", "task"],
  ];
  const ctx = context(AVATAR);
  // This voice reads the script line by line.
  ctx.video.voice = { source: "library", engine: "qwen3", voice: "Aiden" };
  ctx.approved.research = {
    version: 1,
    output: worker("research/text-brief"),
  };
  const ID = "6f1c1b7e-0000-4000-8000-0000000000a2";
  ctx.approved.thumbnail = { version: 1, output: thumbnailOutput(ID, ID) };
  for (const kind of STEP_KINDS) {
    const parts = Object.keys((INPUT_BUILDERS[kind]?.(ctx) ?? {}) as object);
    const uses = STEP_USES[kind];
    expect(parts, kind).toEqual(expect.arrayContaining([...uses]));
    // Only the voice step's own voice is a setting; for the others it is the take.
    const settings = leftOut.filter((k) => k !== "voice" || kind === "voice");
    expect(
      parts.filter((k) => !uses.includes(k) && !settings.includes(k)),
      kind,
    ).toEqual([]);
  }
});
