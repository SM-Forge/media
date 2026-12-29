import { createHash } from "node:crypto";
import {
  ACCESS_WARN_MS,
  autopilotSettings,
  DEFAULT_SETTINGS,
  lateAfter,
  PostingPlatform,
  type Platform,
  type PostingSettings,
  type YesReason,
} from "@media/schema";
import {
  and,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { autopilots, stateIn } from "../autopilot/settings.js";
import { isQuiet } from "../domain/one-yes.js";
import { markAsked, markTold, type OneYes } from "../autopilot/one-yes.js";
import {
  begunBy,
  standingsIn,
  standingsOf,
  under,
  type PostStanding,
} from "../autopilot/standing.js";
import type { CalendarService } from "../calendar/service.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotStart,
  channel,
  event,
  post,
  postingRun,
  postMessage,
  settings,
  video,
  POST_MESSAGE_KINDS,
  type PostMessageKind,
} from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import { outgoing } from "../posting/outgoing.js";
import {
  isUnsure,
  mayStillPublish,
  PLANNED_STATES,
  postingOf,
  settingsIn,
} from "../posting/planning.js";
import type { NotifyLog } from "./notifications.js";
import {
  accountCard,
  endsCard,
  on,
  outcome,
  phaseNow,
  question,
  readData,
  type Answer,
  type PostRow,
  type Rules,
} from "./post-cards.js";
import type { Bot, Card, Press } from "./telegram.js";

// What the owner is asked and told about posts, and their answers (PRD FR-NT-3,
// ADR-M21). There is one rule for all of it: a message is open as long as what
// it says holds. Each run reads the posts, lets the open messages follow, and
// writes what is missing. A press goes through the calendar like a click there.

/** Every minute: whatever nobody said at once. */
export const POST_MESSAGES_CRON = "* * * * *";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** A yes is asked for this long before the hour: a plan still changes earlier. */
const ASK_MS = DAY;
/** "It is online" is news for this long. */
const NEWS_MS = DAY;
const KEEP_MS = 30 * DAY;
/** A post that changes between the look and the lock is looked at again this often. */
const LOOKS = 3;

type Message = Omit<typeof postMessage.$inferSelect, "kind"> & {
  kind: PostMessageKind;
};
/** Of this class: the Autopilot has its own (`autopilot-messages.ts`). */
const OURS = inArray(postMessage.kind, [...POST_MESSAGE_KINDS]);
const messages = (rows: (typeof postMessage.$inferSelect)[]) =>
  rows as Message[];
/** Something the owner should know now. */
interface Need {
  kind: PostMessageKind;
  about: string;
  at: Date;
  platforms: Platform[];
  seen: Partial<Record<Platform, string>>;
  title: string;
  channelId: string;
  posts: PostRow[];
  /** Night, about a video of the Autopilot: said in the morning. */
  quiet: boolean;
  /** `sign_in` only. */
  state?: "sign_in" | "refused";
  /** `ends` only. */
  ends?: { at: Date; timeZone: string; after: number };
}
interface Now {
  needs: Need[];
  posts: (PostRow & { archivedAt: Date | null; sample: boolean })[];
  accounts: Map<string, { state: string; connectedAt: Date }>;
  at: number;
}
interface Drawn {
  card: Card;
  done: boolean;
}

/** These wait for the owner: turned on again, Telegram asks what is still open. */
const QUESTIONS: readonly PostMessageKind[] = ["yes", "stop", "late"];
const keyOf = (m: { kind: string; about: string; at: Date }) =>
  `${m.kind} ${m.about} ${m.at.getTime()}`;
const changed = () =>
  new ConflictError("This has changed since: nothing was done.");

export interface PostMessagesOptions {
  db: Db;
  calendar: Pick<CalendarService, "act">;
  /** The one yes for a video the Autopilot made. */
  oneYes: Pick<OneYes, "yesTo" | "no">;
  /** Absent: only the notification centre says it. */
  bot?: Bot | undefined;
  manage: (platform: PostingPlatform, ref: string | null) => string | null;
  studioUrl: string;
  log: NotifyLog;
  now?: () => number;
}

export class PostMessages {
  private readonly now: () => number;
  private last: Promise<unknown> = Promise.resolve();
  private next: Promise<ReadonlyMap<string, Card>> | undefined;

