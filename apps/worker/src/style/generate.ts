import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  isMeasurable,
  renderStyleMd,
  STYLE_LIMITS,
  StyleAnswer,
  StyleGuide,
  type AgentId,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "../agent.js";
import { JobFailure, type JobContext } from "../handlers.js";
import { analyseReference, type ReferenceAnalysis } from "./analyse.js";
import { stylePrompt } from "./prompt.js";

export const STYLE_TIMEOUT_MS = 20 * 60 * 1000;

export interface StyleResult {
  guide: StyleGuide;
  /** Rules the agent wrote without a number: not measurable, so left out. */
  dropped: number;
  styleMd: string;
  analyses: ReferenceAnalysis[];
  agent: AgentId;
}

/**
 * PRD FR-CH-3: STYLE.md from 3–5 reference videos. Each one is measured
 * with FFmpeg and whisper.cpp and cut into contact sheets; the agent turns
 * the measures and the sheets into 15–25 measurable rules, a never-do list
 * and the differences between the references.
 */
export async function generateStyle(
  tools: { exec: Exec; runners: Runners; whisperModel: string },
  {
    files,
    workdir,
    agentOrder,
    lastFailure,
  }: {
    files: readonly string[];
    workdir: string;
    agentOrder: AgentId[];
    /** Why the job's previous attempt failed. */
    lastFailure?: string | undefined;
  },
  /** The job it runs for; the `style` command has none. */
  ctx?: Pick<JobContext, "signal" | "report">,
): Promise<StyleResult> {
  const [min, max] = STYLE_LIMITS.references;
  if (files.length < min || files.length > max)
    throw new JobFailure(
      "error",
      `STYLE.md is made from ${min}–${max} reference videos; got ${files.length}`,
    );
  const analyses: ReferenceAnalysis[] = [];
  for (const [i, file] of files.entries()) {
    ctx?.report({
      phase: "measuring",
      percent: Math.round((i / files.length) * 100),
    });
    analyses.push(
      await analyseReference(tools.exec, workdir, file, {
        name: `ref-${i + 1}`,
        model: tools.whisperModel,
      }),
    );
  }
  const images = analyses.flatMap((a) => a.sheets.map((s) => join(workdir, s)));
  const ask = async (prompt: string) => {
    const { output, agent } = await runAgent(tools.runners, agentOrder, ctx, {
      kind: "style",
      prompt,
      cwd: workdir,
      images,
      outputSchema: StyleAnswer,
      timeoutMs: STYLE_TIMEOUT_MS,
    });
    const rules = output.rules.filter((r) => isMeasurable(r.rule));
    const guide = StyleGuide.safeParse({ ...output, rules });
    if (!guide.success)
      throw new JobFailure(
        "invalid_output",
        `${agent}: ${guide.error.issues.map((i) => i.message).join("; ")}`,
      );
    return {
      guide: guide.data,
      agent,
      dropped: output.rules.length - rules.length,
    };
  };
  const prompt = withLastFailure(stylePrompt(analyses), { lastFailure });
  // As a queued job would be, a refused answer is tried once more with the reason.
  const { guide, agent, dropped } = await ask(prompt).catch(
    (error: unknown) => {
      if (!(error instanceof JobFailure) || error.reason !== "invalid_output")
        throw error;
      return ask(withLastFailure(prompt, { lastFailure: error.message }));
    },
  );
  return {
    guide,
    styleMd: renderStyleMd(guide, files.length),
    analyses,
    agent,
    dropped,
  };
}
