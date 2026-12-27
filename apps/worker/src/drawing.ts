import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Exec } from "@media/agents";
import type { z } from "zod";
import {
  brandTone,
  DEFAULT_BRAND_KIT,
  drawingRests,
  toneFor,
  type StoryboardVideoProps,
} from "@media/scenes";
import {
  applyDrawingChanges,
  checkDrawing,
  Drawing,
  DrawingChanges,
  DrawingInput,
  DrawingRequest,
  drawnFrom,
  drawnScene,
  figuresIn,
  isDrawing,
  LANDED_MS,
  readSvg,
  safeZoneFor,
  UnreadableDrawing,
  UnusableChanges,
  wordsDuring,
  type AgentId,
  type CaptionWord,
  type CheckedDrawing,
  type ClaimedJob,
  type CompleteRequest,
  type DrawingOutput,
  type DrawnFrom,
  type PlannedScene,
  type StoryboardInput,
  type StoryboardPlan,
} from "@media/schema";
import { runAgent, type Runners } from "./agent.js";
import { runTool } from "./audio/tools.js";
import {
  inPhase,
  JobFailure,
  LastingFailure,
  validInput,
  type JobContext,
  type JobHandler,
} from "./handlers.js";
import {
  changesPrompt,
  correctionPrompt,
  drawingPrompt,
  type DrawingShot,
} from "./prompts/drawing.js";
import type { Stills } from "./render.js";

/** Per run. Real ones took 3 to 10 minutes, and one was cut off at 12. */
export const DRAWING_TIMEOUT_MS = 20 * 60 * 1000;
/** The pictures an agent sees of its own drawing: 12 moments, 6 by 2. */
export const DRAWING_SHEET = { moments: 12, across: 6, scale: 0.36 };
/** What a drawing needs to be shown: enough to see, enough that moves, hardly anything left out. */
export const DRAWING_BAR = {
  shapes: 40,
  moves: 4,
  leftOut: 3,
  restS: 3,
} as const;

/** How the second run answers: the whole drawing again, or changes (V12-67). */
export const DRAWING_CORRECTIONS = ["whole", "changes"] as const;
export type DrawingCorrection = (typeof DRAWING_CORRECTIONS)[number];

/** One run of the agent for a drawing, for the log: what compares the ways. */
export interface DrawingRun {
  way: "first" | DrawingCorrection;
  seconds: number;
  /** Characters of its answer; absent when it gave none. */
  written?: number;
  /** Why its changes were not used: the whole version was asked for instead. */
  unusable?: string;
}

export interface DrawingTools {
  exec: Exec;
  stills: Stills;
  /** WORKER_DRAWING_CORRECTION; `whole` when absent. */
  correction?: DrawingCorrection;
  /** Told how each drawing went, for the worker's log. */
  say?: (report: DrawingReport) => void;
  /** Told once for each storyboard, for the worker's log (V12-52). */
  sum?: (count: DrawingCount) => void;
}

/** About when each word is spoken, before the voice exists: longer words take longer. */
export function guessedWords(
  words: readonly string[],
  durationMs: number,
): CaptionWord[] {
  const weight = (w: string) => w.length + 2;
  const all = words.reduce((sum, w) => sum + weight(w), 0);
  let spoken = 0;
  return words.map((text) => {
    const startMs = Math.round((spoken / all) * durationMs);
    spoken += weight(text);
    return {
      text,
      startMs,
      endMs: Math.round((spoken / all) * durationMs),
      highlight: false,
    };
  });
}

interface Shot extends DrawingShot {
  /** The scene as planned, to draw the pictures the way the video will. */
  scene: PlannedScene;
  plan: Pick<StoryboardPlan, "look" | "sober" | "language" | "captions">;
  brandKit: StoryboardVideoProps["brandKit"];
  words: CaptionWord[];
}

const propsWith = (shot: Shot, drawing: Drawing): StoryboardVideoProps => ({
  storyboard: {
    schemaVersion: 1,
    channelId: "drawing",
    language: shot.plan.language,
    width: 1080,
    height: 1920,
    fps: 30,
    audio: { assetId: "none", durationMs: shot.durationMs },
    captions: { style: shot.plan.captions.style, words: shot.words },
    ...(shot.plan.look && { look: shot.plan.look }),
    ...(shot.plan.sober && { sober: true }),
    scenes: [
      {
        id: shot.scene.id,
        scene: shot.scene.scene,
        startMs: 0,
        endMs: shot.durationMs,
        props: { brief: shot.brief, instead: null, drawing },
        ...(shot.scene.side && { side: shot.scene.side }),
      },
    ],
  },
  brandKit: shot.brandKit,
  zone: safeZoneFor([]),
  audioSrc: null,
});

const momentsOf = (durationMs: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) =>
    Math.floor((((i + 0.5) / count) * durationMs * 30) / 1000),
  );

