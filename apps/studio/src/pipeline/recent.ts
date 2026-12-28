import {
  FinalInput,
  PreviewInput,
  sceneKey,
  ScriptInput,
  ScriptOutput,
  StoryboardInput,
  StoryboardOutput,
  VARIETY,
  chosenThumbnail,
  ThumbnailInput,
  ThumbnailOutput,
  type ResearchInput,
  type RecentScript,
  type RecentStoryboard,
} from "@media/schema";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  lt,
  lte,
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { autopilotStart, event, step, video } from "../db/schema.js";
import { drawnBefore } from "./drawings.js";
import { soundMemory, soundsBefore } from "./sounds.js";
import type { StepRow, Tx } from "./steps.js";

/** What a script used, as the next ones must know it (FR-SC-4). */
function used(title: string, script: ScriptOutput): RecentScript {
  const { text, kind } = script.hooks[script.chosenHook]!;
  const cta = script.sections.at(-1);
  return {
    title,
    hook: text,
    ...(kind && { hookKind: kind }),
    ...(script.story && { shape: script.story.shape }),
    ...(script.ending && { ending: script.ending }),
    ...(cta?.kind === "cta" && { closing: cta.text }),
  };
}

/** How a video looked, as the next ones must know it (FR-SB-7). */
const looked = (
  title: string,
  { plan }: StoryboardOutput,
): RecentStoryboard => ({
  title,
  ...(plan.look && { look: plan.look }),
  scenes: plan.scenes.map((s) => sceneKey(s.scene)),
});

/**
 * The latest output of a step in each of the channel's other videos, newest
 * video first. A storyboard whose drawings are being made counts with its plan (V12-62).
 */
async function lastOutputs(
  tx: Tx,
  videoId: string,
  kind: "script" | "storyboard" | "preview" | "thumbnail",
): Promise<{ title: string; output: unknown }[]> {
  const [own] = await tx
    .select({ channelId: video.channelId })
    .from(video)
    .where(eq(video.id, videoId));
  if (!own) return [];
  return tx
    .selectDistinctOn([video.createdAt, video.id], {
      title: video.title,
      output: sql<unknown>`coalesce(${step.output}, ${step.draft} -> 'output')`,
    })
    .from(step)
    .innerJoin(video, eq(video.id, step.videoId))
    .where(
      and(
        eq(video.channelId, own.channelId),
        ne(video.id, videoId),
        eq(step.kind, kind),
        or(
          isNotNull(step.output),
          and(eq(step.status, "running"), isNotNull(step.draft)),
        ),
      ),
    )
    .orderBy(desc(video.createdAt), desc(video.id), desc(step.version))
    .limit(VARIETY.memory);
}

/**
 * V12-59: whether the owner asked for a new final (`regenerate`) and none has
 * been made since: a retry, or a version after a failed one, still owes it.
 */
async function askedAgain(tx: Tx, row: StepRow): Promise<boolean> {
  const [made] = await tx
    .select({ version: max(step.version) })
    .from(step)
    .where(
      and(
        eq(step.videoId, row.videoId),
        eq(step.kind, "final"),
        lt(step.version, row.version),
        isNotNull(step.output),
      ),
    );
  const [asked] = await tx
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.type, "step_regenerated"),
        eq(event.videoId, row.videoId),
        eq(event.stepKind, "final"),
        gt(event.stepVersion, made?.version ?? 0),
        lte(event.stepVersion, row.version),
      ),
    )
    .limit(1);
  return asked !== undefined;
}

/** Whether the Autopilot began the video of this step. */
async function byAutopilot(
  tx: Tx,
  { videoId }: Pick<StepRow, "videoId">,
): Promise<boolean> {
  const [its] = await tx
    .select({ id: autopilotStart.id })
    .from(autopilotStart)
    .where(eq(autopilotStart.videoId, videoId));
  return its !== undefined;
}

/**
 * The input a job starts with. The memory of a script, a storyboard, a preview or a thumbnail is read
 * now and not when the job was queued: those queued together must differ as well.
 * So are the drawings a storyboard may keep, whichever way its new version was asked for.
 */
export async function inputAtStart(tx: Tx, row: StepRow): Promise<unknown> {
  if (row.kind === "script") {
    const input = ScriptInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "script");
    const recent = last.flatMap(({ title, output }) => {
      const script = ScriptOutput.safeParse(output).data;
      return script ? [used(title, script)] : [];
    });
    return {
      ...input,
      recent,
      letters: (await byAutopilot(tx, row)) ? true : undefined,
    };
  }
  if (row.kind === "storyboard") {
    const input = StoryboardInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "storyboard");
    const recent = last.flatMap(({ title, output }) => {
      const board = StoryboardOutput.safeParse(output).data;
      return board ? [looked(title, board)] : [];
    });
    const drawn = await drawnBefore(tx, row);
    // What an earlier attempt was given does not count.
    return {
      ...input,
      recent,
      drawn: drawn.length > 0 ? drawn : undefined,
    };
  }
  if (row.kind === "preview") {
    const input = PreviewInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "preview");
    return {
      ...input,
      ...(await soundMemory(
        tx,
        last.map((l) => l.output),
      )),
      // What an earlier attempt was given does not count.
      before: await soundsBefore(tx, row),
    };
  }
  if (row.kind === "thumbnail") {
    const input = ThumbnailInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "thumbnail");
    const recent = last.flatMap(({ title, output }) => {
      const made = ThumbnailOutput.safeParse(output).data;
      const shown = made && chosenThumbnail(made);
      return shown ? [{ title, layout: shown.layout, words: shown.words }] : [];
    });
    return { ...input, recent };
  }
  if (row.kind === "final") {
    const input = FinalInput.safeParse(row.input).data;
    if (!input) return row.input;
    return { ...input, redraw: await askedAgain(tx, row), measure: true };
  }
  if (row.kind === "research") {
    // Whoever starts a video by hand judges its sources; nobody does for the Autopilot (V14-7).
    return (await byAutopilot(tx, row))
      ? { ...(row.input as ResearchInput), weighs: true }
      : row.input;
  }
  return row.input;
}
