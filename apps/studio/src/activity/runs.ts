import { isStepOn } from "@media/schema";
import type {
  ActiveJob,
  JobKind,
  JobProgress,
  StepKind,
  StudioStatus,
  StyleRunStatus,
  TrendScanStatus,
  VoiceTakeStatus,
  WorkerInfo,
  WorkerStatus,
} from "@media/schema";
import { and, asc, desc, eq, gt, inArray, isNotNull, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  channel,
  event,
  jobRun,
  step,
  styleRun,
  trendScan,
  video,
  voiceTake,
  worker,
} from "../db/schema.js";
import { jobPriority } from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";

/** A worker asks for a job at least every 30 s, and sends heartbeats during one. */
export const OFFLINE_AFTER_MS = 90_000;
/** TRD §4.2: after this long without a heartbeat the job goes back to the queue. */
const RUN_LOST_AFTER_MS = 120_000;
/** Workers not heard from for this long are no longer listed. */
const FORGET_WORKER_AFTER_MS = 7 * 86_400_000;

/** A worker from before v1.2 does not say what it is. */
const UNKNOWN_WORKER = "unknown";
export const workerId = (info: WorkerInfo | undefined): string =>
  info?.runtime ?? UNKNOWN_WORKER;

type Subject =
  | { jobId: string }
  | { stepId: string }
  | { scanId: string }
  | { takeId: string }
  | { styleRunId: string };
function about(s: Subject) {
  if ("jobId" in s) return eq(jobRun.jobId, s.jobId);
  if ("stepId" in s) return eq(jobRun.stepId, s.stepId);
  if ("scanId" in s) return eq(jobRun.scanId, s.scanId);
  if ("takeId" in s) return eq(jobRun.takeId, s.takeId);
  return eq(jobRun.styleRunId, s.styleRunId);
}

export async function workerSeen(
  db: Db,
  info: WorkerInfo | undefined,
): Promise<void> {
  const seen = {
    runtime: info?.runtime ?? null,
    commit: info?.commit ?? null,
    lastSeenAt: new Date(),
  };
  await db
    .insert(worker)
    .values({ id: workerId(info), ...seen })
    .onConflictDoUpdate({ target: worker.id, set: seen });
}

/** A worker takes the job: it replaces any earlier attempt. A drawing leaves the others of its step alone. */
export async function startRun(
  tx: Tx,
  run: Exclude<Subject, { jobId: string }> & {
    jobId: string;
    kind: JobKind;
    workerId: string;
    attempt: number;
  },
): Promise<void> {
  const now = new Date();
  const { jobId, kind, workerId: by, attempt, ...subject } = run;
  await tx
    .delete(jobRun)
    .where(
      kind === "drawing"
        ? about({ jobId })
        : or(about({ jobId }), about(subject)),
    );
  await tx.insert(jobRun).values({
    ...subject,
    jobId,
    kind,
    workerId: by,
    attempt,
    startedAt: now,
    seenAt: now,
  });
}

/** A heartbeat: the job and its worker are alive; `progress` when the worker says it. */
export async function runSeen(
  db: Db,
  jobId: string,
  progress: JobProgress | undefined,
  /** A later attempt's run is not an earlier one's to write. */
  attempt?: number,
): Promise<void> {
  const now = new Date();
  const [run] = await db
    .update(jobRun)
    .set({
      seenAt: now,
      ...(progress && {
        phase: progress.phase,
        percent: progress.percent ?? null,
        site: progress.site ?? null,
        pages: progress.pages ?? null,
        // The agent that wrote the output stays known through the later phases.
        ...(progress.agent && {
          agent: progress.agent,
          tookOverFrom: progress.tookOverFrom ?? null,
        }),
      }),
    })
    .where(
      and(
        eq(jobRun.jobId, jobId),
        attempt === undefined ? undefined : eq(jobRun.attempt, attempt),
      ),
    )
    .returning({ workerId: jobRun.workerId });
  if (run)
    await db
      .update(worker)
      .set({ lastSeenAt: now })
      .where(eq(worker.id, run.workerId));
}

/** Every attempt at work on it is over. Answers what they were, for a cancel. */
export const endRuns = (tx: Tx | Db, subject: Subject) =>
  tx.delete(jobRun).where(about(subject)).returning({
    jobId: jobRun.jobId,
    agent: jobRun.agent,
    attempt: jobRun.attempt,
  });

