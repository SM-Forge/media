import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  ResearchInput,
  researchBriefFor,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { JobFailure, type JobContext } from "./handlers.js";
import { researchPrompt } from "./prompts/research.js";

/** A research run reads and thinks; it never needs long. */
export const RESEARCH_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The `research` job (TRD §7, PRD FR-RS-1, FR-TP-3): one agent run that
 * returns a brief whose numbers all trace back to sourced facts. Web access
 * stays off until the worker runs as `media-worker` (V1-26): the agents get
 * no web tools, and an app promo is read from a local repository, read-only.
 */
export function researchHandler(runners: Runners) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const parsed = ResearchInput.safeParse(job.input);
    if (!parsed.success)
      throw new JobFailure(
        "error",
        `invalid research input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    const input = parsed.data;
    const repo =
      input.topic.type === "app"
        ? await localRepo(input.topic.repo)
        : undefined;
    const { output } = await runAgent(runners, input.agentOrder, {
      kind: "research",
      prompt: withLastFailure(researchPrompt(input, repo), job),
      cwd: ctx.workdir,
      ...(repo ? { readOnlyPaths: [repo] } : {}),
      outputSchema: researchBriefFor(input.topic),
      timeoutMs: RESEARCH_TIMEOUT_MS,
    });
    return { output, assetIds: [] };
  };
}

/** FR-TP-3: the app repo is a local folder the agent may read, never write. */
async function localRepo(repo: string): Promise<string> {
  if (!isAbsolute(repo))
    throw new JobFailure(
      "error",
      "repository URLs need web access, which stays off until V1-26: give the absolute path of a local clone",
    );
  const info = await stat(repo).catch(() => undefined);
  if (!info?.isDirectory())
    throw new JobFailure(
      "error",
      `the app repository ${repo} is not a folder this worker can read`,
    );
  return repo;
}
