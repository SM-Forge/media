import { cliJsonSchema } from "@media/agents";
import { catalogueForAgent, resolveScene } from "@media/scenes";
import {
  Drawing,
  publishTextsFor,
  researchBriefFor,
  scriptOutputFor,
  storyboardAgentOutputFor,
  StyleAnswer,
  trendPicksFor,
  type PublishPackInput,
  type ScriptInput,
  type StoryboardInput,
} from "@media/schema";
import type { z } from "zod";
import { beforeAll, describe, expect, test } from "vitest";
import { fixture } from "./helpers.js";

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

let storyboard: StoryboardInput;
beforeAll(async () => {
  storyboard = {
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    script: (await fixture("script/en-script")) as StoryboardInput["script"],
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["codex-cli"],
    avatar: false,
    presenter: false,
    visuals: [],
    facts: [],
    comment: null,
  };
});

describe("every agent job's answer format is one Codex takes", () => {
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
          platforms: ["instagram", "tiktok", "youtube_shorts"],
        } as PublishPackInput),
    ],
    ["topic scan", () => trendPicksFor(3)],
    ["STYLE.md", () => StyleAnswer],
    ["a drawing", () => Drawing],
  ])("%s", (_, schema) => {
    const json = cliJsonSchema(schema());
    expect(json.type).toBe("object");
    expect(refused(json)).toEqual([]);
  });

  test.each([
    ["no avatar", { avatar: false, presenter: false }],
    ["avatar scenes", { avatar: true, presenter: false }],
    ["a presenter", { avatar: true, presenter: true }],
  ])("storyboard, %s", (_, avatar) => {
    const catalogue = catalogueForAgent(undefined, avatar);
    const before = JSON.stringify(catalogue);
    const schema = storyboardAgentOutputFor(
      { ...storyboard, ...avatar },
      resolveScene,
      catalogue.map((c) => c.props),
    );
    expect(refused(cliJsonSchema(schema))).toEqual([]);
    // The prompt shows the catalogue with its limits: it is not changed.
    expect(JSON.stringify(catalogue)).toBe(before);
  });

  test("the check finds what Codex refused: props of no type", () => {
    expect(
      refused(
        cliJsonSchema(storyboardAgentOutputFor(storyboard, resolveScene)),
      ),
    ).toEqual(["(root).plan.scenes[].props: no type"]);
  });
});
