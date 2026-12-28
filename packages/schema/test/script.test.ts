import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  detectLanguage,
  letteredIssues,
  ENDINGS,
  freshScriptFor,
  hasStructureOverride,
  HOOK_KINDS,
  repeatIssues,
  ScriptInput,
  ScriptOutput,
  scriptIssues,
  scriptOutputFor,
  STORIES,
  STORY_SHAPES,
  VARIETY,
  wordCount,
  type RecentScript,
  type ResearchBrief,
} from "../src/index.js";

// V1-15 Done when: channel language respected. V12-23: the story's sections
// instead of one default structure, and no repeat of the last videos.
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

describe("the story and its sections (FR-SC-2)", () => {
  test("a script has the sections its story needs, in order, with others between", () => {
    expect(messages(fixture("missing-sections"))).toContain(
      "the story how_to needs point, point, outcome, in this order; got hook, context, point, cta",
    );
    const early = clone(fixture("en-script"));
    [early.sections[4], early.sections[5]] = [
      early.sections[5]!,
      early.sections[4]!,
    ];
    expect(messages(early)).toEqual([]);
    [early.sections[2], early.sections[4]] = [
      early.sections[4]!,
      early.sections[2]!,
    ];
    expect(messages(early)[0]).toContain("the story how_to needs");
  });

  test("a STYLE.md with a Structure section fixes the order instead", () => {
    const styleMd = "## Structure\n\nHook, 1 tip, CTA.";
    expect(
      messages(fixture("missing-sections"), { ...en, styleMd }).join(),
    ).not.toContain("the story");
  });

  test("a script from before the families stays valid", () => {
    const old = clone(fixture("missing-sections"));
    delete old.story;
    delete old.ending;
    old.hooks.forEach((h) => delete h.kind);
    expect(ScriptOutput.safeParse(old).success).toBe(true);
    expect(messages(old).join()).not.toContain("story");
  });

  test("too many sections is refused", () => {
    const s = clone(fixture("en-script"));
    s.sections.splice(
      1,
      0,
      ...Array.from({ length: 6 }, () => ({
        kind: "point" as const,
        text: "One more thing.",
      })),
    );
    expect(messages(s)).toContain("a script has 4–12 sections; it has 13");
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
  });

  test("only an offer asks for the keyword, and it must (FR-SC-5)", () => {
    const ends = (ending: ScriptOutput["ending"], text: string) => {
      const s = clone(fixture("en-script"));
      s.ending = ending;
      s.sections.at(-1)!.text = text;
      return messages(s);
    };
    const offer = "Comment GIT and I will send you the list.";
    expect(ends("offer", offer)).toEqual([]);
    expect(ends("vote", offer)).toEqual([
      "only an offer asks for the keyword GIT",
    ]);
    expect(ends("offer", "Which one would you type first?")).toEqual([
      "an offer must name the keyword GIT",
    ]);
    // The plain word is not the keyword, nor is a longer one.
    expect(ends("vote", "Which git alias would you type first?")).toEqual([]);
    expect(ends("vote", "Would you put yours on GITHUB?")).toEqual([]);
    // A script from before the families is left as it was.
    expect(ends(undefined, offer)).toEqual([]);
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

  test("timing budgets as word counts: hook about 3 s, CTA 3–6 s, video 30–90 s", () => {
    const s = clone(fixture("en-script"));
    s.hooks[2]!.text = "This one hook is far too long to say in two seconds.";
    s.sections.at(-1)!.text = "Comment GIT.";
    expect(messages(s)).toEqual([
      "a hook has at most 10 words (about 3 s)",
      "the CTA has 5–18 words (3–6 s); it has 2",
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
      "the number 50 is not in any fact of the brief, nor worked out from one",
      "the number 45 is not in any fact of the brief, nor worked out from one",
    ]);
  });
});

test("a number written in letters needs its source too, from an agent (V14-7, FR-AP-3)", () => {
  const input = {
    language: "en" as const,
    brief: {
      facts: [
        { claim: "57,000 people came in 1962.", source: "https://a.example" },
      ],
    } as never,
  };
  const says = (text: string) => {
    const s = clone(fixture("en-script"));
    s.sections[1]!.text = text;
    return letteredIssues(s, input).map((i) => i.message);
  };
  expect(says("Fifty-seven thousand came in nineteen sixty-two.")).toEqual([]);
  expect(says("Two of them said a hundred things.")).toEqual([]);
  // What by hand passed before passes still: only the Autopilot asks for it.
  const s = clone(fixture("en-script"));
  s.sections[1]!.text += " Eighty thousand came.";
  const given = {
    title: "Git",
    language: "en" as const,
    brief,
    styleMd: "",
    ctaKeyword: "GIT",
    agentOrder: ["claude-cli" as const],
    comment: null,
  };
  const refused = (more: object) =>
    (
      freshScriptFor({ ...given, ...more } as ScriptInput).safeParse(s).error
        ?.issues ?? []
    ).filter((i) => i.message.includes('"eighty thousand"'));
  expect(refused({})).toEqual([]);
  expect(refused({ letters: true })).toHaveLength(1);
  expect(says("Eighty thousand came.")).toEqual([
    'the number "eighty thousand" is not in any fact of the brief, nor worked out from one',
  ]);
  expect(
    letteredIssues(clone(fixture("en-script")), { ...input, language: "fr" }),
  ).toEqual([]);
});

describe("in a video of the Autopilot 1.5 is no source for 15 (V14-7, FR-AP-3)", () => {
  const says = (
    claim: string,
    text: string,
    { language = "en" as "en" | "fr", sums = undefined as unknown } = {},
  ) => {
    const s = clone(fixture("en-script"));
    s.hooks.forEach((h) => (h.text = "Look."));
    s.sections.forEach((x) => (x.text = "Look."));
    s.sections[1]!.text = text;
    s.sums = sums as typeof s.sums;
    return letteredIssues(s, {
      language,
      brief: {
        facts: [{ claim, source: "https://a.example" }],
      } as never,
    }).map((i) => i.message.replace(/ is not in any fact.*/, ""));
  };
  test.each<[claim: string, text: string, refused: string]>([
    ["1.5 million came", "Fifteen came.", 'the number "fifteen"'],
    ["1.5 million came", "15 came.", "the number 15"],
    ["1.5 million came", "15 million came.", "the number 15"],
    ["1,5 million came", "15 came.", "the number 15"],
    ["It costs 2.50", "It costs 250.", "the number 250"],
    ["1,250.75 were sold", "125,075 were sold.", "the number 125,075"],
    ["Version 2.39.1", "2391 came.", "the number 2391"],
    ["15 came", "1.5 came.", "the number 1.5"],
  ])("%s: not %s", (claim, text, refused) => {
    expect(says(claim, text)).toEqual([refused]);
  });
  test.each([
    ["1.5 million came", "1.5 million came."],
    ["1.5 million came", "One point five million came."],
    ["1.1 million came", "One point one million came."],
    ["$1.5M was paid", "One point five million was paid."],
    ["1,500 came", "1,500 came, one thousand five hundred."],
    ["1.500 came", "1,500 came, fifteen hundred."],
    ["1 500 came", "1 500 came, one thousand five hundred."],
    ["1\u202f500\u00a0000 came", "One million five hundred thousand came."],
    ["1.500.000 came", "1,500,000 came."],
    ["1,250.75 were sold", "1.250,75 were sold."],
    ["22,5 percent", "22.5 percent, twenty-two point five."],
    ["Version 2.39.1 of 1962", "2.39.1 came in 1962."],
    ["fifteen hundred came", "Fifteen hundred came."],
  ])("%s: %s", (claim, text) => {
    expect(says(claim, text)).toEqual([]);
  });
  test("also in French, and in a calculation", () => {
    const fr = { language: "fr" as const };
    expect(says("1,5 million de gens", "15 gens.", fr)).toEqual([
      "the number 15",
    ]);
    for (const thousand of ["1.500", "1 500", "1\u202f500"])
      expect(says(`${thousand} gens`, `${thousand} gens.`, fr)).toEqual([]);
    const sum = (how: string, number: string) => ({
      sums: [{ how, number, assumes: null }],
    });
    expect(says("1.5 tons", "30 tons.", sum("15 * 2", "30"))).toEqual([
      expect.stringMatching(/^15 in "15 \* 2"/),
      expect.stringContaining("starts from no number"),
    ]);
    expect(says("1.5 tons", "3 tons.", sum("1.5 * 2", "3"))).toEqual([]);
    const million = sum("1.1 million * 2", "2.2 million");
    expect(says("1.1 million tons", "2.2 million.", million)).toEqual([]);
  });
  test("by hand it passes as before", () => {
    const s = clone(fixture("en-script"));
    const facts = [
      ...(brief.facts as { claim: string; source: string }[]),
      { claim: "1.5 million came.", source: "https://a.example" },
    ];
    s.sections[1]!.text += " 15 came.";
    const messages = (more: object) =>
      (
        freshScriptFor({
          ...{ title: "Git", language: "en", brief: { ...brief, facts } },
          ...{ styleMd: "", ctaKeyword: "GIT", agentOrder: ["claude-cli"] },
          ...{ comment: null, ...more },
        } as ScriptInput).safeParse(s).error?.issues ?? []
      ).filter((i) => i.message.startsWith("the number 15 "));
    expect(messages({})).toEqual([]);
    expect(messages({ letters: true })).toHaveLength(1);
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

describe("variety (FR-SC-4)", () => {
  const input: ScriptInput = {
    ...en,
    title: "t",
    agentOrder: ["claude-cli"],
    comment: null,
    recent: [],
  };
  const other = (over: Partial<RecentScript> = {}): RecentScript => ({
    title: "Another video",
    hook: "Nobody expected this at all.",
    ...over,
  });
  const repeats = (...recent: RecentScript[]) =>
    repeatIssues(fixture("en-script"), recent).map((i) => i.message);

  test("the story, the hook and the ending rest, each for its own time", () => {
    const same = other({
      shape: "how_to",
      hookKind: "result",
      ending: "offer",
    });
    expect(repeats(same)).toEqual([
      "the same kind of story as “Another video”",
      "the same kind of hook as “Another video”",
      "the same kind of ending as “Another video”",
    ]);
    expect(repeats(other(), same)).toHaveLength(2);
    expect(repeats(other(), other(), same)).toEqual([
      "the same kind of story as “Another video”",
    ]);
    expect(repeats(other(), other(), other(), same)).toEqual([]);
  });

  test("a hook does not start with the words of a recent one, whatever its marks", () => {
    const said = other({ hook: "THREE aliases one — last time" });
    expect(repeats(other(), other(), other(), said)).toEqual([
      "the hook starts with the same words as “Another video”",
    ]);
  });

  test("an ending does not turn to the viewer in the words of a recent one (V12-40)", () => {
    const cta = fixture("en-script").sections.at(-1)!.text;
    const start = cta.split(" ").slice(0, 3).join(" ").toUpperCase();
    expect(repeats(other(), other({ closing: `${start}, again` }))).toEqual([
      "the ending starts with the same words as “Another video”",
    ]);
    expect(repeats(other({ closing: "And you, what would you do?" }))).toEqual(
      [],
    );
  });

  test("the worker refuses a repeat, the Studio does not, and a comment of the owner wins", () => {
    const again = { ...input, recent: [other({ shape: "how_to" })] };
    const script = clone(fixture("en-script"));
    script.ending = "vote";
    script.sections.at(-1)!.text = "Which one would you type first?";
    expect(freshScriptFor(input).safeParse(script).success).toBe(true);
    expect(freshScriptFor(again).safeParse(script).success).toBe(false);
    expect(scriptOutputFor(again).safeParse(script).success).toBe(true);
    expect(
      freshScriptFor({ ...again, comment: "Same as last time." }).safeParse(
        script,
      ).success,
    ).toBe(true);
  });

  test("the worker refuses an offer unless a comment of the owner asked for the version", () => {
    const script = fixture("en-script");
    expect(
      freshScriptFor(input)
        .safeParse(script)
        .error?.issues.map((i) => i.message),
    ).toEqual(["there is nothing to send: choose another ending"]);
    expect(
      freshScriptFor({ ...input, comment: "Offer my alias list." }).safeParse(
        script,
      ).success,
    ).toBe(true);
    // The owner's own edit may offer something.
    expect(scriptOutputFor(input).safeParse(script).success).toBe(true);
  });

  test("a script made with a memory names its story, its ending and different hooks", () => {
    const refused = (script: ScriptOutput) =>
      scriptOutputFor(input)
        .safeParse(script)
        .error?.issues.map((i) => i.message);
    const bare = clone(fixture("en-script"));
    delete bare.story;
    delete bare.ending;
    delete bare.hooks[0]!.kind;
    expect(refused(bare)).toEqual([
      "the script must name its story",
      "the script must name its ending",
      "every hook must name its kind",
    ]);
    const alike = clone(fixture("en-script"));
    alike.hooks[0]!.kind = alike.hooks[1]!.kind;
    expect(refused(alike)).toEqual(["the hooks must be of different kinds"]);
  });

  test("the families leave a choice while the last videos rest", () => {
    expect(STORY_SHAPES.length - VARIETY.shape).toBeGreaterThanOrEqual(8);
    expect(HOOK_KINDS.length - VARIETY.hook).toBeGreaterThanOrEqual(6);
    expect(ENDINGS.length - VARIETY.ending).toBeGreaterThanOrEqual(4);
    // No two stories need the same sections with the same purpose.
    expect(new Set(STORY_SHAPES.map((s) => STORIES[s].beats)).size).toBe(
      STORY_SHAPES.length,
    );
  });
});

describe("what a script may add, and may leave out (V12-35)", () => {
  const told = (text: string) => {
    const script = fixture("en-script");
    script.sections[2]!.text = text;
    return script;
  };

  test("a number worked out from a fact is allowed, with what it assumes", () => {
    const script = told("At 5 seconds each, that is 150 seconds a day.");
    expect(messages(script)).toEqual([
      "the number 5 is not in any fact of the brief, nor worked out from one",
      "the number 150 is not in any fact of the brief, nor worked out from one",
    ]);
    script.sums = [
      { number: "150 seconds", how: "30 * 5", assumes: "5 seconds each" },
    ];
    expect(messages(script)).toEqual([]);
    script.sums[0]!.how = "30 * 6";
    expect(messages(script)).toHaveLength(2);
  });

  test("one long silence at most, and none is as valid", () => {
    const script = fixture("en-script");
    expect(messages(script)).toEqual([]);
    script.sections[2]!.pauses = ["rest"];
    expect(messages(script)).toEqual([]);
    script.sections[3]!.pauses = ["rest"];
    expect(messages(script)).toEqual(["the pause `rest` comes once at most"]);
  });
});