  constructor(private readonly o: PostMessagesOptions) {
    this.now = o.now ?? Date.now;
  }

  /**
   * Brings every message in line with the posts. One at a time, or an older look
   * could put the buttons back. Who comes while one waits to start shares it.
   */
  run(): Promise<ReadonlyMap<string, Card>> {
    this.next ??= this.last.then(() => {
      this.next = undefined;
      const running = this.sync();
      this.last = running.catch(() => undefined);
      return running;
    });
    return this.next;
  }

  /** As `run`, for whoever does not wait: posting never waits for Telegram. */
  soon(): void {
    void this.run().catch(() =>
      this.o.log.warn({}, "messages about posts: tried again in a minute"),
    );
  }

  async drain(): Promise<void> {
    await this.next?.catch(() => undefined);
    await this.last;
  }

  private async sync(): Promise<ReadonlyMap<string, Card>> {
    const open = messages(
      await this.o.db
        .select()
        .from(postMessage)
        .where(and(OURS, isNull(postMessage.doneAt))),
    );
    const now = await this.look(open);
    const on = await this.wanted();
    // Before anything is sent: an answer to a question counts from the start.
    await this.asked(now, on);
    const needs = new Map(now.needs.map((n) => [keyOf(n), n]));
    const drawn = open.map((m) => {
      const need = needs.get(keyOf(m));
      const its = need && fits(m, need) ? need : undefined;
      if (its) needs.delete(keyOf(m));
      const { card, done } = this.draw(m, its, now);
      // Another video or one platform more: a new message asks, and this one ends.
      return { m, its, card, done: done || (need !== undefined && !its) };
    });
    const cards = new Map(drawn.map(({ m, card }) => [m.id, card]));

    let reached = true;
    for (const { m, its, card, done } of drawn) {
      if (m.messageId !== null) {
        // Without a bot the message cannot follow, and must not hold up the next.
        if (this.o.bot && !same(m.shown, card)) {
          if (!reached) continue;
          const said = await this.o.bot.edit(m.messageId, card);
          // 400: it says this already, or it was deleted there.
          reached = said.ok || said.status === 400;
          if (!reached) continue;
        }
      } else if (
        its &&
        !its.quiet &&
        on &&
        (!m.muted || QUESTIONS.includes(m.kind))
      ) {
        if (reached) reached = await this.send(m, card, its);
      }
      // Sent, and the Studio stopped before that was written down.
      if (its && m.messageId !== null) await this.told(its);
      await this.keep(m, its, card, done);
    }
    for (const need of needs.values()) {
      if (need.quiet) continue;
      const m = await this.open(need, !on);
      if (!m) continue;
      const { card } = this.draw(m, need, now);
      cards.set(m.id, card);
      if (on && reached) reached = await this.send(m, card, need);
    }
    await this.o.db.delete(postMessage).where(
      and(
        lt(postMessage.doneAt, new Date(now.at - KEEP_MS)),
        // A forgotten Telegram copy can still have a Stop on it.
        notExists(
          this.o.db
            .select({ one: sql`1` })
            .from(autopilotStart)
            .where(eq(sql`${autopilotStart.videoId}::text`, postMessage.about)),
        ),
      ),
    );
    return cards;
  }

  /** The setting turns the messages off; the notification centre has them always. */
  private async wanted(): Promise<boolean> {
    if (!this.o.bot) return false;
    const [s] = await this.o.db
      .select({ on: settings.postReminders })
      .from(settings);
    return s?.on ?? DEFAULT_SETTINGS.postReminders;
  }

  /** The message with the Stop has arrived: a video of the Autopilot may go out now. */
  private async told({ kind, about, at, seen, posts }: Need): Promise<void> {
    if (kind === "stop" && posts.some((p) => p.standing?.is === "will_tell"))
      await markTold(this.o.db, about, { at, seen });
  }

  /** What waits for a yes, in the Inbox at least, or cannot be told: no setting lets it go any more. */
  private async asked({ posts }: Now, on: boolean): Promise<void> {
    const its = new Map<string, Partial<Record<Platform, YesReason>>>();
    for (const p of posts) {
      const { row, standing: s, archivedAt, sample } = p;
      if (!s || s.held || row.postedAt || archivedAt || sample) continue;
      if (row.state === "stopped" || row.state === "hand") continue;
      const why = s.is === "waits" ? s.why : undefined;
      if (!why && (s.is !== "will_tell" || on)) continue;
      its.set(row.videoId, {
        ...its.get(row.videoId),
        [row.platform]: why ?? "not_told",
      });
    }
    for (const [id, asked] of its) await markAsked(this.o.db, id, asked);
  }

