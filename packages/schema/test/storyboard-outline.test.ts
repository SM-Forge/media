import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  joinOutline,
  readOutline,
  StoryboardInput,
  storyboardGroupFor,
  StoryboardOutline,
  type SceneResolver,
} from "../src/index.js";

// V12-68 (FR-SB-7): an outline is held to every rule that needs no props, and
// the groups cannot change what it chose.

const input = StoryboardInput.parse({
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  script: {
    hooks: [
      { text: "The old bridge fell down.", why: "a" },
      { text: "Nobody was on it.", why: "b" },
    ],
    chosenHook: 0,
    rationale: "r",
    sections: [
      { kind: "hook", text: "The old bridge fell down that very morning." },
      { kind: "cta", text: "Would you have crossed it on that day?" },
    ],
  },
  styleMd: "",
  captionStyle: "pop",
  agentOrder: ["claude-cli"],
  comment: null,
});
/** Its props are never read: an outline has none. */
const resolve: SceneResolver = (ref) =>
  ref.startsWith("nope")
    ? undefined
    : {
        minMs: 500,
        maxMs: 20_000,
        propsSchema: z.strictObject({ title: z.string() }),
        untrue: () => "never asked",
        unclear: () => "never asked",
      };
const scene = (section: number, from: string, key: string) => ({
  ...{ section, from, scene: `${key}@1`, side: "dark" as const },
  ...{ pictures: [], words: "", part: "a beat" },
});
const outline: StoryboardOutline = {
  ...{ rationale: "r", look: "night", sober: false, missing: [] },
  rhythm: "Slow, then fast.",
  scenes: [scene(0, "The old", "photo"), scene(1, "Would", "ending")],
};

describe("a storyboard's outline (V12-68)", () => {
  test("is read without props, with the time of each scene", () => {
    const read = readOutline(outline, input, resolve);
    expect(read.broken).toEqual([]);
    expect(read.remarks).toEqual([]);
    expect(read.composed.storyboard.scenes).toHaveLength(2);
  });

  test("with a presenter, the poses are not asked of it", () => {
    const presented = { ...input, avatar: true, presenter: true };
    expect(readOutline(outline, presented, resolve).broken).toEqual([]);
  });

  test("an unknown scene and a section left out break it", () => {
    const bad = { ...outline, scenes: [scene(0, "The old", "nope")] };
    const said = readOutline(bad, input, resolve)
      .broken.map((i) => i.message)
      .join("\n");
    expect(said).toContain("nope@1, which is not in the library");
    expect(said).toContain("no scene covers section 1");
  });

  test("its groups add the props, and the poses, by number", () => {
    const presenter = { pose: "wave", expression: "smile" } as const;
    const second = storyboardGroupFor({ presenter: true }).parse({
      scenes: [{ number: 2, props: '{"b":1}', presenter }],
    });
    const first = storyboardGroupFor({ presenter: false }).parse({
      scenes: [{ number: 1, props: '{"a":1}' }],
    });
    const { scenes, ...rest } = joinOutline(outline, [second, first]);
    expect(rest).not.toHaveProperty("rhythm");
    expect(scenes).toEqual([
      {
        ...{ section: 0, from: "The old", scene: "photo@1", side: "dark" },
        props: '{"a":1}',
      },
      {
        ...{ section: 1, from: "Would", scene: "ending@1", side: "dark" },
        ...{ props: '{"b":1}', presenter },
      },
    ]);
  });
});