/** Moments of the drawing in one picture, as the video will show them. */
async function sheetOf(
  shot: Shot,
  drawing: Drawing,
  { exec, stills }: DrawingTools,
  ctx: Pick<JobContext, "workdir" | "signal">,
): Promise<string> {
  const dir = await mkdtemp(join(ctx.workdir, "drawing-"));
  await stills({
    inputProps: propsWith(shot, drawing),
    frames: momentsOf(shot.durationMs, DRAWING_SHEET.moments),
    scale: DRAWING_SHEET.scale,
    dir,
    signal: ctx.signal,
  });
  const { across, moments } = DRAWING_SHEET;
  await runTool(
    exec,
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      "%02d.jpg",
      "-vf",
      `tile=${across}x${moments / across}`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      "sheet.jpg",
    ],
    { cwd: dir, timeoutMs: 60_000 },
  );
  return join(dir, "sheet.jpg");
}

/** Why a corrected drawing is still not shown, or undefined. */
function stillWrong(
  { drawing, problems }: CheckedDrawing,
  rests: readonly { from: number; to: number }[],
): string | undefined {
  const { shapes } = readSvg(drawing.svg);
  if (problems.length > DRAWING_BAR.leftOut)
    return `${problems.length} things in it break a rule: ${problems.slice(0, 5).join("; ")}`;
  if (shapes < DRAWING_BAR.shapes) return `it has only ${shapes} shapes`;
  if (drawing.moves.length < DRAWING_BAR.moves)
    return `only ${drawing.moves.length} things in it move`;
  const long = rests.find((r) => r.to - r.from > DRAWING_BAR.restS);
  return (
    long &&
    `nothing new starts from ${long.from.toFixed(1)} s to ${long.to.toFixed(1)} s`
  );
}

const rulesFor = (shot: Shot) => ({
  text: shot.text,
  figures: figuresIn(shot.script),
  side: shot.tone.side,
});
const restsOf = (shot: Shot, drawing: Drawing) =>
  drawingRests(drawing, shot.words, shot.durationMs / 1000);

/**
 * V12-57: all the same, the length about so. An earlier one was saved as its
 * plan was timed then, often by the cues of an `instead` that is gone since,
 * and a cue holds a cut for less than `LANDED_MS`. The drawing plays on the
 * scene's real length, and is checked on the new one.
 */
const sameMaking = (before: DrawnFrom, now: DrawnFrom): boolean =>
  Math.abs(before.durationMs - now.durationMs) < LANDED_MS &&
  isDeepStrictEqual({ ...before, durationMs: now.durationMs }, now);

/**
 * V12-52: the earlier drawing made from the same things, if there is
 * one and it still passes today's checks untouched. In doubt, undefined: it is
 * drawn again.
 */
function keptFrom(
  before: StoryboardInput["drawn"],
  madeFrom: DrawnFrom,
  shot: Shot,
): Drawing | undefined {
  const found = before?.find((d) =>
    sameMaking(d.madeFrom as DrawnFrom, madeFrom),
  );
  if (!found) return undefined;
  try {
    const checked = checkDrawing(found.drawing, rulesFor(shot));
    const good =
      checked.problems.length === 0 &&
      !stillWrong(checked, restsOf(shot, checked.drawing));
    return good ? checked.drawing : undefined;
  } catch {
    return undefined;
  }
}

type Made = { drawing: Drawing } | { why: string };

/** One run for a drawing, timed and counted into `runs`. */
async function ask<T>(
  runners: Runners,
  order: readonly AgentId[],
  ctx: JobContext,
  runs: DrawingRun[],
  way: DrawingRun["way"],
  task: { outputSchema: z.ZodType<T>; prompt: string; images?: string[] },
): Promise<T> {
  const started = Date.now();
  const run: DrawingRun = { way, seconds: 0 };
  runs.push(run);
  try {
    const { output } = await runAgent(runners, order, ctx, {
      ...task,
      kind: "drawing",
      cwd: ctx.workdir,
      timeoutMs: DRAWING_TIMEOUT_MS,
    });
    run.written = JSON.stringify(output).length;
    return output;
  } finally {
    run.seconds = Math.round((Date.now() - started) / 1000);
  }
}

/** A corrected drawing against today's checks; it plays from start to end, or it is not shown. */
async function judge(
  shot: Shot,
  answer: Drawing,
  tools: DrawingTools,
  ctx: JobContext,
  refused: readonly string[] = [],
): Promise<Made> {
  const checked = checkDrawing(answer, rulesFor(shot));
  checked.problems.unshift(
    ...refused.map(
      (r) => `${r} is not one of the shapes and attributes allowed`,
    ),
  );
  const why = stillWrong(checked, restsOf(shot, checked.drawing));
  if (why) return { why };
  await sheetOf(shot, checked.drawing, tools, ctx);
  return { drawing: checked.drawing };
}

