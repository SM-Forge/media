import { fromDrizzle, PgBoss, type Job, type JobWithMetadata } from "pg-boss";
import type { JobKind, JobPayload } from "@media/schema";
import { sql, type SQL } from "drizzle-orm";
import {
  jobPriority,
  MAX_AUTOMATIC_RETRIES,
  RETRY_BASE_DELAY_MS,
} from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";

/** All worker jobs share one queue; the step row says which kind a job is. */
export const JOB_QUEUE = "media-jobs";
/** Jobs that used up their retries land here; the Studio marks their step failed. */
export const FAILED_QUEUE = "media-jobs-failed";

export interface QueueTiming {
  /** TRD §4.2: missing heartbeats for 2 min → the job is re-queued. */
  heartbeatSeconds: number;
  /** pg-boss checks heartbeats and retries this often. */
  monitorIntervalSeconds: number;
  /** Upper bound for one attempt, heartbeats or not (a long render must fit). */
  expireInSeconds: number;
  /** First retry delay; pg-boss doubles it for each retry (TRD §6 backoff). */
  retryDelaySeconds: number;
}

export const DEFAULT_TIMING: QueueTiming = {
  heartbeatSeconds: 120,
  monitorIntervalSeconds: 30,
  expireInSeconds: 3 * 60 * 60,
  retryDelaySeconds: RETRY_BASE_DELAY_MS / 1000,
};

export type QueuedJob = Job<JobPayload>;

/** A job in one of these states will still do something by itself. */
const LIVE: readonly JobWithMetadata["state"][] = [
  "created",
  "retry",
  "active",
];

/**
 * Has pg-boss write in the caller's transaction, so that a job and the state
 * it belongs to are saved together or not at all (TRD §6).
 */
const inside = (tx: Tx | undefined) => (tx ? { db: fromDrizzle(tx, sql) } : {});

/** pg-boss behind the few calls the Studio needs. It lives in the Studio's database (schema `pgboss`). */
export class JobQueue {
  readonly boss: PgBoss;

  constructor(
    databaseUrl: string,
    readonly timing: QueueTiming = DEFAULT_TIMING,
  ) {
    this.boss = new PgBoss({
      connectionString: databaseUrl,
      max: 3,
      monitorIntervalSeconds: timing.monitorIntervalSeconds,
      superviseIntervalSeconds: timing.monitorIntervalSeconds,
    });
  }

