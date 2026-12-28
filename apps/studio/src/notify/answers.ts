import type { NotifyLog } from "./notifications.js";
import type { Bot, Press } from "./telegram.js";

// Asks Telegram for the owner's presses (PRD FR-NT-3, ADR-M21). An update is done,
// for Telegram, once the next question names a later one: a Studio that stops in
// between gets it again, and the state of the post says that it was followed.

/** How long Telegram keeps a question open when there is nothing. */
const WAIT_S = 25;
/** Heard this recently, nothing older can be waiting. */
const FRESH_MS = 40_000;
/** How long posting waits for the answers after a sleep. Telegram may be down. */
const CATCH_UP_MS = 8_000;
const MAX_PAUSE_MS = 60_000;
/** Refused this often in a row, it is no hiccup: posting does not wait for it. */
const REFUSED = 3;
/** An answer that fails this often is left out, or none after it would be heard. */
const TRIES = 3;
/** Telegram gives at most this many at once. */
const FULL = 100;

export interface AnswersOptions {
  bot: Pick<Bot, "updates">;
  /** `together`: all that came at once. `waitedMs`: how long they can have waited at most. */
  handle: (
    press: Press,
    more: { together: readonly Press[]; waitedMs: number },
  ) => Promise<void>;
  /** When Telegram last answered, over restarts. */
  heard: {
    read(): Promise<number | undefined>;
    write(at: number): Promise<void>;
  };
  log: NotifyLog;
  now?: () => number;
}

export class TelegramAnswers {
  private readonly now: () => number;
  private offset: number | undefined;
  private heardAt: number | undefined;
  /** In this process: before that, the waiting ones were not asked for. */
  private askedAt = -Infinity;
  private failures = 0;
  private refusals = 0;
  private readonly tries = new Map<number, number>();
  private hurry = false;
  private stopped = false;
  private asking: AbortController | undefined;
  private wake: () => void = () => {};
  private waiting: (() => void)[] = [];
  private loop: Promise<void> | undefined;

  constructor(private readonly o: AnswersOptions) {
    this.now = o.now ?? Date.now;
  }

  start(): void {
    this.loop ??= this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.asking?.abort();
    this.wake();
    await this.loop;
  }

  /**
   * Before anything goes out: a Stop that was pressed while the Studio was away
   * comes first. Returns at once in normal running, and after some seconds
   * whatever happens: Telegram being down stops no post.
   */
  async caughtUp(limitMs = CATCH_UP_MS): Promise<void> {
    if (!this.loop || this.stopped) return;
    const age = this.now() - this.askedAt;
    if ((age >= 0 && age < FRESH_MS) || this.refusals >= REFUSED) return;
    // The open question may hang on a connection from before the sleep.
    if (!this.hurry) this.asking?.abort();
    this.hurry = true;
    this.failures = 0;
    this.wake();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      new Promise<void>((resolve) => this.waiting.push(resolve)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
    clearTimeout(timer);
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const ok = await this.round().catch(() => {
        this.o.log.warn({}, "telegram answers: tried again");
        return false;
      });
      if (ok) this.failures = 0;
      else if (!this.stopped) await this.pause();
    }
    this.release();
  }

  /** False: to be asked again after a pause. */
  private async round(): Promise<boolean> {
    this.heardAt ??= await this.o.heard.read();
    this.asking = new AbortController();
    const said = await this.o.bot.updates(
      this.offset,
      this.hurry ? 0 : WAIT_S,
      this.asking.signal,
    );
    if (!said.ok) {
      // Aborted to ask again at once.
      if (this.asking.signal.aborted) return true;
      this.refused(said.status);
      return false;
    }
    this.refusals = 0;
    const now = this.now();
    const waitedMs = now - (this.heardAt ?? -Infinity);
    const together = said.result.flatMap((u) => u.press ?? []);
    for (const { id, press } of said.result) {
      if (press) await this.follow(id, press, { together, waitedMs });
      this.offset = id + 1;
    }
    if (said.result.length >= FULL) return true;
    this.askedAt = this.now();
    this.hurry = false;
    this.release();
    if (this.heardAt === undefined || now - this.heardAt >= FRESH_MS)
      await this.o.heard.write(now);
    this.heardAt = now;
    return true;
  }

  private async follow(
    id: number,
    press: Press,
    more: { together: readonly Press[]; waitedMs: number },
  ): Promise<void> {
    try {
      await this.o.handle(press, more);
    } catch (error) {
      const tries = (this.tries.get(id) ?? 0) + 1;
      this.tries.set(id, tries);
      if (tries < TRIES) throw error;
      this.o.log.warn(
        {},
        "telegram answer left out: it failed again and again",
      );
    }
    this.tries.delete(id);
  }

  private refused(status: number): void {
    // 409: another program asks for the same bot, or a webhook is set. It is not
    // taken away from it.
    if (status >= 400 && status < 500 && status !== 429) this.refusals += 1;
    if (this.refusals === REFUSED) {
      this.o.log.warn(
        { status },
        status === 409
          ? "telegram buttons do not work: another program reads the messages of this bot"
          : "telegram buttons do not work: telegram refuses the bot",
      );
      this.release();
    }
  }

  private release(): void {
    for (const done of this.waiting.splice(0)) done();
  }

  private async pause(): Promise<void> {
    const ms = Math.min(1000 * 2 ** this.failures, MAX_PAUSE_MS);
    this.failures += 1;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref();
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.wake = () => {};
  }
}
