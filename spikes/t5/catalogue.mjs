// The prototype scene catalogue shared by T4 (render) and T5 (agents).
// Each entry mirrors the TRD §4.4 contract minus the component.
import { z } from "zod";

const text = (max) => z.string().min(1).max(max);
export const ICONS = [
  "bolt",
  "lock",
  "warning",
  "check",
  "clock",
  "cpu",
  "git",
  "search",
];

export const SCENES = [
  {
    key: "title-card",
    version: 1,
    minMs: 1500,
    maxMs: 4000,
    description: "Opening title with an optional subtitle. Use for the hook.",
    propsSchema: z
      .object({ title: text(60), subtitle: text(80).nullable() })
      .strict(),
  },
  {
    key: "kinetic-text",
    version: 1,
    minMs: 1500,
    maxMs: 3500,
    description:
      "A short phrase (≤ 8 words) animating word by word; one word can be emphasised.",
    propsSchema: z
      .object({ words: text(60), emphasis: text(20).nullable() })
      .strict(),
  },
  {
    key: "big-number",
    version: 1,
    minMs: 1500,
    maxMs: 4000,
    description:
      "One large number or short value with a label. Every number needs a source note from the brief.",
    propsSchema: z
      .object({ value: text(12), label: text(60), sourceNote: text(80) })
      .strict(),
  },
  {
    key: "bullet-list",
    version: 1,
    minMs: 3000,
    maxMs: 6000,
    description:
      "A heading and 2 to 4 short bullet points that appear one by one.",
    propsSchema: z
      .object({ heading: text(50), items: z.array(text(50)).min(2).max(4) })
      .strict(),
  },
  {
    key: "code-snippet",
    version: 1,
    minMs: 3000,
    maxMs: 6000,
    description:
      "A short code or terminal snippet (≤ 8 lines) typed on screen, with an optional caption.",
    propsSchema: z
      .object({
        language: z.enum(["bash", "js", "ts", "python", "json", "text"]),
        code: text(400),
        caption: text(60).nullable(),
      })
      .strict()
      .refine(
        (p) => p.code.split("\n").length <= 8,
        "code must be at most 8 lines",
      ),
  },
  {
    key: "compare-split",
    version: 1,
    minMs: 2500,
    maxMs: 6000,
    description: "Two columns compared side by side (before/after, A vs B).",
    propsSchema: z
      .object({
        leftLabel: text(20),
        leftText: text(70),
        rightLabel: text(20),
        rightText: text(70),
      })
      .strict(),
  },
  {
    key: "icon-callout",
    version: 1,
    minMs: 1500,
    maxMs: 4000,
    description: `One icon (${ICONS.join(", ")}) with a short statement.`,
    propsSchema: z.object({ icon: z.enum(ICONS), text: text(70) }).strict(),
  },
  {
    key: "cta-end",
    version: 1,
    minMs: 2500,
    maxMs: 5000,
    description:
      "Closing call to action: comment the keyword to get something.",
    propsSchema: z.object({ keyword: text(20), line: text(70) }).strict(),
  },
];

export const ref = (s) => `${s.key}@${s.version}`;
export const byRef = new Map(SCENES.map((s) => [ref(s), s]));

/** What an agent sees: key@version, description, bounds and props as JSON Schema; never code. */
export function catalogueForAgent() {
  return SCENES.map((s) => ({
    scene: ref(s),
    description: s.description,
    minMs: s.minMs,
    maxMs: s.maxMs,
    props: z.toJSONSchema(s.propsSchema, {
      io: "input",
      unrepresentable: "any",
    }),
  }));
}
