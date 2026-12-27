import {
  PHASE_LABELS,
  STEP_LABELS,
  type ActiveJob,
  type AgentId,
  type Channel,
  type FailCause,
  type JobPhase,
  type Step,
  type StepFailure,
  type StepKind,
} from "@media/schema";
import { useEffect, useState, type ReactNode } from "react";
import { agentClass, AgentFace } from "./characters.js";
import { StopJob, useJobs, workersState } from "./jobs.js";
import { Icon, type IconName } from "./icons.js";
import { AGENT_LABELS, STEP_ICONS } from "./labels.js";
import { duration, moment, useNow, useStatus } from "./live.js";
import { isAgents, MakingScene, type SceneState } from "./making-scenes.js";

// The page of a step that has no output yet (V12-14, FR-PL-10): who makes it,
// what happens now, what comes next. It says only what the worker reported.

/** An agent without tools thinks and writes: it is all one phase to the owner. */
const AGENT_WORKS: JobPhase[] = ["working", "searching", "reading", "writing"];

/** What each step goes through, in order: its words, and the phases they stand for. */
const STAGES: Partial<Record<StepKind, [label: string, phases: JobPhase[]][]>> =
  {
    research: [
      ["Searching the web", ["searching"]],
      ["Reading the pages", ["reading"]],
      ["Writing the brief", ["writing"]],
      ["Checking the facts", ["checking"]],
      ["Collecting what to show", ["collecting"]],
    ],
    script: [
      ["Writing the script", AGENT_WORKS],
      ["Reading it as a viewer", ["reviewing"]],
      ["Checking the timing", ["checking"]],
    ],
    storyboard: [
      ["Looking at the pictures", ["collecting"]],
      ["Arranging the scenes", [...AGENT_WORKS, "checking"]],
      ["Judging its own shots", ["reviewing"]],
      ["Drawing what no picture shows", ["drawing"]],
    ],
    voice: [
      ["Speaking the script", ["speaking", "cloning"]],
      ["Polishing the sound", ["polishing"]],
      ["Timing the words", ["timing"]],
      ["Shaping the mouth", ["mouth"]],
      ["Uploading", ["uploading"]],
    ],
    preview: [
      ["Finding the moments to hear", [...AGENT_WORKS, "checking"]],
      ["Listening for the right sounds", ["listening"]],
      ["Uploading", ["uploading"]],
    ],
    thumbnail: [
      ["Reading the script and the pictures", ["collecting", "reading"]],
      ["Choosing three ideas", ["working", "searching", "writing", "checking"]],
      ["Drawing them", ["drawing", "rendering", "cover"]],
      ["Checking them at small size", ["reviewing"]],
      ["Uploading", ["uploading"]],
    ],
    final: [
      ["Rendering the video", ["rendering"]],
      ["Mixing the voice and the sounds", ["mixing"]],
      ["Checking the file", ["checking"]],
      ["Uploading", ["uploading"]],
    ],
    publish_pack: [
      ["Writing the posts", [...AGENT_WORKS, "checking"]],
      ["Drawing the cover", ["cover"]],
      ["Uploading", ["uploading"]],
    ],
  };

const FAILED: Record<StepFailure["reason"], string> = {
  usage_limit: "Every agent reached its usage limit.",
  invalid_output: "The answer did not follow the rules, each time it tried.",
  timeout: "It took too long, each time it tried.",
  error: "It ran into an error, each time it tried.",
  cancelled: "It starts again when you want.",
};
/** Trying again does not help these: what does. */
const LASTING: Record<FailCause, string> = {
  app_folder:
    "The worker cannot read the folder of this app: your home folder is closed to it, on purpose, or the folder is not there. Start a new video with the web address of the repository.",
  bad_input:
    "The worker cannot use what this step was given. This is a fault in the Studio, not something you did.",
  worker_setup:
    "The worker is missing a part it needs for this step. Once it is there, try again.",
};
/** What went wrong, or what helps, in a sentence or two. */
export const explain = (
  reason: StepFailure["reason"],
  cause: FailCause | undefined,
) => (cause ? LASTING[cause] : FAILED[reason]);