  async start(): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(FAILED_QUEUE);
    await this.boss.createQueue(JOB_QUEUE, {
      heartbeatSeconds: this.timing.heartbeatSeconds,
      expireInSeconds: this.timing.expireInSeconds,
      // TRD §6: 2 automatic retries with exponential backoff, then failed.
      retryLimit: MAX_AUTOMATIC_RETRIES,
      retryDelay: this.timing.retryDelaySeconds,
      retryBackoff: true,
      deadLetter: FAILED_QUEUE,
    });
  }

  stop(): Promise<void> {
    return this.boss.stop({ graceful: true, timeout: 10_000 });
  }

  /** `kind` says the job's place in the queue; a retry of pg-boss keeps it. */
  async send(
    payload: JobPayload,
    kind: JobKind,
    { startAfter, tx }: { startAfter?: Date | undefined; tx?: Tx } = {},
  ): Promise<string> {
    const id = await this.boss.send(JOB_QUEUE, payload, {
      priority: jobPriority(kind),
      // A failure leaves the work to the final, including a lost heartbeat.
      ...(kind === "pictures" && { retryLimit: 0 }),
      ...(startAfter && { startAfter }),
      ...inside(tx),
    });
    if (!id) throw new Error("pg-boss refused the job");
    return id;
  }

  /** The first waiting job, by priority and then by age, whose group is none of `ignoreGroups`. */
  async fetch(tx: Tx, ignoreGroups: string[]): Promise<QueuedJob | undefined> {
    const [job] = await this.boss.fetch<JobPayload>(JOB_QUEUE, {
      batchSize: 1,
      ignoreGroups,
      ...inside(tx),
    });
    return job;
  }

  getJob(id: string) {
    return this.boss.getJobById<JobPayload>(JOB_QUEUE, id);
  }

  /**
   * Whether a job with this payload waits, is held by a worker, or used up its
   * retries and is about to be reported (`onFailed`). pg-boss moves a job to
   * FAILED_QUEUE in one statement, so looking there last misses none.
   */
  async holds(payload: JobPayload, tx: Tx): Promise<boolean> {
    for (const name of [JOB_QUEUE, FAILED_QUEUE]) {
      const jobs = await this.boss.findJobs(name, {
        data: payload,
        // The answer has a limit, and only the last job can be a live one.
        orderBy: { createdOn: "desc" },
        ...inside(tx),
      });
      if (jobs.some((job) => LIVE.includes(job.state))) return true;
    }
    return false;
  }

  /** Include unclaimed retries and drawings, which may have no run row. */
  stopVideos(tx: Tx, ids: string[]) {
    return this.stopLive(
      tx,
      sql`(data ->> 'picturesFor' = any(${sql.param(ids)}::text[])
        or data ->> 'stepId' in (select id::text from step where video_id = any(${sql.param(ids)}::uuid[])))`,
    );
  }

  /** The same for the jobs of these trend scans and STYLE.md runs. */
  stopRuns(tx: Tx, ids: string[]) {
    return this.stopLive(
      tx,
      sql`coalesce(data ->> 'scanId', data ->> 'styleRunId') = any(${sql.param(ids)}::text[])`,
    );
  }

  private async stopLive(tx: Tx, which: SQL): Promise<void> {
    const live = () =>
      tx.execute<{ id: string }>(sql`
      select id from pgboss.job where name = ${JOB_QUEUE}
      and state in ('created','retry','active')
      and ${which}
      order by id for update`);
    // An expiry in flight can replace the active row with a retry while
    // we wait on it (as in isAttempt). Re-read under a fresh snapshot.
    await live();
    for (const job of (await live()).rows) await this.cancel(job.id, tx);
  }

  /** The video is locked. A final replaces only work that hasn't started. */
  async pictures(tx: Tx, videoId: string, waitingOnly: boolean) {
    return (
      await tx.execute<{ id: string }>(sql`
      select id from pgboss.job where name = ${JOB_QUEUE}
        and data ->> 'picturesFor' = ${videoId}
        and (state in ('created','retry') or (state = 'active' and not ${waitingOnly}))
      for update`)
    ).rows;
  }

  /** True when the job was active and its heartbeat was refreshed. */
  async touch(id: string, tx?: Tx): Promise<boolean> {
    return (await this.boss.touch(JOB_QUEUE, id, inside(tx))).affected > 0;
  }

  /**
   * Whether `attempt` is the job's current one, counted as at the claim. The
   * job's row stays locked until `tx` ends, so no claim, expiry or retry moves
   * it meanwhile. Whoever also locks a step, scan, take or run locks that first.
   */
  async isAttempt(id: string, attempt: number, tx: Tx): Promise<boolean> {
    const find = async () =>
      (
        await tx.execute<{ retry_count: number }>(
          sql`select retry_count from pgboss.job where name = ${JOB_QUEUE} and id = ${id} for update`,
        )
      ).rows[0];
    // pg-boss ends an attempt by deleting the row and inserting it again. Who
    // waited for that finds no row, and the new one only when it asks again.
    const job = (await find()) ?? (await find());
    return job !== undefined && job.retry_count + 1 === attempt;
  }

  /** Ends a job a worker has; with `waiting`, also one that waits for its retry. */
  async complete(
    id: string,
    { tx, waiting = false }: { tx?: Tx; waiting?: boolean } = {},
  ): Promise<void> {
    await this.boss.complete(JOB_QUEUE, id, undefined, {
      ...inside(tx),
      includeQueued: waiting,
    });
  }

  /** Ends this attempt as failed: pg-boss retries it, or moves it to FAILED_QUEUE when retries are used up. */
  async fail(id: string, detail: object, tx?: Tx): Promise<void> {
    await this.boss.fail(JOB_QUEUE, id, detail, inside(tx));
  }

  /** Drops a job the owner cancelled (FR-PL-10): its next heartbeat is refused, and it is not retried. */
  async cancel(id: string, tx?: Tx): Promise<void> {
    await this.boss.cancel(JOB_QUEUE, id, inside(tx));
  }

  /** Runs `handler` on a cron schedule (pg-boss keeps one run per tick across Studio pods). */
  async schedule(
    name: string,
    cron: string,
    handler: () => Promise<void>,
  ): Promise<void> {
    await this.boss.createQueue(name);
    await this.boss.schedule(name, cron);
    await this.boss.work(name, async () => {
      await handler();
    });
  }

  /** Runs `handler` for each job that used up its retries. */
  async onFailed(
    handler: (payload: JobPayload) => Promise<void>,
  ): Promise<void> {
    await this.boss.work<JobPayload>(
      FAILED_QUEUE,
      { pollingIntervalSeconds: this.timing.monitorIntervalSeconds },
      async (jobs) => {
        for (const job of jobs) await handler(job.data);
      },
    );
  }
}
