/** A frame that takes longer than this after the one before it is worth a line in the log. */
export const GAP_MS = 10_000;

/** Two frames of the film far apart: `frame` is the one that was waited for. */
export interface Gap {
  frame: number;
  seconds: number;
}

export interface PartTimes {
  kept?: boolean;
  frames: [number, number];
  seconds: number;
  /** Until the first frame: the browser starts and the page loads. */
  firstFrame: number | null;
  /** The frames that were drawn; fewer than asked when it failed. */
  drawn: number;
}

/** Where the time of one render went, whether it worked or not. In seconds. */
export interface RenderTimes {
  /** How busy the computer was at the start (its load average over a minute). */
  load: number;
  open: number;
  parts: PartTimes[];
  join: number | null;
  gaps: Gap[];
}

export type Clock = () => number;

export const seconds = (ms: number) => Math.round(ms / 100) / 10;

/** Seconds since it was started, each time it is asked. */
export function stopwatch(clock: Clock = Date.now): () => number {
  const start = clock();
  return () => seconds(clock() - start);
}

/** Follows the frames of one part as they are drawn. */
export class PartWatch {
  private readonly start: number;
  private last: number;
  private drawn = 0;
  private firstFrame: number | null = null;
  readonly gaps: Gap[] = [];

  constructor(
    private readonly frames: [number, number],
    private readonly clock: Clock = Date.now,
  ) {
    this.start = clock();
    this.last = this.start;
  }

  /** `drawn` frames of the part exist now. */
  progress(drawn: number): void {
    if (drawn <= this.drawn) return;
    this.waited();
    this.firstFrame ??= seconds(this.clock() - this.start);
    this.drawn = drawn;
    this.last = this.clock();
  }

  /** The part is over; when frames are missing, the wait for the next one counts too. */
  end(): PartTimes {
    if (this.drawn < this.frames[1] - this.frames[0] + 1) this.waited();
    return {
      frames: this.frames,
      seconds: seconds(this.clock() - this.start),
      firstFrame: this.firstFrame,
      drawn: this.drawn,
    };
  }

  private waited(): void {
    const ms = this.clock() - this.last;
    if (ms > GAP_MS)
      this.gaps.push({
        frame: this.frames[0] + this.drawn,
        seconds: seconds(ms),
      });
  }
}
