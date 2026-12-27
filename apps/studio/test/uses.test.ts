import type { StepKind, ThumbnailOutput } from "@media/schema";
import { describe, expect, test } from "vitest";
import { STEP_USES, thumbnailFits, usesTheSame } from "../src/domain/index.js";

// FR-PL-6: what each step uses of the steps before it, and the comparison.
// `inputs.test.ts` holds the table against what the builders really read.

describe("whether a step would be made from the same things", () => {
  const made = { text: "a b", beats: [1], lines: undefined, comment: "x" };

  test("the order of keys, undefined, and what is no part of it do not count", () => {
    expect(
      usesTheSame("voice", made, { beats: [1], text: "a b", comment: null }),
    ).toBe(true);
    expect(
      usesTheSame(
        "final",
        {
          plan: { a: 1, b: undefined },
          script: 1,
          voice: 1,
          visuals: [],
          sounds: [],
        },
        {
          plan: { a: 1 },
          script: 1,
          voice: 1,
          visuals: [],
          sounds: [],
          zone: 9,
        },
      ),
    ).toBe(true);
  });

  test("every part counts, and one that was not there before", () => {
    for (const kind of Object.keys(STEP_USES) as StepKind[]) {
      const input = Object.fromEntries(STEP_USES[kind].map((k) => [k, [k]]));
      expect(usesTheSame(kind, input, structuredClone(input))).toBe(true);
      for (const part of STEP_USES[kind]) {
        expect(usesTheSame(kind, input, { ...input, [part]: ["new"] })).toBe(
          false,
        );
        expect(usesTheSame(kind, { ...input, [part]: undefined }, input)).toBe(
          false,
        );
      }
    }
  });

  test("what is no input cannot be compared", () => {
    for (const none of [null, undefined, "text", 1]) {
      expect(usesTheSame("voice", none, made)).toBe(false);
      expect(usesTheSame("voice", made, none)).toBe(false);
    }
  });
});

describe("whether a thumbnail still fits (V12-99): only what its chosen option uses counts", () => {
  const ID = "6f1c1b7e-0000-4000-8000-0000000000a1";
  const scene = (id: string, props: object = { text: id }) => ({
    id,
    scene: "photo@1",
    section: 0,
    durationMs: 1_000,
    props,
  });
  const crop = { x: 0, y: 0, width: 1, height: 1 };
  const made = {
    script: {
      hooks: [
        { text: "Two guns.", why: "w" },
        { text: "Birds.", why: "w" },
      ],
      chosenHook: 0,
      rationale: "r",
      sections: [
        { kind: "hook" as const, text: "Two guns. A thousand birds." },
        { kind: "point" as const, text: "The reward was small." },
      ],
    },
    plan: {
      schemaVersion: 1,
      channelId: ID,
      language: "en",
      captions: { style: "pop" },
      scenes: [scene("s1"), scene("s2"), scene("s3")],
    },
    visuals: [{ assetId: ID, shows: "An emu" }],
    facts: ["It was 1932.", "The reward was small."],
  } as unknown as Parameters<typeof thumbnailFits>[1];
  const option = {
    pictures: [
      { from: { type: "visual", visual: ID }, crop },
      { from: { type: "drawing", scene: "s2" }, crop },
    ],
    uses: { facts: ["It was 1932."], lines: ["Two guns."], scenes: ["s1"] },
  };
  const other = {
    pictures: [],
    uses: { facts: ["gone"], lines: ["gone"], scenes: ["gone"] },
  };
  const output = (chosen: object = option) =>
    ({
      type: "options",
      options: [other, chosen, other],
      choice: { option: 1, by: "agent" },
    }) as unknown as ThumbnailOutput;
  type Parts = typeof made;
  const after = (change: (now: Parts) => void, chosen?: object) => {
    const now = structuredClone(made);
    change(now);
    return thumbnailFits(output(chosen), made, now);
  };

  test("a change of what it does not use leaves it", () => {
    expect(
      after((now) => {
        now.script.sections[1]!.text = "The reward was large.";
        now.script.rationale = "another";
        now.facts.pop();
        now.plan.scenes.pop();
        now.plan.scenes[0]!.durationMs = 2_000;
        now.plan.sober = false;
      }),
    ).toBe(true);
  });

  test.each<[string, (now: Parts) => void]>([
    ["a line", (n) => (n.script.sections[0]!.text = "Three guns.")],
    ["a fact", (n) => n.facts.shift()],
    ["a scene", (n) => (n.plan.scenes[0]!.props = { text: "new" })],
    ["a drawing", (n) => (n.plan.scenes[1]!.props = { text: "new" })],
    ["a scene that is gone", (n) => n.plan.scenes.shift()],
    ["a picture", (n) => (n.visuals[0]!.shows = "A duck")],
    ["a picture that is gone", (n) => n.visuals.pop()],
    ["the tone", (n) => (n.plan.sober = true)],
  ])("a change of %s it uses makes it out of date", (_, change) => {
    expect(after(change)).toBe(false);
  });

  test("what cannot be compared is made again; a plain title card always fits", () => {
    const unknown = { ...option, uses: { ...option.uses, scenes: ["s9"] } };
    expect(after(() => undefined, unknown)).toBe(false);
    expect(thumbnailFits({ type: "title_card" }, made, made)).toBe(true);
  });
});
