import { describe, expect, test } from "vitest";
import {
  AppResearchBrief,
  FactSource,
  numbersIn,
  ResearchBrief,
  researchBriefFor,
  ResearchInput,
  STEP_OUTPUTS,
  TopicResearchBrief,
  unsourcedNumbers,
} from "../src/index.js";

const brief = {
  topic: "Git aliases",
  angle: "Save 30 minutes a week with 3 aliases",
  facts: [
    {
      claim: "Developers type git status about 30 times a day.",
      source: "https://example.org/survey",
    },
    {
      claim: "Git supports aliases since version 1.5.",
      source: "https://git-scm.com/docs/git-config",
    },
    { claim: "Most setups need 3 aliases.", source: "https://example.org/3" },
  ],
  avoid: ["Do not claim a 10x speed-up."],
};

const app = {
  features: ["Exports 4K video"],
  benefits: ["One click from script to video"],
  targetUser: "Solo developers",
  keyScreens: ["Pipeline view"],
};

test("only a research that weighs its sources says what they say, and it must (V14-7)", () => {
  const sources = {
    point: "How often it is typed",
    verdict: "contradict",
    sides: [{ says: "30 times", source: "https://example.org/survey" }],
  };
  for (const [topic, made] of [
    [{ type: "text", text: "git" }, brief],
    [
      { type: "app", repo: "https://example.org/app" },
      { ...brief, app: { ...app, features: ["Exports video"] } },
    ],
  ] as const) {
    const full = { ...made, visualIdeas: [] };
    const plain = researchBriefFor(topic);
    const weighs = researchBriefFor(topic, true);
    expect(plain.safeParse(full).success).toBe(true);
    expect(plain.safeParse({ ...full, sources }).success).toBe(false);
    expect(weighs.safeParse(full).success).toBe(false);
    expect(weighs.safeParse({ ...full, sources }).success).toBe(true);
    expect(weighs.safeParse({ ...full, sources: null }).success).toBe(true);
  }
  expect(ResearchBrief.safeParse({ ...brief, sources }).success).toBe(true);
});

describe("research input", () => {
  test("carries the topic, the channel's language and agent order", () => {
    const input = {
      title: "Git aliases",
      topic: { type: "text", text: "git aliases that save time" },
      language: "en",
      agentOrder: ["claude-cli", "codex-cli"],
      comment: null,
    };
    expect(ResearchInput.safeParse(input).success).toBe(true);
    expect(ResearchInput.safeParse({ ...input, agentOrder: [] }).success).toBe(
      false,
    );
    expect(ResearchInput.safeParse({ ...input, comment: "" }).success).toBe(
      false,
    );
  });
});

describe("fact sources (FR-RS-1, FR-TP-3)", () => {
  test("an http(s) URL or a path inside the app repo", () => {
    for (const ok of [
      "https://git-scm.com/docs",
      "http://example.org",
      "repo:README.md",
      "repo:src/app/screens.tsx",
    ])
      expect(FactSource.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      "trust me",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "repo:",
      "repo:/etc/passwd",
      "repo:has space",
    ])
      expect(FactSource.safeParse(bad).success, bad).toBe(false);
  });
});

describe("every number traces back to a sourced fact (FR-RS-1)", () => {
  test("numbersIn ignores separators, so 1,250 and 1250 match", () => {
    expect(numbersIn("1,250 users, 3.5 stars, 2026 and 7")).toEqual([
      "1250",
      "35",
      "2026",
      "7",
    ]);
    expect(numbersIn("no numbers here")).toEqual([]);
  });

  test("a brief whose numbers all come from facts is valid", () => {
    expect(unsourcedNumbers(brief)).toEqual([]);
    expect(ResearchBrief.safeParse(brief).success).toBe(true);
    expect(STEP_OUTPUTS.research.safeParse(brief).success).toBe(true);
  });

  test("a number in the angle with no fact behind it is rejected", () => {
    const bad = { ...brief, angle: "Save 45 minutes a week" };
    expect(unsourcedNumbers(bad)).toEqual([{ path: ["angle"], number: "45" }]);
    const parsed = ResearchBrief.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]).toMatchObject({
      path: ["angle"],
      message: "the number 45 is not in any sourced fact",
    });
  });

  test("numbers in the app profile need a fact too; claims to avoid do not", () => {
    const withApp = { ...brief, app };
    expect(unsourcedNumbers(withApp)).toEqual([
      { path: ["app", "features", 0], number: "4" },
    ]);
    const sourced = {
      ...withApp,
      facts: [
        ...brief.facts,
        { claim: "The export supports 4K.", source: "repo:docs/export.md" },
      ],
    };
    expect(unsourcedNumbers(sourced)).toEqual([]);
    expect(
      unsourcedNumbers({
        ...sourced,
        app: { ...app, targetUser: "Teams of 5", keyScreens: ["Step 2"] },
      }),
    ).toEqual([
      { path: ["app", "keyScreens", 0], number: "2" },
      { path: ["app", "targetUser"], number: "5" },
    ]);
  });

  test("a fact without a source is rejected", () => {
    expect(
      ResearchBrief.safeParse({
        ...brief,
        facts: [{ claim: "Developers love aliases." }],
      }).success,
    ).toBe(false);
  });
});

describe("app promos (FR-TP-3)", () => {
  test("the app brief needs the app profile; the plain brief allows it", () => {
    const sourced = {
      ...brief,
      facts: [
        ...brief.facts,
        { claim: "The export supports 4K.", source: "repo:docs/export.md" },
      ],
    };
    expect(AppResearchBrief.safeParse(sourced).success).toBe(false);
    expect(AppResearchBrief.safeParse({ ...sourced, app }).success).toBe(true);
    expect(ResearchBrief.safeParse({ ...sourced, app }).success).toBe(true);
    expect(
      AppResearchBrief.safeParse({ ...brief, app }).success,
      "the 4 of 4K has no fact",
    ).toBe(false);
  });

  test("each topic type gets its own agent schema, and both are research outputs", () => {
    expect(researchBriefFor({ type: "app", repo: "/srv/app" })).toBe(
      AppResearchBrief,
    );
    expect(researchBriefFor({ type: "text", text: "git aliases" })).toBe(
      TopicResearchBrief,
    );
    expect(researchBriefFor({ type: "url", url: "https://example.org" })).toBe(
      TopicResearchBrief,
    );
    expect(TopicResearchBrief.safeParse({ ...brief, app }).success).toBe(false);
    expect(TopicResearchBrief.safeParse(brief).success).toBe(true);
  });
});
