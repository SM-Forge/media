import { describe, expect, test } from "vitest";
import {
  hasStructureOverride,
  isMeasurable,
  NEVER_COPY,
  renderStyleMd,
  StyleAnswer,
  styleForStory,
  StyleGuide,
  type StyleGuide as Guide,
} from "../src/index.js";

// V1-24 Done when: 15–25 measurable rules plus a never-do list (PRD FR-CH-3).

const rule = (i: number) => ({
  area: "pacing" as const,
  rule: `Change the scene every ${i}–${i + 2} s.`,
  evidence: `Median shot ${i}.5 s in 3 of 5 references.`,
});
const guide = (over: Partial<Guide> = {}): Guide => ({
  rules: Array.from({ length: 15 }, (_, i) => rule(i + 1)),
  neverDo: [
    "Never open with a greeting.",
    "Never show a full sentence at once.",
    "Never use stock photos.",
  ],
  differences: ["ref-1 has no face cam; ref-2 does."],
  structure: null,
  ...over,
});
const messages = (r: { error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message) ?? [];

describe("StyleGuide (FR-CH-3)", () => {
  test("15–25 measurable rules, 3–10 never-do items, at least 1 difference", () => {
    expect(StyleGuide.safeParse(guide()).success).toBe(true);
    const many = Array.from({ length: 25 }, (_, i) => rule(i));
    expect(StyleGuide.safeParse(guide({ rules: many })).success).toBe(true);
    expect(
      messages(StyleGuide.safeParse(guide({ rules: guide().rules.slice(1) }))),
    ).toEqual(["STYLE.md needs 15–25 measurable rules (each with a number)"]);
    expect(
      StyleGuide.safeParse(guide({ rules: [...many, rule(26)] })).success,
    ).toBe(false);
    expect(
      StyleGuide.safeParse(guide({ neverDo: guide().neverDo.slice(1) }))
        .success,
    ).toBe(false);
    expect(StyleGuide.safeParse(guide({ differences: [] })).success).toBe(
      false,
    );
  });

  test("a rule is measurable when it holds a number", () => {
    expect(isMeasurable("Show at most 3 caption words.")).toBe(true);
    expect(isMeasurable("Keep the look calm and premium.")).toBe(false);
    const vague = {
      ...rule(1),
      rule: "Keep the look calm and premium at all times.",
    };
    const rules = [vague, ...guide().rules.slice(1)];
    expect(messages(StyleGuide.safeParse(guide({ rules })))).toEqual([
      "a rule must be measurable: give it a number",
    ]);
    // The agent's answer takes it: the worker drops it.
    expect(StyleAnswer.safeParse(guide({ rules })).success).toBe(true);
  });

  test("rules and items have bounded lengths", () => {
    const long = { ...rule(1), rule: `Cut every 2 s ${"x".repeat(200)}` };
    expect(
      StyleGuide.safeParse(guide({ rules: [long, ...guide().rules.slice(1)] }))
        .success,
    ).toBe(false);
  });
});

describe("renderStyleMd", () => {
  test("tells to be inspired, never to copy, and puts that first in the never-do list", () => {
    const md = renderStyleMd(guide(), 5);
    expect(md).toContain(
      "Measured from 5 reference videos (PRD FR-CH-3). Be inspired by them, never copy them",
    );
    const never = md.slice(md.indexOf("## Never do"));
    expect(never.split("\n")[2]).toBe(`- ${NEVER_COPY}`);
    expect(md).toContain(
      "1. **Pacing:** Change the scene every 1–3 s. _(Measured: Median shot 1.5 s in 3 of 5 references.)_",
    );
    expect(md).toContain("- Never use stock photos.");
    expect(md).toContain("## How the references differ");
    expect(md.endsWith("\n")).toBe(true);
  });

  test("a Structure section only when the references all keep one order (FR-SC-2)", () => {
    const plain = renderStyleMd(
      guide({ rules: guide().rules.map((r) => ({ ...r, area: "structure" })) }),
      3,
    );
    // A rule about order is labelled "Order", so it never reads as the override.
    expect(plain).toContain("**Order:**");
    expect(hasStructureOverride(plain)).toBe(false);
    // Nor does it reach a script: the story sets the order.
    expect(styleForStory(plain)).not.toContain("**Order:**");
    expect(styleForStory(plain)).toContain("- Never use stock photos.");
    const paced = renderStyleMd(guide(), 3);
    expect(styleForStory(paced)).toBe(paced);
    const own = renderStyleMd(
      guide({
        structure: [
          "Hook, 0–3 s",
          "One story, 3–40 s",
          "Call to action, last 4 s",
        ],
      }),
      3,
    );
    expect(hasStructureOverride(own)).toBe(true);
    expect(own).toContain(
      "## Structure\n\n1. Hook, 0–3 s\n2. One story, 3–40 s",
    );
  });
});
