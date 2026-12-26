import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ClaimedJob, FailRequest } from "@media/schema";
import type { WorkerConfig } from "./config.js";
import {
  JobFailure,
  LastingFailure,
  type HandlerRegistry,
} from "./handlers.js";
import type { Log } from "./log.js";
import { Pulse } from "./pulse.js";
import type { StudioClient } from "./studio-client.js";

export type RunOutcome = "idle" | "completed" | "failed" | "abandoned";

const MAX_DETAIL = 4000;
/** Used when an agent reports a usage limit without a reset time. */
export const DEFAULT_USAGE_LIMIT_PAUSE_MS = 30 * 60 * 1000;

/**
 * The claim loop (TRD §7, ADR-0002): pull a job, run its handler in a private
 * temporary folder while sending heartbeats, report the result. Until V1-26b
 * the worker runs in the owner's account (TRD §10.2, AR-2).
 */
export class Worker {
  constructor(
    private readonly config: WorkerConfig,
    private readonly studio: StudioClient,
    private readonly handlers: HandlerRegistry,
    private readonly log: Log,
    /** Whether a newer version waits on `main` (V12-12); asked between two jobs only. */
    private readonly updateWaits: () => Promise<boolean> = async () => false,
  ) {}

  /** Runs until `signal` aborts or an update waits; the job in progress finishes first. */
  async run(signal: AbortSignal, retryDelayMs = 5_000): Promise<void> {
    this.log("info", "worker started", {
      runtime: this.config.runtime,
      handlers: this.config.handlers,
      ...(this.config.commit && { commit: this.config.commit }),
    });
    while (!signal.aborted) {
      if (await this.updateWaits()) {
        // launchd starts it again, and start.sh updates it first.
        this.log("info", "a new version is on main: restarting to update");
        break;
      }
      try {
        await this.runOnce(signal);
      } catch (error) {
        if (signal.aborted) break; // stopping: the long-poll was cut short on purpose
        // The Studio is unreachable or answered an error: wait, then poll again.
        this.log("warn", "claim loop error", {
          error: (error as Error).message,
        });
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    this.log("info", "worker stopped");
  }

  async runOnce(stop?: AbortSignal): Promise<RunOutcome> {
    const job = await this.studio.claim(stop, {
      runtime: this.config.runtime,
      ...(this.config.commit && { commit: this.config.commit }),
      keepsDrawings: true,
      keepsSounds: true,
      takesRedraw: true,
    });
    if (!job) return "idle";
    return this.execute(job);
  }

  private async execute(job: ClaimedJob): Promise<RunOutcome> {
    const started = Date.now();
    const fields = { jobId: job.id, kind: job.kind, attempt: job.attempt };
    this.log("info", "job started", fields);
    const workdir = await mkdtemp(join(this.config.workdirRoot, "media-job-"));
    await chmod(workdir, 0o700);
    const lost = new AbortController();
    const pulse = new Pulse(this.config.heartbeatMs, async (progress) => {
      try {
        const ours = await this.studio.heartbeat(job.id, progress, job.attempt);
        if (!ours) lost.abort();
      } catch (error) {
        this.log("warn", "heartbeat failed", {
          ...fields,
          error: (error as Error).message,
        });
      }
    });
    try {
      const handler = this.handlers[job.kind];
      if (!handler)
        throw new LastingFailure(
          "worker_setup",
          `this worker has no handler for ${job.kind} jobs`,
        );
      const result = await handler(job, {
        workdir,
        runtime: this.config.runtime,
        signal: lost.signal,
        report: pulse.report,
        agents: job.agents,
        studio: this.studio,
      });
      if (lost.signal.aborted) return this.abandoned(fields);
      await this.studio.complete(job.id, result, job.attempt);
      this.log("info", "job completed", {
        ...fields,
        ms: Date.now() - started,
      });
      return "completed";
    } catch (error) {
      if (lost.signal.aborted) return this.abandoned(fields);
      await this.studio.fail(job.id, failure(error), job.attempt);
      this.log("warn", "job failed", {
        ...fields,
        ms: Date.now() - started,
        error: (error as Error).message,
      });
      return "failed";
    } finally {
      pulse.stop();
      await rm(workdir, { recursive: true, force: true });
    }
  }

  private abandoned(fields: Record<string, unknown>): RunOutcome {
    // The owner cancelled it, or the Studio re-queued it (missed heartbeats) and another attempt owns it now.
    this.log("warn", "job cancelled or taken back by the Studio", fields);
    return "abandoned";
  }
}

function failure(error: unknown): FailRequest {
  const detail = ((error as Error)?.message ?? String(error)).slice(
    0,
    MAX_DETAIL,
  );
  if (!(error instanceof JobFailure)) return { reason: "error", detail };
  if (error.reason === "usage_limit") {
    const retryAt =
      error.retryAt ??
      new Date(Date.now() + DEFAULT_USAGE_LIMIT_PAUSE_MS).toISOString();
    return { reason: "usage_limit", detail, retryAt };
  }
  return {
    reason: error.reason,
    detail,
    ...(error instanceof LastingFailure && { cause: error.lasting }),
  };
}
