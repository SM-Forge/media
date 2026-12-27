import {
  runWithFallback,
  type AgentActivity,
  type AgentRunner,
  type AgentTask,
  type AgentUsage,
} from "@media/agents";
import {
  DEFAULT_AGENT_CHOICES,
  SiteName,
  type AgentChoice,
  type AgentId,
  type AgentWork,
  type JobProgress,
} from "@media/schema";
import { JobFailure, type JobContext } from "./handlers.js";

export type Runners = Partial<Record<AgentId, AgentRunner>>;

/** What a run is for: a kind of work, and for the sounds which of its two runs. */
export type RunKind = AgentWork | "sound choice";
const workOf = (kind: RunKind): AgentWork =>
  kind === "sound choice" ? "sounds" : kind;

/** For the log: how a run of the storyboard is asked (V12-68). */
export type StoryboardRunWay = "whole" | "outline" | "group" | "correction";
type StoryboardRun = { previousSceneCount?: number; way?: StoryboardRunWay };

/**
 * Runs an agent task in the channel's fallback order (TRD §4.1) and returns
 * its validated output, or throws the JobFailure the Studio expects: a usage
 * limit pauses the step until `resetsAt`, anything else counts as a failed
 * attempt. The agent that runs gets the model and the effort the owner set for
 * this kind of work (FR-PL-11).
 */
export async function runAgent<T>(
  runners: Runners,
  order: readonly AgentId[],
  /** The job it runs for; the `style` command has none. */
  ctx: Pick<JobContext, "signal" | "report" | "agents"> | undefined,
  task: Omit<AgentTask<T>, "choices"> & { kind: RunKind } & StoryboardRun,
): Promise<{ output: T; agent: AgentId }> {
  const watch = ctx && watchAgent(ctx.report);
  const result = await runWithFallback(order, runners, {
    ...task,
    choices: (ctx?.agents ?? DEFAULT_AGENT_CHOICES)[workOf(task.kind)],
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
  way?: StoryboardRunWay;
  agent: AgentId;
  ok: boolean;
  seconds: number;
  /** What the run was asked for; absent when its CLI decided. */
  model?: AgentChoice["model"];
  effort?: AgentChoice["effort"];
  usage?: AgentUsage;
  scenesReturned?: number;
  scenesTotal?: number;
}

/** The same agents, that tell how long each run took and what it used of the limits. */
export function measured(
  runners: Runners,
  say: (report: RunReport) => void,
): Runners {
  const all = Object.values(runners).map((runner): AgentRunner => ({
    id: runner.id,
    async run<T>(task: AgentTask<T> & StoryboardRun) {
      const started = Date.now();
      const result = await runner.run(task);
      const scenes =
        result.ok && task.kind === "storyboard"
          ? (result.output as { scenes?: { id?: string }[] }).scenes
          : undefined;
      say({
        ...(scenes && {
          scenesReturned: scenes.length,
          scenesTotal:
            scenes[0]?.id || task.way === "group"
              ? task.previousSceneCount
              : scenes.length,
        }),
        kind: task.kind,
        ...(task.way && { way: task.way }),
        agent: result.agent,
        ok: result.ok,
        seconds: Math.round((Date.now() - started) / 1000),
        ...task.choices?.[runner.id],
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
