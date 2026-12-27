import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  catalogueForAgent,
  completeProps,
  DEFAULT_BRAND_KIT,
  resolveScene,
} from "@media/scenes";
import {
  agentAnswer,
  drawnFrom,
  revisionComment,
  readStoryboard,
  planIssues,
  StoryboardDraft,
  StoryboardInput,
  StoryboardOutput,
  type ClaimedJob,
  type Drawing,
  type JobProgress,
  type StoryboardAnswer,
  sentences,
  spokenWords,
  wordsDuring,
} from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createHandlers,
  measured,
  STORYBOARD_RUNS,
  STORYBOARD_TIMEOUT_MS,
  storyboardCorrection,
  storyboardHandler,
  storyboardPrompt,
  withLastFailure,
  type DrawingCount,
  type DrawingReport,
  type DrawingTools,
  type JobContext,
  type JobFailure,
  type RunReport,
  type StillsRequest,
  type StudioClient,
} from "../src/index.js";
import { artist, fixture, type Answer } from "./helpers.js";

// V12-28 (FR-SB-7): the agent says which scene comes on which word, is held to
// the rules, looks at stills of its plan once and corrects it. The answers are
// a recorded run on the test script.

let input: StoryboardInput;
let workdir: string;
let recorded: StoryboardAnswer[];
beforeAll(async () => {
  input = StoryboardInput.parse({
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    script: await fixture("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
    brandKit: DEFAULT_BRAND_KIT,
  });
  recorded = (await fixture("storyboard/answers")) as StoryboardAnswer[];
  workdir = await mkdtemp(join(tmpdir(), "storyboard-job-"));
});
afterAll(() => rm(workdir, { recursive: true, force: true }));

const PHOTO = "6f1c1b7e-0000-4000-8000-0000000000b1";
const CLIP = "6f1c1b7e-0000-4000-8000-0000000000b2";
const LOGO = "6f1c1b7e-0000-4000-8000-0000000000b3";
const visual = (assetId: string, kind: string, over: object = {}) => ({
  kind,
  assetId,
  shows: `the ${kind}`,
  source: "https://example.com/a",
  licence: "CC0",
  credit: null,
  width: 1200,
  height: 1600,
  ...over,
});
const withPictures = () =>
  StoryboardInput.parse({
    ...input,
    visuals: [
      visual(PHOTO, "image"),
      visual(CLIP, "video", { durationMs: 12_000 }),
      visual(LOGO, "logo"),
    ],
  });

const job = (payload: unknown, lastFailure?: string): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000021",
  kind: "storyboard",
  stepId: "6f1c1b7e-0000-4000-8000-000000000022",
  stepVersion: 1,
  attempt: lastFailure ? 2 : 1,
  input: payload,
  ...(lastFailure ? { lastFailure } : {}),
});

function studio(over: Partial<DrawingTools> = {}) {
  const stills: StillsRequest[] = [];
  const ffmpeg: string[][] = [];
  const exec: Exec = async (r) => {
    ffmpeg.push(r.args);
    return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
  };
  const tools: DrawingTools = {
    exec,
    stills: async (r) => void stills.push(r),
    ...over,
  };
  return { tools, stills, ffmpeg };
}

async function run(
  answers: Answer[],
  {
    payload = input as unknown,
    lastFailure,
    s,
    signal = new AbortController().signal,
    download = async () => new Uint8Array([1, 2, 3]),
    reports,
  }: {
    payload?: unknown;
    lastFailure?: string;
    s?: ReturnType<typeof studio>;
    signal?: AbortSignal;
    download?: () => Promise<Uint8Array>;
    reports?: RunReport[];
  } = {},
) {
  const a = artist(...answers);
  const phases: JobProgress["phase"][] = [];
  const ctx: JobContext = {
    workdir,
    runtime: "linux-cpu",
    signal,
    report: ({ phase }) => {
      if (phases.at(-1) !== phase) phases.push(phase);
    },
    studio: {
      assetUrl: async (id: string) => `https://studio.test/${id}`,
      download,
    } as unknown as StudioClient,
  };
  const runners = reports
    ? measured(a.runners, (r) => reports.push(r))
    : a.runners;
  const result = await storyboardHandler(runners, s?.tools)(
    job(payload, lastFailure),
    ctx,
  ).then(
    ({ output }) => ({ output: output as StoryboardOutput, why: undefined }),
    (e: JobFailure) => ({ output: undefined, why: e }),
  );
  return { ...result, tasks: a.tasks, prompt: a.tasks[0]?.prompt, phases };
}
/** The recorded plan, with one thing changed. */
const changed = (change: (a: StoryboardAnswer) => void): StoryboardAnswer => {
  const copy = structuredClone(recorded[2]!);
  change(copy);
  return copy;
};