const name = (kind: StepKind) => STEP_LABELS[kind].toLowerCase();

/** The input of an agent's step names the order it tries them in. */
const orderOf = (step: Step, channel: Channel | undefined): AgentId[] =>
  (step.input as { agentOrder?: AgentId[] } | null)?.agentOrder ??
  channel?.agentOrder ?? ["claude-cli"];

/** Who makes the step: who is at it, who failed at it, or who will try first. */
function agentOf(
  step: Step,
  job: ActiveJob | undefined,
  channel: Channel | undefined,
): AgentId {
  const order = orderOf(step, channel);
  // A failure starts with the agent it came from.
  const failed = order.find((a) => step.failure?.detail.startsWith(`${a}:`));
  return job?.agent ?? failed ?? order[0]!;
}

function stateOf(step: Step, job: ActiveJob | undefined): SceneState {
  if (step.status === "failed")
    return step.failure?.reason === "cancelled" ? "stopped" : "failed";
  if (step.status === "paused_usage_limit") return "limit";
  // The list of jobs may come a moment after the step: nobody waits yet.
  if (!job) return step.status === "running" ? "running" : "queued";
  return job.state === "running" ? "running" : "queued";
}

/** What happens now, in the words of this step. */
function doing(kind: StepKind, job: ActiveJob | undefined): string {
  if (kind === "thumbnail" && !job?.phase) return "Making three thumbnails";
  if (job?.site) return `Reading ${job.site}`;
  if (!job?.phase) return `The ${name(kind)} is being made`;
  if (
    job.phase === "cloning" ||
    (kind === "research" && job.phase === "reading")
  )
    return PHASE_LABELS[job.phase];
  const stage = STAGES[kind]?.find(([, phases]) => phases.includes(job.phase!));
  if (stage) return stage[0];
  return kind === "research" ? "Working on the brief" : PHASE_LABELS[job.phase];
}

/** How long one agent handing over to the other is shown. */
export const SWAP_MS = 6_400;
/** Who the agent took over from, while that is news. */
function useHandover(job: ActiveJob | undefined): AgentId | null {
  const from = job?.tookOverFrom ?? null;
  const [told, setTold] = useState<AgentId | null>(null);
  useEffect(() => {
    if (!from) {
      setTold(null);
      return;
    }
    const timer = setTimeout(() => setTold(from), SWAP_MS);
    return () => clearTimeout(timer);
  }, [from]);
  return from === told ? null : from;
}

export function Making({
  step,
  channel,
  picture,
}: {
  step: Step;
  channel: Channel | undefined;
  /** Shown instead of the agent at work, where no agent works. */
  picture?: ReactNode;
}) {
  const [job] = useJobs((j) => j.stepId === step.id);
  const workers = workersState(useStatus().data);
  const { kind } = step;
  const agent = agentOf(step, job, channel);
  const from = useHandover(job);
  const base = stateOf(step, job);
  const state = base === "running" && from ? "swap" : base;

  let now: string;
  let meta: ReactNode;
  switch (state) {
    case "swap":
      now = `${AGENT_LABELS[from!]} reached its limit: ${AGENT_LABELS[agent]} takes over`;
      meta = "Same step, from the start.";
      break;
    case "running":
      now = picture ? "Drawing them with your words" : doing(kind, job);
      meta = job && <Facts job={job} agent={isAgents(kind) ? agent : null} />;
      break;
    case "limit":
      now =
        orderOf(step, channel).length > 1
          ? "Both agents reached their usage limit"
          : `${AGENT_LABELS[agent]} reached its usage limit`;
      meta = `It goes on by itself${job?.retryAt ? `: ${moment(job.retryAt)}` : " later"}. Nothing is lost.`;
      break;
    case "failed":
      now = `The ${name(kind)} did not work`;
      meta = step.failure && explain(step.failure.reason, step.failure.cause);
      break;
    case "stopped":
      now = `You stopped the ${name(kind)}`;
      meta = FAILED.cancelled;
      break;
    case "queued":
      if (workers === "offline" || workers === "none") {
        now = "Waiting: no worker is connected";
        meta = "It starts by itself as soon as one is.";
      } else {
        now = "Waiting for the worker";
        meta = "It starts by itself as soon as the worker is free.";
      }
  }
  return (
    <div className={`making ${isAgents(kind) ? agentClass(agent) : ""}`}>
      {picture ?? (
        <MakingScene
          kind={kind}
          state={state}
          agent={agent}
          from={from}
          phase={job?.phase ?? null}
          percent={job?.percent ?? null}
        />
      )}
      <h3 aria-live="polite">{now}</h3>
      <p>{meta}</p>
      {base === "running" && !picture && <Stages step={step} job={job} />}
      {state === "failed" && step.failure && <pre>{step.failure.detail}</pre>}
      {job && <StopJob job={job} />}
    </div>
  );
}