  private async send(m: Message, card: Card, its: Need): Promise<boolean> {
    const said = await this.o.bot!.send(card);
    if (said.ok) {
      await this.o.db
        .update(postMessage)
        .set({ messageId: said.result, shown: card, muted: false })
        .where(eq(postMessage.id, m.id));
      await this.told(its);
    } else
      this.o.log.warn(
        { event: m.kind, status: said.status },
        "telegram message not sent, tried again in a minute",
      );
    // Refused for what it says: the others can still go.
    return said.ok || said.status === 400;
  }

  private async keep(
    m: Message,
    its: Need | undefined,
    card: Card,
    done: boolean,
  ): Promise<void> {
    // A question keeps the platforms it was about, for what became of them.
    const platforms = (m.kind === "online" && its?.platforms) || m.platforms;
    const told = m.messageId !== null && !same(m.shown, card);
    if (!told && !done && platforms.length === m.platforms.length) return;
    await this.o.db.transaction(async (tx) => {
      await tx
        .update(postMessage)
        .set({
          ...(told && { shown: card }),
          platforms,
          ...(done && { doneAt: new Date(this.now()) }),
        })
        .where(eq(postMessage.id, m.id));
      if (done) await settle(tx, m);
    });
  }

  /** Undefined: another run was faster, or the one before it is still open. */
  private async open(need: Need, muted: boolean): Promise<Message | undefined> {
    const { kind, about, at, platforms, seen, title, channelId } = need;
    return this.o.db.transaction(async (tx) => {
      const [m] = await tx
        .insert(postMessage)
        .values({ kind, about, at, platforms, seen, title, channelId, muted })
        .onConflictDoNothing()
        .returning()
        .then(messages);
      // The others are recorded where they happen.
      if (m && (kind === "yes" || kind === "stop"))
        await recordEvent(tx, {
          type: "post_asked",
          actor: "system",
          videoId: about,
          data: { platforms, why: kind, plannedAt: at.toISOString() },
        });
      if (m && isAccount(kind))
        await recordEvent(tx, {
          type: "account_problem",
          actor: "system",
          channelId,
          data: { platforms, ...(kind === "ends" && { why: kind }) },
        });
      return m;
    });
  }

  private draw(m: Message, its: Need | undefined, now: Now): Drawn {
    const { studioUrl } = this.o;
    const a = now.accounts.get(m.about);
    const who = { channel: m.title, ...m, platform: m.platforms[0]! };
    if (m.kind === "ends" && (its || (a && !isBroken(a.state))))
      return {
        card: endsCard({ ...who, ends: its?.ends ?? null }, studioUrl),
        done: !its,
      };
    // An access that ended before the owner came: what its account is now.
    if (isAccount(m.kind)) {
      const state = its?.state ?? (a && !isBroken(a.state) ? "well" : "gone");
      return {
        card: accountCard({ ...who, state }, studioUrl),
        done: !its,
      };
    }
    if (its)
      return {
        card: question({ ...m, posts: its.posts }, studioUrl, now.at),
        done: false,
      };
    // What was said stays true; only its news is over.
    if (m.kind === "online" && m.shown) return { card: m.shown, done: true };
    const videoId = videoOf(m);
    const { card, final } = outcome(
      { ...m, posts: now.posts.filter((p) => p.row.videoId === videoId) },
      m.platforms,
      { videoId, title: m.title },
      studioUrl,
      now.at,
    );
    return { card, done: final };
  }

