import {
  runWithFallback,
  type AgentActivity,
  type AgentRunner,
  type AgentTask,
  type AgentUsage,
} from "@media/agents";
import { SiteName, type AgentId, type JobProgress } from "@media/schema";
import { JobFailure, type JobContext } from "./handlers.js";

export type Runners = Partial<Record<AgentId, AgentRunner>>;

/**
 * Runs an agent task in the channel's fallback order (TRD §4.1) and returns
 * its validated output, or throws the JobFailure the Studio expects: a usage
 * limit pauses the step until `resetsAt`, anything else counts as a failed
 * attempt.
 */
export async function runAgent<T>(
  runners: Runners,
  order: readonly AgentId[],
  /** The job it runs for; the `style` command has none. */
  ctx: Pick<JobContext, "signal" | "report"> | undefined,
  task: AgentTask<T>,
): Promise<{ output: T; agent: AgentId }> {
  const watch = ctx && watchAgent(ctx.report);
  const result = await runWithFallback(order, runners, {
    ...task,
    signal: ctx?.signal,
    onAgent: watch?.onAgent,
    onActivity: watch?.onActivity,
  }).finally(() => watch?.stop());
  if (result.ok) return { output: result.output, agent: result.agent };
  if (result.reason === "usage_limit")
    throw new JobFailure(
      "usage_limit",
      `every agent reached its usage limit (last: ${result.agent})`,
      result.resetsAt,
    );
  throw new JobFailure(result.reason, `${result.agent}: ${result.detail}`);
}

/** What a run cost, for the worker's log (V12-28). */
export interface RunReport {
  kind: string;
  agent: AgentId;
  ok: boolean;
  seconds: number;
  usage?: AgentUsage;
}

/** The same agents, that tell how long each run took and what it used of the limits. */
export function measured(
  runners: Runners,
  say: (report: RunReport) => void,
): Runners {
  const all = Object.values(runners).map((runner): AgentRunner => ({
    id: runner.id,
    async run(task) {
      const started = Date.now();
      const result = await runner.run(task);
      say({
        kind: task.kind,
        agent: result.agent,
        ok: result.ok,
        seconds: Math.round((Date.now() - started) / 1000),
        ...(result.ok && result.usage && { usage: result.usage }),
      });
      return result;
    },
  }));
  return Object.fromEntries(all.map((r) => [r.id, r]));
}

/** After this long without news, the last search or page is over: the agent thinks. */
export const QUIET_MS = 20_000;

/** Turns what an agent says into the job's progress (FR-PL-10). */
function watchAgent(report: (progress: JobProgress) => void) {
  let who: Pick<JobProgress, "agent" | "tookOverFrom"> = {};
  let quiet: NodeJS.Timeout | undefined;
  const pages = new Set<string>();
  const say = (phase: JobProgress["phase"], site?: string) => {
    clearTimeout(quiet);
    if (phase === "searching" || phase === "reading")
      quiet = setTimeout(() => say("working"), QUIET_MS);
    report({
      phase,
      ...who,
      ...(site && { site }),
      ...(pages.size > 0 && { pages: pages.size }),
    });
  };
  return {
    onAgent: (agent: AgentId, after?: AgentId) => {
      pages.clear();
      who = { agent, ...(after && { tookOverFrom: after }) };
      say("working");
    },
    onActivity: (activity: AgentActivity) => {
      const url = "url" in activity ? activity.url : undefined;
      if (url) pages.add(url);
      say(activity.doing, url && siteOf(url));
    },
    stop: () => clearTimeout(quiet),
  };
}

function siteOf(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const name = new URL(url).hostname.replace(/^www\./, "");
  return SiteName.safeParse(name).data;
}

/**
 * On a retry, tells the agent why its previous answer was refused (FR-SB-1),
 * so the next attempt can fix it instead of repeating it.
 */
export function withLastFailure(
  prompt: string,
  job: { lastFailure?: string | undefined },
): string {
  if (!job.lastFailure) return prompt;
  return `${prompt}\n\nYour previous answer was refused for this reason; fix it:\n${job.lastFailure}`;
}
