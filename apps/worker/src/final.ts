import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withSignal, type Exec } from "@media/agents";
import { resolveScene } from "@media/scenes";
import {
  composeStoryboard,
  FinalInput,
  FinalOutput,
  visualsShown,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { checkMp4 } from "./audio/mp4.js";
import { runTool } from "./audio/tools.js";
import { JobFailure, validInput, type JobContext } from "./handlers.js";
import type { Render } from "./render.js";

export interface FinalTools {
  exec: Exec;
  render: Render;
}

const REMUX_TIMEOUT_MS = 5 * 60 * 1000;

/** T4 finding 1: a render that stalls or crashes is tried once more before the job fails. */
async function renderWithRetry(
  render: Render,
  request: Parameters<Render>[0],
): Promise<void> {
  try {
    await render(request);
  } catch (first) {
    if (request.signal?.aborted) throw first;
    try {
      await render(request);
    } catch (second) {
      const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
      throw new JobFailure(
        "error",
        `the render failed twice: ${why(first).slice(0, 800)} / ${why(second).slice(0, 800)}`,
      );
    }
  }
}

/**
 * The `final` job (TRD §7, §8; PRD FR-RD-2): the worker composes the same
 * Storyboard the preview played (ADR-M10, with the scene library), renders
 * it with Remotion, remuxes it for `+faststart` with AAC 48 kHz stereo, and
 * checks the MP4 with ffprobe and EBU R128 before uploading it.
 */
export function finalHandler(tools: FinalTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const { plan, script, voice, brandKit, avatar, presenter, visuals, zone } =
      validInput(FinalInput.safeParse(job.input), "final");
    const { storyboard, issues } = composeStoryboard(
      plan,
      script,
      voice,
      resolveScene,
    );
    if (issues.length > 0)
      throw new JobFailure(
        "invalid_output",
        `the storyboard does not fit the take: ${issues.map((i) => i.message).join("; ")}`,
      );

    // Only what the scenes show, so a page nobody sees cannot fail the render.
    const shown = visualsShown(storyboard.scenes);
    const cwd = ctx.workdir;
    const exec = withSignal(tools.exec, ctx.signal);
    ctx.report({ phase: "rendering" });
    await renderWithRetry(tools.render, {
      inputProps: {
        storyboard,
        brandKit,
        avatar,
        presenter,
        zone,
        visuals: await Promise.all(
          visuals
            .filter((v) => shown.includes(v.assetId))
            .map(async (v) => ({
              ...v,
              url: await ctx.studio.assetUrl(v.assetId),
            })),
        ),
        audioSrc: await ctx.studio.assetUrl(voice.audioAssetId),
      },
      output: join(cwd, "render.mp4"),
      runtime: ctx.runtime,
      signal: ctx.signal,
      onPercent: (percent) => ctx.report({ phase: "rendering", percent }),
    });
    ctx.report({ phase: "checking" });
    await runTool(
      exec,
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        "render.mp4",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        "final.mp4",
      ],
      { cwd, timeoutMs: REMUX_TIMEOUT_MS },
    );
    const checked = await checkMp4(exec, cwd, "final.mp4");
    const candidate = {
      durationMs: checked.durationMs,
      integratedLufs: checked.integratedLufs,
      truePeakDb: checked.truePeakDb,
    };
    const spec = FinalOutput.safeParse({
      ...candidate,
      videoAssetId: randomUUID(),
    });
    const problems = [
      ...checked.issues,
      ...(spec.error?.issues.map((i) => i.message) ?? []),
    ];
    if (problems.length > 0)
      throw new JobFailure("invalid_output", problems.join("; "));

    ctx.report({ phase: "uploading" });
    const bytes = await readFile(join(cwd, "final.mp4"));
    const { assetId, uploadUrl } = await ctx.studio.createAsset({
      kind: "final",
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime: "video/mp4",
      jobId: job.id,
    });
    await ctx.studio.upload(uploadUrl, new Uint8Array(bytes), "video/mp4");
    return {
      output: { videoAssetId: assetId, ...candidate },
      assetIds: [assetId],
    };
  };
}