/** The same for what has one job at a time, for the event. */
export async function endRun(tx: Tx | Db, subject: Subject) {
  const [run] = await endRuns(tx, subject);
  return run;
}

/** A finished scan has none of these. */
export const ACTIVE_SCAN: TrendScanStatus[] = [
  "queued",
  "running",
  "paused_usage_limit",
];
/** Nor has a finished STYLE.md. */
export const ACTIVE_STYLE: StyleRunStatus[] = [
  "queued",
  "running",
  "paused_usage_limit",
];
/** A finished test take has none of these. */
export const ACTIVE_TAKE: VoiceTakeStatus[] = ["queued", "running"];

type RunRow = typeof jobRun.$inferSelect;

const isLost = (run: RunRow | null, now: number): boolean =>
  !run || now - run.seenAt.getTime() >= RUN_LOST_AFTER_MS;

/** The state of a job and what its worker says; a lost run counts as queued. */
function live(run: RunRow | null, paused: boolean, now: number) {
  const running = !paused && run && !isLost(run, now) ? run : undefined;
  const state: ActiveJob["state"] = paused
    ? "paused"
    : running
      ? "running"
      : "queued";
  return {
    state,
    attempt: running?.attempt ?? null,
    startedAt: running?.startedAt.toISOString() ?? null,
    phase: running?.phase ?? null,
    percent: running?.percent ?? null,
    agent: running?.agent ?? null,
    site: running?.site ?? null,
    pages: running?.pages ?? null,
    tookOverFrom: running?.tookOverFrom ?? null,
  };
}

/** What a job is about: each kind fills in its own. */
const NO_SUBJECT = {
  channelId: null,
  channelName: null,
  videoId: null,
  videoTitle: null,
  stepId: null,
  stepVersion: null,
  scanId: null,
  takeId: null,
  styleRunId: null,
  retryAt: null,
};

/** `GET /api/status`: the workers, and every job that has not finished (FR-UI-3, FR-PL-10). */
export async function studioStatus(
  db: Db,
  now = Date.now(),
): Promise<StudioStatus> {
  const steps = await db
    .select({
      step: {
        id: step.id,
        kind: step.kind,
        version: step.version,
        status: step.status,
      },
      video: { id: video.id, title: video.title },
      channel: { id: channel.id, name: channel.name },
      run: jobRun,
    })
    .from(step)
    .innerJoin(video, eq(video.id, step.videoId))
    .innerJoin(channel, eq(channel.id, video.channelId))
    .leftJoin(jobRun, eq(jobRun.stepId, step.id))
    .where(
      and(
        // A finished one may get another thumbnail (V12-99).
        inArray(video.status, ["in_progress", "done"]),
        or(
          inArray(step.status, ["pending", "running", "paused_usage_limit"]),
          eq(jobRun.kind, "pictures"),
        ),
      ),
    )
    .orderBy(asc(step.createdAt), asc(step.id), asc(jobRun.startedAt));
  const scans = await db
    .select({
      scan: { id: trendScan.id, status: trendScan.status },
      channel: { id: channel.id, name: channel.name },
      run: jobRun,
    })
    .from(trendScan)
    .innerJoin(channel, eq(channel.id, trendScan.channelId))
    .leftJoin(jobRun, eq(jobRun.scanId, trendScan.id))
    .where(inArray(trendScan.status, ACTIVE_SCAN))
    .orderBy(asc(trendScan.createdAt));
  const takes = await db
    .select({ id: voiceTake.id, run: jobRun })
    .from(voiceTake)
    .leftJoin(jobRun, eq(jobRun.takeId, voiceTake.id))
    .where(inArray(voiceTake.status, ACTIVE_TAKE))
    .orderBy(asc(voiceTake.createdAt));
  const styles = await db
    .select({
      style: { id: styleRun.id, status: styleRun.status },
      channel: { id: channel.id, name: channel.name },
      run: jobRun,
    })
    .from(styleRun)
    .innerJoin(channel, eq(channel.id, styleRun.channelId))
    .leftJoin(jobRun, eq(jobRun.styleRunId, styleRun.id))
    .where(inArray(styleRun.status, ACTIVE_STYLE))
    .orderBy(asc(styleRun.createdAt));
  const jobs: ActiveJob[] = [];
  // The drawings of a storyboard are one job here: what the longest at work does.
  const shown = new Map<string, (typeof steps)[number]>();
  for (const row of steps) {
    // A later Studio left it (V12-99): nothing makes it here.
    if (!isStepOn(row.step.kind)) continue;
    if (row.run?.kind === "pictures") {
      if (!isLost(row.run, now))
        jobs.push({
          ...NO_SUBJECT,
          kind: "pictures",
          channelId: row.channel.id,
          channelName: row.channel.name,
          videoId: row.video.id,
          videoTitle: row.video.title,
          ...live(row.run, false, now),
        });
      continue;
    }
    const before = shown.get(row.step.id);
    if (!before || (isLost(before.run, now) && !isLost(row.run, now)))
      shown.set(row.step.id, row);
  }
  for (const { step: s, video: v, channel: c, run } of shown.values()) {
    const paused = s.status === "paused_usage_limit";
    jobs.push({
      ...NO_SUBJECT,
      kind: s.kind as JobKind,
      channelId: c.id,
      channelName: c.name,
      videoId: v.id,
      videoTitle: v.title,
      stepId: s.id,
      stepVersion: s.version,
      ...live(run, paused, now),
      retryAt: paused ? await resumesAt(db, v.id, s) : null,
    });
  }
  for (const { scan, channel: c, run } of scans)
    jobs.push({
      ...NO_SUBJECT,
      kind: "trend_scan",
      channelId: c.id,
      channelName: c.name,
      scanId: scan.id,
      ...live(run, scan.status === "paused_usage_limit", now),
    });
  for (const { id, run } of takes)
    jobs.push({
      ...NO_SUBJECT,
      kind: "voice_test",
      takeId: id,
      ...live(run, false, now),
    });
  for (const { style, channel: c, run } of styles)
    jobs.push({
      ...NO_SUBJECT,
      kind: "style",
      channelId: c.id,
      channelName: c.name,
      styleRunId: style.id,
      ...live(run, style.status === "paused_usage_limit", now),
    });
  // The queue's order: each list above is oldest first, and the sort keeps that.
  jobs.sort((a, b) => jobPriority(b.kind) - jobPriority(a.kind));
  return {
    workers: await workers(db, now),
    jobs,
    ...((await onServer(db)) && { server: true as const }),
  };
}

