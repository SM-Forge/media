import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  detectLanguage,
  hasStructureOverride,
  ScriptInput,
  ScriptOutput,
  scriptIssues,
  scriptOutputFor,
  wordCount,
  type ResearchBrief,
} from "../src/index.js";

// V1-15 Done when: default structure respected; channel language respected.
// The fixtures are the worker's (apps/worker/test/fixtures/script).
const fixture = (name: string): ScriptOutput =>
  ScriptOutput.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../apps/worker/test/fixtures/script/${name}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
const brief: ResearchBrief = {
  topic: "Git aliases",
  angle: "Three aliases cover most of the 30 git status calls",
  facts: [
    {
      claim: "A developer runs git status about 30 times a day.",
      source: "https://example.org/survey",
    },
  ],
  avoid: [],
};
const en = { language: "en", brief, styleMd: "", ctaKeyword: "GIT" } as const;
const fr = { ...en, language: "fr" } as const;
const messages = (
  script: ScriptOutput,
  input: Parameters<typeof scriptIssues>[1] = en,
) => scriptIssues(script, input).map((i) => i.message);
const clone = <T>(v: T): T => structuredClone(v);

describe("valid scripts", () => {
  test("the English and French fixtures meet every rule in their channel's language", () => {
    expect(scriptIssues(fixture("en-script"), en)).toEqual([]);
    expect(scriptIssues(fixture("fr-script"), fr)).toEqual([]);
    expect(
      scriptOutputFor({
        ...en,
        title: "t",
        agentOrder: ["claude-cli"],
        comment: null,
      }).safeParse(fixture("en-script")).success,
    ).toBe(true);
  });
});

describe("default structure (FR-SC-2)", () => {
  test("hook, context, 3 points, outcome, CTA in that order", () => {
    expect(messages(fixture("missing-sections"))).toContain(
      "the default structure is hook, context, point, point, point, outcome, cta; got hook, context, point, cta",
    );
    const swapped = clone(fixture("en-script"));
    [swapped.sections[1], swapped.sections[2]] = [
      swapped.sections[2]!,
      swapped.sections[1]!,
    ];
    expect(messages(swapped)).toEqual([
      "the default structure is hook, context, point, point, point, outcome, cta; got hook, point, context, point, point, outcome, cta",
    ]);
  });

  test("the hook opens with the chosen variant; the CTA closes with the keyword", () => {
    const s = clone(fixture("en-script"));
    s.chosenHook = 0;
    expect(messages(s)).toEqual(["the hook section must be the chosen hook"]);

    const noHook = clone(fixture("en-script"));
    noHook.sections[0]!.kind = "context";
    expect(messages(noHook)).toContain("the script must open with the hook");

    const noCta = clone(fixture("en-script"));
    noCta.sections.at(-1)!.kind = "outcome";
    expect(messages(noCta)).toContain("the script must close with the CTA");

    const noKeyword = clone(fixture("en-script"));
    noKeyword.sections.at(-1)!.text = "Follow for more tips like these ones.";
    expect(messages(noKeyword)).toEqual(["the CTA must name the keyword GIT"]);
    // Case does not matter.
    expect(
      messages(fixture("en-script"), { ...en, ctaKeyword: "git" }),
    ).toEqual([]);
  });

  test("a STYLE.md Structure section overrides the middle, not the hook and the CTA", () => {
    const style = "# Style\n\n## Structure\n\nHook, then 2 tips, then CTA.\n";
    expect(hasStructureOverride(style)).toBe(true);
    expect(hasStructureOverride("# Style\n\nCut every 2 s.\n")).toBe(false);
    const short = clone(fixture("en-script"));
    short.sections = [
      short.sections[0]!,
      short.sections[1]!,
      short.sections[2]!,
      short.sections[5]!,
      short.sections[6]!,
    ];
    expect(messages(short, { ...en, styleMd: style })).toEqual([]);
    expect(messages(short)).toHaveLength(1);
  });

  test("timing budgets as word counts: hook 0–2 s, CTA 3–5 s, video 30–90 s", () => {
    const s = clone(fixture("en-script"));
    s.hooks[2]!.text = "This one hook is far too long to say in two seconds.";
    s.sections.at(-1)!.text = "Comment GIT.";
    expect(messages(s)).toEqual([
      "a hook has at most 8 words (0–2 s)",
      "the CTA has 5–15 words (3–5 s); it has 2",
    ]);
    const long = clone(fixture("en-script"));
    long.sections[1]!.text = `${long.sections[1]!.text} ${"and more words here ".repeat(25)}`;
    expect(messages(long)).toEqual([
      "the script has 75–225 words (30–90 s); it has 240",
    ]);
    expect(wordCount("git st — two letters, 2 words?")).toBe(6);
  });
});

describe("one language per video (FR-SC-3)", () => {
  test("a French section in an English script is refused, and the other way round", () => {
    expect(messages(fixture("mixed-language"))).toEqual([
      "this reads as French; the channel writes English",
    ]);
    expect(messages(fixture("en-script"), fr).length).toBeGreaterThan(3);
    expect(
      messages(fixture("en-script"), fr).every(
        (m) => m === "this reads as English; the channel writes French",
      ),
    ).toBe(true);
  });

  test("detectLanguage reads marker words and stays silent on short or mixed text", () => {
    expect(detectLanguage("This is the way you do it with git.")).toBe("en");
    expect(detectLanguage("C'est la façon de le faire avec git.")).toBe("fr");
    expect(detectLanguage("git st")).toBeNull();
    expect(detectLanguage("the le and et is est")).toBeNull();
  });
});

describe("numbers come from the brief (FR-RS-1)", () => {
  test("a number in a section or a hook with no fact behind it is refused", () => {
    const s = clone(fixture("en-script"));
    s.sections[1]!.text = s.sections[1]!.text.replace("30", "45");
    s.hooks[0]!.text = "Stop typing git status 50 times.";
    expect(messages(s)).toEqual([
      "the number 50 is not in any fact of the brief",
      "the number 45 is not in any fact of the brief",
    ]);
  });
});

describe("script input", () => {
  test("carries the brief and the channel's style, keyword, language and agents", () => {
    const input = {
      title: "Git aliases",
      language: "en",
      brief,
      styleMd: "",
      ctaKeyword: "GIT",
      agentOrder: ["claude-cli"],
      comment: null,
    };
    expect(ScriptInput.safeParse(input).success).toBe(true);
    expect(ScriptInput.safeParse({ ...input, ctaKeyword: "" }).success).toBe(
      false,
    );
  });

  test("scriptOutputFor reports the rules as schema issues", () => {
    const schema = scriptOutputFor({
      title: "t",
      ...fr,
      agentOrder: ["claude-cli"],
      comment: null,
    });
    const r = schema.safeParse(fixture("mixed-language"));
    expect(r.success).toBe(false);
    // The short hooks have too few marker words to tell; the context is plainly English.
    expect(r.error?.issues[0]?.path).toEqual(["sections", 1, "text"]);
  });
});