  /** Everything the messages are about, as it is now. */
  private look(open: readonly Message[]): Promise<Now> {
    return this.o.db.transaction(async (tx) => {
      const at = this.now();
      const [s] = await tx
        .select({ stopped: settings.postingStopped })
        .from(settings);
      const all = await postingOf(tx);
      const followed = open.filter((m) => !isAccount(m.kind)).map(videoOf);
      const rows = await tx
        .select({
          row: post,
          title: video.title,
          channel: channel.name,
          channelId: channel.id,
          archivedAt: channel.archivedAt,
          sample: channel.sample,
          list: channel.platforms,
        })
        .from(post)
        .innerJoin(video, eq(video.id, post.videoId))
        .innerJoin(channel, eq(channel.id, video.channelId))
        .where(
          or(
            inArray(post.videoId, [...new Set(followed)]),
            isNotNull(post.stuckAt),
            and(
              isNull(post.postedAt),
              ne(post.state, "hand"),
              ne(post.state, "stopped"),
              or(
                lt(post.plannedAt, new Date(at + ASK_MS)),
                // Nothing of it changes by itself any more: it is asked at once.
                exists(
                  tx
                    .select({ id: autopilotStart.id })
                    .from(autopilotStart)
                    .where(eq(autopilotStart.videoId, post.videoId)),
                ),
              ),
            ),
            and(
              eq(post.remote, "online"),
              gt(post.postedAt, new Date(at - NEWS_MS)),
            ),
          ),
        )
        .orderBy(post.plannedAt, post.videoId);
      const order = (r: (typeof rows)[number]) =>
        PostingPlatform.options.findIndex((p) => p === r.row.platform);
      rows.sort((a, b) => order(a) - order(b));
      const standings = await standingsIn(
        tx,
        rows.map((r) => r.row),
        at,
      );
      const posts = rows.map((r) => ({
        ...r,
        offList: !r.list.includes(r.row.platform),
        ...effective(
          r.row,
          { ...settingsIn(all, r.channelId), stopped: s?.stopped ?? false },
          standings.get(r.row.videoId)?.get(r.row.platform),
        ),
        manage: PostingPlatform.safeParse(r.row.platform).success
          ? this.o.manage(r.row.platform as PostingPlatform, r.row.remoteRef)
          : null,
      }));
      const needs = new Map<string, Need>();
      for (const p of posts) {
        if (p.archivedAt || p.sample) continue;
        for (const kind of needOf(p, at)) {
          // What one press answers is one message; a problem has its own.
          const together = [...QUESTIONS, "online"].includes(kind);
          const need: Need = {
            kind,
            about: together
              ? p.row.videoId
              : `${p.row.videoId}/${p.row.platform}`,
            at: p.row.plannedAt,
            platforms: [],
            seen: {},
            title: p.title,
            channelId: p.channelId,
            posts: [],
            quiet: kind !== "stuck" && (p.standing?.quiet ?? false),
          };
          const its = needs.get(keyOf(need)) ?? need;
          needs.set(keyOf(need), its);
          its.platforms.push(p.row.platform);
          its.posts.push(p);
          if (
            kind === "yes" ||
            kind === "late" ||
            (kind === "stop" && p.standing)
          )
            its.seen[p.row.platform] = await seenNow(tx, p);
        }
      }
      const switched = await autopilots(tx);
      /** Night, on a channel of the Autopilot: said in the morning. */
      const asleep = (channelId: string) => {
        const state = stateIn(switched, channelId);
        return (
          state.on &&
          autopilotSettings(state).quiet &&
          isQuiet(settingsIn(all, channelId).timeZone, at)
        );
      };
      const accounts = await tx
        .select({
          id: account.id,
          platform: account.platform,
          state: account.state,
          connectedAt: account.connectedAt,
          endsAt: account.endsAt,
          closingAt: account.closingAt,
          channelId: account.channelId,
          title: channel.name,
          archivedAt: channel.archivedAt,
          after:
            sql`(select count(*) from ${post} join ${video} on ${video.id} = ${post.videoId}
            where ${video.channelId} = ${account.channelId} and ${post.platform} = ${account.platform}
              and ${inArray(post.state, PLANNED_STATES)} and ${post.postedAt} is null
              and ${post.plannedAt} > ${account.endsAt})`.mapWith(Number),
        })
        .from(account)
        .innerJoin(channel, eq(channel.id, account.channelId));
      for (const a of accounts) {
        const { state, endsAt } = a;
        const ends = endsAt !== null && endsAt.getTime() <= at + ACCESS_WARN_MS;
        if ((isBroken(state) || ends) && !a.closingAt && !a.archivedAt) {
          const need: Need = {
            kind: isBroken(state) ? "sign_in" : "ends",
            // Once for each sign-in: the platform may name the end anew each time.
            about: a.id,
            at: a.connectedAt,
            platforms: [a.platform],
            seen: {},
            title: a.title,
            channelId: a.channelId,
            posts: [],
            quiet: asleep(a.channelId),
            ...(isBroken(state)
              ? { state }
              : {
                  ends: {
                    at: endsAt!,
                    timeZone: settingsIn(all, a.channelId).timeZone,
                    after: a.after,
                  },
                }),
          };
          needs.set(keyOf(need), need);
        }
      }
      return {
        needs: [...needs.values()],
        posts,
        accounts: new Map(accounts.map((a) => [a.id, a])),
        at,
      };
    });
  }

