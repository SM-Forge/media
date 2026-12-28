import type { WorkerLogins } from "@media/schema";
import type { Log } from "./log.js";

/** Someone may sign in, or out, while the worker runs. */
export const LOGINS_EVERY_MS = 60_000;

/** Asks one AI's program; undefined: it cannot tell. */
export type LoginCheck = () => Promise<boolean | undefined>;

/**
 * Which AIs this worker has the login of (POC-7). Said with every claim, so the
 * Studio knows whose limits it can read; only yes or no, never the account.
 */
export class Logins {
  private known: WorkerLogins = {};
  private busy = false;

  constructor(
    private readonly checks: Record<keyof WorkerLogins, LoginCheck>,
    private readonly log: Log,
  ) {}

  /** As last checked; one that never could be told is left out. */
  readonly now = (): WorkerLogins => ({ ...this.known });

  async check(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await Promise.all(
        (["claude-cli", "codex-cli"] as const).map(async (agent) => {
          const has = await this.checks[agent]().catch(() => undefined);
          // A check with no answer keeps what was known.
          if (has === undefined || has === this.known[agent]) return;
          this.known[agent] = has;
          this.log("info", "AI login", {
            agent,
            login: has ? "found" : "not found",
          });
        }),
      );
    } finally {
      this.busy = false;
    }
  }

  /** Checks again and again, until the returned stop is called. */
  watch(everyMs = LOGINS_EVERY_MS): () => void {
    const timer = setInterval(() => void this.check(), everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }
}
