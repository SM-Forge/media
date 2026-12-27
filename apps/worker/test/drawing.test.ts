import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { DEFAULT_BRAND_KIT, resolveScene } from "@media/scenes";
import {
  LANDED_MS,
  drawnFrom,
  drawnScene,
  DrawingOutput,
  StoryboardInput,
  StoryboardOutput,
  storyboardOutputFor,
  type ClaimedJob,
  type Drawing,
  type DrawingChanges,
  type DrawingRequest,
} from "@media/schema";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  changesPrompt,
  correctDrawing,
  correctionPrompt,
  drawingHandler,
  drawingPrompt,
  guessedWords,
  JobFailure,
  withDrawings,
  type DrawingCount,
  type DrawingReport,
  type DrawingTools,
  type JobContext,
  type StillsRequest,
  type StudioClient,
} from "../src/index.js";
import { artist, fixture, type Answer } from "./helpers.js";

// V12-27 (FR-SB-6): the agent draws, looks at its own drawing and corrects it
// once; whatever goes wrong, the scene planned instead takes its place.

let input: StoryboardInput;
let workdir: string;
let planned: StoryboardOutput;
const AT = 1;

beforeAll(async () => {
  input = StoryboardInput.parse({
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    script: await fixture("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
    facts: ["The lock has five pins."],
    brandKit: DEFAULT_BRAND_KIT,
  });
  workdir = await mkdtemp(join(tmpdir(), "drawing-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const BRIEF = "The inside of a lock while its key turns";
beforeEach(async () => {
  planned = StoryboardOutput.parse(await fixture("storyboard/plan"));
  const scene = planned.plan.scenes[AT]!;
  const instead = { scene: scene.scene, props: scene.props };
  Object.assign(scene, {
    scene: "drawing@1",
    durationMs: 4000,
    props: { brief: BRIEF, instead } satisfies DrawingRequest,
  });
});

const drawing = (over: Partial<Drawing> = {}, shapes = 60): Drawing => ({
  idea: "A lock.",
  ground: "look",
  light: "#ffffff",
  svg: `<svg viewBox="0 0 1080 1920"><g id="key">${'<rect width="9" height="9" fill="#cccccc"/>'.repeat(shapes)}</g></svg>`,
  moves: [0, 1000, 2000, 3000].map((delayMs) => ({
    id: "key",
    prop: "x",
    from: 0,
    to: 90,
    on: null,
    delayMs,
    forMs: 500,
    ease: "out",
  })),
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
  ...over,
});

function studio(over: Partial<DrawingTools> = {}) {
  const pictures: StillsRequest[] = [];
  const tiles: string[][] = [];
  const said: DrawingReport[] = [];
  const exec: Exec = async (r) => {
    tiles.push([r.cwd!, ...r.args]);
    return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
  };
  const tools: DrawingTools = {
    exec,
    stills: async (r) => void pictures.push(r),
    say: (r) => said.push(r),
    ...over,
  };
  return { tools, pictures, tiles, said };
}
const context = (signal = new AbortController().signal): JobContext => ({
  workdir,
  runtime: "linux-cpu",
  signal,
  report: () => {},
  studio: {} as StudioClient,
});
const make = (
  a: ReturnType<typeof artist>,
  s = studio(),
  signal?: AbortSignal,
) => withDrawings(a.runners, input, planned.plan, context(signal), s.tools);

/** The scene planned instead stands in the drawing's place. */
const replaced = () => {
  const s = planned.plan.scenes[AT]!;
  return { ...s, ...(s.props as DrawingRequest).instead! };
};

describe("a drawing", () => {
  test("is drawn, looked at, corrected, and goes in the plan", async () => {
    const better = drawing({ idea: "A better lock." });
    const a = artist(drawing({ moves: [] }), better);
    const s = studio();
    const plan = await make(a, s);
    expect(plan.scenes[AT]!.props).toEqual({
      brief: BRIEF,
      instead: null,
      drawing: better,
    });
    expect(plan.scenes[0]).toEqual(planned.plan.scenes[0]);
    expect(
      storyboardOutputFor(input, resolveScene).safeParse({ ...planned, plan })
        .error,
    ).toBeUndefined();
    expect(s.said).toEqual([
      {
        scene: planned.plan.scenes[AT]!.id,
        drawn: true,
        seconds: expect.any(Number),
        runs: [
          {
            way: "first",
            seconds: expect.any(Number),
            written: expect.any(Number),
          },
          {
            way: "whole",
            seconds: expect.any(Number),
            written: JSON.stringify(better).length,
          },
        ],
      },
    ]);

    const [first, second] = a.tasks;
    expect(a.tasks).toHaveLength(2);
    expect(first!.images).toBeUndefined();
    expect(first!.web).toBeUndefined();
    expect(first!.prompt).toContain(BRIEF);
    expect(first!.prompt).toContain("- The lock has five pins.");
    // It sees its own drawing, and hears that nothing moved in it.
    const sheet = second!.images![0]!;
    expect(sheet.startsWith(workdir)).toBe(true);
    expect(second!.prompt).toContain(sheet);
    expect(second!.prompt).toContain("Nothing new starts for too long");
    // Twelve moments, the way the video shows them, then once more at the end.
    expect(s.pictures).toHaveLength(2);
    expect(s.pictures[0]!.frames).toHaveLength(12);
    expect(s.pictures[0]!.frames.at(-1)).toBeLessThan(120);
    expect(s.tiles[0]).toContain("tile=6x2");
  });

  test("what breaks a rule is told to the agent, and never shown", async () => {
    const bad = drawing({
      svg: drawing().svg.replace(
        "</svg>",
        '<image href="https://example.com/x"/><text font-size="60">£2,300</text></svg>',
      ),
    });
    const a = artist(bad, bad);
    const plan = await make(a);
    expect(a.tasks[1]!.prompt).toContain("- <image> is not one of the shapes");
    expect(a.tasks[1]!.prompt).toContain("the number 2300");
    const { svg } = (plan.scenes[AT]!.props as { drawing: Drawing }).drawing;
    expect(svg).not.toMatch(/image|2,300/);
  });
});

test("a recorded drawing goes all the way through (V12-27)", async () => {
  const { text, answers } = (await fixture("drawing/clock")) as {
    text: string;
    answers: Drawing[];
  };
  const scene = planned.plan.scenes[AT]!;
  const script = structuredClone(input.script);
  script.sections[scene.section]!.text = text;
  const one = { ...planned.plan, scenes: [{ ...scene, durationMs: 7300 }] };
  // Its lamplight is for the dark side of a look.
  const plan = { ...one, look: "paper" as const };
  const a = artist(...answers);
  const s = studio();
  const made = await withDrawings(
    a.runners,
    { ...input, script },
    plan,
    context(),
    s.tools,
  );
  expect(s.said).toMatchObject([{ drawn: true }]);
  const drawn = (made.scenes[0]!.props as { drawing: Drawing }).drawing;
  expect(drawn.ground).toBe("lamplight");
  expect(drawn.moves).toHaveLength(answers[1]!.moves.length);
});

// V12-67: the second run answers with changes only, when the setting says so.
describe("a correction by changes", () => {
  const none: DrawingChanges = {
    done: false,
    idea: null,
    ground: null,
    light: null,
    svg: null,
    moves: null,
    loops: null,
    finish: null,
    particles: null,
    words: null,
    camera: null,
  };
  const better: DrawingChanges = { ...none, idea: "A better lock." };
  const changing = (over: Partial<DrawingTools> = {}) =>
    studio({ correction: "changes", ...over });
  const made = (plan: { scenes: { props?: unknown }[] }) =>
    (plan.scenes[AT]!.props as { drawing: Drawing }).drawing;

  test("is applied to the first version, and the log compares", async () => {
    const a = artist(drawing(), better);
    const s = changing();
    const plan = await make(a, s);
    expect(made(plan)).toEqual(drawing({ idea: "A better lock." }));
    expect(a.tasks).toHaveLength(2);
    expect(a.tasks[1]!.prompt).toContain('id=\\"n1\\"');
    expect(a.tasks[1]!.prompt).toContain('"key":"m1"');
    expect(a.tasks[1]!.images).toHaveLength(1);
    expect(a.tasks[1]!.timeoutMs).toBe(a.tasks[0]!.timeoutMs);
    expect(s.pictures).toHaveLength(2);
    expect(s.said[0]!.runs).toMatchObject([
      { way: "first" },
      { way: "changes", written: JSON.stringify(better).length },
    ]);
  });

  test.each<[string, unknown, string]>([
    [
      "names something unknown",
      { ...none, svg: { replace: [], add: [], remove: ["nobody"] } },
      "no element nobody",
    ],
    [
      "breaks the drawing",
      { ...none, svg: { replace: [], add: [], remove: ["key"] } },
      "no shape left",
    ],
    [
      "leaves too little",
      { ...none, moves: { replace: [], add: [], remove: ["m1", "m2"] } },
      "only 2 things",
    ],
    ["is no list of changes", { nonsense: true }, "claude-cli"],
    [
      "brings too much that is not allowed",
      {
        ...none,
        svg: {
          replace: [],
          add: [
            {
              before: null,
              after: "key",
              svg: "<image/><script/><style/><use/><rect/>",
            },
          ],
          remove: [],
        },
      },
      "4 things in it break a rule",
    ],
  ])("one that %s gets the way of today", async (_, answer, why) => {
    const second = drawing({ idea: "Whole again." });
    const a = artist(drawing(), answer as Drawing, second);
    const s = changing();
    const plan = await make(a, s);
    expect(made(plan)).toEqual(second);
    expect(a.tasks).toHaveLength(3);
    expect(a.tasks[2]!.prompt).toContain("answer with the whole version");
    const runs = s.said[0]!.runs!;
    expect(runs.map((r) => r.way)).toEqual(["first", "changes", "whole"]);
    expect(runs[1]!.unusable).toContain(why);
  });

  test("a usage limit is no reason for another run", async () => {
    const a = artist(drawing(), "limit");
    const s = changing();
    const plan = await make(a, s);
    expect(plan.scenes[AT]).toEqual(replaced());
    expect(a.tasks).toHaveLength(2);
    expect(s.said[0]!.runs!.map((r) => r.way)).toEqual(["first", "changes"]);
  });

  test.each(["whole", "changes"] as const)(
    "a given first version is corrected the %s way alone",
    async (way) => {
      const a = artist(way === "whole" ? drawing() : { ...none, done: true });
      const r = await correctDrawing(
        a.runners,
        input,
        planned.plan,
        AT,
        context(),
        studio().tools,
        drawing(),
        way,
      );
      expect(r).toMatchObject({ drawing: drawing(), runs: [{ way }] });
      expect(a.tasks).toHaveLength(1);
    },
  );
});

// V12-52: the runs of the agent are counted; a kept drawing has none.
describe("a drawing that did not change is kept", () => {
  interface Again {
    input: StoryboardInput;
    plan: StoryboardOutput["plan"];
    scene: StoryboardOutput["plan"]["scenes"][number];
  }
  /** The storyboard is made again, after `change`; what it had drawn goes with the job. */
  async function again(
    change: (a: Again) => void = () => {},
    kept: Drawing = drawing({ idea: "The first one." }),
    untouched?: string[],
  ) {
    // As it travels: through JSON, and read by the worker.
    const next = StoryboardInput.parse(
      JSON.parse(
        JSON.stringify({
          ...input,
          drawn: [
            { drawing: kept, madeFrom: drawnFrom(input, planned.plan, AT) },
          ],
        }),
      ),
    );
    const plan = structuredClone(planned.plan);
    change({ input: next, plan, scene: plan.scenes[AT]! });
    const at = plan.scenes.findIndex((s) => s.scene.startsWith("drawing@"));
    const fresh = drawing({ idea: "A new one." });
    const a = artist(fresh, fresh);
    const counts: DrawingCount[] = [];
    const s = studio({ sum: (c) => counts.push(c) });
    const made = await withDrawings(
      a.runners,
      next,
      plan,
      context(),
      s.tools,
      untouched ?? plan.scenes.map((x) => x.id),
    );
    return {
      runs: a.tasks.length,
      idea: (made.scenes[at]!.props as { drawing: Drawing }).drawing.idea,
      props: made.scenes[at]!.props,
      counts,
      said: s.said,
      pictures: s.pictures.length,
    };
  }

  test("with no agent run and no picture, and the log says so", async () => {
    const r = await again();
    expect([r.runs, r.pictures, r.idea]).toEqual([0, 0, "The first one."]);
    expect(r.props).toMatchObject({ brief: BRIEF, instead: null });
    expect(r.counts).toEqual([{ kept: 1, made: 0, failed: 0 }]);
    expect(r.said).toMatchObject([{ drawn: true, kept: true, seconds: 0 }]);
  });

  test.each<[string, (a: Again) => void]>([
    [
      "another scene changed",
      ({ plan }) => (plan.scenes[0]!.props = { other: true }),
    ],
    [
      "the scenes have other ids and places",
      ({ plan }) => {
        plan.scenes.unshift({ ...plan.scenes[0]!, id: "new" });
        plan.scenes.forEach((s, i) => (s.id = `t${i}`));
      },
    ],
    [
      "another scene takes its place if it fails",
      ({ scene }) =>
        ((scene.props as DrawingRequest).instead = {
          scene: "photo@1",
          props: {},
        }),
    ],
    [
      "the comment is another one",
      ({ input: i }) => (i.comment = "Faster at the start."),
    ],
  ])("when %s", async (_, change) => {
    expect((await again(change)).runs).toBe(0);
  });

  test.each<[string, (a: Again) => void]>([
    [
      "the brief",
      ({ scene }) =>
        ((scene.props as DrawingRequest).brief = `${BRIEF}, at night`),
    ],
    [
      "the words spoken over it",
      ({ scene }) =>
        (scene.from = input.script.sections[scene.section]!.text.split(" ")
          .slice(1, 4)
          .join(" ")),
    ],
    [
      "the script around it",
      ({ input: i }) => (i.script.sections.at(-1)!.text += " Bye."),
    ],
    ["the length", ({ scene }) => (scene.durationMs += LANDED_MS)],
    ["the look", ({ plan }) => (plan.look = "paper")],
    ["the side", ({ scene }) => (scene.side = "light")],
    ["the tone", ({ plan }) => (plan.sober = true)],
    ["the captions", ({ plan }) => (plan.captions.style = "calm")],
    ["the facts", ({ input: i }) => i.facts.push("It has a spring.")],
    ["the brand", ({ input: i }) => (i.brandKit!.palette.accent = "#12ab34")],
  ])("but drawn again after a change of %s", async (_, change) => {
    const r = await again(change);
    expect([r.runs, r.idea]).toEqual([2, "A new one."]);
    expect(r.counts).toEqual([{ kept: 0, made: 1, failed: 0 }]);
  });

  test.each<[string, Partial<Drawing>]>([
    ["cannot be read", { svg: "<svg><g></svg>" }],
    [
      "breaks a rule",
      { loops: [{ id: "no", prop: "x", amount: 1, everyMs: 9 }] },
    ],
    ["hardly moves", { moves: [] }],
  ])("one that %s is drawn again", async (_, over) => {
    expect((await again(undefined, drawing(over))).runs).toBe(2);
  });

  test("one nobody said is untouched is drawn again", async () => {
    expect((await again(undefined, undefined, [])).runs).toBe(2);
  });

  test("a new version of the drawing format draws again", async () => {
    const r = await again(({ input: i }) => {
      const [d] = i.drawn!;
      (d!.madeFrom as { format: string }).format = "drawing@0";
    });
    expect(r.runs).toBe(2);
  });

  test("one that failed is counted apart", async () => {
    const counts: DrawingCount[] = [];
    await make(artist("limit"), studio({ sum: (c) => counts.push(c) }));
    expect(counts).toEqual([{ kept: 0, made: 0, failed: 1 }]);
  });

  test("an older Studio sends none; earlier drawings in a form nobody knows are dropped, not the job", () => {
    expect(StoryboardInput.parse(input).drawn).toBeUndefined();
    const odd = StoryboardInput.parse({ ...input, drawn: [{ v: 2 }] });
    expect(odd.drawn).toBeUndefined();
  });
});

describe("the scene planned instead takes its place", () => {
  const broken = '<svg viewBox="0 0 1080 1920"><g></svg>';
  test.each<[string, Answer[], string]>([
    ["at the usage limit", ["limit"], "usage limit"],
    ["when the agent stops", [new Error("no claude")], "no claude"],
    ["when the drawing cannot be read", [drawing({ svg: broken })], "closes"],
    ["when the correction fails", [drawing(), "limit"], "usage limit"],
    ["when it is empty", [drawing(), drawing({}, 12)], "only 12 shapes"],
    [
      "when hardly anything moves",
      [drawing(), drawing({ moves: drawing().moves.slice(0, 2) })],
      "only 2 things",
    ],
    [
      "when it stands still",
      [
        drawing(),
        drawing({ moves: drawing().moves.map((m) => ({ ...m, delayMs: 0 })) }),
      ],
      "nothing new starts from",
    ],
    [
      "when too much of it breaks the rules",
      [
        drawing(),
        drawing({
          loops: ["a", "b", "c", "d"].map((id) => ({
            id,
            prop: "x",
            amount: 1,
            everyMs: 900,
          })),
        }),
      ],
      "4 things in it break a rule",
    ],
  ])("%s", async (_, answers, why) => {
    const s = studio();
    const plan = await make(artist(...answers), s);
    expect(plan.scenes[AT]).toEqual(replaced());
    expect(s.said[0]).toMatchObject({ drawn: false });
    expect(s.said[0]!.why).toContain(why);
  });

  test("when it does not play", async () => {
    let turn = 0;
    const s = studio({
      stills: async () => {
        if (++turn === 2) throw new Error("the page crashed");
      },
    });
    const plan = await make(artist(drawing(), drawing()), s);
    expect(plan.scenes[AT]).toEqual(replaced());
    expect(s.said[0]!.why).toBe("the page crashed");
  });

  test("on a worker that does not draw", async () => {
    const plan = await withDrawings(
      {},
      input,
      planned.plan,
      context(),
      undefined,
    );
    expect(plan.scenes[AT]).toEqual(replaced());
  });
});

test("a cancelled job stops: nothing takes the place", async () => {
  const stop = new AbortController();
  const a = artist(new Error("killed"));
  stop.abort(new JobFailure("error", "cancelled"));
  await expect(make(a, studio(), stop.signal)).rejects.toThrow("cancelled");
});

test("the guessed words fill the time of the scene", () => {
  const words = guessedWords(["a", "wonderful", "day"], 3000);
  expect(words[0]!.startMs).toBe(0);
  expect(words.at(-1)!.endMs).toBe(3000);
  expect(words[1]!.endMs - words[1]!.startMs).toBeGreaterThan(1000);
});

describe("a drawing as a job of its own (V12-62)", () => {
  const run = (a: ReturnType<typeof artist>, s = studio(), over = {}) => {
    const { script, facts, brandKit, agentOrder } = input;
    const job: ClaimedJob = {
      id: "6f1c1b7e-0000-4000-8000-000000000031",
      kind: "drawing",
      stepId: "6f1c1b7e-0000-4000-8000-000000000032",
      stepVersion: 1,
      attempt: 1,
      // As it travels: through JSON.
      input: JSON.parse(
        JSON.stringify({
          ...{ script, facts, brandKit, agentOrder },
          plan: planned.plan,
          sceneId: planned.plan.scenes[AT]!.id,
          ...over,
        }),
      ),
    };
    return drawingHandler(a.runners, s.tools)(job, context());
  };

  test("the same drawing, asked for in the same words, as with its storyboard", async () => {
    const better = drawing({ idea: "A better lock." });
    const [apart, before] = [
      artist(drawing(), better),
      artist(drawing(), better),
    ];
    const s = studio();
    const { output, assetIds } = await run(apart, s);
    const plan = await make(before);
    expect(assetIds).toEqual([]);
    const { drawing: made } = DrawingOutput.parse(output) as {
      drawing: Drawing;
    };
    expect(drawnScene(planned.plan.scenes[AT]!, made)).toEqual(plan.scenes[AT]);
    expect(apart.tasks[0]!.prompt).toBe(before.tasks[0]!.prompt);
    expect(s.said).toMatchObject([
      { scene: planned.plan.scenes[AT]!.id, drawn: true },
    ]);
  });

  test("one that fails is an answer: the scene planned instead takes its place", async () => {
    const s = studio();
    const { output } = await run(artist(new Error("no claude")), s);
    expect(output).toEqual({ failed: expect.stringContaining("no claude") });
    expect(s.said).toMatchObject([{ drawn: false }]);
    expect(drawnScene(planned.plan.scenes[AT]!, undefined)).toEqual(replaced());
  });

  test("one at a usage limit waits for it, also in its correction (V12-80)", async () => {
    for (const answers of [["limit"], [drawing(), "limit"]] as Answer[][]) {
      const s = studio();
      await expect(run(artist(...answers), s)).rejects.toMatchObject({
        reason: "usage_limit",
      });
      // The log says it all the same.
      expect(s.said).toMatchObject([
        { drawn: false, why: expect.stringContaining("usage limit") },
      ]);
    }
  });

  test("a scene the plan does not have is no reason to try again", async () => {
    await expect(
      run(artist(), studio(), { sceneId: "nowhere" }),
    ).rejects.toMatchObject({ lasting: "bad_input" });
  });
});

describe("the prompts", () => {
  test("changes are asked for by id and by key", () => {
    const prompt = changesPrompt(
      {
        brief: BRIEF,
        text: "It turns.",
        script: "It turns.",
        facts: [],
        durationMs: 4000,
        sober: false,
        tone: {
          side: "dark",
          accent: "#aa0000",
          ink: "#ffffff",
          ground: "#000000",
        } as Parameters<typeof changesPrompt>[0]["tone"],
      },
      { previous: drawing(), sheet: "/s.jpg", problems: [], rests: [] },
    );
    expect(prompt).toContain("answer only with what changes");
    expect(prompt).not.toContain("answer with the whole version");
  });

  const shot = {
    brief: BRIEF,
    text: "It turns.",
    script: "It turns. It opens.",
    facts: [],
    durationMs: 4000,
    sober: true,
    tone: {
      side: "light",
      accent: "#aa0000",
      ink: "#111111",
      ground: "#eeeeee",
    } as Parameters<typeof drawingPrompt>[0]["tone"],
  };
  test("a sober video on its light side", () => {
    const text = drawingPrompt(shot);
    expect(text).toContain("sober");
    expect(text).toContain("paper (warm cream paper)");
    expect(text).not.toContain("night (");
    expect(text).not.toContain("What the research found");
    expect(text).toContain("shake is 0");
  });
  test("the correction names what was left out", () => {
    const text = correctionPrompt(shot, {
      previous: drawing(),
      sheet: "/x/sheet.jpg",
      problems: ["the id box is used twice"],
      rests: [],
    });
    expect(text).toContain("- the id box is used twice");
    expect(text).not.toContain("too long");
  });
});