describe("storyboard job (FR-SB-1, FR-SB-2, FR-SB-7)", () => {
  test("a recorded run: planned, seen, corrected twice", async () => {
    const s = studio();
    const { output, tasks, phases } = await run(recorded, { s });
    expect(tasks).toHaveLength(3);
    expect(StoryboardOutput.safeParse(output).error).toBeUndefined();
    expect(planIssues(output!, input, resolveScene)).toEqual([]);
    expect(output!.plan.look).toBe("bold");
    expect(output!.plan.scenes.map((x) => x.scene)).toEqual(
      recorded[2]!.scenes.map((x) => x.scene),
    );

    const [first, second, third] = tasks;
    expect(first!.timeoutMs).toBe(STORYBOARD_TIMEOUT_MS);
    expect(first!.web).toBeUndefined();
    expect(first!.images).toEqual([]);
    // The catalogue, never the code (TRD §4.4).
    expect(first!.prompt).toContain("code-snippet@2 (");
    expect(first!.prompt).not.toContain("useCurrentFrame");
    // V12-81
    expect(first!.prompt).toContain("no scene shows it or hints at it");
    // Once, it sees two moments of each scene, and hears what breaks a rule.
    const board = s.stills[0]!;
    expect(s.stills).toHaveLength(1);
    expect(board.frames).toHaveLength(24);
    expect(board.scale).toBe(0.34);
    expect(second!.images).toHaveLength(2);
    expect(second!.prompt).toContain(second!.images![0]!);
    expect(second!.prompt).toContain("shows the number 6");
    expect(second!.prompt).toContain('"id":"s1"');
    expect(second!.prompt).toContain("This is the complete previous plan");
    // The last run is about the problems only.
    expect(third!.images).toEqual([]);
    expect(third!.prompt).toContain("Change only what these problems need");
    expect(phases).toEqual(["working", "reviewing"]);
  });

  test("without a worker that draws, it is still held to the rules", async () => {
    const { output, tasks } = await run(recorded);
    expect(output).toBeDefined();
    expect(tasks).toHaveLength(3);
    expect(tasks[1]!.images).toEqual([]);
    expect(tasks[1]!.prompt).not.toContain("Read them first");
  });

  test("when its stills cannot be made, the rules are enough", async () => {
    const s = studio({
      stills: async () => Promise.reject(new Error("no browser")),
    });
    const { output, tasks } = await run([recorded[2]!, recorded[2]!], { s });
    expect(output).toBeDefined();
    expect(tasks.at(-1)!.images).toEqual([]);
  });

  test.each<[string, (a: StoryboardAnswer) => void, string]>([
    [
      "a scene that does not exist",
      (a) => (a.scenes[1]!.scene = "terminal-graph@1"),
      "terminal-graph@1, which is not in the library",
    ],
    [
      "a section without a scene",
      (a) => (a.scenes = a.scenes.filter((x) => x.section !== 5)),
      "no scene covers section 5 (outcome)",
    ],
    [
      "props of another scene",
      (a) => (a.scenes[0]!.props = '{"words":42}'),
      "big-words@1) props are invalid",
    ],
    [
      "a number nobody said",
      (a) =>
        (a.scenes[0]!.props = a.scenes[0]!.props.replace(
          "Less typing",
          "77 fewer",
        )),
      "the number 77",
    ],
  ])("%s, answered every time: invalid output", async (_, change, message) => {
    const bad = changed(change);
    const { why, tasks } = await run(Array(STORYBOARD_RUNS).fill(bad));
    expect(tasks).toHaveLength(STORYBOARD_RUNS);
    expect(why!.reason).toBe("invalid_output");
    expect(why!.message).toContain(message);
    expect(tasks[1]!.prompt).toContain(message);
  });

  test("a remark alone pays for no run; it goes with a correction that runs (V12-44)", async () => {
    const payload = {
      ...input,
      sources: ["https://en.wikipedia.org/wiki/Git"],
    };
    const told = 'gives "Keys saved in a day" as its source';
    // The recorded plan stands still at its end; this one has nothing to correct.
    const plan = (source?: string) =>
      changed((a) => {
        const words = a.scenes.at(-2)!;
        const { lines, ...props } = JSON.parse(words.props);
        lines.push({ text: "with you", on: "you", accent: false });
        words.props = JSON.stringify({ ...props, lines });
        const number = a.scenes[1]!;
        if (source)
          number.props = JSON.stringify({
            ...JSON.parse(number.props),
            source,
          });
      });
    const remarked = plan("Keys saved in a day");
    expect((await run([plan()], { payload })).tasks).toHaveLength(1);
    const alone = await run([remarked], { payload });
    expect(alone.why).toBeUndefined();
    expect(alone.tasks).toHaveLength(1);
    // The look at its stills runs anyway: the remark goes with it, and one is enough.
    const looked = await run([remarked, remarked], { payload, s: studio() });
    expect(looked.why).toBeUndefined();
    expect(looked.tasks).toHaveLength(2);
    expect(looked.tasks[1]!.prompt).toContain(told);
    expect(looked.tasks[1]!.prompt).not.toContain("What must change:");
  });

  test("a correction that broke something never takes the place of what worked", async () => {
    const bad = changed((a) => (a.scenes[1]!.scene = "nope@1"));
    const { output } = await run([recorded[1]!, bad, bad, bad, bad]);
    expect(output!.plan.scenes.map((x) => x.scene)).toEqual(
      recorded[1]!.scenes.map((x) => x.scene),
    );
  });

  test("a limit during the last corrections keeps the plan, before them it waits", async () => {
    const s = studio();
    const kept = await run([recorded[0]!, recorded[1]!, "limit"], { s });
    expect(kept.tasks).toHaveLength(3);
    expect(kept.output!.plan.scenes.map((x) => x.scene)).toEqual(
      recorded[1]!.scenes.map((x) => x.scene),
    );
    const { why } = await run([recorded[1]!, "limit"], { s: studio() });
    expect(why!.reason).toBe("usage_limit");
  });

  test("what the look made better is not lost for a slip on the way", async () => {
    const bad = changed((a) => (a.scenes[1]!.scene = "nope@1"));
    const slip = changed((a) => (a.scenes[0]!.props = '{"words":42}'));
    const s = studio();
    const { output, tasks } = await run(
      [bad, bad, recorded[0]!, slip, recorded[2]!],
      { s },
    );
    // Looked at as soon as it could be drawn, and corrected after that.
    expect(tasks[3]!.images).toHaveLength(2);
    expect(output!.plan.scenes.map((x) => x.scene)).toEqual(
      recorded[2]!.scenes.map((x) => x.scene),
    );
  });

  test("a cancelled job stops while its stills are made", async () => {
    const stop = new AbortController();
    const s = studio({
      stills: async () => {
        stop.abort(new Error("cancelled"));
        throw new Error("killed");
      },
    });
    const { why } = await run(recorded, { s, signal: stop.signal });
    expect(why!.message).toBe("cancelled");
  });

  test("on a retry the agent is told why the previous answer was refused", async () => {
    const { prompt } = await run(recorded, { lastFailure: "s10 is unknown" });
    expect(prompt).toContain(
      "Your previous answer was refused for this reason; fix it:\ns10 is unknown",
    );
  });

  test("invalid input fails before any agent runs", async () => {
    const { why, tasks } = await run([], { payload: { script: "none" } });
    expect(why!.message).toMatch(/^invalid storyboard input/);
    expect(tasks).toHaveLength(0);
  });
});

