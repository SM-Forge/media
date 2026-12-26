import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  agentAnswer,
  composeStoryboard,
  figuresIn,
  guessedTake,
  LANDED_MS,
  paceIssues,
  pictureIssues,
  readStoryboard,
  sharpIssues,
  sitesOf,
  sourceIssues,
  storyboardAnswerFor,
  StoryboardInput,
  StoryboardOutput,
  styleForPictures,
  truthIssues,
  varietyIssues,
  type CaptionWord,
  type RecentStoryboard,
  type SceneBounds,
  type SceneResolver,
  type StoryboardAnswer,
  type StoryboardPlan,
} from "../src/index.js";

// V12-28 (FR-SB-7): the agent says which scene comes on which word. Its plan
// is read against the rules on a guess of the voice, before there is one.

const PHOTO = "6f1c1b7e-0000-4000-8000-0000000000b1";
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
      { kind: "hook", text: "The old bridge fell down.", pauses: ["long"] },
      {
        kind: "event",
        text: "It was windy that morning, and seven people watched. The road began to twist, then the middle part broke.",
      },
      { kind: "cta", text: "Would you have crossed it?" },
    ],
  },
  styleMd: "",
  captionStyle: "pop",
  agentOrder: ["claude-cli"],
  comment: null,
  facts: [
    "The bridge opened in 1940.",
    'A witness said: "It moved like a wave."',
  ],
  visuals: [
    {
      kind: "image",
      assetId: PHOTO,
      shows: "The bridge",
      source: "https://example.com/a",
      licence: "CC0",
      credit: null,
      width: 1200,
      height: 1600,
    },
  ],
});
const library: SceneResolver = (ref) =>
  ref.startsWith("nope")
    ? undefined
    : {
        minMs: 1000,
        maxMs: 6000,
        propsSchema: z.looseObject({}),
        ...(ref === "photo@1" && { real: true as const }),
        ...(ref === "clip@1" && { real: true as const, moves: true as const }),
        ...(ref === "big-words@1" && { bare: true as const }),
      };
const lib = {
  resolve: library,
  complete: (_: string, props: unknown) => props,
};

const say = (
  section: number,
  from: string,
  scene: string,
  props: object = {},
  side: "dark" | "light" = "dark",
) => ({ section, from, scene, side, props: JSON.stringify(props) });
const answer = (
  scenes: StoryboardAnswer["scenes"],
  over: Partial<StoryboardAnswer> = {},
): StoryboardAnswer => ({
  rationale: "The bridge itself, then what it did.",
  look: "print",
  sober: false,
  scenes,
  missing: [],
  ...over,
});
const good = () =>
  answer([
    say(0, "The", "photo@1", {
      visual: "v1",
      label: { text: "x", on: "fell" },
    }),
    say(1, "It was", "clip@1", {}, "light"),
    say(1, "The road", "chain@1", {
      links: [{ on: "twist" }, { on: "broke" }],
    }),
    say(2, "Would", "clip@1", {}, "light"),
  ]);
const said = (a: StoryboardAnswer, over: Partial<StoryboardInput> = {}) => {
  const { broken, weak } = readStoryboard(a, { ...input, ...over }, lib);
  return {
    broken: broken.map((i) => i.message),
    weak: weak.map((i) => i.message),
  };
};

describe("the guessed take", () => {
  test("every word follows the one before, with the pauses the script asks for", () => {
    const take = guessedTake(input.script);
    expect(take.words).toHaveLength(29);
    take.words.reduce((end, w) => {
      const breath = w.text === "Would" ? 500 : 0;
      expect(w.startMs).toBe(end + breath);
      return w.endMs;
    }, 0);
    expect(take.durationMs).toBe(take.words.at(-1)!.endMs);
    // About two and a half to three words a second.
    expect(take.durationMs).toBeGreaterThan(8_000);
    expect(take.durationMs).toBeLessThan(13_000);
    const quick = structuredClone(input.script);
    quick.sections[0]!.pauses = ["hold"];
    expect(guessedTake(quick).durationMs).toBeGreaterThan(take.durationMs);
  });
});

