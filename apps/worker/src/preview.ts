import { resolveScene } from "@media/scenes";
import {
  composeStoryboard,
  PreviewInput,
  type ClaimedJob,
  type CompleteRequest,
  type NoSounds,
  type PreviewOutput,
} from "@media/schema";
import { withSignal } from "@media/agents";
import type { Runners } from "./agent.js";
import {
  JobFailure,
  LastingFailure,
  validInput,
  type JobContext,
} from "./handlers.js";
import { soundLibrary, type SoundTools } from "./sounds/library.js";
import { quietSounds } from "./sounds/levels.js";
import type { OnlineTools } from "./sounds/online.js";
import { placeSounds, type SoundCount } from "./sounds/place.js";

export interface PreviewTools extends SoundTools {
  /** Told why a video has no effects, for the worker's log. */
  say?: (report: { why: NoSounds; detail: string }) => void;
  /** One tally of new sound moments for the worker's log. */
  sum?: (count: SoundCount) => void;
  /** Where to look for what the library lacks (FR-SD-5); without it, only the library. */
  online?: OnlineTools;
}

/**
 * The `preview` job (TRD §7, FR-SD-1…3): it composes what the preview will
 * play (ADR-M10) and places its sound effects on that timing. A video is
 * complete without effects, so only a usage limit pauses the step: whatever
 * else goes wrong gives a preview without them, which says so.
 */
export function previewHandler(runners: Runners, tools?: PreviewTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const count: SoundCount = {
      asked: 0,
      offered: 0,
      chosen: 0,
      placed: 0,
      unmatched: 0,
      lowered: 0,
      unknownScene: 0,
    };
    try {
      return await preview(job, ctx, count);
    } finally {
      tools?.sum?.(count);
    }
  };

  async function preview(
    job: ClaimedJob,
    ctx: JobContext,
    count: SoundCount,
  ): Promise<CompleteRequest> {
    const input = validInput(PreviewInput.safeParse(job.input), "preview");
    const { storyboardStepVersion, voiceStepVersion } = input;
    const versions = { storyboardStepVersion, voiceStepVersion };
    const without = (why: NoSounds, detail: string): CompleteRequest => {
      tools?.say?.({ why, detail });
      const output: PreviewOutput = { ...versions, noSounds: why };
      return { output, assetIds: [] };
    };
    if (!tools) return without("not_installed", "no sound tools");
    const { storyboard, issues } = composeStoryboard(
      input.plan,
      input.script,
      input.voice,
      resolveScene,
    );
    // It cannot play: the preview says why, and the owner revises it.
    if (issues.length > 0) return { output: versions, assetIds: [] };
    const exec = withSignal(tools.exec, ctx.signal);
    const library = soundLibrary({ ...tools, exec }, ctx.workdir);
    try {
      await library.ready();
      const { sounds, assetIds, files } = await placeSounds(
        runners,
        library,
        input,
        storyboard,
        job.id,
        ctx,
        count,
        tools.online,
      );
      const levels = await quietSounds(exec, ctx, input.voice, sounds, files);
      count.lowered = levels.filter((sound, i) => sound !== sounds[i]).length;
      const output: PreviewOutput = { ...versions, sounds: levels };
      return { output, assetIds };
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (error instanceof JobFailure && error.reason === "usage_limit")
        throw error;
      return without(
        error instanceof LastingFailure ? "not_installed" : "failed",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      library.done();
    }
  }
}
