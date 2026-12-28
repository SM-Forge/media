import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  ResearchInput,
  researchBriefFor,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { LastingFailure, validInput, type JobContext } from "./handlers.js";
import { researchPrompt } from "./prompts/research.js";
import { collectVisuals, type VisualTools } from "./visuals/collect.js";

/** A research run reads and thinks; it never needs long. */
export const RESEARCH_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The `research` job (TRD §7, PRD FR-RS-1, FR-TP-3): one agent run that
 * returns a brief whose numbers all trace back to sourced facts. The agent
 * reads the live web (fetch and search only; TRD §10.2, AR-2) and, for an
 * app promo, a local repository read-only or a repository URL on the web.
 * Then worker code fetches what the agent would show (FR-RS-2).
 */
export function researchHandler(runners: Runners, visuals?: VisualTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(ResearchInput.safeParse(job.input), "research");
    const repo =
      input.topic.type === "app" && isAbsolute(input.topic.repo)
        ? await localRepo(input.topic.repo)
        : undefined;
    const { output } = await runAgent(runners, input.agentOrder, ctx, {
      kind: "research",
      prompt: withLastFailure(researchPrompt(input, repo), job),
      cwd: ctx.workdir,
      web: true,
      ...(repo ? { readOnlyPaths: [repo] } : {}),
      outputSchema: researchBriefFor(input.topic, input.weighs),
      timeoutMs: RESEARCH_TIMEOUT_MS,
    });
    const { visualIdeas, ...brief } = output;
    if (!visuals || visualIdeas.length === 0)
      return { output: brief, assetIds: [] };
    ctx.report({ phase: "collecting" });
    const collected = await collectVisuals(visualIdeas, job.id, ctx, visuals);
    return {
      output: { ...brief, ...collected },
      assetIds: collected.visuals.map((v) => v.assetId),
    };
  };
}

/** FR-TP-3: a local app repo is a folder the agent may read, never write. */
async function localRepo(repo: string): Promise<string> {
  const info = await stat(repo).catch(() => undefined);
  if (!info?.isDirectory())
    throw new LastingFailure(
      "app_folder",
      `the app repository ${repo} is not a folder this worker can read`,
    );
  return repo;
}