/** Who, for how long, and what is measured. */
function Facts({ job, agent }: { job: ActiveJob; agent: AgentId | null }) {
  const now = useNow();
  return [
    agent && job.agent && AGENT_LABELS[agent],
    job.startedAt && duration(now - Date.parse(job.startedAt)),
    job.pages && `${job.pages} ${job.pages === 1 ? "page" : "pages"} read`,
    (job.attempt ?? 1) > 1 && `attempt ${job.attempt}`,
    job.tookOverFrom && `took over from ${AGENT_LABELS[job.tookOverFrom]}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Stages({ step, job }: { step: Step; job: ActiveJob | undefined }) {
  // Only a channel with an avatar has a mouth to shape.
  const { lipSync } = (step.input ?? {}) as { lipSync?: boolean };
  const stages = STAGES[step.kind]?.filter(
    ([, phases]) => lipSync || !phases.includes("mouth"),
  );
  if (!stages) return null;
  const phase = job?.phase;
  const at = stages.findIndex(([, p]) => phase && p.includes(phase));
  // An agent goes back to search after a page: that page stays read.
  const read = step.kind === "research" && job?.pages ? 2 : 0;
  const state = (i: number) => {
    if (i === at) return "now";
    return i < Math.max(at, read) ? "done" : undefined;
  };
  return (
    <ol>
      {stages.map(([label], i) => (
        <li
          key={label}
          className={state(i)}
          aria-current={i === at ? "step" : undefined}
        >
          {label}
        </li>
      ))}
    </ol>
  );
}

/** Who is at a job, or what makes it when that is no agent. */
export function JobFace({
  job,
  channel,
}: {
  job: ActiveJob;
  channel: Pick<Channel, "agentOrder"> | undefined;
}) {
  const icon = TOOL_ICONS[job.kind];
  if (icon)
    return (
      <span className="job-icon">
        <Icon name={icon} size={14} />
      </span>
    );
  return (
    <AgentFace
      agent={job.agent ?? channel?.agentOrder[0] ?? "claude-cli"}
      mood={job.state === "running" ? "awake" : "asleep"}
    />
  );
}
/** The jobs no agent takes part in. */
const TOOL_ICONS: Partial<Record<ActiveJob["kind"], IconName>> = {
  voice: STEP_ICONS.voice,
  voice_test: STEP_ICONS.voice,
  final: STEP_ICONS.final,
};

const UNFINISHED: Step["status"][] = [
  "pending",
  "running",
  "paused_usage_limit",
  "failed",
];
/** The agent's face in the step list, while its step is unfinished. */
export function StepFace({
  step,
  channel,
}: {
  step: Step;
  channel: Channel | undefined;
}) {
  const [job] = useJobs((j) => j.stepId === step.id);
  const state = stateOf(step, job);
  const mood =
    state === "running" ? "awake" : state === "failed" ? "puzzled" : "asleep";
  return <AgentFace agent={agentOf(step, job, channel)} mood={mood} />;
}
export const hasFace = (step: Step) =>
  isAgents(step.kind) && UNFINISHED.includes(step.status);
