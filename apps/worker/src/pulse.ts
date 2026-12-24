import type { JobProgress } from "@media/schema";

/** The render reports every frame; the Studio needs a new percentage only this often. */
const PERCENT_EVERY_MS = 2_000;

/**
 * A job's heartbeats, with what it is doing (TRD §4.2, FR-PL-10): one every
 * `everyMs`, and one at once when the phase, the agent or the page changes. They are
 * sent one at a time, so an older report never replaces a newer one.
 */
export class Pulse {
  private progress: JobProgress | undefined;
  private sending = false;
  private again = false;
  private sentAt = 0;
  private readonly timer: NodeJS.Timeout;

  constructor(
    everyMs: number,
    /** Sends one heartbeat; it handles its own errors. */
    private readonly send: (progress: JobProgress | undefined) => Promise<void>,
  ) {
    this.timer = setInterval(() => void this.beat(), everyMs);
  }

  readonly report = (next: JobProgress): void => {
    const last = this.progress;
    this.progress = next;
    if (
      last?.phase !== next.phase ||
      last.agent !== next.agent ||
      last.site !== next.site ||
      last.pages !== next.pages ||
      Date.now() - this.sentAt >= PERCENT_EVERY_MS
    )
      void this.beat();
  };

  stop(): void {
    clearInterval(this.timer);
    this.again = false;
  }

  private async beat(): Promise<void> {
    if (this.sending) {
      this.again = true;
      return;
    }
    this.sending = true;
    do {
      this.again = false;
      this.sentAt = Date.now();
      await this.send(this.progress);
    } while (this.again);
    this.sending = false;
  }
}
