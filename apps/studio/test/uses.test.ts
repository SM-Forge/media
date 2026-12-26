import type { StepKind } from "@media/schema";
import { describe, expect, test } from "vitest";
import { STEP_USES, usesTheSame } from "../src/domain/index.js";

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
