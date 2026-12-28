import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  Lane,
  type ClaimedJob,
  type FailRequest,
  type WorkerInfo,
} from "@media/schema";
import type { Awake } from "./awake.js";
import type { WorkerConfig } from "./config.js";
import {
  JobFailure,
  LastingFailure,
  type HandlerRegistry,
} from "./handlers.js";
import { inJob, type Log } from "./log.js";
import { Pulse } from "./pulse.js";
import { NoLanesError, type StudioClient } from "./studio-client.js";

export type RunOutcome = "idle" | "completed" | "failed" | "abandoned";

const MAX_DETAIL = 4000;
/** Used when an agent reports a usage limit without a reset time. */
export const DEFAULT_USAGE_LIMIT_PAUSE_MS = 30 * 60 * 1000;

/** What a claim loop does after one turn. `older`: the Studio has no lanes. */
type Turn = "again" | "end" | "older";

/**
 * The claim loops (TRD §7, ADR-0002, ADR-M17): pull a job, run its handler in a
 * private temporary folder while sending heartbeats, report the result. One
 * loop per place of each lane, so jobs of different lanes run side by side.
 */
export class Worker {
  /** Aborted once no loop may claim again: the worker stops, or updates itself. */
  private readonly closing = new AbortController();

  constructor(
    private readonly config: WorkerConfig,
    private readonly studio: StudioClient,
    private readonly handlers: HandlerRegistry,
    private readonly log: Log,
    /** Whether a newer version waits on `main` (V12-12); every loop asks before it claims. */
    private readonly updateWaits: () => Promise<boolean> = async () => false,
    /** Holds off the Mac's sleep during a job (FR-PL-12). */
    private readonly awake?: Pick<Awake, "during">,
  ) {}

  /** Runs until `signal` aborts or an update waits; the jobs in progress finish first. */
  async run(signal: AbortSignal, retryDelayMs = 5_000): Promise<void> {
    const { runtime, handlers, commit, places } = this.config;
    this.log("info", "worker started", {
      runtime,
      handlers,
      ...(places && { places }),
      ...(commit && { commit }),
    });
    const close = () => this.closing.abort();
    if (signal.aborted) close();
    signal.addEventListener("abort", close, { once: true });
    while (!this.closing.signal.aborted) {
      if (places) await this.sideBySide(places, retryDelayMs);
      // No lanes, here or in the Studio: one job of any kind, with nothing beside it.
      await this.turn(undefined, retryDelayMs);
    }
    signal.removeEventListener("abort", close);
    this.log("info", "worker stopped");
  }

  /** Returns with no job at work: the worker ends, or the Studio turned out to have no lanes. */
  private async sideBySide(
    places: Record<Lane, number>,
    retryDelayMs: number,
  ): Promise<void> {
    let older = false;
    const loop = async (lane: Lane) => {
      while (!older) {
        const next = await this.turn(lane, retryDelayMs);
        if (next === "older") older = true;
        if (next === "end") return;
      }
    };
    await Promise.all(
      Lane.options.flatMap((lane) =>
        Array.from({ length: places[lane] }, () => loop(lane)),
      ),
    );
  }

  /** At most one job. Never throws: what goes wrong in one loop leaves the others alone. */
  private async turn(
    lane: Lane | undefined,
    retryDelayMs: number,
  ): Promise<Turn> {
    const { signal } = this.closing;
    if (await this.mustEnd()) return "end";
    try {
      const job = await this.claim(signal, lane).catch((error: unknown) => {
        // The long-poll was cut short on purpose.
        if (signal.aborted) return undefined;
        throw error;
      });
      if (job) await this.execute(job);
    } catch (error) {
      if (error instanceof NoLanesError) return "older";
      // The Studio is unreachable or answered an error: wait, then poll again.
      this.log("warn", "claim loop error", {
        ...(lane && { lane }),
        error: (error as Error).message,
      });
      if (!signal.aborted)
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    return "again";
  }

  /** The first loop that sees an update ends the long-polls of the others, so that none starts a job. */
  private async mustEnd(): Promise<boolean> {
    const { signal } = this.closing;
    if (!signal.aborted && (await this.updateWaits()) && !signal.aborted) {
      // launchd starts it again, and start.sh updates it first.
      this.log("info", "a new version is on main: restarting to update");
      this.closing.abort();
    }
    return signal.aborted;
  }

  async runOnce(stop?: AbortSignal, lane?: Lane): Promise<RunOutcome> {
    const job = await this.claim(stop, lane);
    return job ? this.execute(job) : "idle";
  }

  private claim(
    stop: AbortSignal | undefined,
    lane: Lane | undefined,
  ): Promise<ClaimedJob | undefined> {
    const info: WorkerInfo = {
      runtime: this.config.runtime,
      ...(this.config.commit && { commit: this.config.commit }),
      keepsDrawings: true,
      keepsSounds: true,
      takesRedraw: true,
      takesCover: true,
      measures: true,
      ...(this.handlers.pictures && { drawsAhead: true }),
      ...(this.handlers.drawing && { drawsApart: true }),
      ...(this.handlers.thumbnail && { makesThumbnails: true }),
    };
    return lane
      ? this.studio.claim(stop, info, lane)
      : this.studio.claim(stop, info);
  }

  private execute(job: ClaimedJob): Promise<RunOutcome> {
    const work = () => inJob(job.id, () => this.perform(job));
    return this.awake ? this.awake.during(work) : work();
  }

  private async perform(job: ClaimedJob): Promise<RunOutcome> {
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
