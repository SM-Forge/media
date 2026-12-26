import {
  PHASE_LABELS,
  STEP_LABELS,
  type ActiveJob,
  type CurrentStep,
  type JobPhase,
  type StudioStatus,
  type WorkerStatus,
} from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { Icon } from "./icons.js";
import { AGENT_LABELS } from "./labels.js";
import { duration, moment, useNow, useStatus } from "./live.js";
import { useUi } from "./ui.js";

const AGENT_PHASES: JobPhase[] = ["working", "searching", "reading", "writing"];

/** The unfinished jobs that match, as the Studio last said. */
export function useJobs(match: (job: ActiveJob) => boolean): ActiveJob[] {
  return useStatus().data?.jobs.filter(match) ?? [];
}

const JOB_LABELS: Record<ActiveJob["kind"], string> = {
  ...STEP_LABELS,
  trend_scan: "Topic scan",
  voice_test: "Voice test",
  style: "Style guide",
  drawing: "Drawing",
  pictures: "Pictures of the film",
};
export const jobName = (job: ActiveJob) => JOB_LABELS[job.kind];

const RUNTIMES: Record<string, string> = {
  "macos-gpu": "Mac",
  "linux-cpu": "Linux",
};
export const workerName = (w: WorkerStatus) =>
  (w.runtime && RUNTIMES[w.runtime]) ?? "Worker";

/** The workers in one word, for the sidebar and a job that waits. */
export function workersState(
  status: StudioStatus | undefined,
): "busy" | "idle" | "offline" | "none" | undefined {
  if (!status) return undefined;
  const states = new Set(status.workers.map((w) => w.state));
  return (
    (["busy", "idle", "offline"] as const).find((s) => states.has(s)) ?? "none"
  );
}

/** What a job is doing now, in a few words. */
export function jobWords(
  job: ActiveJob,
  workers: ReturnType<typeof workersState>,
): string {
  if (job.state === "paused")
    return `Paused${job.retryAt ? ` until ${moment(job.retryAt)}` : ""}`;
  if (job.state === "queued")
    return workers === "offline" || workers === "none"
      ? "Waiting: no worker is connected"
      : "Waiting for the worker";
  if (job.kind === "pictures") {
    const name = jobName(job);
    if (job.phase === "checking") return name + " · Checking";
    return job.percent === null ? name : name + ", " + job.percent + " %";
  }
  const now = job.site
    ? `Reading ${job.site}`
    : job.phase
      ? PHASE_LABELS[job.phase]
      : "Started";
  const by =
    job.phase && AGENT_PHASES.includes(job.phase) && job.agent
      ? ` (${AGENT_LABELS[job.agent]})`
      : "";
  return `${now}${by}${job.percent === null ? "" : `, ${job.percent} %`}`;
}

/** What a job is doing, for how long, and how to stop it (FR-PL-10). */
export function JobLine({ job }: { job: ActiveJob }) {
  const workers = workersState(useStatus().data);
  return (
    <div className="job">
      <div className="job-text">
        {job.state === "running" ? (
          <Running job={job} />
        ) : (
          <span>
            {jobWords(job, workers)}
            {job.state === "paused" &&
              ": every agent reached its usage limit. It resumes by itself."}
          </span>
        )}
      </div>
      <StopJob job={job} />
    </div>
  );
}

function Running({ job }: { job: ActiveJob }) {
  const now = useNow();
  return (
    <>
      <span>{jobWords(job, "busy")}</span>
      {job.startedAt && (
        <span className="muted">
          {duration(now - Date.parse(job.startedAt))}
        </span>
      )}
      {(job.attempt ?? 1) > 1 && (
        <span className="muted">attempt {job.attempt}</span>
      )}
      {job.percent !== null && (
        <progress
          max={100}
          value={job.percent}
          aria-label={`${jobName(job)} progress`}
        />
      )}
    </>
  );
}

/** Asks again for all that a job started or stopped changes. */
function useJobRefresh() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [
        "status",
        "video",
        "videos",
        "topics",
        "references",
        "voice-takes",
        "notifications",
        "events",
      ].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
    );
}

/** Starts a failed or stopped step again, from wherever its video is named. */
export function RetryStep({
  step,
  title,
  className,
}: {
  step: Pick<CurrentStep, "id" | "kind" | "failure">;
  title: string;
  className: string;
}) {
  const api = useApi();
  const refresh = useJobRefresh();
  const { toast } = useUi();
  const name = STEP_LABELS[step.kind].toLowerCase();
  const retry = useMutation({
    mutationFn: () => api.retryStep(step.id),
    onSettled: refresh,
    onSuccess: () => toast({ text: `The ${name} starts again`, detail: title }),
    onError: (error) =>
      toast({
        kind: "error",
        text: `The ${name} did not start again`,
        detail: error.message,
      }),
  });
  const words = step.failure === "cancelled" ? "Start again" : "Try again";
  return (
    <button
      type="button"
      className={className}
      disabled={retry.isPending}
      aria-label={`${words}: the ${name} of ${title}`}
      onClick={() => retry.mutate()}
    >
      {words}
    </button>
  );
}

export function StopJob({
  job,
  small = false,
}: {
  job: ActiveJob;
  /** Only its sign, where the row says enough. */
  small?: boolean;
}) {
  const api = useApi();
  const refresh = useJobRefresh();
  const { confirm, toast } = useUi();
  const name = jobName(job).toLowerCase();
  const again = useMutation({
    mutationFn: async () => {
      if (job.stepId) await api.retryStep(job.stepId);
      else if (job.styleRunId) await api.writeStyle(job.channelId!);
      else if (job.channelId) await api.scanTopics(job.channelId);
    },
    onSettled: refresh,
    onError: (error) =>
      toast({
        kind: "error",
        text: `The ${name} did not start again`,
        detail: error.message,
      }),
  });
  const stop = useMutation({
    mutationFn: async () => {
      if (job.stepId) await api.cancelStep(job.stepId);
      else if (job.scanId) await api.cancelScan(job.scanId);
      else if (job.styleRunId) await api.cancelStyle(job.styleRunId);
      else if (job.takeId) await api.deleteVoiceTake(job.takeId);
    },
    onSettled: refresh,
    onSuccess: () =>
      toast({
        text: `The ${name} is stopped`,
        ...(job.takeId
          ? // It is gone: a new test is as quick to ask for.
            {}
          : {
              detail: job.videoTitle ?? job.channelName ?? "",
              action: { label: "Start again", run: () => again.mutate() },
            }),
      }),
    onError: (error) =>
      toast({
        kind: "error",
        text: `The ${name} did not stop`,
        detail: error.message,
      }),
  });
  if (job.kind === "pictures") return null;
  const ask = async () => {
    const yes = await confirm({
      title: `Stop the ${name}?`,
      body: "What it made so far is lost. You can start it again when you want.",
      confirm: "Yes, stop it",
    });
    if (yes) stop.mutate();
  };
  return (
    <button
      type="button"
      className={small ? "btn ghost sm icon-only" : "btn sm"}
      title={small ? "Stop" : undefined}
      disabled={stop.isPending}
      aria-label={`Stop the ${name}${job.videoTitle ? ` of ${job.videoTitle}` : ""}`}
      onClick={() => void ask()}
    >
      <Icon name="stop" size={small ? 14 : 11} />
      {!small && "Stop"}
    </button>
  );
}
