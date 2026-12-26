import { PgBoss, type Job } from "pg-boss";
import type { JobKind, JobPayload } from "@media/schema";
import {
  jobPriority,
  MAX_AUTOMATIC_RETRIES,
  RETRY_BASE_DELAY_MS,
} from "../domain/index.js";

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
    startAfter?: Date,
  ): Promise<string> {
    const id = await this.boss.send(JOB_QUEUE, payload, {
      priority: jobPriority(kind),
      ...(startAfter && { startAfter }),
    });
    if (!id) throw new Error("pg-boss refused the job");
    return id;
  }

  async fetch(): Promise<QueuedJob | undefined> {
    const [job] = await this.boss.fetch<JobPayload>(JOB_QUEUE, {
      batchSize: 1,
    });
    return job;
  }

  getJob(id: string) {
    return this.boss.getJobById<JobPayload>(JOB_QUEUE, id);
  }

  /** True when the job was active and its heartbeat was refreshed. */
  async touch(id: string): Promise<boolean> {
    return (await this.boss.touch(JOB_QUEUE, id)).affected > 0;
  }

  async complete(id: string): Promise<void> {
    await this.boss.complete(JOB_QUEUE, id);
  }

  /** Ends this attempt as failed: pg-boss retries it, or moves it to FAILED_QUEUE when retries are used up. */
  async fail(id: string, detail: object): Promise<void> {
    await this.boss.fail(JOB_QUEUE, id, detail);
  }

  /** Drops a job the owner cancelled (FR-PL-10): its next heartbeat is refused, and it is not retried. */
  async cancel(id: string): Promise<void> {
    await this.boss.cancel(JOB_QUEUE, id);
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
