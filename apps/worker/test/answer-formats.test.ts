import { cliJsonSchema } from "@media/agents";
import {
  Drawing,
  publishTextsFor,
  researchBriefFor,
  scriptOutputFor,
  storyboardAnswerFor,
  StyleAnswer,
  trendPicksFor,
  type PublishPackInput,
  type ScriptInput,
} from "@media/schema";
import { z } from "zod";
import { describe, expect, test } from "vitest";
import { ChoiceAnswer, MomentsAnswer, ThumbnailAnswer } from "../src/index.js";

// Codex sends the answer's schema to an API that takes only part of JSON
// Schema, and refuses the whole run otherwise. The recorded answers the other
// tests replay never meet it, so each agent job's schema is checked here.

/** What the API's strict mode would refuse. */
function refused(node: unknown, at = "(root)"): string[] {
  if (!node || typeof node !== "object" || Array.isArray(node))
    return [`${at}: not a schema`];
  const s = node as Record<string, unknown>;
  const issues = ["oneOf", "allOf", "not", "propertyNames"]
    .filter((k) => k in s)
    .map((k) => `${at}: ${k}`);
  if (!("type" in s || "anyOf" in s || "$ref" in s))
    issues.push(`${at}: no type`);
  if (Array.isArray(s.anyOf))
    s.anyOf.forEach((x, i) => issues.push(...refused(x, `${at}|${i}`)));
  if (s.type === "array") issues.push(...refused(s.items, `${at}[]`));
  if (s.type === "object") {
    const props = (s.properties ?? {}) as Record<string, unknown>;
    if (s.additionalProperties !== false) issues.push(`${at}: open`);
    if (JSON.stringify(s.required ?? []) !== JSON.stringify(Object.keys(props)))
      issues.push(`${at}: an optional property`);
    for (const [k, v] of Object.entries(props))
      issues.push(...refused(v, `${at}.${k}`));
  }
  for (const [k, v] of Object.entries((s.$defs ?? {}) as object))
    issues.push(...refused(v, `${at}#${k}`));
  return issues;
}

describe("every agent job has a strict answer format for Claude and Codex", () => {
  const text = { type: "text", text: "a topic" } as const;
  test.each<[string, () => z.ZodType]>([
    ["research", () => researchBriefFor(text)],
    [
      "research of an app",
      () => researchBriefFor({ type: "app", repo: "https://example.com/a" }),
    ],
    ["script", () => scriptOutputFor({ language: "en" } as ScriptInput)],
    [
      "publish pack",
      () =>
        publishTextsFor({
          platforms: ["instagram", "facebook", "tiktok", "youtube_shorts"],
        } as PublishPackInput),
    ],
    ["topic scan", () => trendPicksFor(3)],
    ["STYLE.md", () => StyleAnswer],
    ["thumbnail", () => ThumbnailAnswer],
    ["storyboard", () => storyboardAnswerFor({ presenter: false })],
    [
      "storyboard with a presenter",
      () => storyboardAnswerFor({ presenter: true }),
    ],
    [
      "storyboard with earlier drawings",
      () => storyboardAnswerFor({ presenter: false, drawn: [] }),
    ],
    [
      "storyboard with both",
      () => storyboardAnswerFor({ presenter: true, drawn: [] }),
    ],
    ...[false, true].flatMap((presenter) =>
      [undefined, [] as []].map((drawn): [string, () => z.ZodType] => [
        `scene revision (presenter: ${presenter}, drawings: ${!!drawn})`,
        () => storyboardAnswerFor({ presenter, drawn }, true),
      ]),
    ),
    ["a drawing", () => Drawing],
    ["the moments to hear", () => MomentsAnswer],
    ["the sounds for them", () => ChoiceAnswer],
  ])("%s", (_, schema) => {
    const json = cliJsonSchema(schema());
    expect(json.type).toBe("object");
    expect(refused(json)).toEqual([]);
  });

  test("the publish pack asks for a Facebook key, which older packs lack", () => {
    const json = cliJsonSchema(
      publishTextsFor({ platforms: ["facebook"], ctaKeyword: null }),
    ) as { properties: { posts: { required: string[] } } };
    expect(json.properties.posts.required).toContain("facebook");
  });

  test("the check finds what Codex refused: props of no type", () => {
    const open = z.strictObject({ props: z.unknown() });
    expect(refused(cliJsonSchema(open))).toEqual(["(root).props: no type"]);
  });
});