describe("what the agent writes", () => {
  test("becomes a plan: ids, lengths and the channel's own are filled in", () => {
    const { output, broken, weak } = readStoryboard(good(), input, lib);
    expect(broken).toEqual([]);
    expect(weak).toEqual([]);
    expect(StoryboardOutput.safeParse(output).error).toBeUndefined();
    expect(output.plan).toMatchObject({
      channelId: input.channelId,
      captions: { style: "pop" },
      look: "print",
    });
    expect(output.plan.sober).toBeUndefined();
    expect(output.plan.scenes.map((s) => s.id)).toEqual([
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    // Its short name for a picture is the picture.
    expect(output.plan.scenes[0]!.props).toMatchObject({ visual: PHOTO });
    // The first scene opens the video; the others start on their words.
    expect(output.plan.scenes.map((s) => s.from)).toEqual([
      undefined,
      "It was",
      "The road",
      "Would",
    ]);
    for (const s of output.plan.scenes)
      expect(s.durationMs).toBeGreaterThanOrEqual(1000);
  });

  test("is asked for a pose only with a presenter on screen", () => {
    const keys = (presenter: boolean) =>
      JSON.stringify(z.toJSONSchema(storyboardAnswerFor({ presenter })));
    expect(keys(false)).not.toContain("presenter");
    expect(keys(true)).toContain('"presenter"');
    expect(
      storyboardAnswerFor({ presenter: false }).safeParse(good()).success,
    ).toBe(true);
    const posed = good();
    for (const s of posed.scenes)
      s.presenter = { pose: "present", expression: "smile" };
    const { output, broken } = readStoryboard(
      posed,
      { ...input, avatar: true, presenter: true },
      lib,
    );
    expect(broken).toEqual([]);
    expect(output.plan.scenes[0]!.presenter?.pose).toBe("present");
  });

  test("props that are no JSON, an unknown scene and an unknown picture are named", () => {
    const a = good();
    a.scenes[1]!.props = "{oops";
    a.scenes[2]!.scene = "nope@1";
    a.scenes[0]!.props = '{"visual":"v9"}';
    const { broken } = said(a);
    expect(broken.join("\n")).toContain("scene s2: its props are not JSON");
    expect(broken.join("\n")).toContain("nope@1, which is not in the library");
    expect(broken.join("\n")).toContain("shows v9, which is not one of");
  });

  test("valid props that would show something untrue are named by the scene", () => {
    const strict: SceneResolver = (ref) => {
      const scene = library(ref);
      return ref === "chain@1" && scene
        ? { ...scene, untrue: () => "it has too few parts" }
        : scene;
    };
    const { broken } = readStoryboard(good(), input, {
      ...lib,
      resolve: strict,
    });
    expect(broken.map((i) => i.message)).toEqual([
      "scene s3 (chain@1): it has too few parts",
    ]);
  });

  test("a scene nobody would see is named, with the time it needs", () => {
    const a = good();
    a.scenes.splice(
      2,
      0,
      say(1, "that morning", "chain@1", {}),
      say(1, "and seven", "grid@1", {}, "light"),
      say(1, "seven people", "photo@1", {}),
      say(1, "people watched", "photo@1", {}, "light"),
    );
    a.scenes.splice(6, 0, say(1, "watched", "grid@1", {}));
    expect(said(a).broken.join("\n")).toMatch(
      /there is no time for scene s\d .* before the next one: it needs at least 1\.0 s/,
    );
  });
});

describe("the rhythm", () => {
  test("a shot that stands still, opens empty or cuts too soon is weak", () => {
    const { broken, weak } = said(
      answer([
        say(0, "The", "big-words@1", { lines: [{ on: "down" }] }),
        say(1, "It was", "photo@1", { visual: "v1" }, "light"),
        say(2, "Would", "clip@1", {}),
      ]),
    );
    // Worth another try, but it can be shown.
    expect(broken).toEqual([]);
    expect(weak.join("\n")).toMatch(
      /s1 .* is empty for 1\.\d s, until "down\."/,
    );
    expect(weak.join("\n")).toMatch(
      /s2 .* changes nothing for \d\.\d s after it opens/,
    );
  });

  test("real footage needs no word to change on", () => {
    const words = guessedTake(input.script).words;
    const scene = (ref: string) => ({
      scenes: [{ id: "a", scene: ref, startMs: 0, endMs: 4000, props: {} }],
      captions: { style: "pop", words },
    });
    expect(paceIssues(scene("clip@1"), library)).toEqual([]);
    expect(paceIssues(scene("photo@1"), library)).toHaveLength(1);
    expect(paceIssues(scene("nope@1"), library)).toEqual([]);
  });

  test("what lands just before the cut", () => {
    const words = guessedTake(input.script).words;
    const last = words[4]!;
    const [issue] = paceIssues(
      {
        scenes: [
          {
            id: "a",
            scene: "clip@1",
            startMs: 0,
            endMs: last.startMs + 300,
            props: { label: { on: "down" } },
          },
        ],
        captions: { style: "pop", words },
      },
      library,
    );
    expect(issue!.message).toContain('ends 0.3 s after "down." lands');
  });
});

describe("variety and the memory", () => {
  const plan = (look: "night" | "print", ...scenes: string[]) => ({
    plan: {
      look,
      scenes: scenes.map((scene, i) => ({ id: `s${i + 1}`, scene })),
    } as unknown as StoryboardPlan,
  });
  const video = (
    title: string,
    look: RecentStoryboard["look"],
    ...scenes: string[]
  ): RecentStoryboard => ({ title, ...(look && { look }), scenes });
  const messages = (
    p: ReturnType<typeof plan>,
    ...recent: RecentStoryboard[]
  ) => varietyIssues(p, recent, library).map((i) => i.message);

  test("the same scene comes at most twice, whatever its version", () => {
    expect(messages(plan("night", "a@1", "a@2", "b@1", "b@1"))).toEqual([]);
    expect(messages(plan("night", "a@1", "a@2", "b@1", "a@1", "a@1"))).toEqual([
      "scene s4: a is there more than 2 times in the video: use another scene",
    ]);
  });

  test("not the look of the last two videos, nor the opening of the last one", () => {
    const old = [
      video("One", "print", "clip"),
      video("Two", "night", "photo"),
      video("Three", "bold", "photo"),
    ];
    expect(messages(plan("night", "photo@1"), ...old)).toEqual([
      "the look night is the one of “Two”: choose another",
    ]);
    expect(messages(plan("night", "clip@1"), old[0]!)).toEqual([
      "it opens with clip, as “One” did: open with another scene",
    ]);
    expect(
      messages(plan("night", "photo@1"), video("Old", undefined, "x")),
    ).toEqual([]);
  });

  test("few of the last video's scenes again; real pictures do not count", () => {
    const last = video("One", "print", "x", "a", "b", "c", "d", "photo");
    expect(
      messages(plan("night", "photo@1", "a@1", "b@1", "c@1"), last),
    ).toEqual([]);
    expect(
      messages(plan("night", "photo@1", "a@1", "b@1", "c@1", "d@1"), last),
    ).toEqual([
      "a, b, c, d were all in the last video, “One”: keep at most 3 of them",
    ]);
  });

  test("the owner's comment wins over the memory", () => {
    const recent = [video("One", "print", "photo")];
    expect(said(good(), { recent }).broken).toHaveLength(2);
    expect(said(good(), { recent, comment: "Keep the look." }).broken).toEqual(
      [],
    );
  });
});

describe("real pictures (V12-36)", () => {
  const SCENES: Record<string, Partial<SceneBounds>> = {
    "photo@1": { real: true },
    "terminal@1": { itself: true },
    "card@1": { insets: true },
  };
  const resolve: SceneResolver = (ref) => ({
    ...library(ref)!,
    ...SCENES[ref],
  });
  const pictures = (n: number, over: object = {}) =>
    Array.from({ length: n }, (_, i) => ({
      ...input.visuals[0]!,
      assetId: `00000000-0000-4000-8000-00000000000${i}`,
      ...over,
    }));
  /** `p`: a photo, `c`: a card with a picture, `t`: a terminal, `x`: a plain card. */
  const plan = (scenes: string, visuals: StoryboardInput["visuals"]) => {
    let next = 0;
    const visual = () => visuals[next++ % visuals.length]?.assetId ?? null;
    return {
      plan: {
        scenes: [...scenes].map((c, i) => ({
          id: `s${i + 1}`,
          scene: { p: "photo@1", c: "card@1", t: "terminal@1" }[c] ?? "x@1",
          props: c === "p" || c === "c" ? { visual: visual() } : {},
        })),
      } as unknown as StoryboardPlan,
    };
  };
  const messages = (scenes: string, visuals: StoryboardInput["visuals"]) =>
    pictureIssues(plan(scenes, visuals), visuals, resolve).map(
      (i) => i.message,
    );

  test("with enough of them, one scene in four at most shows nothing real, and never two in a row", () => {
    expect(messages("pcxpcpxc", pictures(6))).toEqual([]);
    expect(messages("pcxpxpxc", pictures(6))).toEqual([
      expect.stringContaining(
        "3 of the 8 scenes show nothing real (s3, s5, s7): 2 at most",
      ),
    ]);
    expect(messages("pcxxcppc", pictures(6))).toEqual([
      expect.stringContaining("scenes s3 and s4 follow each other"),
    ]);
  });

  test("a subject with few pictures is allowed more plain scenes, and one without any all of them", () => {
    expect(messages("pxxpxxpx", pictures(2))).toEqual([]);
    expect(messages("xxxxxxxx", pictures(2))).toEqual([
      expect.stringContaining("8 of the 8 scenes show nothing real"),
    ]);
    expect(messages("xxxxxxxx", [])).toEqual([]);
    expect(messages("xxxxxxxx", pictures(3, { kind: "logo" }))).toEqual([]);
  });

  test("what is the thing itself is not a plain card: a how-to in a terminal", () => {
    expect(messages("tttttttp", pictures(1))).toEqual([]);
  });

  test("the same picture comes twice at most", () => {
    expect(messages("pppp", pictures(2))).toEqual([]);
    expect(messages("ppppp", pictures(2))).toEqual([
      "v1 is in s1, s3, s5: the same picture comes 2 times at most",
    ]);
  });

  test("a small picture is for a card, never large nor behind the words", () => {
    const small = pictures(1, { width: 500, height: 400 });
    const sharp = (scenes: string, visuals = small) =>
      sharpIssues(plan(scenes, visuals), visuals, resolve).map(
        (i) => i.message,
      );
    expect(sharp("cx")).toEqual([]);
    expect(sharp("p")).toEqual([
      "scene s1 (photo@1) shows v1 large, and it is a small picture: put it in a card, or take another",
    ]);
    expect(sharp("p", pictures(1))).toEqual([]);
    const behind = plan("c", small);
    behind.plan.scenes[0]!.props = { backdrop: small[0]!.assetId };
    expect(sharpIssues(behind, small, resolve)).toHaveLength(1);
  });
});

describe("the truth", () => {
  const shows = (scene: string, props: object) =>
    truthIssues(
      {
        plan: {
          scenes: [{ id: "s1", scene, props }],
        } as unknown as StoryboardPlan,
      },
      input,
    ).map((i) => i.message);

  test("a number on screen was said or found, in figures or in letters", () => {
    expect(
      [...figuresIn("In 1940, seven of 1,200 at twenty-two.")].sort(),
    ).toEqual(["1200", "1940", "22", "7"]);
    expect(shows("crowd@1", { title: "7 people", on: "seven" })).toEqual([]);
    expect(shows("date@1", { note: "Opened in 1940" })).toEqual([]);
    expect(shows("crowd@1", { title: "8 people", marks: 8 })).toEqual([
      "scene s1 shows the number 8, which is neither in the script nor in the facts",
    ]);
    // What a mark stands for, a cue, and what somebody types claim nothing.
    expect(shows("crowd@1", { each: "1 dot = 50 people", on: "x #2" })).toEqual(
      [],
    );
    expect(shows("terminal@1", { lines: [{ text: "sleep 60" }] })).toEqual([]);
  });

  test("a quote is somebody's exact words", () => {
    expect(shows("quote@1", { text: "it moved like a wave" })).toEqual([]);
    expect(shows("quote@1", { text: "It danced." })[0]).toContain(
      'quotes "It danced."',
    );
  });
});

describe("the source on screen (V12-44)", () => {
  const read = {
    visuals: input.visuals,
    sources: [
      "https://en.wikipedia.org/wiki/Bridge",
      "https://www.arabnews.jp/a",
      "https://www.bbc.co.uk/b",
      "https://spectrum.ieee.org/c",
      "https://www.who.int/d",
      "https://www.lemonde.fr/e",
      "https://www.nytimes.com/f",
      "repo:README.md",
    ],
  };
  const issues = (source: string | null, over = {}, scene = "crowd@2") =>
    sourceIssues(
      { plan: { scenes: [{ id: "s1", scene, props: { source } }] } } as never,
      { ...read, ...over },
    ).map((i) => i.message);

  test.each([
    "Wikipedia",
    "Arab News Japan, November 2025",
    "BBC, 2005",
    "Memory size: IEEE Spectrum",
    "World Health Organization",
    "Le Monde",
    "en.wikipedia.org",
    "The New York Times",
  ])("%s is one", (source) => expect(issues(source)).toEqual([]));

  test.each([
    "Price of one pixel",
    "Full HD: 1920 × 1080 pixels",
    "Time per lap",
  ])("%s is none: it is told, with the sites there are", (source) => {
    const [message, ...rest] = issues(source);
    expect(rest).toEqual([]);
    expect(message).toContain(`gives "${source}" as its source`);
    expect(message).toContain("(en.wikipedia.org, arabnews.jp, bbc.co.uk,");
    expect(message).toContain("if it is what the number is");
  });

  test("none is asked for, and without any site nothing can be held against it", () => {
    expect(issues(null)).toEqual([]);
    expect(issues("Our count", { sources: [] })).toEqual([]);
    // An app promo reads files of the app: a file has no site.
    expect(issues("README", { sources: ["repo:README.md"] })).toEqual([]);
    expect(sitesOf({ sources: ["repo:README.md"], visuals: [] })).toEqual([]);
    // A quote may come from a speech or a book.
    expect(issues("Nobel lecture, 1965", {}, "quote@2")).toEqual([]);
  });

  test("a figure in the name of a site was found, one in its address was not", () => {
    const shown = (source: string) =>
      truthIssues(
        {
          plan: { scenes: [{ id: "s1", scene: "crowd@2", props: { source } }] },
        } as never,
        { ...input, sources: ["https://99percentinvisible.org/2017/a"] },
      );
    expect(shown("99percentinvisible.org")).toEqual([]);
    expect(shown("99percentinvisible.org, 2017")).toHaveLength(1);
    // It is only that in the source: as a number of the video it is made up.
    const value = (props: object) =>
      truthIssues(
        {
          plan: { scenes: [{ id: "s1", scene: "big-number@4", props }] },
        } as never,
        { ...input, sources: ["https://www.france24.com/a"] },
      ).map((i) => i.message);
    expect(value({ value: "24", source: "France 24" })).toEqual([
      "scene s1 shows the number 24, which is neither in the script nor in the facts",
    ]);
    expect(value({ value: "7", source: "France 24" })).toEqual([]);
  });

  test("a captured page counts as read, a photo does not", () => {
    const page = { ...input.visuals[0]!, kind: "page" as const };
    expect(sitesOf({ sources: [], visuals: input.visuals })).toEqual([]);
    expect(sitesOf({ sources: [], visuals: [page] })).toEqual(["example.com"]);
  });

  test("a remark never refuses a plan nor makes it weak: a site cannot prove a name wrong", () => {
    const plan = good();
    plan.scenes[2]!.props = JSON.stringify({
      links: [{ on: "twist" }, { on: "broke" }],
      source: "Weight of the road",
    });
    const { broken, weak, remarks } = readStoryboard(
      plan,
      { ...input, sources: read.sources },
      {
        ...lib,
        resolve: (ref) => ({
          ...library(ref)!,
          ...(ref === "photo@1" && {
            unclear: (_: unknown, visuals: readonly unknown[]) =>
              `is lost among ${visuals.length}`,
          }),
        }),
      },
    );
    expect(broken).toEqual([]);
    expect(weak).toEqual([]);
    expect(remarks.map((i) => i.message)).toEqual([
      "scene s1 (photo@1): is lost among 1",
      expect.stringContaining('gives "Weight of the road" as its source'),
    ]);
  });
});

describe("on the real voice (FR-SB-7)", () => {
  /** The guess, spoken `speed` times as fast. */
  const take = (speed: number) => {
    const guess = guessedTake(input.script);
    const words: CaptionWord[] = guess.words.map((w) => ({
      ...w,
      startMs: Math.round(w.startMs / speed),
      endMs: Math.round(w.endMs / speed),
    }));
    return { ...guess, durationMs: words.at(-1)!.endMs, words };
  };
  const compose = (a: StoryboardAnswer, speed: number) =>
    composeStoryboard(
      readStoryboard(a, input, lib).output.plan,
      input.script,
      take(speed),
      library,
    );
  const dense = () => {
    const a = good();
    a.scenes.splice(2, 0, say(1, "seven", "photo@1", { visual: "v1" }));
    return a;
  };

  test("a plan plays at every pace: a scene with no time left gives way", () => {
    for (const speed of [0.8, 1, 1.2, 1.6, 2.2, 3]) {
      const { issues, storyboard, leftOut } = compose(dense(), speed);
      expect(issues, `×${speed}`).toEqual([]);
      expect(storyboard.scenes).toHaveLength(5 - leftOut.length);
      // The hook and the ending are never the ones to go.
      expect(leftOut).not.toContain("s1");
      expect(leftOut).not.toContain("s5");
    }
    expect(compose(dense(), 1).leftOut).toEqual([]);
    expect(compose(dense(), 3).leftOut.length).toBeGreaterThan(0);
  });

  test("the cut waits until what landed was seen", () => {
    const a = good();
    // "watched." is the last word before the third scene.
    a.scenes[1]!.props = '{"label":{"text":"x","on":"watched"}}';
    const { storyboard } = compose(a, 1);
    const word = storyboard.captions.words.find((w) => w.text === "watched.")!;
    expect(storyboard.scenes[1]!.endMs - word.startMs).toBeGreaterThanOrEqual(
      LANDED_MS,
    );
  });

  test("the plans from before keep every scene", () => {
    const old = readStoryboard(good(), input, lib).output.plan;
    delete old.look;
    for (const s of old.scenes) {
      delete s.from;
      delete s.side;
    }
    const { leftOut } = composeStoryboard(old, input.script, take(3), library);
    expect(leftOut).toEqual([]);
  });
});

test("a revision gets what a drawing was to show, never the drawing", () => {
  const { output } = readStoryboard(good(), input, lib);
  output.plan.scenes[1] = {
    ...output.plan.scenes[1]!,
    scene: "drawing@1",
    props: {
      brief: "The deck as it twists",
      instead: null,
      drawing: { svg: "<svg>" },
    },
  };
  const back = JSON.stringify(agentAnswer("storyboard", output));
  expect(back).toContain("The deck as it twists");
  expect(back).not.toContain("<svg>");
  expect(agentAnswer("storyboard", { other: 1 })).toEqual({ other: 1 });
});

test("STYLE.md for the storyboard: pictures and pace, without the measures", () => {
  const md = [
    "# STYLE.md",
    "Our own words: no red.",
    "1. **Hook:** Ten words. _(Measured: x)_",
    "2. **Visuals:** One accent colour. _(Measured: refs 1–4)_",
    "3. **Pacing:** A cut every 3 s. _(Measured: y)_",
    "## Never do",
    "- Never copy.",
    "## How the references differ",
    "- One is slow.",
  ].join("\n");
  expect(styleForPictures(md)).toBe(
    [
      "# STYLE.md",
      "Our own words: no red.",
      "2. **Visuals:** One accent colour.",
      "3. **Pacing:** A cut every 3 s.",
      "## Never do",
      "- Never copy.",
    ].join("\n"),
  );
  expect(styleForPictures("")).toBe("");
});