  // The owner's answers.

  /**
   * One press, at most once: what it asks for is checked against what its
   * message was about, under the locks of the calendar. `together`: what came
   * with it, where a Stop wins. `waitedMs`: how old it can be.
   */
  readonly press = async (
    press: Press,
    { together, waitedMs }: { together: readonly Press[]; waitedMs: number },
  ): Promise<void> => {
    const bot = this.o.bot!;
    const read = readData(press.data);
    const [m] = read
      ? messages(
          await this.o.db
            .select()
            .from(postMessage)
            .where(and(OURS, eq(postMessage.id, read.id))),
        )
      : [];
    if (!read || !m) {
      await bot.clear(press.messageId);
      await bot.answer(
        press.id,
        "This message is too old: nothing was done.",
        true,
      );
      return;
    }
    const stops = together.some((p) => {
      const other = readData(p.data);
      return other?.id === m.id && other.answer === "stop";
    });
    // A previous card can still be visible, including one sent before a crash
    // left its Telegram id unknown. Only a Stop can outlive that card.
    const oldStop =
      read.answer === "stop" &&
      !!m.doneAt &&
      !isAccount(m.kind) &&
      !!(await begunBy(this.o.db, videoOf(m)));
    const refused =
      m.doneAt && !oldStop
        ? "This was settled already"
        : read.answer !== "stop" && stops
          ? "You pressed Stop too, and Stop counts"
          : await this.follow(m, read.answer, waitedMs);
    // Sent, and stopped before that was written down.
    if (m.messageId === null && !m.doneAt)
      await this.o.db
        .update(postMessage)
        .set({ messageId: press.messageId })
        .where(eq(postMessage.id, m.id));
    const updated = await this.run();
    const card = oldStop
      ? this.draw(m, undefined, await this.look([m])).card
      : (updated.get(m.id) ??
        (await this.shown(m.id)) ?? { text: "", buttons: [] });
    // Sent twice because an answer got lost: this one is not followed by itself.
    if (m.doneAt || (m.messageId ?? press.messageId) !== press.messageId)
      await bot.edit(press.messageId, card);
    const says = card.text.split("\n")[0]!;
    await bot.answer(
      press.id,
      refused ? `${refused}. Nothing was done. ${says}` : says,
      refused !== undefined ||
        (read.answer === "stop" && !says.startsWith("Stopped: ")),
    );
  };

  private async shown(id: string): Promise<Card | null | undefined> {
    const [m] = await this.o.db
      .select({ shown: postMessage.shown })
      .from(postMessage)
      .where(eq(postMessage.id, id));
    return m?.shown;
  }