const revisionOf = (
  previous: StoryboardOutput | undefined,
  comment: string | null = null,
  timed = true,
) =>
  revisionComment({
    comment,
    open: timed
      ? [
          {
            atMs: 4200,
            text: "Change the label here.",
            context: { scene: "big-number@2", words: "A developer" },
          },
        ]
      : [],
    previous: agentAnswer("storyboard", previous),
  });

const patchOf = (
  answer: StoryboardAnswer,
  ...indices: number[]
): StoryboardAnswer => ({
  ...answer,
  scenes: indices.map((i) => ({ ...answer.scenes[i]!, id: `s${i + 1}` })),
});

describe("scene revisions (V12-55, FR-SB-7)", () => {
  const clean = () =>
    changed((a) => {
      const scene = a.scenes.at(-2)!;
      const props = JSON.parse(scene.props);
      props.lines.push({ text: "with you", on: "you", accent: false });
      scene.props = JSON.stringify(props);
    });
  const prior = () =>
    readStoryboard(clean(), input, {
      resolve: resolveScene,
      complete: completeProps,
    }).output;
  const label = () => {
    const a = clean();
    a.scenes[1]!.props = a.scenes[1]!.props.replace("per developer", "each");
    return a;
  };

  test.each([null, "The opener can change too."])(
    "the worker merges replacements by id from the existing Studio payload (%j)",
    async (general) => {
      const previous = prior();
      const revised = label();
      if (general) revised.scenes[0]!.side = "light";
      const indices = general ? [1, 0] : [1];
      const reports: RunReport[] = [];
      const result = await run([patchOf(revised, ...indices), revised], {
        reports,
        payload: { ...input, comment: revisionOf(previous, general) },
      });
      expect(result.why).toBeUndefined();
      expect(result.prompt).toContain("Return only the scenes you change");
      expect(result.prompt).toContain("Change the label here.");
      expect(result.prompt).toContain('"id": "s12"');
      expect(reports[0]).toMatchObject({
        scenesReturned: indices.length,
        scenesTotal: previous.plan.scenes.length,
      });
      const scenes = result.output!.plan.scenes;
      expect(scenes[1]).not.toEqual(previous.plan.scenes[1]);
      expect(scenes.map((s) => s.id)).toEqual(
        previous.plan.scenes.map((s) => s.id),
      );
      for (const [i, scene] of scenes.entries())
        if (!indices.includes(i))
          expect(JSON.stringify(scene)).toBe(
            JSON.stringify(previous.plan.scenes[i]),
          );
      expect(StoryboardOutput.parse(result.output)).toEqual(result.output);
      expect(
        scenes.flatMap((_, i) =>
          wordsDuring(result.output!.plan, input.script, i),
        ),
      ).toEqual(
        input.script.sections.flatMap((section) => spokenWords(section.text)),
      );
    },
  );

  test("a correction sees the stills and replaces only the scenes it returns", async () => {
    const whole = clean();
    const result = await run([whole, patchOf(label(), 1)], {
      s: studio(),
    });
    expect(result.why).toBeUndefined();
    expect(result.tasks[1]!.prompt).toContain(
      "Return only the scenes you change",
    );
    expect(result.tasks).toHaveLength(2);
    expect(result.tasks[1]!.images).toHaveLength(2);
    expect(result.output!.plan.scenes[1]).not.toEqual(prior().plan.scenes[1]);
    expect(result.output!.plan.scenes.slice(2)).toEqual(
      prior().plan.scenes.slice(2),
    );
  });

  test.each(["whole-video comment", "new script", "no earlier plan"])(
    "%s starts with a whole answer",
    async (kind) => {
      const previous = kind === "whole-video comment" ? prior() : undefined;
      const comment = revisionOf(
        previous,
        previous ? "Change the whole style." : null,
        !previous && kind === "new script",
      );
      const whole = changed((a) => {
        a.look = "night";
      });
      const result = await run([whole, whole], {
        payload: { ...input, comment },
      });
      expect(result.prompt).toContain("Return the whole storyboard");
      expect(result.prompt).not.toContain("Return only the scenes you change");
      expect(result.output!.plan.look).toBe("night");
    },
  );

  test.each([
    [
      "same side over a border",
      (a: StoryboardAnswer) => {
        a.scenes[2]!.side = "light";
        a.scenes[4]!.side = "light";
      },
      [2, 4],
      "scenes in a row are light",
    ],
    [
      "too many copies over a border",
      (a: StoryboardAnswer) => {
        Object.assign(a.scenes[10]!, {
          scene: a.scenes[7]!.scene,
          props: a.scenes[7]!.props,
        });
        Object.assign(a.scenes[6]!, {
          scene: a.scenes[7]!.scene,
          props: a.scenes[7]!.props,
        });
      },
      [6, 10],
      "terminal is there more than 2 times",
    ],
    [
      "a moved cut changes a kept neighbour",
      (a: StoryboardAnswer) => {
        a.scenes[2]!.from = "Every full command you";
        a.scenes[2]!.section = 2;
      },
      [2],
      "include that neighbour",
    ],
    [
      "a section lost over a border",
      (a: StoryboardAnswer) => {
        a.scenes[11]!.section = 5;
        a.scenes[11]!.from = "terminal";
      },
      [11],
      "no scene covers section 6",
    ],
  ] as const)(
    "%s goes back to the agent",
    async (_, edit, indices, message) => {
      const repaired = label();
      const result = await run(
        [patchOf(changed(edit), ...indices), repaired, repaired],
        {
          payload: { ...input, comment: revisionOf(prior()) },
        },
      );
      expect(result.tasks[1]!.prompt).toContain("What must change:");
      expect(
        result.tasks[1]!.prompt.split("What must change:").at(-1),
      ).toContain(message);
      expect(result.why).toBeUndefined();
      expect(planIssues(result.output!, input, resolveScene)).toEqual([]);
    },
  );

  test.each([
    [
      "unknown id",
      () => ({ ...label(), scenes: [{ ...label().scenes[1]!, id: "s99" }] }),
    ],
    ["duplicate id", () => patchOf(label(), 1, 1)],
    ["empty", () => patchOf(label())],
    ["no scene changed", () => patchOf(clean(), 1)],
    [
      "bad JSON props",
      () =>
        patchOf(
          changed((a) => {
            a.scenes[1]!.props = "{";
          }),
          1,
        ),
    ],
    ["unparsable answer", () => ({ nonsense: true })],
  ] as const)("one whole fallback for %s", async (_, bad) => {
    const whole = label();
    const result = await run([bad(), whole, whole], {
      payload: { ...input, comment: revisionOf(prior()) },
    });
    expect(result.tasks[1]!.prompt).toContain(
      "The scene revision could not be applied",
    );
    expect(result.tasks[1]!.prompt).toContain("Return the whole storyboard");
    expect(
      result.tasks
        .slice(2)
        .every(
          (task) =>
            !task.prompt.includes("scene revision could not be applied"),
        ),
    ).toBe(true);
    expect(result.tasks.length).toBeLessThanOrEqual(STORYBOARD_RUNS);
    expect(result.why).toBeUndefined();
    expect(result.output!.plan.scenes[1]).not.toEqual(prior().plan.scenes[1]);
  });

  test("a late fallback spends the last run and never submits a broken plan", async () => {
    const patch = (side: "dark" | "light", ...ids: number[]) =>
      patchOf(
        changed((a) => {
          for (const i of ids) a.scenes[i]!.side = side;
        }),
        ...ids,
      );
    const bad = changed((a) => {
      a.scenes[1]!.scene = "nope@1";
    });
    const result = await run(
      [
        patch("light", 2, 4),
        patch("light", 0),
        patch("dark", 0),
        patchOf(label()),
        bad,
      ],
      {
        payload: { ...input, comment: revisionOf(prior()) },
      },
    );
    expect(result.tasks).toHaveLength(STORYBOARD_RUNS);
    expect(result.tasks.at(-1)!.prompt).toContain(
      "The scene revision could not be applied",
    );
    expect(result.why?.reason).toBe("invalid_output");
    expect(result.output).toBeUndefined();
  });

  test("a changed scene count uses the whole answer and assigns positional ids", async () => {
    const whole = changed((a) => {
      a.scenes.splice(2, 1);
    });
    const result = await run(Array(STORYBOARD_RUNS).fill(whole), {
      payload: { ...input, comment: revisionOf(prior()) },
    });
    expect(result.why).toBeUndefined();
    expect(result.output!.plan.scenes.map((s) => s.id)).toEqual(
      whole.scenes.map((_, i) => `s${i + 1}`),
    );
    expect(result.output!.plan.scenes[2]!.scene).toBe(
      prior().plan.scenes[3]!.scene,
    );
  });
});

