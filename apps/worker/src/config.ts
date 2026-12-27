import { EFFORTS, Lane, type Effort } from "@media/schema";

import { DRAWING_CORRECTIONS, type DrawingCorrection } from "./drawing.js";
import { STORYBOARD_WAYS, type StoryboardWay } from "./storyboard.js";
export const WORKER_RUNTIMES = ["macos-gpu", "linux-cpu"] as const;
export type WorkerRuntime = (typeof WORKER_RUNTIMES)[number];

/** Reads WORKER_RUNTIME; the container image defaults to linux-cpu (TRD §10.1). */
export function resolveRuntime(
  env: Record<string, string | undefined>,
): WorkerRuntime {
  const value = env.WORKER_RUNTIME ?? "linux-cpu";
  if (!(WORKER_RUNTIMES as readonly string[]).includes(value)) {
    throw new Error(
      `WORKER_RUNTIME must be one of ${WORKER_RUNTIMES.join(", ")}`,
    );
  }
  return value as WorkerRuntime;
}

export interface WorkerConfig {
  /** The Studio's base URL; the worker only ever talks to it (pull-only, ADR-0002). */
  studioUrl: string;
  /** WORKER_TOKEN, sent as a bearer token; never logged, never given to an agent. */
  workerToken: string;
  runtime: WorkerRuntime;
  /** Each job gets a private temporary folder under it, deleted afterwards (TRD §7). */
  workdirRoot: string;
  /** TRD §4.2: a heartbeat every 10 s, so a cancelled job stops soon. */
  heartbeatMs: number;
  /** How many jobs of each lane run at once; undefined: one job at a time, of any kind (ADR-M17). */
  places: Record<Lane, number> | undefined;
  /** `noop` answers jobs with fixed outputs, for smoke tests; `default` runs the real handlers. */
  handlers: "default" | "noop";
  /** WHISPER_MODEL: the whisper.cpp model file the voice job needs (FR-VO-5). */
  whisperModel: string | undefined;
  /** YOUTUBE_API_KEY: YouTube Data API key for the `youtube_search` trend source; never logged. */
  youtubeApiKey: string | undefined;
  /** WORKER_DRAWING_CORRECTION: how a drawing is corrected (V12-67). */
  drawingCorrection: DrawingCorrection;
  /** WORKER_STORYBOARD: how the first plan of a storyboard is written (V12-68). */
  storyboardWay: StoryboardWay;
  /** WORKER_STORYBOARD_CORRECTION_EFFORT: undefined: the effort the owner set for storyboards. */
  storyboardCorrectionEffort: Effort | undefined;
  /** The commit it was started on, for the log; only known under launchd (V12-12). */
  commit?: string;
}

const PLACES: Record<Lane, number> = { ai: 2, voice: 1, render: 1 };
/** One voice model fits the GPU, and the store of drawn scenes serves one final (`render-store.ts`). */
const MOST: Record<Lane, number> = { ai: 4, voice: 1, render: 1 };

/** WORKER_LANES=off, or WORKER_AI_PLACES, WORKER_VOICE_PLACES and WORKER_RENDER_PLACES; 0 leaves a lane to another worker. */
function placesOf(
  env: Record<string, string | undefined>,
): Record<Lane, number> | undefined {
  const lanes = env.WORKER_LANES || "on";
  if (lanes === "off") return undefined;
  if (lanes !== "on") throw new Error("WORKER_LANES must be on or off");
  const places = { ...PLACES };
  for (const lane of Lane.options) {
    const name = `WORKER_${lane.toUpperCase()}_PLACES`;
    const value = Number(env[name] || PLACES[lane]);
    if (!Number.isInteger(value) || value < 0 || value > MOST[lane])
      throw new Error(`${name} must be an integer from 0 to ${MOST[lane]}`);
    places[lane] = value;
  }
  if (Lane.options.every((lane) => places[lane] === 0))
    throw new Error("at least one lane needs a place");
  return places;
}

export function loadConfig(
  env: Record<string, string | undefined>,
  tmp: string,
): WorkerConfig {
  if (!env.STUDIO_URL) throw new Error("STUDIO_URL is required");
  if (!env.WORKER_TOKEN) throw new Error("WORKER_TOKEN is required");
  const handlers = env.WORKER_HANDLERS ?? "default";
  if (handlers !== "default" && handlers !== "noop")
    throw new Error("WORKER_HANDLERS must be default or noop");
  const heartbeatMs = Number(env.HEARTBEAT_MS ?? 10_000);
  if (!Number.isInteger(heartbeatMs) || heartbeatMs < 100)
    throw new Error("HEARTBEAT_MS must be an integer ≥ 100");
  const drawingCorrection = env.WORKER_DRAWING_CORRECTION || "whole";
  if (!(DRAWING_CORRECTIONS as readonly string[]).includes(drawingCorrection))
    throw new Error(
      `WORKER_DRAWING_CORRECTION must be one of ${DRAWING_CORRECTIONS.join(", ")}`,
    );
  const storyboardWay = env.WORKER_STORYBOARD || "whole";
  if (!(STORYBOARD_WAYS as readonly string[]).includes(storyboardWay))
    throw new Error(
      `WORKER_STORYBOARD must be one of ${STORYBOARD_WAYS.join(", ")}`,
    );
  const effort = env.WORKER_STORYBOARD_CORRECTION_EFFORT || undefined;
  if (effort && !(EFFORTS as readonly string[]).includes(effort))
    throw new Error(
      `WORKER_STORYBOARD_CORRECTION_EFFORT must be one of ${EFFORTS.join(", ")}`,
    );
  return {
    studioUrl: env.STUDIO_URL.replace(/\/+$/, ""),
    workerToken: env.WORKER_TOKEN,
    runtime: resolveRuntime(env),
    workdirRoot: env.WORKDIR_ROOT || tmp,
    heartbeatMs,
    places: placesOf(env),
    handlers,
    drawingCorrection: drawingCorrection as DrawingCorrection,
    storyboardWay: storyboardWay as StoryboardWay,
    storyboardCorrectionEffort: effort as Effort | undefined,
    whisperModel: env.WHISPER_MODEL || undefined,
    youtubeApiKey: env.YOUTUBE_API_KEY || undefined,
  };
}