/** Why a list of changes is of no use, or undefined: then it is another failure. */
const ofNoUse = (error: unknown): string | undefined =>
  error instanceof UnusableChanges ||
  error instanceof UnreadableDrawing ||
  (error instanceof JobFailure && error.reason === "invalid_output")
    ? error.message
    : undefined;

/**
 * The second look at a first version. With `changes`, a list that cannot be
 * used, or that leaves a drawing that is not good enough, gets one more try
 * the way of `whole`.
 */
async function correct(
  runners: Runners,
  order: readonly AgentId[],
  ctx: JobContext,
  shot: Shot,
  tools: DrawingTools,
  first: Drawing,
  way: DrawingCorrection,
  runs: DrawingRun[],
): Promise<Made> {
  const seen = checkDrawing(first, rulesFor(shot));
  const sheet = await sheetOf(shot, seen.drawing, tools, ctx);
  const look = {
    sheet,
    problems: seen.problems,
    rests: restsOf(shot, seen.drawing),
  };
  if (way === "changes") {
    let why: string;
    try {
      const changes = await ask(runners, order, ctx, runs, "changes", {
        outputSchema: DrawingChanges,
        prompt: changesPrompt(shot, { ...look, previous: seen.drawing }),
        images: [sheet],
      });
      const { drawing, refused } = applyDrawingChanges(seen.drawing, changes);
      const made = await judge(shot, drawing, tools, ctx, refused);
      if ("drawing" in made) return made;
      why = made.why;
    } catch (error) {
      ctx.signal.throwIfAborted();
      const found = ofNoUse(error);
      if (found === undefined) throw error;
      why = found;
    }
    runs.at(-1)!.unusable = why.slice(0, 400);
  }
  const second = await ask(runners, order, ctx, runs, "whole", {
    outputSchema: Drawing,
    prompt: correctionPrompt(shot, { ...look, previous: first }),
    images: [sheet],
  });
  return judge(shot, second, tools, ctx);
}

/**
 * One drawing (FR-SB-6, ADR-M14): the agent draws, the checks leave out what
 * breaks a rule, the agent looks at pictures of its own drawing and corrects
 * it, once. Returns why when it still is not good enough.
 */
async function draw(
  runners: Runners,
  order: readonly AgentId[],
  ctx: JobContext,
  shot: Shot,
  tools: DrawingTools,
  runs: DrawingRun[],
): Promise<Made> {
  const first = await ask(runners, order, ctx, runs, "first", {
    outputSchema: Drawing,
    prompt: drawingPrompt(shot),
  });
  const way = tools.correction ?? "whole";
  return correct(runners, order, ctx, shot, tools, first, way, runs);
}

/** What happened to a drawing, for the log. */
export interface DrawingReport {
  scene: string;
  drawn: boolean;
  /** It is the one of the version before: no agent ran for it (V12-52). */
  kept?: true;
  seconds: number;
  why?: string;
  /** Each run of the agent, in order (V12-67). */
  runs?: DrawingRun[];
}

/** The drawings of one storyboard. */
export interface DrawingCount {
  kept: number;
  made: number;
  /** Their place went to the scene planned instead. */
  failed: number;
  /** Each a job of its own, which says how it went (V12-62). */
  apart?: number;
}

function shotFor(
  input: Pick<StoryboardInput, "script" | "facts" | "brandKit">,
  plan: StoryboardPlan,
  i: number,
): Shot {
  const scene = plan.scenes[i]!;
  const brandKit = input.brandKit ?? DEFAULT_BRAND_KIT;
  const words = wordsDuring(plan, input.script, i);
  // Whatever a drawing takes from here must be in `drawnFrom` too.
  return {
    brief: (scene.props as DrawingRequest).brief,
    text: words.join(" "),
    script: input.script.sections.map((s) => s.text).join("\n"),
    facts: input.facts,
    durationMs: scene.durationMs,
    sober: plan.sober ?? false,
    tone: plan.look
      ? toneFor(plan.look, scene.side ?? "dark", brandKit.palette)
      : brandTone(brandKit.palette),
    scene,
    plan,
    brandKit,
    words: guessedWords(words, scene.durationMs),
  };
}

/** A scene revision can omit an earlier drawing only if we can keep it. */
export function canKeepDrawing(
  input: StoryboardInput,
  plan: StoryboardPlan,
  i: number,
): boolean {
  const props = DrawingRequest.safeParse(plan.scenes[i]!.props);
  return (
    props.success &&
    !!keptFrom(input.drawn, drawnFrom(input, plan, i), shotFor(input, plan, i))
  );
}

/**
 * Only the second look, on a given first version of the drawing of scene `i`,
 * either way: to compare the two on the same start (V12-67).
 */
