import type { Repair } from "./service.js";

/** A start that failed for a moment works again soon; the repair pass tries the rest. */
export const TRY_AGAIN_MS: readonly number[] = [2_000, 10_000, 30_000];

/**
 * Tries again to start the next step of a video whose start failed (TRD §6),
 * instead of leaving it to the repair pass, which comes every few minutes. A
 * video is tried a few times and then left to that pass: what is wrong may
 * last. Nothing is lost when the Studio stops here, as the pass looks at every
 * video.
 */
export class TrySoon {
  private readonly waiting = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly repair: (videoId: string) => Promise<readonly Repair[]>,
    /** What an attempt did, for the log. */
    private readonly say: (found: Repair) => void,
    private readonly after: readonly number[] = TRY_AGAIN_MS,
  ) {}

  /** The video's next step did not start. One that is already waiting keeps its turn. */
  video(videoId: string): void {
    if (!this.waiting.has(videoId)) this.plan(videoId, 0);
  }

  /** No attempt starts any more; waits for those under way. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    await Promise.all(this.running);
  }

  private plan(videoId: string, attempt: number): void {
    const ms = this.after[attempt];
    if (ms === undefined || this.stopped) {
      this.waiting.delete(videoId);
      return;
    }
    const timer = setTimeout(() => {
      const run = this.attempt(videoId, attempt).finally(() =>
        this.running.delete(run),
      );
      this.running.add(run);
    }, ms);
    timer.unref();
    this.waiting.set(videoId, timer);
  }

  private async attempt(videoId: string, attempt: number): Promise<void> {
    // No answer, as when the database is away, is a failure like the others.
    const found = await this.repair(videoId).catch(() => undefined);
    for (const repair of found ?? []) this.say(repair);
    if (!found || found.some((repair) => "problem" in repair))
      this.plan(videoId, attempt + 1);
    else this.waiting.delete(videoId);
  }
}
