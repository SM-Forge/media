import { readFileSync } from "node:fs";
import { generateLook, type ChannelAvatar } from "@media/schema";
import { describe, expect, test } from "vitest";
import type { channel } from "../src/db/schema.js";
import {
  finalInput,
  storyboardInput,
  voiceInput,
  type InputContext,
} from "../src/pipeline/inputs.js";
import { channelInput } from "./helpers/fixtures.js";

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