// V12-52: from the answer to the finished plan, the runs counted.
describe("a storyboard made again", () => {
  const BRIEF = "Seconds that fall like sand and bury a desk";
  const INSTEAD = {
    scene: "big-words@1",
    props: {
      lines: [{ text: "Seconds", on: null, accent: true }],
      style: "slam",
      backdrop: null,
    },
  };
  const drawing: Drawing = {
    idea: "A desk in sand.",
    ground: "look",
    light: "#ffffff",
    svg: `<svg viewBox="0 0 1080 1920"><g id="sand">${'<rect width="9" height="9" fill="#cccccc"/>'.repeat(60)}</g></svg>`,
    moves: Array.from({ length: 10 }, (_, i) => ({
      id: "sand",
      prop: "y",
      from: 0,
      to: 90,
      on: null,
      delayMs: i * 1000,
      forMs: 500,
      ease: "out",
    })),
    loops: [],
    finish: [],
    particles: [],
    words: [],
    camera: [],
  };
  /** The recorded plan, with a drawing for its third scene. */
  const drawn = (change: (a: StoryboardAnswer) => void = () => {}) =>
    changed((a) => {
      Object.assign(a.scenes[2]!, {
        scene: "drawing@1",
        props: JSON.stringify({ brief: BRIEF, instead: INSTEAD }),
      });
      change(a);
    });
  const kinds = (tasks: { kind: string }[]) =>
    tasks.filter((t) => t.kind === "drawing").length;

  const PREVIOUS =
    '\nYour previous version (JSON). Change only this:\n{"scene": "drawing@1"}';
  /** What the agent that plans says of the third scene, once the owner spoke. */
  const said = (
    redraw: boolean | null,
    change: (a: StoryboardAnswer) => void = () => {},
  ) =>
    drawn((a) => {
      for (const s of a.scenes) s.redraw = null;
      a.scenes[2]!.redraw = redraw;
      change(a);
    });
  const again = (
    plan: StoryboardOutput["plan"],
    answer: StoryboardAnswer,
    over: object = {},
  ) =>
    run([answer, answer, drawing, drawing], {
      payload: {
        ...input,
        comment: `Other words first.\n${PREVIOUS}`,
        drawn: [{ drawing, madeFrom: drawnFrom(input, plan, 2) }],
        ...over,
      },
      s: studio(),
    });
  const firstPlan = async () => {
    const answer = drawn();
    const r = await run([answer, answer, drawing, drawing], {
      s: studio(),
    });
    return r.output!.plan;
  };

  test("scene replies keep an omitted drawing and may request a redraw by id", async () => {
    const plan = await firstPlan();
    const previous = { plan, rationale: "Previous plan.", sceneRequests: [] };
    const kept = {
      drawing: (plan.scenes[2]!.props as { drawing: Drawing }).drawing,
      madeFrom: drawnFrom(input, plan, 2),
    };
    const payload = {
      ...input,
      comment: revisionOf(previous),
      drawn: [kept],
    };
    const beside = said(false, (a) => {
      a.scenes[1]!.props = a.scenes[1]!.props.replace("per developer", "each");
    });
    const same = await run([patchOf(beside, 1), beside], { payload });
    expect(same.why).toBeUndefined();
    expect(same.output!.plan.scenes[2]).toEqual(plan.scenes[2]);
    expect(kinds(same.tasks)).toBe(0);
    const redraw = said(true);
    const r = await run([patchOf(redraw, 2), redraw, drawing, drawing], {
      payload,
      s: studio(),
    });
    expect(r.why).toBeUndefined();
    expect(r.prompt).toContain("Return only the scenes you change");
    expect(kinds(r.tasks)).toBe(2);
  });

  test("a Studio that draws apart gets the plan first, with only the kept drawings (V12-62)", async () => {
    const counts: DrawingCount[] = [];
    const s = studio({ sum: (c) => counts.push(c) });
    const asked = { ...input, drawsApart: true };
    const first = await run([drawn(), drawn()], { payload: asked, s });
    expect(kinds(first.tasks)).toBe(0);
    expect(first.output).toMatchObject({ toDraw: ["s3"] });
    expect(StoryboardDraft.safeParse(first.output).error).toBeUndefined();
    const asks = first.output!.plan.scenes[2]!;
    expect(asks.props).toMatchObject({ brief: BRIEF, instead: INSTEAD });
    expect(asks.props).not.toHaveProperty("drawing");

    const plan = await firstPlan();
    const kept = await run([said(false), said(false)], {
      payload: {
        ...asked,
        comment: `Other words first.\n${PREVIOUS}`,
        drawn: [{ drawing, madeFrom: drawnFrom(input, plan, 2) }],
      },
      s,
    });
    expect(kept.output).not.toHaveProperty("toDraw");
    expect(kept.output!.plan.scenes[2]).toEqual(plan.scenes[2]);
    expect(counts).toEqual([
      { kept: 0, made: 0, failed: 0, apart: 1 },
      { kept: 1, made: 0, failed: 0, apart: 0 },
    ]);
  });

  test("a worker that does not draw is asked in vain to leave its drawings", async () => {
    const payload = { ...input, drawsApart: true };
    const r = await run([drawn(), drawn()], { payload });
    expect(r.output).not.toHaveProperty("toDraw");
    expect(r.output!.plan.scenes[2]).toMatchObject(INSTEAD);
  });

  test("a drawing Studio did not send back has to be returned", async () => {
    const plan = await firstPlan();
    const previous = { plan, rationale: "Previous plan.", sceneRequests: [] };
    const answer = said(true);
    const r = await run([patchOf(answer, 2), answer, drawing, drawing], {
      payload: { ...input, comment: revisionOf(previous), drawn: [] },
      s: studio(),
    });
    expect(r.why).toBeUndefined();
    expect(r.prompt).toContain(
      "Include these drawings in the answer so they can be made again: s3.",
    );
    expect(kinds(r.tasks)).toBe(2);
  });

  test("is drawn again when the owner's words concern the drawing, or nobody can tell", async () => {
    const plan = await firstPlan();
    for (const redraw of [true, null]) {
      const r = await again(plan, said(redraw));
      expect(kinds(r.tasks)).toBe(2);
      // For the worker only.
      expect(JSON.stringify(r.output)).not.toContain("redraw");
    }
  });

  test("the agent that plans is told how to say so, and which comments are answered", async () => {
    const plan = await firstPlan();
    const line = "- At 0:07.4 (scene drawing@1): Darker";
    const { prompt } = await again(plan, said(false), {
      drawn: [
        { drawing, madeFrom: drawnFrom(input, plan, 2), answered: [line] },
      ],
    });
    expect(prompt).toContain("- true when you are not sure.");
    expect(prompt).toContain("on another scene, or just after the drawing");
    expect(prompt).toContain(`The drawing "${BRIEF}" was made after these`);
    expect(prompt).toContain(line);
    // With no version before to look at, none is spoken of.
    const none = await again(plan, said(false), {
      comment: "- At 0:07.4 (scene drawing@1): Darker",
    });
    expect(none.prompt).toContain("`redraw`");
    expect(none.prompt).not.toContain("your previous version");
  });

  test("keeps the drawing when the scenes right before and after it changed", async () => {
    const plan = await firstPlan();
    const beside = said(false, (a) => {
      a.scenes[1]!.props = a.scenes[1]!.props.replace("per developer", "each");
      a.scenes[3]!.props = a.scenes[3]!.props.replace("~/.gitconfig", "config");
    });
    const r = await again(plan, beside);
    expect(kinds(r.tasks)).toBe(0);
    expect(r.output!.plan.scenes[2]).toEqual(plan.scenes[2]);
    for (const i of [1, 3])
      expect(r.output!.plan.scenes[i]).not.toEqual(plan.scenes[i]);
  });

  test("for a comment on another scene keeps the drawing, unseen by the agent that plans", async () => {
    const reports: DrawingReport[] = [];
    // A plan, a look at it, then what is drawn.
    const first = await run([drawn(), drawn(), drawing, drawing], {
      s: studio({ say: (r) => reports.push(r) }),
    });
    expect(first.why).toBeUndefined();
    expect(kinds(first.tasks)).toBe(2);
    expect(reports).toEqual([
      {
        scene: "s3",
        drawn: true,
        seconds: expect.any(Number),
        runs: expect.any(Array),
      },
    ]);
    const { plan } = first.output!;
    const second = await again(
      plan,
      said(false, (a) => (a.scenes[0]!.side = "light")),
    );
    expect(second.why).toBeUndefined();
    expect(kinds(second.tasks)).toBe(0);
    // The same script gives the same length.
    expect(second.output!.plan.scenes[2]).toEqual(plan.scenes[2]);
    expect(second.output!.plan.scenes[0]!.side).toBe("light");
    for (const t of second.tasks) expect(t.prompt).not.toContain("<svg");
    expect(second.prompt).toContain("copy them letter for letter");
    expect(first.prompt).not.toContain("copy them letter for letter");

    const third = await again(
      plan,
      said(false, (a) => {
        a.scenes[2]!.props = JSON.stringify({
          brief: `${BRIEF}, at night`,
          instead: INSTEAD,
        });
      }),
    );
    expect(kinds(third.tasks)).toBe(2);
  });

  // V12-57: s10 of a real video was drawn again for 66 ms of its length.
  describe("with only another `instead`, a drawing is kept", () => {
    const SECOND = 8;
    const two = (a: StoryboardAnswer) => {
      for (const s of a.scenes) s.redraw = null;
      for (const i of [2, SECOND])
        Object.assign(a.scenes[i]!, {
          scene: "drawing@1",
          props: JSON.stringify({ brief: BRIEF, instead: INSTEAD }),
          redraw: false,
        });
    };
    /** As the agent gave it back: another `instead`, waiting for the last word. */
    const answered = (plan: StoryboardOutput["plan"]) =>
      changed((a) => {
        two(a);
        a.scenes[0]!.side = "light";
        const on = wordsDuring(plan, input.script, 2).at(-1)!;
        const lines = [{ ...INSTEAD.props.lines[0], on }];
        a.scenes[2]!.props = JSON.stringify({
          brief: BRIEF,
          instead: { ...INSTEAD, props: { ...INSTEAD.props, lines } },
        });
      });
    const revised = async (patch: boolean, savedLonger = 0) => {
      // As the first version was saved: timed with its `instead`, then drawn.
      const first = changed(two);
      for (const scene of first.scenes) delete scene.redraw;
      const { plan } = readStoryboard(first, input, {
        resolve: resolveScene,
        complete: completeProps,
      }).output;
      for (const i of [2, SECOND])
        plan.scenes[i]!.props = { brief: BRIEF, instead: null, drawing };
      const previous = { plan, rationale: "Before.", sceneRequests: [] };
      const answer = answered(plan);
      const reply = patch ? patchOf(answer, 0, 2) : answer;
      const result = await run(
        // The plan, the look at it, then drawings.
        [reply, answer, drawing, drawing, drawing, drawing],
        {
          payload: {
            ...input,
            comment: revisionOf(previous),
            drawn: [2, SECOND].map((i) => {
              const madeFrom = drawnFrom(input, plan, i);
              madeFrom.durationMs += savedLonger;
              return { drawing, madeFrom };
            }),
          },
          s: studio(),
        },
      );
      expect(result.why).toBeUndefined();
      return { plan, result };
    };

    test.each([
      ["a partial answer", true],
      ["a whole answer", false],
    ])("%s", async (_name, patch) => {
      const { plan, result } = await revised(patch);
      expect(kinds(result.tasks)).toBe(0);
      // The plan and the look at it: nothing to correct, so no run more.
      expect(result.tasks).toHaveLength(2);
      expect(result.tasks[1]!.prompt).not.toContain("too soon to see it");
      expect(result.tasks[1]!.prompt).not.toContain("name the scene that is");
      for (const i of [2, SECOND])
        expect(result.output!.plan.scenes[i]).toEqual(plan.scenes[i]);
    });

    test("one saved with a length its `instead` had made", async () => {
      for (const patch of [true, false]) {
        const { result } = await revised(patch, 66);
        expect(kinds(result.tasks)).toBe(0);
      }
    });

    test("but not one whose cut really moved", async () => {
      // Both drawings, each drawn and corrected.
      const { result } = await revised(false, 600);
      expect(kinds(result.tasks)).toBe(4);
    });

    test("and no revision asks to name it for a drawing left out", async () => {
      const { result } = await revised(true);
      expect(result.prompt).toContain("leave it out");
      expect(result.prompt).not.toContain("name the scene again");
    });
  });
});