export async function correctDrawing(
  runners: Runners,
  input: Pick<StoryboardInput, "script" | "facts" | "brandKit" | "agentOrder">,
  plan: StoryboardPlan,
  i: number,
  job: JobContext,
  tools: DrawingTools,
  first: Drawing,
  way: DrawingCorrection,
): Promise<Made & { runs: DrawingRun[] }> {
  const runs: DrawingRun[] = [];
  const made = await correct(
    runners,
    input.agentOrder,
    inPhase(job, "drawing"),
    shotFor(input, plan, i),
    tools,
    first,
    way,
    runs,
  );
  return { ...made, runs };
}

/**
 * Makes the drawing of one scene, or says why there is none. Only a cancelled
 * job throws. `limit` is there when every agent is at its usage limit.
 */
async function tryDrawing(
  runners: Runners,
  order: readonly AgentId[],
  ctx: JobContext,
  shot: Shot,
  tools: DrawingTools | undefined,
): Promise<{ drawing?: Drawing; report: DrawingReport; limit?: JobFailure }> {
  const started = Date.now();
  const runs: DrawingRun[] = [];
  let limit: JobFailure | undefined;
  const made = tools
    ? await draw(runners, order, ctx, shot, tools, runs).catch(
        (error: unknown) => {
          ctx.signal.throwIfAborted();
          if (error instanceof JobFailure && error.reason === "usage_limit")
            limit = error;
          return { why: (error as Error).message };
        },
      )
    : { why: "this worker does not draw" };
  const scene = shot.scene.id;
  const seconds = Math.round((Date.now() - started) / 1000);
  const told = { scene, seconds, ...(runs.length > 0 && { runs }) };
  return "drawing" in made
    ? { drawing: made.drawing, report: { ...told, drawn: true } }
    : {
        report: { ...told, drawn: false, why: made.why.slice(0, 400) },
        ...(limit && { limit }),
      };
}

/**
 * The `drawing` job (V12-62): one drawing of a saved plan. One that fails for
 * whatever reason is an answer too, as its place goes to the scene planned
 * instead (FR-SB-6). It is made again when the worker stops, and once a usage
 * limit is over (V12-80).
 */
export function drawingHandler(
  runners: Runners,
  tools: DrawingTools,
): JobHandler {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(DrawingInput.safeParse(job.input), "drawing");
    const { plan, sceneId, agentOrder } = input;
    const i = plan.scenes.findIndex((s) => s.id === sceneId);
    if (i < 0)
      throw new LastingFailure("bad_input", `the plan has no scene ${sceneId}`);
    const { drawing, report, limit } = await tryDrawing(
      runners,
      agentOrder,
      inPhase(ctx, "drawing"),
      shotFor(input, plan, i),
      tools,
    );
    tools.say?.(report);
    if (limit) throw limit;
    const output: DrawingOutput = drawing
      ? { drawing }
      : { failed: report.why ?? "" };
    return { output, assetIds: [] };
  };
}

/**
 * Makes the drawings a plan asks for, and keeps those of the version before
 * that nothing changed (V12-52), wherever their scene is now. One that fails gives its place to the
 * scene planned instead, whatever the reason: a video never waits for a
 * drawing. Only a cancelled job stops here.
 */
export async function withDrawings(
  runners: Runners,
  input: StoryboardInput,
  plan: StoryboardPlan,
  job: JobContext,
  tools: DrawingTools | undefined,
  /** The scenes whose earlier drawing the owner's words leave alone; any other is drawn. */
  untouched: readonly string[] = [],
  /** Only keeps: what is to be drawn is left for jobs of its own (V12-62). */
  apart = false,
): Promise<StoryboardPlan> {
  const ctx = inPhase(job, "drawing");
  const count: DrawingCount = {
    kept: 0,
    made: 0,
    failed: 0,
    ...(apart && { apart: 0 }),
  };
  const say = (report: DrawingReport) => {
    count[report.kept ? "kept" : report.drawn ? "made" : "failed"] += 1;
    tools?.say?.(report);
  };
  const scenes = await Promise.all(
    plan.scenes.map(async (scene, i): Promise<PlannedScene> => {
      if (!isDrawing(scene.scene)) return scene;
      const shot = shotFor(input, plan, i);
      const kept =
        untouched.includes(scene.id) &&
        keptFrom(input.drawn, drawnFrom(input, plan, i), shot);
      if (kept) {
        say({ scene: scene.id, drawn: true, kept: true, seconds: 0 });
        return drawnScene(scene, kept);
      }
      if (apart) {
        count.apart! += 1;
        return scene;
      }
      const { drawing, report } = await tryDrawing(
        runners,
        input.agentOrder,
        ctx,
        shot,
        tools,
      );
      say(report);
      return drawnScene(scene, drawing);
    }),
  );
  tools?.sum?.(count);
  return { ...plan, scenes };
}
