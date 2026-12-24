import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withSignal, type Exec } from "@media/agents";
import {
  StyleJobInput,
  type ClaimedJob,
  type CompleteRequest,
  type ReferenceMeasures,
  type StyleJobOutput,
} from "@media/schema";
import type { Runners } from "../agent.js";
import { JobFailure, type JobContext } from "../handlers.js";
import type { ReferenceAnalysis } from "./analyse.js";
import { generateStyle } from "./generate.js";

/**
 * The `style` job (PRD FR-CH-5, TRD §7): the channel's reference videos are
 * copied into the job's private folder, measured and turned into a style
 * guide. Only the guide and the measures go back: no transcript, no frame,
 * and no name of a file.
 */
export function styleHandler(
  runners: Runners,
  shared: { exec: Exec; whisperModel?: string | undefined },
) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const parsed = StyleJobInput.safeParse(job.input);
    if (!parsed.success)
      throw new JobFailure(
        "error",
        `invalid style input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    if (!shared.whisperModel)
      throw new JobFailure("error", "WHISPER_MODEL is not set on this worker");
    const { referenceAssetIds, agentOrder } = parsed.data;
    ctx.report({ phase: "measuring" });
    await mkdir(join(ctx.workdir, "references"));
    const files: string[] = [];
    for (const [i, id] of referenceAssetIds.entries()) {
      const file = join(ctx.workdir, "references", `ref-${i + 1}`);
      await writeFile(
        file,
        await ctx.studio.download(await ctx.studio.assetUrl(id)),
      );
      files.push(file);
    }
    const { guide, analyses } = await generateStyle(
      {
        exec: withSignal(shared.exec, ctx.signal),
        runners,
        whisperModel: shared.whisperModel,
      },
      {
        files,
        workdir: ctx.workdir,
        agentOrder,
        lastFailure: job.lastFailure,
      },
      ctx,
    );
    const output: StyleJobOutput = { guide, measures: analyses.map(measures) };
    return { output, assetIds: [] };
  };
}

const measures = (a: ReferenceAnalysis): ReferenceMeasures => ({
  durationS: a.durationS,
  changesPerMinute: a.changes.perMinute,
  integratedLufs: a.integratedLufs,
  language: a.speech.language,
  wordsPerMinute: a.speech.wordsPerMinute,
  firstWordS: a.speech.firstWordS,
});
