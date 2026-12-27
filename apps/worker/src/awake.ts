import { spawn } from "node:child_process";
import type { Log } from "./log.js";

// A Mac that is left alone goes to sleep, and what is being made stops
// (FR-PL-12). `caffeinate -i` holds that off while it runs, for any user and
// without changing a setting. A closed lid still puts the Mac to sleep.

/** After a job, until the next one is there: the next step's, or this one's second try (TRD §6). */
export const AWAKE_AFTER_JOB_MS = 3 * 60 * 1000;
/** The most a Studio can ask for: its 12 hours, and a clock that is not quite the same. */
export const MAX_AWAKE_MS = 13 * 60 * 60 * 1000;
/** One that ended by itself is not started again sooner. */
const AGAIN_AFTER_MS = 60_000;

/** Starts to hold off sleep; `ended` is told once if that ends, or never started. */
export type Hold = (ended: (why: string) => void) => { release: () => void };

/** `-w`: it ends with this process, however that ends. */
export const caffeinate =
  (pid = process.pid, command = "/usr/bin/caffeinate"): Hold =>
  (ended) => {
    const child = spawn(command, ["-i", "-w", String(pid)], {
      stdio: "ignore",
    });
    child.once("error", (error) => ended(error.message));
    child.once("exit", (code, signal) => ended(`exit ${code ?? signal}`));
    child.unref();
    return { release: () => void child.kill() };
  };

/** Holds off sleep while a job runs, and until the instant the Studio named; one hold at most. */
export class Awake {
  private jobs = 0;
  private afterJob = 0;
  private asked = 0;
  private held: { release: () => void } | undefined;
  private notBefore = 0;
  private warned = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    /** Undefined where nothing can hold off sleep: anything but macOS. */
    private readonly hold: Hold | undefined,
    private readonly log: Log,
  ) {}

  /** Around a job: it never fails for this. */
  async during<T>(job: () => Promise<T>): Promise<T> {
    this.jobs += 1;
    this.check();
    try {
      return await job();
    } finally {
      this.jobs -= 1;
      this.afterJob = Date.now() + AWAKE_AFTER_JOB_MS;
      this.check();
    }
  }

  /** What the Studio said with its last answer to a claim; nothing: no video waits for its hour. */
  readonly until = (instant: string | null): void => {
    const at = instant ? Date.parse(instant) : 0;
    this.asked = Math.min(at || 0, Date.now() + MAX_AWAKE_MS);
    this.check();
  };

  /** The worker stops. */
  stop(): void {
    this.jobs = this.afterJob = this.asked = 0;
    this.check();
  }

  private check(): void {
    if (!this.hold) return;
    clearTimeout(this.timer);
    const now = Date.now();
    const end = Math.max(this.afterJob, this.asked);
    if (this.jobs === 0 && end <= now) {
      const held = this.held;
      this.held = undefined;
      held?.release();
      return;
    }
    if (this.jobs === 0) {
      this.timer = setTimeout(() => this.check(), end - now);
      this.timer.unref();
    }
    if (!this.held && now >= this.notBefore) this.start(this.hold);
  }

  private start(hold: Hold): void {
    let over = false;
    const failed = (why: string) => {
      over = true;
      // Released on purpose, or replaced since.
      if (mine && this.held !== mine) return;
      this.held = undefined;
      this.notBefore = Date.now() + AGAIN_AFTER_MS;
      if (!this.warned)
        this.log("warn", "the Mac is not kept awake", { error: why });
      this.warned = true;
    };
    let mine: ReturnType<Hold> | undefined;
    try {
      mine = hold(failed);
      if (!over) this.held = mine;
    } catch (error) {
      failed((error as Error).message);
    }
  }
}