/** The last time a step reached the usage limit; the ids may be columns of an outer query. */
export const lastLimit = (
  db: Db | Tx,
  videoId: string | typeof step.videoId,
  s: {
    kind: StepKind | typeof step.kind;
    version: number | typeof step.version;
  },
) =>
  db
    .select({ data: event.data })
    .from(event)
    .where(
      and(
        eq(event.type, "usage_limit"),
        eq(event.videoId, videoId),
        eq(event.stepKind, s.kind),
        eq(event.stepVersion, s.version),
      ),
    )
    .orderBy(desc(event.id))
    .limit(1);

/** When a paused step comes back: the usage-limit event says it. */
export async function resumesAt(
  db: Db | Tx,
  videoId: string,
  s: { kind: StepKind; version: number },
): Promise<string | null> {
  const [limit] = await lastLimit(db, videoId, s);
  return limit?.data.retryAt ?? null;
}

/**
 * Whether the worker last heard from is a server (POC-7): then no text asks
 * anyone to keep a Mac awake. With none ever seen, it is taken to be a Mac.
 */
export async function onServer(db: Db): Promise<boolean> {
  const [last] = await db
    .select({ runtime: worker.runtime })
    .from(worker)
    .where(isNotNull(worker.runtime))
    .orderBy(desc(worker.lastSeenAt))
    .limit(1);
  return last?.runtime === "linux-cpu";
}

async function workers(db: Db, now: number): Promise<WorkerStatus[]> {
  const rows = await db
    .select()
    .from(worker)
    .where(gt(worker.lastSeenAt, new Date(now - FORGET_WORKER_AFTER_MS)))
    .orderBy(desc(worker.lastSeenAt));
  const busy = new Set(
    (
      await db
        .select({ id: jobRun.workerId })
        .from(jobRun)
        .where(gt(jobRun.seenAt, new Date(now - RUN_LOST_AFTER_MS)))
    ).map((r) => r.id),
  );
  return rows.map((w) => ({
    id: w.id,
    runtime: w.runtime,
    commit: w.commit,
    state:
      now - w.lastSeenAt.getTime() > OFFLINE_AFTER_MS
        ? "offline"
        : busy.has(w.id)
          ? "busy"
          : "idle",
    lastSeenAt: w.lastSeenAt.toISOString(),
  }));
}