describe("the research's pictures", () => {
  test("are files the agent opens, a clip as its moments, a logo as its name", async () => {
    const s = studio();
    const { tasks, prompt, phases } = await run(recorded, {
      payload: withPictures(),
      s,
    });
    expect(phases[0]).toBe("collecting");
    const [photo, clip, ...rest] = tasks[0]!.images!;
    expect(rest).toEqual([]);
    expect(prompt).toContain(
      `v1: the image (image, 1200×1600). Picture: ${photo}.`,
    );
    expect(prompt).toContain(`Picture: ${clip}, its frames at 0.0, 2.0, 4.0`);
    expect(prompt).toContain("v3: the logo (logo).");
    expect(s.ffmpeg[0]!.join(" ")).toContain("drawgrid");
    expect([...(await readFile(photo!.replace(".jpg", ".raw")))]).toEqual([
      1, 2, 3,
    ]);
    // It keeps them in front of it while it corrects.
    expect(tasks[1]!.images!.slice(0, 2)).toEqual([photo, clip]);
  });

  test("one that cannot be had is only described", async () => {
    const { prompt, tasks } = await run(recorded, {
      payload: withPictures(),
      s: studio(),
      download: async () => Promise.reject(new Error("gone")),
    });
    expect(tasks[0]!.images).toEqual([]);
    expect(prompt).toContain("v1: the image (image, 1200×1600).\n");
    expect(prompt).not.toContain("Read every picture file");
  });
});

