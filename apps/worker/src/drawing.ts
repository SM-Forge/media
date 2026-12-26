import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Exec } from "@media/agents";
import {
  brandTone,
  DEFAULT_BRAND_KIT,
  drawingRests,
  toneFor,
  type StoryboardVideoProps,
} from "@media/scenes";
import {
  checkDrawing,
  Drawing,
  DrawingInput,
  DrawingRequest,
  drawnFrom,
  drawnScene,
  figuresIn,
  isDrawing,
  LANDED_MS,
  readSvg,
  safeZoneFor,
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
  LastingFailure,
  validInput,
  type JobContext,
  type JobHandler,
} from "./handlers.js";
import {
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

export interface DrawingTools {
  exec: Exec;
  stills: Stills;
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
): Promise<{ drawing: Drawing } | { why: string }> {
  const task = {
    kind: "drawing" as const,
    cwd: ctx.workdir,
    outputSchema: Drawing,
    timeoutMs: DRAWING_TIMEOUT_MS,
  };
  const rules = rulesFor(shot);
  const { output: first } = await runAgent(runners, order, ctx, {
    ...task,
    prompt: drawingPrompt(shot),
  });
  const seen = checkDrawing(first, rules);
  const sheet = await sheetOf(shot, seen.drawing, tools, ctx);
  const { output: second } = await runAgent(runners, order, ctx, {
    ...task,
    prompt: correctionPrompt(shot, {
      previous: first,
      sheet,
      problems: seen.problems,
      rests: restsOf(shot, seen.drawing),
    }),
    images: [sheet],
  });
  const checked = checkDrawing(second, rules);
  const why = stillWrong(checked, restsOf(shot, checked.drawing));
  if (why) return { why };
  // It plays from start to end, or it is not shown.
  await sheetOf(shot, checked.drawing, tools, ctx);
  return { drawing: checked.drawing };
}

/** What happened to a drawing, for the log. */
export interface DrawingReport {
  scene: string;
  drawn: boolean;
  /** It is the one of the version before: no agent ran for it (V12-52). */
  kept?: true;
  seconds: number;
  why?: string;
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

/** Makes the drawing of one scene, or says why there is none. Only a cancelled job throws. */
async function tryDrawing(
  runners: Runners,
  order: readonly AgentId[],
  ctx: JobContext,
  shot: Shot,
  tools: DrawingTools | undefined,
): Promise<{ drawing?: Drawing; report: DrawingReport }> {
  const started = Date.now();
  const made = tools
    ? await draw(runners, order, ctx, shot, tools).catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        return { why: (error as Error).message };
      })
    : { why: "this worker does not draw" };
  const scene = shot.scene.id;
  const seconds = Math.round((Date.now() - started) / 1000);
  return "drawing" in made
    ? { drawing: made.drawing, report: { scene, drawn: true, seconds } }
    : {
        report: { scene, drawn: false, seconds, why: made.why.slice(0, 400) },
      };
}

/**
 * The `drawing` job (V12-62): one drawing of a saved plan. One that fails for
 * whatever reason is an answer too, as its place goes to the scene planned
 * instead (FR-SB-6). Only a worker that stops has it made again.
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
    const { drawing, report } = await tryDrawing(
      runners,
      agentOrder,
      inPhase(ctx, "drawing"),
      shotFor(input, plan, i),
      tools,
    );
    tools.say?.(report);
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
