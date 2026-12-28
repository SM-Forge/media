import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withSignal, type Exec } from "@media/agents";
import {
  resolveScene,
  storyboardMetadata,
  type TextSample,
} from "@media/scenes";
import {
  composeStoryboard,
  FinalInput,
  FinalOutput,
  visualsShown,
  type ClaimedJob,
  type CompleteRequest,
  type HeardSound,
} from "@media/schema";
import { mixTrack } from "./audio/mix.js";
import { checkSilent, checkMp4 } from "./audio/mp4.js";
import { runTool } from "./audio/tools.js";
import { pictureFindings } from "./checks/picture.js";
import { textFindings } from "./checks/texts.js";
import { expectedOf, filmBreaks } from "./checks/broken.js";
import { checkFilm } from "./checks/film.js";
import { JobFailure, validInput, type JobContext } from "./handlers.js";
import { stopwatch, type RenderTimes } from "./render-times.js";
import type { Render } from "./render.js";

export interface FinalTools {
  exec: Exec;
  render: Render;
  cacheDir?: string;
  /** Without it the words of the film are not checked. */
  whisperModel?: string | undefined;
  /** Where the time of the job went, for the log; told also when it fails. */
  say?: (report: FinalReport) => void;
}

/** One line per final (V12-42). In seconds. */
export interface FinalReport {
  jobId: string;
  downloads?: number;
  /** Each time the film was drawn: once, or twice when the first one failed. */
  renders: RenderTimes[];
  /** Why the first render failed, when a second one was needed. */
  firstFailure?: string;
  mix?: number;
  check?: number;
  /** What a viewer would notice (V12-46): the time it took, and the checks that could not run. */
  viewing?: number;
  unable?: string[];
  upload?: number;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

const ordered = (texts: Map<number, TextSample>) =>
  [...texts.values()].sort((a, b) => a.frame - b.frame);

const REMUX_TIMEOUT_MS = 5 * 60 * 1000;

/** T4 finding 1: a render that stalls or crashes is tried once more before the job fails. */
async function renderWithRetry(
  render: Render,
  request: Parameters<Render>[0],
  onFirstFailure: (message: string) => void,
): ReturnType<Render> {
  try {
    return await render(request);
  } catch (first) {
    if (request.signal?.aborted) throw first;
    onFirstFailure(why(first).slice(0, 800));
    try {
      // What is kept could be why: then a film with nothing missing is drawn.
      return await render({
        ...request,
        redraw: request.redraw || undefined,
      });
    } catch (second) {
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
 * it with Remotion, mixes the voice with the preview's sound effects
 * (FR-SD-3), puts both in one MP4 for `+faststart` with AAC 48 kHz stereo, and
 * checks it with ffprobe and EBU R128 before uploading it. What a viewer
 * would notice goes with it, and whether the file is broken (FR-RD-4): the
 * Studio decides what follows from that.
 */
export function finalHandler(tools: FinalTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const report: FinalReport = { jobId: job.id, renders: [] };
    try {
      return await makeFinal(tools, job, ctx, report);
    } finally {
      tools.say?.(report);
    }
  };
}

async function makeFinal(
  tools: FinalTools,
  job: ClaimedJob,
  ctx: JobContext,
  report: FinalReport,
): Promise<CompleteRequest> {
  const {
    plan,
    script,
    voice,
    brandKit,
    avatar,
    presenter,
    visuals,
    sounds,
    zone,
    check,
    redraw,
    measure,
  } = validInput(FinalInput.safeParse(job.input), "final");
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
  const ahead = job.kind === "pictures";
  // By frame: a film drawn twice says each of them twice.
  const texts = new Map<number, TextSample>();
  const request: Parameters<Render>[0] = {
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
      // The film's sound is mixed on its own, after the pictures.
      audioSrc: null,
    },
    output: join(cwd, "render.mp4"),
    // The parent is the configured WORKDIR_ROOT. Jobs themselves are removed.
    cacheDir:
      tools.cacheDir ?? join(dirname(cwd), `media-parts-${process.getuid?.()}`),
    download: (url) => ctx.studio.download(url),
    ...(ahead && { ahead }),
    redraw: ahead ? false : redraw,
    signal: ctx.signal,
    onPercent: (percent) => ctx.report({ phase: "rendering", percent }),
    onTimes: (times) => report.renders.push(times),
    ...((ahead || check) && {
      onTexts: (sample) => texts.set(sample.frame, sample),
    }),
  };
  if (ahead) {
    // A failure leaves the work to the final.
    const parts = await tools.render(request);
    if (!parts)
      throw new JobFailure("error", "the store of parts is unavailable");
    ctx.report({ phase: "checking" });
    const film = "render.mp4";
    try {
      await checkSilent(
        exec,
        cwd,
        film,
        storyboardMetadata(storyboard).durationInFrames,
      );
      const picture = await pictureFindings(exec, cwd, film);
      const text = await textFindings(exec, cwd, film, ordered(texts));
      ctx.signal.throwIfAborted();
      // A text comes from the storyboard (V12-69): drawn again, it is the same.
      if (picture.length) await parts.drop();
      else await parts.keep();
      return {
        output: { findings: picture.length + text.length },
        assetIds: [],
      };
    } catch (error) {
      if (!ctx.signal.aborted) await parts.drop();
      throw error;
    }
  }
  // Before the long part, and one after the other: they are small.
  const downloading = stopwatch();
  const file = async (assetId: string, name: string) => {
    const url = await ctx.studio.assetUrl(assetId);
    await writeFile(join(cwd, name), await ctx.studio.download(url));
    return name;
  };
  const take = await file(voice.audioAssetId, "voice");
  const effects: { sound: HeardSound; file: string }[] = [];
  for (const [i, sound] of sounds.entries())
    effects.push({ sound, file: await file(sound.assetId, `sound-${i}`) });
  report.downloads = downloading();
  const parts = await renderWithRetry(tools.render, request, (message) => {
    report.firstFailure = message;
    texts.clear();
  });
  ctx.report({ phase: "mixing" });
  const mixing = stopwatch();
  const tracks = await mixTrack(exec, cwd, {
    voice: take,
    sounds: effects,
    words: voice.words,
    output: "mix.wav",
  });
  report.mix = mixing();
  ctx.report({ phase: "checking" });
  const checking = stopwatch();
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
      "-i",
      "mix.wav",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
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
  const checked = await checkMp4(exec, cwd, "final.mp4").catch(
    async (error) => {
      if (!ctx.signal.aborted) await parts?.drop();
      throw error;
    },
  );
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
  if (problems.length > 0) {
    await parts?.drop();
    throw new JobFailure("invalid_output", problems.join("; "));
  }

  const broken = measure
    ? await filmBreaks(exec, cwd, "final.mp4", {
        frames: storyboardMetadata(storyboard).durationInFrames,
        scenes: storyboard.scenes.map((s) => expectedOf(s, voice.words)),
        words: voice.words,
      })
    : undefined;
  ctx.signal.throwIfAborted();
  // What is kept of it could be the fault: the next final draws everything.
  if (broken?.length) await parts?.drop();
  report.check = checking();
  const viewing = stopwatch();
  // What a viewer would notice in a broken film helps nobody.
  const viewed = check && !broken?.length;
  const checks = viewed
    ? await checkFilm(
        exec,
        cwd,
        {
          file: "final.mp4",
          words: voice.words,
          language: storyboard.language,
          tracks,
          texts: ordered(texts),
        },
        {
          whisperModel: tools.whisperModel,
          signal: ctx.signal,
          unable: (name, reason) =>
            (report.unable ??= []).push(`${name}: ${reason.slice(0, 300)}`),
        },
      )
    : undefined;
  // An older Studio does not know which findings are faults.
  if (!measure) for (const f of checks?.findings ?? []) delete f.redo;
  if (checks) {
    report.viewing = viewing();
    ctx.signal.throwIfAborted();
    // As for pictures drawn ahead (V12-69): a new final asked for draws all.
    if (checks.findings.some((f) => f.check === "picture")) await parts?.drop();
    else if (checks.ran.includes("picture") && checks.ran.includes("text"))
      await parts?.keep();
  }
  ctx.report({ phase: "uploading" });
  const uploading = stopwatch();
  const bytes = await readFile(join(cwd, "final.mp4"));
  const { assetId, uploadUrl } = await ctx.studio.createAsset({
    kind: "final",
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime: "video/mp4",
    jobId: job.id,
  });
  await ctx.studio.upload(uploadUrl, new Uint8Array(bytes), "video/mp4");
  report.upload = uploading();
  return {
    output: {
      videoAssetId: assetId,
      ...candidate,
      ...(checks && { checks }),
      ...(broken && { broken }),
    },
    assetIds: [assetId],
  };
}