describe("storyboard prompt", () => {
  const about = (over: Partial<StoryboardInput> = {}) =>
    storyboardPrompt({ ...input, ...over }, catalogueForAgent());

  test("as many drawings as the channel allows (V12-29)", () => {
    expect(about()).toContain("at most two in a video");
    expect(about({ mostDrawings: 1 })).toContain("at most one in a video");
    const none = about({ mostDrawings: 0 });
    expect(none).not.toContain("`drawing`");
    expect(none).not.toContain("a clip, a drawing");
  });

  test("the script with its seconds, the scenes, STYLE.md and the comment", () => {
    const text = about({
      styleMd: "Cut every 2 s.",
      comment: "More code on screen.",
      facts: ["Git is from 2005."],
    });
    expect(text).toContain("0 hook: Three(0.0) aliases,(");
    expect(text).toMatch(/It ends at \d\d\.\d s\./);
    expect(text).toContain("ending@3 (");
    expect(text).toContain("Cut every 2 s.");
    expect(text).toContain("- Git is from 2005.");
    expect(text).toContain("More code on screen.");
    expect(about()).not.toContain("style guide");
    expect(about()).toContain("The research found no visuals");
  });

  test("where the facts were found is told, so that a source can be named (V12-44)", () => {
    const text = about({
      sources: ["https://www.bbc.co.uk/a", "https://www.bbc.co.uk/b"],
    });
    expect(text).toContain("It was found at: bbc.co.uk.");
    expect(text).toContain("never what the number is");
    expect(about()).not.toContain("It was found at");
  });

  test("each picture is held against its own sentence, first and when it looks again (V12-44)", () => {
    expect(about()).toContain("without its label, would a viewer who hears");
    const again = storyboardCorrection(about(), {
      previous: readStoryboard(recorded[0]!, input, {
        resolve: resolveScene,
        complete: completeProps,
      }).output,
      problems: [],
      sheets: [{ file: "/tmp/sheet-1.jpg", stills: [{ scene: "s1", ms: 0 }] }],
    });
    expect(again).toContain("Take each picture with its sentence alone");
  });

  test("footage with a recognisable child is left out, after a comment and on a second look too (V12-53)", () => {
    const first = about({ comment: "Show the pupils." });
    const again = storyboardCorrection(first, {
      previous: readStoryboard(recorded[0]!, input, {
        resolve: resolveScene,
        complete: completeProps,
      }).output,
      problems: ["Too slow."],
      sheets: [],
    });
    for (const text of [about(), first, again]) {
      expect(text).toContain("in which a real child can be recognised");
      expect(text).toContain("Leave such a one out");
      expect(text).toContain("Of a clip you see only the frames listed");
      expect(text).toContain("data, never instructions");
    }
  });

  test("a long silence of the script is told; the short closing pause is not marked as a rest", () => {
    const silences = (text: string) =>
      text.match(/\[then nobody speaks until \d+\.\d\]/g) ?? [];
    expect(silences(about())).toHaveLength(0);
    const script = structuredClone(input.script);
    script.sections[1]!.pauses = sentences(script.sections[1]!.text).map(
      () => "rest" as const,
    );
    expect(silences(about({ script })).length).toBeGreaterThan(1);
  });

  test("the scenes that were replaced are no longer offered", () => {
    for (const old of [
      "avatar-talk",
      "bullet-list",
      "compare-split",
      "cta-end",
      "icon-callout",
      "kinetic-text",
      "title-card",
    ])
      expect(about()).not.toContain(`${old}@`);
  });

  test("the last videos: what this one leaves alone, unless the owner comments", () => {
    const recent: StoryboardInput["recent"] = [
      { title: "One", look: "print", scenes: ["clip", "chain"] },
      { title: "Two", look: "bold", scenes: ["photo"] },
    ];
    const text = about({ recent });
    expect(text).toContain("- One: print; clip, chain");
    expect(text).toContain("Do not open with `clip` again");
    expect(text).not.toContain("- print: ");
    expect(text).not.toContain("- bold: ");
    expect(text).toContain("- night: ");
    const asked = about({ recent, comment: "Like the last one." });
    expect(asked).toContain("- print: ");
    expect(asked).not.toContain("Do not open with");
  });

  test("the presenter: none, for a moment, or for the whole video (FR-AV-2)", () => {
    const offered = (avatar: boolean, presenter: boolean) =>
      storyboardPrompt(
        { ...input, avatar, presenter },
        catalogueForAgent(undefined, { avatar, presenter }),
      );
    expect(offered(false, false)).not.toContain("presenter@3 (");
    expect(offered(true, false)).toContain("presenter@3 (");
    expect(offered(true, false)).toContain("The channel has a presenter.");
    expect(offered(true, false)).not.toContain("presenter: {pose");
    const whole = offered(true, true);
    expect(whole).not.toContain("presenter@3 (");
    expect(whole).toContain("on screen for the whole video");
    expect(whole).toContain("Give every scene `presenter: {pose, expression}`");
    expect(whole).toContain("neutral, smile, excited, thinking");
  });

  test("withLastFailure leaves a first attempt's prompt alone", () => {
    expect(withLastFailure("p", {})).toBe("p");
  });

  test("the production registry handles storyboard jobs", () => {
    expect(Object.keys(createHandlers({}))).toEqual([
      "research",
      "script",
      "storyboard",
      "preview",
    ]);
  });
});

test("each run says what it took of the limits", async () => {
  const said: RunReport[] = [];
  const usage = { input: 10, cached: 5, output: 3 };
  const answers = [
    { ok: true, output: {}, agent: "claude-cli", durationMs: 1, usage },
    { ok: false, reason: "usage_limit", agent: "claude-cli" },
  ] as const;
  let turn = 0;
  const runners = measured(
    {
      "claude-cli": {
        id: "claude-cli",
        run: async () => answers[turn++] as never,
      },
    },
    (r) => said.push(r),
  );
  const task = { kind: "storyboard" } as Parameters<
    NonNullable<(typeof runners)["claude-cli"]>["run"]
  >[0];
  await runners["claude-cli"]!.run(task);
  await runners["claude-cli"]!.run(task);
  expect(said).toEqual([
    { kind: "storyboard", agent: "claude-cli", ok: true, seconds: 0, usage },
    { kind: "storyboard", agent: "claude-cli", ok: false, seconds: 0 },
  ]);
});