  /** Undefined: done. Else why not. */
  private async follow(
    m: Message,
    answer: Answer,
    waitedMs: number,
  ): Promise<string | undefined> {
    const videoId = videoOf(m);
    for (let i = 0; i < LOOKS; i += 1) {
      const now = await this.look([m]);
      const its = now.posts.filter(
        (p) =>
          p.row.videoId === videoId && m.platforms.includes(p.row.platform),
      );
      const [first] = its;
      if (
        answer === "now" &&
        first &&
        waitedMs > lateAfter(0, first.rules.lateHours)
      )
        return "Your answer had to wait while the Studio was away. Press again if you still want it";
      // An old question, or one the list was changed under: only a Stop is
      // about a platform the channel does not post on (FR-PO-12).
      const off =
        answer === "stop"
          ? []
          : its.filter((p) => p.offList && !p.row.postedAt);
      const open = its.filter(
        (p) => !off.includes(p) && canAnswer(answer, m, p, now.at),
      );
      if (open.length === 0 && off.length > 0)
        return `The channel does not post on ${on(off.map((p) => p.row.platform))}`;
      if (open.length === 0)
        return answer === "stop" && first?.standing
          ? "This was settled already"
          : "This has changed since";
      try {
        if (first!.standing && answer !== "now") {
          if (answer === "yes")
            await this.o.oneYes.yesTo(videoId, { at: m.at, seen: m.seen });
          else await this.o.oneYes.no(videoId);
          return undefined;
        }
        const after = await this.o.calendar.act(
          videoId,
          {
            action: answer === "yes" ? "approve" : answer,
            platforms: open.map((p) => p.row.platform),
          },
          (tx, rows, rules) => this.still(tx, m.id, answer, rows, rules),
        );
        // "Now" is its hour from here on: the message goes on with it.
        const moved = after.find((p) => p.platform === open[0]!.row.platform);
        if (answer === "now" && moved)
          await this.o.db
            .update(postMessage)
            .set({ at: new Date(moved.plannedAt) })
            .where(eq(postMessage.id, m.id));
        return undefined;
      } catch (error) {
        // The list was changed after the look: the next one sees it.
        if (error instanceof RejectedError && i < LOOKS - 1) continue;
        if (!(
          error instanceof ConflictError ||
          error instanceof NotFoundError ||
          error instanceof RejectedError
        ))
          throw error;
        // One of them went online meanwhile: the others are still to be stopped.
        if (answer !== "stop" || i === LOOKS - 1)
          return error.message.replace(/\.$/, "");
      }
    }
    return "This has changed since";
  }

  /** With the video and its posts locked: is it still what the owner saw? */
  private async still(
    tx: Tx,
    id: string,
    answer: Answer,
    rows: readonly (typeof post.$inferSelect)[],
    settingsNow: PostingSettings,
  ): Promise<void> {
    const [m] = await tx
      .select()
      .from(postMessage)
      .where(and(eq(postMessage.id, id), isNull(postMessage.doneAt)));
    const [s] = await tx
      .select({ stopped: settings.postingStopped })
      .from(settings);
    const rules = { ...settingsNow, stopped: s?.stopped ?? false };
    if (!m || rows.length === 0) throw changed();
    const now = this.now();
    const standings = await standingsOf(tx, rows[0]!.videoId, rows, now);
    for (const row of rows) {
      const p = effective(row, rules, standings?.get(row.platform));
      if (!canAnswer(answer, m, p, now)) throw changed();
      if (answer !== "stop" && m.seen[row.platform] !== (await seenNow(tx, p)))
        throw new ConflictError("The video has changed since you were asked.");
    }
  }

  /** For `TelegramAnswers`: how long an answer can have waited, over restarts. */
  get heard() {
    return heardIn(this.o.db);
  }
}

/** When Telegram last answered, over restarts. */
export const heardIn = (db: Db) => ({
  read: async (): Promise<number | undefined> => {
    const [run] = await db.select({ at: postingRun.heardAt }).from(postingRun);
    return run?.at?.getTime();
  },
  write: async (at: number): Promise<void> => {
    await db.update(postingRun).set({ heardAt: new Date(at) });
  },
});

/** About an account, not a post. */
const isAccount = (kind: PostMessageKind) =>
  kind === "sign_in" || kind === "ends";
const isBroken = (state: string): state is "sign_in" | "refused" =>
  state === "sign_in" || state === "refused";
const videoOf = (m: Pick<Message, "about">) => m.about.split("/")[0]!;
/** Compared as text: a key that is not there and one that is undefined are the same. */
const same = (a: Card | null, b: Card) =>
  a !== null && a.text === b.text && buttonsOf(a) === buttonsOf(b);
const buttonsOf = ({ buttons }: Card) =>
  buttons
    .flat()
    .map((b) => `${b.text} ${"url" in b ? b.url : b.data}`)
    .join("\n");

const effective = (
  row: typeof post.$inferSelect,
  rules: Rules,
  standing: PostStanding | undefined,
) => ({ ...under(row, rules, standing), standing });

/** The message with the Stop: when the channel says, or when its video of the Autopilot is to be told. */
function saysStop(p: PostRow, phase: string, now: number): boolean {
  const s = p.standing;
  if (!s) return phase === "stop";
  return (
    ["stop", "planned", "handed"].includes(phase) &&
    (s.is === "told" || (s.is === "will_tell" && now >= s.at))
  );
}

/** What a post needs the owner for, or has to say. */
function needOf(p: PostRow, now: number): PostMessageKind[] {
  const { row } = p;
  const needs: PostMessageKind[] = row.stuckAt ? ["stuck"] : [];
  if (row.postedAt) {
    if (row.remote === "online" && now - row.postedAt.getTime() < NEWS_MS)
      needs.push("online");
    return needs;
  }
  if (p.standing?.is === "waits" && mayStillPublish(row, now)) return ["stuck"];
  // Being prepared, some minutes early: it can be stopped until its hour.
  const early =
    row.state === "sending" &&
    row.plannedAt.getTime() > now &&
    p.rules.before === "stop";
  const phase = early ? "stop" : phaseNow(p, now);
  if (saysStop(p, phase, now)) needs.push("stop");
  switch (phase) {
    case "yes":
      if (p.standing || row.plannedAt.getTime() < now + ASK_MS)
        needs.push("yes");
      break;
    case "failed":
      needs.push("failed");
      break;
    case "ask":
      if (isUnsure(row)) needs.push("unsure");
      else if (!p.offList) needs.push("late");
  }
  return needs;
}

/** An open message still says what is needed, of what the owner was shown. */
const fits = (m: Message, need: Need): boolean =>
  m.kind === "online" ||
  need.platforms.every(
    (p) => m.platforms.includes(p) && m.seen[p] === need.seen[p],
  );

/** Whether an answer to this message can still be about this post. */
function canAnswer(
  answer: Answer,
  m: Pick<Message, "at">,
  p: Pick<PostRow, "row" | "rules" | "standing">,
  now: number,
): boolean {
  const { row } = p;
  if (row.postedAt) return false;
  // A Stop is about the whole video of the Autopilot, whatever its hour is now.
  if (
    row.plannedAt.getTime() !== m.at.getTime() &&
    !(answer === "stop" && p.standing)
  )
    return false;
  const whole = { ...p, title: "", channel: "", channelId: "", manage: null };
  if (answer === "stop" && p.standing)
    return row.state !== "stopped" && row.state !== "hand";
  if (answer === "stop")
    return ["planned", "handed", "sending", "ask"].includes(row.state);
  const [need] = needOf({ ...whole, row: { ...row, stuckAt: null } }, now);
  return need === (answer === "yes" ? "yes" : "late");
}

/** The film, the cover and the text that would go out, as one hash. The Autopilot's has the account and the hour too. */
async function seenNow(
  tx: Tx,
  { row, rules, standing }: Pick<PostRow, "row" | "rules" | "standing">,
): Promise<string> {
  if (standing) return standing.asked;
  const its = await outgoing(
    tx,
    row.videoId,
    row.platform as PostingPlatform,
    rules.aiLabel,
  );
  return createHash("sha256")
    .update(JSON.stringify([its.film?.id, its.cover?.id, its.texts]))
    .digest("hex")
    .slice(0, 16);
}

/** Answered, or over: the notification centre does not ask any more. */
async function settle(tx: Tx, m: Message): Promise<void> {
  if (m.kind === "online" || m.kind === "stuck") return;
  const its = isAccount(m.kind)
    ? and(eq(event.type, "account_problem"), eq(event.channelId, m.channelId))
    : and(
        inArray(event.type, ["post_asked", "post_failed"]),
        eq(event.videoId, videoOf(m)),
      );
  const news = await tx
    .select({ id: event.id, type: event.type, data: event.data })
    .from(event)
    .where(and(its, isNull(event.readAt)));
  const read = news.filter(
    ({ type, data }) =>
      (type === "post_asked" ? data.why === m.kind : true) &&
      (type !== "account_problem" ||
        (data.why === "ends") === (m.kind === "ends")) &&
      (type === "post_failed") === (m.kind === "failed") &&
      data.platforms?.every((p) => m.platforms.includes(p)),
  );
  if (read.length > 0)
    await tx
      .update(event)
      .set({ readAt: new Date() })
      .where(
        inArray(
          event.id,
          read.map((e) => e.id),
        ),
      );
}
