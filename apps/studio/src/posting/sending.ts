import { randomUUID } from "node:crypto";
import {
  lateAfter,
  PLATFORM_CAN,
  PostingPlatform,
  UPLOAD_LEASE_MS,
  type EventType,
  type PlatformProblem,
  type PostingSettings,
  type PostProblem,
  type PostStoryLine,
  type UploadClaim,
  type UploadNews,
} from "@media/schema";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { filmBlocked } from "../autopilot/checks.js";
import { recordEvent, settlePostNews } from "../activity/events.js";
import { logDecision } from "../autopilot/log.js";
import { mayGoOut, standingsOf } from "../autopilot/standing.js";
import { holdStops } from "../autopilot/stop.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotStart,
  channel,
  channelPosting,
  post,
  postingRun,
  settings,
  video,
} from "../db/schema.js";
import {
  lookAgainMs,
  nextMove,
  PREPARE_MS,
  SCHEDULE_MS,
  wanted,
  type Doing,
  type SendingPost,
} from "../domain/sending.js";
import type { NotifyLog } from "../notify/notifications.js";
import type { Tx } from "../pipeline/steps.js";
import { place } from "./accounts.js";
import { outgoing, type Outgoing } from "./outgoing.js";
import { offTheList, takeOut } from "./platform-list.js";
import { isExposed, lockHours, storyLine } from "./planning.js";
import {
  PlatformError,
  timed,
  type Platforms,
  type PostLook,
  type Started,
  type Who,
} from "./platform.js";
import type { Vault } from "./vault.js";

// The part that posts (PRD FR-PO-5 to FR-PO-7, FR-PO-10, ADR-M20). One step for
// one post is always the same three:
//
// 1. `claim`: in one transaction it reads what is wanted now, decides with
//    `nextMove`, and writes down the call it is about to make;
// 2. `call`: the platform, with no lock and no transaction, and a time limit;
// 3. `settle`: in another transaction, what came of it.
//
// A cut anywhere leaves the call written down, and the next run looks at the
// platform before it does anything else. Locks: video, the channel's row of
// `channel_posting`, post, then `settings`, shared: a Stop waits for a claim, or
// the claim sees it.

/** Every minute: a post goes out at most a minute after its hour. */
export const SENDING_CRON = "* * * * *";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Longer than any call: after it, whoever claimed a post is gone. */
const LEASE_MS = 2 * MINUTE;
/** A run that slept between its claim and its call does not call: the owner may have changed everything. */
const FRESH_MS = 10 * SECOND;
/** A `publish` without an answer may still be at work there: only after this is "not online" believed. */
const SETTLES_MS = 2 * MINUTE;
/** Sent and refused this often, the Studio stops. */
const MAX_TRIES = 2;
/** A gap in the runs from which the Studio was away, and not only updated. */
const AWAY_MS = 5 * MINUTE;
/** How long the answer to a change of the owner waits for the platforms. */
const ANSWER_MS = 8 * SECOND;
const COVER_TRIES = 3;
const FILM_TRIES = 3;
/** More steps than one post can need at one moment. */
const STEPS = 12;

type Row = typeof post.$inferSelect;
interface Key {
  videoId: string;
  platform: PostingPlatform;
}
interface Claim extends Key {
  asked?: string;
  key: string;
  at: number;
  /** `discard`: what is let go of and would stay there for good. Nothing depends on it. */
  call: Doing | "look" | "discard";
  row: Row;
  wanted: boolean;
  plannedAt: Date;
  rules: PostingSettings;
  out: Outgoing;
  title: string;
  account: { id: string; externalId: string; sealed: string };
}
type Answer =
  | { type: "started"; started: Started }
  | { type: "looked"; look: PostLook }
  | { type: "cover"; upload: string }
  | { type: "done" }
  /** `left`: what is there and not hidden any more. */
  | { type: "discarded"; left: string | null }
  /** `take_back`: the platform was told, and does not show it yet. */
  | { type: "not_yet" }
  | { type: "problem"; problem: PlatformProblem; retryAt: Date | null }
  | { type: "cancelled" }
  | { type: "not_called" };
type Change = Partial<typeof post.$inferInsert>;

/** What the owner is told, besides the notification centre. */
interface News {
  type: Extract<
    EventType,
    "post_asked" | "post_failed" | "post_stuck" | "post_published"
  >;
  why?: "late" | "unsure";
}
interface Settled {
  change: Change;
  story: PostStoryLine[];
  news: News[];
}

/** Links to the files of a post; `AssetService` in the Studio. */
export interface FileLinks {
  downloadUrl(id: string): Promise<{ url: string }>;
}

const SENDS = ["planned", "handed", "sending"] as const;
const isSending = (row: Pick<Row, "state" | "postedAt">) =>
  !row.postedAt && (SENDS as readonly string[]).includes(row.state);
/** Nothing of it is on the platform. */
export const NOTHING: Change = {
  remote: null,
  remoteRef: null,
  sealedUpload: null,
  remoteAt: null,
  remoteTexts: null,
  lookedAt: null,
  doing: null,
  coverAssetId: null,
  uploadKey: null,
  uploadUntil: null,
  uploadTries: 0,
  stuckAt: null,
};
const uploadPlace = (k: Key) => `post/${k.videoId}/${k.platform}`;

export interface SendingOptions {
  db: Db;
  vault: Vault;
  platforms: Platforms;
  files: FileLinks;
  /** The owner has to know something now (FR-NT-3): it is in the database. */
  tell?: () => void | Promise<void>;
  /** Waits, some seconds at most, for a Stop that was pressed while the Studio was away. */
  before?: () => Promise<void>;
  log?: NotifyLog;
  now?: () => number;
  /** Runs it again when a platform needs a moment; without it, the next run does. */
  later?: (ms: number, run: () => void) => void;
}

export class Sending {
  private readonly now: () => number;
  private readonly atWork = new Set<Promise<unknown>>();

  constructor(private readonly o: SendingOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Where the owner can change or take back what this platform has. */
  manage(platform: PostingPlatform, ref: string | null): string | null {
    return (ref && this.o.platforms.parts[platform].early?.manage(ref)) || null;
  }

  /** One pass over every post: the job of each minute, and the first thing after a start. */
  async run(): Promise<void> {
    await this.o.before?.();
    await this.seen();
    const keys = await this.open();
    await Promise.all(
      PostingPlatform.options.map(async (platform) => {
        let silent = 0;
        for (const key of keys.filter((k) => k.platform === platform)) {
          // The internet is away: one more long wait for each post helps nobody.
          // What must not go out is first in the list.
          if (silent >= 2) break;
          silent = (await this.advance(key)) ? 0 : silent + 1;
        }
      }),
    );
    await this.forgetSilence();
  }

  /**
   * After a change of the owner: does now what follows from it, and waits a
   * moment for it. What takes longer goes on by itself.
   */
  async settle(which: {
    videoId?: string;
    channelId?: string;
    autopilotOnly?: boolean;
  }): Promise<void> {
    const its = [
      which.autopilotOnly
        ? inArray(
            post.videoId,
            this.o.db
              .select({ id: autopilotStart.videoId })
              .from(autopilotStart),
          )
        : undefined,
      which.videoId ? eq(post.videoId, which.videoId) : undefined,
      which.channelId
        ? inArray(
            post.videoId,
            this.o.db
              .select({ id: video.id })
              .from(video)
              .where(eq(video.channelId, which.channelId)),
          )
        : undefined,
    ];
    const work = (async () => {
      // A wait was for the plan before the change.
      await this.o.db
        .update(post)
        .set({ retryAt: null })
        .where(and(...its, isNotNull(post.retryAt), isNull(post.postedAt)));
      const keys = await this.open(and(...its));
      await Promise.all(keys.map((k) => this.advance(k)));
    })();
    await this.withLimit(work);
  }

  /** Waits for the calls that are being made (shutdown, tests). A cut one is found by the next run. */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.atWork]);
  }

  private async withLimit(work: Promise<unknown>): Promise<void> {
    const safe = work.catch(() =>
      this.o.log?.warn({}, "posting: a change is tried again in a minute"),
    );
    this.atWork.add(safe);
    void safe.finally(() => this.atWork.delete(safe));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      safe,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ANSWER_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  /** The posts with something to do or to watch; first those that must not go out. */
  private async open(which?: SQL): Promise<Key[]> {
    const rows = await this.o.db
      .select({
        videoId: post.videoId,
        platform: post.platform,
        state: post.state,
        remote: post.remote,
      })
      .from(post)
      .where(
        and(
          which,
          inArray(post.platform, [...PostingPlatform.options]),
          or(
            and(inArray(post.state, [...SENDS]), isNull(post.postedAt)),
            inArray(post.remote, ["film", "ready", "scheduled"]),
            isNotNull(post.doing),
            and(
              eq(post.remote, "online"),
              isNull(post.coverAssetId),
              gt(post.postedAt, new Date(this.now() - HOUR)),
            ),
          ),
        ),
      )
      .orderBy(asc(post.plannedAt), asc(post.videoId));
    const first = (r: (typeof rows)[number]) =>
      r.remote !== null && !(SENDS as readonly string[]).includes(r.state);
    return [...rows.filter(first), ...rows.filter((r) => !first(r))].map(
      ({ videoId, platform }) => ({
        videoId,
        platform: platform as PostingPlatform,
      }),
    );
  }

  private async advanceAfter(k: Key): Promise<void> {
    await this.o.before?.();
    await this.advance(k);
  }

  /** Every step this post can take now. False when its platform gave no answer. */
  async advance(k: Key): Promise<boolean> {
    let answered = true;
    for (let i = 0; i < STEPS; i += 1) {
      const claim = await this.claim(k);
      if (claim === "done") return answered;
      if (claim === "again") continue;
      const answer = await this.call(claim);
      answered = !(answer.type === "problem" && answer.problem === "no_answer");
      if (answer.type !== "not_called" && answer.type !== "cancelled")
        await this.hear(k.platform, answered);
      await this.write(claim, answer);
    }
    return answered;
  }

  // 1. What is wanted, and the call that follows from it.

  private async claim(k: Key): Promise<Claim | "again" | "done"> {
    let told = false;
    const result = await this.o.db.transaction(async (tx) => {
      const [v] = await tx
        .select({
          title: video.title,
          status: video.status,
          channelId: video.channelId,
        })
        .from(video)
        .where(eq(video.id, k.videoId))
        .for("update");
      if (!v) return "done" as const;
      const rules = await lockHours(tx, v.channelId);
      const which = and(
        eq(post.videoId, k.videoId),
        eq(post.platform, k.platform),
      );
      const [row] = await tx.select().from(post).where(which).for("update");
      const now = this.now();
      if (!row || (row.busyUntil && row.busyUntil.getTime() > now))
        return "done" as const;
      const [c] = await tx
        .select({
          archivedAt: channel.archivedAt,
          sample: channel.sample,
          platforms: channel.platforms,
        })
        .from(channel)
        .where(eq(channel.id, v.channelId));
      // Read under the lock of the hours, which whoever takes a platform off
      // holds. So this is only what was planned before the list decided.
      if (isSending(row) && !c!.platforms.includes(k.platform)) {
        await takeOut(tx, k.videoId, [k.platform]);
        await recordEvent(tx, {
          type: "post_stopped",
          actor: "system",
          videoId: k.videoId,
          data: { platforms: [k.platform] },
        });
        told = true;
        return "again" as const;
      }
      const { a, out, standing, facts, all } = await this.plan(
        tx,
        k,
        { ...v, ...c! },
        row,
        rules,
        now,
      );
      const move = nextMove(facts, all, now);
      const save = (change: Change, story: PostStoryLine[] = []) =>
        tx
          .update(post)
          .set({ ...change, story: [...row.story, ...story] })
          .where(which);
      const tell = async (news: News) => {
        await this.record(tx, k, news);
        told = true;
      };
      const discards =
        row.remoteRef !== null &&
        a !== undefined &&
        this.o.platforms.parts[k.platform].discard !== undefined;
      // Here nothing gets past, whoever made the video, planned it or said yes
      // (FR-AP-3). What a platform would show by itself is taken back: not `clear`.
      if (out.broken.length > 0 && isSending(row) && !isExposed(row)) {
        await save(
          {
            ...(discards ? { doing: null } : NOTHING),
            retryAt: null,
            state: "failed",
            problem: "broken_film",
          },
          [line("gave_up", now)],
        );
        await filmBlocked(tx, k.videoId, out.broken);
        await tell({ type: "post_failed" });
        return "again" as const;
      }
      const back = row.state === "sending" ? { state: "planned" as const } : {};

      if (move.type === "none") {
        // Cut off, and not to be made again: it left nothing that can go online.
        if (row.doing === "start" || row.doing === "cover")
          await save({ doing: null, ...back });
        return "done" as const;
      }
      if (move.type === "forget" && !discards) {
        await save({ ...NOTHING, ...back });
        return "again" as const;
      }
      if (move.type === "ask") {
        await save(
          { state: "ask", problem: "late", approvedAt: null, doing: null },
          [line("asked", now)],
        );
        await tell({ type: "post_asked", why: "late" });
        return "again" as const;
      }
      // Without an account there is nobody to ask: it is told, and tried on.
      if (!a) return "done" as const;
      const next = move.type === "forget" ? "discard" : move.call;
      if (next === "start" && !out.film) {
        await save({ ...NOTHING, state: "failed", problem: "no_film" }, [
          line("gave_up", now),
        ]);
        await tell({ type: "post_failed" });
        return "done" as const;
      }
      const key = randomUUID();
      const near = now >= facts.plannedAt - facts.prepareMs;
      await save({
        busyKey: key,
        busyUntil: new Date(now + LEASE_MS),
        ...(next !== "look" &&
          next !== "discard" && { doing: next, calledAt: new Date(now) }),
        ...((next === "publish" || (next === "start" && near)) && {
          state: "sending",
        }),
      });
      return {
        ...k,
        key,
        at: now,
        call: next,
        asked: standing?.asked,
        row,
        wanted: wanted(facts, all),
        plannedAt: row.plannedAt,
        rules,
        out,
        title: v.title,
        account: { id: a.id, externalId: a.externalId, sealed: a.sealed },
      } satisfies Claim;
    });
    if (told) await this.o.tell?.();
    return result;
  }

  /** What is wanted of a post now. Under the locks of a claim. */
  private async plan(
    tx: Tx,
    k: Key,
    v: {
      channelId: string;
      status: string;
      archivedAt: Date | null;
      sample: boolean;
    },
    row: Row,
    rules: Awaited<ReturnType<typeof lockHours>>,
    now: number,
  ) {
    await tx.insert(settings).values({ id: 1 }).onConflictDoNothing();
    const [s] = await tx
      .select({
        stopped: settings.postingStopped,
        wentOnAt: settings.wentOnAt,
      })
      .from(settings)
      .for("share");
    const [a] = await tx
      .select()
      .from(account)
      .where(
        and(
          eq(account.channelId, v.channelId),
          eq(account.platform, k.platform),
        ),
      );
    const out = await outgoing(tx, k.videoId, k.platform, rules.aiLabel);
    // A video of the Autopilot goes out by its own rule, not by the channel's (ADR-M27).
    const standing = (await standingsOf(tx, k.videoId, [row], now))?.get(
      k.platform,
    );
    const facts = this.facts(row, out, {
      alive: v.status === "done" && !v.archivedAt && !v.sample,
      clear:
        a?.state === "connected" &&
        (!a.closingAt || a.closingAt.getTime() < now - LEASE_MS) &&
        !out.bad &&
        out.broken.length === 0,
    });
    if (standing) facts.approved = mayGoOut(standing);
    const all = {
      ...rules,
      ...(standing && { before: "yes" as const }),
      stopped: s!.stopped,
      wentOnAt: Math.max(
        s!.wentOnAt?.getTime() ?? 0,
        rules.wentOnAt?.getTime() ?? 0,
      ),
    };
    return { a, out, standing, facts, all };
  }

  private facts(
    row: Row,
    out: Outgoing,
    more: Pick<SendingPost, "alive" | "clear">,
  ): SendingPost {
    const can = PLATFORM_CAN[row.platform as PostingPlatform];
    return {
      state: row.state,
      posted: row.postedAt !== null,
      plannedAt: row.plannedAt.getTime(),
      approved: row.approvedAt !== null,
      problem: row.problem,
      early: can.early,
      prepareMs: row.platform === "tiktok" ? 0 : PREPARE_MS,
      remote: row.remote,
      remoteAt: row.remoteAt?.getTime() ?? null,
      sameTexts: row.remoteTexts?.slice(1) === out.hash.slice(1),
      sameLabel: row.remoteTexts?.[0] === out.hash[0],
      doing: row.doing,
      lookedAt: row.lookedAt?.getTime() ?? null,
      retryAt: row.retryAt?.getTime() ?? null,
      coverDue:
        can.cover === "upload" &&
        out.cover !== null &&
        row.coverAssetId !== out.cover.id &&
        (row.remote !== "online" ||
          (row.postedAt?.getTime() ?? 0) > this.now() - HOUR),
      ...more,
    };
  }

  /** A claim reserves work, not permission to publish. Finish the read
   * transaction before making the external call (FR-AP-5). The channel's list
   * is asked for every video (FR-PO-12), the yes for one of the Autopilot. */
  private stillWanted(c: Claim): Promise<boolean> {
    return this.o.db.transaction(async (tx) => {
      const [v] = await tx
        .select({ channelId: video.channelId, status: video.status })
        .from(video)
        .where(eq(video.id, c.videoId))
        .for("update");
      if (!v || v.status !== "done") return false;
      const rules = await lockHours(tx, v.channelId);
      if (await offTheList(tx, v.channelId, c.platform)) return false;
      if (!c.asked) return true;
      const [row] = await tx
        .select()
        .from(post)
        .where(
          and(
            eq(post.videoId, c.videoId),
            eq(post.platform, c.platform),
            eq(post.busyKey, c.key),
          ),
        )
        .for("update");
      if (
        !row ||
        !isSending(row) ||
        row.plannedAt.getTime() !== c.plannedAt.getTime() ||
        rules.paused ||
        rules.aiLabel !== c.rules.aiLabel
      )
        return false;
      const [stop] = await tx
        .select({
          stopped: settings.postingStopped,
          wentOnAt: settings.wentOnAt,
        })
        .from(settings)
        .for("share");
      if (
        stop?.stopped ||
        Math.max(
          stop?.wentOnAt?.getTime() ?? 0,
          rules.wentOnAt?.getTime() ?? 0,
        ) >= c.plannedAt.getTime()
      )
        return false;
      const current = (
        await standingsOf(tx, c.videoId, [row], this.now())
      )?.get(c.platform);
      return !!current && current.asked === c.asked && mayGoOut(current);
    });
  }

  /**
   * Between two questions of one `publish`: whether a new claim would do the same
   * now, with the same account and the same texts, and this run is still the one
   * that does it.
   */
  private stillTheSame(c: Claim): Promise<boolean> {
    return this.o.db.transaction(async (tx) => {
      const [v] = await tx
        .select({ channelId: video.channelId, status: video.status })
        .from(video)
        .where(eq(video.id, c.videoId))
        .for("update");
      if (!v) return false;
      const rules = await lockHours(tx, v.channelId);
      const [row] = await tx
        .select()
        .from(post)
        .where(and(eq(post.videoId, c.videoId), eq(post.platform, c.platform)))
        .for("update");
      if (row?.busyKey !== c.key) return false;
      if (await offTheList(tx, v.channelId, c.platform)) return false;
      const [its] = await tx
        .select({ archivedAt: channel.archivedAt, sample: channel.sample })
        .from(channel)
        .where(eq(channel.id, v.channelId));
      const now = this.now();
      const { a, standing, facts, all } = await this.plan(
        tx,
        c,
        { ...v, ...its! },
        row,
        rules,
        now,
      );
      const move = nextMove({ ...facts, doing: null, retryAt: null }, all, now);
      return (
        move.type === "call" &&
        move.call === "publish" &&
        a?.id === c.account.id &&
        a.sealed === c.account.sealed &&
        standing?.asked === c.asked
      );
    });
  }

  /** What a look is about to make can be found again. Not when another run took over. */
  private async keep(c: Claim, remoteRef: string): Promise<void> {
    const kept = await this.o.db
      .update(post)
      .set({ remoteRef })
      .where(
        and(
          eq(post.videoId, c.videoId),
          eq(post.platform, c.platform),
          eq(post.busyKey, c.key),
        ),
      )
      .returning({ id: post.videoId });
    if (kept.length === 0) throw new PlatformError(c.platform, "no_answer");
  }

  // 2. The platform. No transaction, no lock.

  private async call(c: Claim): Promise<Answer> {
    const part = this.o.platforms.parts[c.platform];
    try {
      const who: Who = {
        externalId: c.account.externalId,
        secret: this.o.vault.open(c.account.sealed, place(c.account.id)),
      };
      const link = async (id: string) =>
        (await this.o.files.downloadUrl(id)).url;
      const item =
        c.call === "start"
          ? {
              film: {
                url:
                  part.can.film === "link" ? await link(c.out.film!.id) : null,
                bytes: c.out.film!.bytes,
              },
              coverUrl:
                part.can.cover === "link" && c.out.cover
                  ? await link(c.out.cover.id)
                  : null,
              texts: c.out.texts,
              aiLabel: c.rules.aiLabel,
              publishAt: null,
            }
          : undefined;
      if (
        (c.call === "publish" || c.call === "schedule") &&
        !(await this.stillWanted(c))
      )
        return { type: "cancelled" };
      // The Mac slept since the claim, or the database was slow.
      if (this.now() - c.at > FRESH_MS) return { type: "not_called" };
      const ref = c.row.remoteRef!;
      const ask = <T>(work: (who: Who) => Promise<T>) =>
        timed(c.platform, who, work);
      switch (c.call) {
        case "start":
          return {
            type: "started",
            started: await ask((w) => part.start(w, item!)),
          };
        case "look": {
          const upload = c.row.remoteRef ? null : this.address(c, c.row);
          // Nobody can name it any more, and without an hour it stays hidden.
          if (!c.row.remoteRef && !upload)
            return { type: "looked", look: { state: "gone" } };
          const its = { ref: c.row.remoteRef, upload } as Started;
          return {
            type: "looked",
            look: await ask((w) =>
              part.look(w, its, (kept) => this.keep(c, kept)),
            ),
          };
        }
        case "discard":
          return {
            type: "discarded",
            left: await ask((w) => part.discard!(w, ref)),
          };
        case "publish":
          return (await ask((w) =>
            part.publish(
              w,
              ref,
              { texts: c.out.texts, aiLabel: c.rules.aiLabel },
              {
                still: () => this.stillTheSame(c),
                again: c.row.story.at(-1)?.what === "not_there",
              },
            ),
          )) === "cancelled"
            ? { type: "cancelled" }
            : { type: "done" };
        case "schedule":
          await ask((w) =>
            part.early!.change(w, ref, {
              publishAt: c.plannedAt,
              texts: c.out.texts,
            }),
          );
          return { type: "done" };
        case "take_back":
          return (await ask((w) => part.early!.takeBack(w, ref))) === "not_yet"
            ? { type: "not_yet" }
            : { type: "done" };
        case "cover": {
          const { bytes, mime } = c.out.cover!;
          return {
            type: "cover",
            upload: await ask((w) => part.cover!(w, ref, { bytes, mime })),
          };
        }
      }
    } catch (error) {
      if (error instanceof PlatformError)
        return {
          type: "problem",
          problem: error.problem,
          retryAt: error.retryAt,
        };
      // Before the call: a key that is another one, or a file that has gone.
      if (error instanceof Error && error.name === "SealError")
        return { type: "problem", problem: "sign_in", retryAt: null };
      return { type: "not_called" };
    }
  }

  /** Where the bytes go; undefined: there is none, or the key is another one now. */
  private address(k: Key, row: Pick<Row, "sealedUpload">): string | undefined {
    if (!row.sealedUpload) return undefined;
    try {
      return this.o.vault.open(row.sealedUpload, uploadPlace(k));
    } catch {
      return undefined;
    }
  }

  // 3. What came of it.

  private async write(c: Claim, answer: Answer): Promise<void> {
    if (
      answer.type === "problem" &&
      (answer.problem === "sign_in" || answer.problem === "account_refused")
    )
      // Not over a sign-in that came meanwhile.
      await this.o.db
        .update(account)
        .set({
          state: answer.problem === "sign_in" ? "sign_in" : "refused",
          checkedAt: new Date(this.now()),
        })
        .where(
          and(
            eq(account.id, c.account.id),
            eq(account.sealed, c.account.sealed),
          ),
        );
    let news: News[] = [];
    const saved = await this.o.db.transaction(async (tx) => {
      await tx
        .select({ id: video.id })
        .from(video)
        .where(eq(video.id, c.videoId))
        .for("update");
      const which = and(
        eq(post.videoId, c.videoId),
        eq(post.platform, c.platform),
      );
      const [row] = await tx.select().from(post).where(which).for("update");
      // Another run has taken over: it looks for itself. Of a draft that this one
      // made too late, only this one knows.
      if (row?.busyKey !== c.key) {
        if (row && this.madeAnother(c, row, answer))
          await tx
            .update(post)
            .set({ story: [...row.story, line("draft_left", this.now())] })
            .where(which);
        return undefined;
      }
      const settled = this.after(c, row, answer);
      await tx
        .update(post)
        .set({
          busyKey: null,
          busyUntil: null,
          ...settled.change,
          story: [...row.story, ...settled.story],
        })
        .where(which);
      for (const n of settled.news) await this.record(tx, c, n);
      if (settled.news.some((n) => n.type === "post_published"))
        await this.logPosted(tx, c);
      await settlePostNews(tx, c.videoId);
      news = settled.news;
      return settled.change;
    });
    if (!saved) return;
    // Development only: the film arrives without a worker.
    if (answer.type === "started" && answer.started.upload)
      this.o.platforms.receive?.(answer.started.upload);
    if (answer.type === "cover" && this.o.platforms.receive) {
      this.o.platforms.receive(answer.upload);
      await this.coverSent(c);
    }
    if (news.length > 0) await this.o.tell?.();
    const wait = saved.retryAt && saved.retryAt.getTime() - this.now();
    if (wait && wait < MINUTE)
      this.o.later?.(Math.max(wait, SECOND), () => {
        void this.withLimit(this.advanceAfter(c));
      });
  }

  /** Whether this look made or found a hidden draft that the row does not name. */
  private madeAnother(c: Claim, row: Row, answer: Answer): boolean {
    return (
      this.o.platforms.parts[c.platform].discard !== undefined &&
      answer.type === "looked" &&
      answer.look.state === "ready" &&
      answer.look.ref !== undefined &&
      answer.look.ref !== row.remoteRef
    );
  }

  /** The new state of the row, which the owner may have changed during the call. */
  private after(c: Claim, row: Row, answer: Answer): Settled {
    const now = this.now();
    const its: Settled = { change: {}, story: [], news: [] };
    const set = (change: Change) => Object.assign(its.change, change);
    const say = (
      what: PostStoryLine["what"],
      more: Partial<PostStoryLine> = {},
    ) => its.story.push({ ...line(what, now), ...more });
    const wait = (ms: number) => set({ retryAt: new Date(now + ms) });
    /** Only while the Studio still sends it: a Stop during the call stays. */
    const state = (to: Row["state"]) => {
      if (isSending(row)) set({ state: to });
    };
    const stuck = () => {
      // Told already, or the owner has said that this post is out.
      if (row.stuckAt || (row.postedAt && row.remote !== "scheduled")) return;
      set({ stuckAt: new Date(now) });
      say("stuck");
      its.news.push({ type: "post_stuck" });
    };
    const ask = () => {
      set({ state: "ask", problem: "unsure", approvedAt: null });
      say("asked");
      its.news.push({ type: "post_asked", why: "unsure" });
    };
    const unsure = () => (isSending(row) ? ask() : stuck());
    const fail = (problem: PostProblem) => {
      if (!isSending(row)) return;
      set({ state: "failed", problem });
      say("gave_up");
      its.news.push({ type: "post_failed" });
    };
    /** Refused before anybody could see it: once more from the start, then no more. */
    const refused = (problem: PlatformProblem) => {
      say("refused", { problem });
      set({ ...NOTHING, tries: row.tries + 1 });
      state("planned");
      if (row.tries + 1 >= MAX_TRIES) fail(problem);
      else wait(MINUTE);
    };
    /** It may be online, or may come online by itself. */
    const exposed =
      row.remote === "scheduled" ||
      c.call === "publish" ||
      c.call === "schedule" ||
      row.doing === "publish" ||
      row.doing === "schedule";
    /** Whether the owner waits for a change there: a Stop, another hour, another text. */
    const owed =
      row.remote === "scheduled" &&
      (!c.wanted ||
        !isSending(row) ||
        ["schedule", "take_back"].includes(row.doing ?? ""));
    const failedOnce = () => {
      set({ tries: row.tries + 1 });
      if (owed && row.tries + 1 >= MAX_TRIES) stuck();
    };
    /** No clear answer until the limit: the owner looks. The Studio does, too. */
    const overdue = () => {
      if (
        row.problem === "unsure" ||
        now <= lateAfter(row.plannedAt.getTime(), c.rules.lateHours)
      )
        return;
      unsure();
      set({ doing: row.doing ?? "publish" });
    };
    const undone = () => {
      // A look that was not made leaves what it looks for unknown.
      if (c.call === "look") return;
      set({ doing: null });
      state(row.remote === "scheduled" ? "handed" : "planned");
    };

    if (c.call === "discard" && answer.type !== "not_called") {
      if (answer.type === "discarded" && answer.left !== null) {
        // The owner planned or sent it in Buffer: it may be out, and is looked at.
        set({
          remote: "ready",
          remoteRef: answer.left,
          doing: "publish",
          calledAt: new Date(now),
          retryAt: null,
        });
        return its;
      }
      // Let go of either way: what is left there is hidden, and stays so.
      set({ ...NOTHING, ...(row.state === "sending" && { state: "planned" }) });
      if (answer.type !== "discarded") say("draft_left");
      return its;
    }
    /** Where every question counts, the next one waits longer each time. */
    const paced =
      c.platform === "tiktok"
        ? lookAgainMs(now - (row.calledAt ?? row.plannedAt).getTime())
        : null;

    switch (answer.type) {
      case "cancelled":
        undone();
        break;
      case "not_called":
        undone();
        wait(5 * SECOND);
        break;
      case "not_yet":
        // Nobody is told: `remote` says that it is not back, until it is seen.
        undone();
        set({ remoteTexts: unknownHour(row) });
        wait(5 * SECOND);
        break;
      case "started": {
        const { ref, upload } = answer.started;
        set({
          ...NOTHING,
          remote: "film",
          remoteRef: ref,
          sealedUpload: upload && this.o.vault.seal(upload, uploadPlace(c)),
          remoteTexts: c.out.hash,
          retryAt: null,
        });
        say("sent");
        // It has no way to take ours: known now, and no reason to wait.
        if (PLATFORM_CAN[c.platform].cover === null && c.out.cover)
          say("cover_failed");
        break;
      }
      case "cover":
        set({
          doing: null,
          sealedUpload: this.o.vault.seal(answer.upload, uploadPlace(c)),
          coverAssetId: c.out.cover!.id,
          uploadKey: null,
          uploadUntil: null,
          uploadTries: 0,
        });
        break;
      case "done":
        if (c.call === "schedule") {
          say(row.remote === "scheduled" ? "changed" : "handed", {
            hour: c.plannedAt.toISOString(),
          });
          set({
            doing: null,
            remote: "scheduled",
            remoteAt: c.plannedAt,
            remoteTexts: c.out.hash,
            lookedAt: null,
            retryAt: null,
            stuckAt: null,
            problem: null,
            tries: 0,
          });
          state("handed");
        } else if (c.call === "take_back") {
          this.takenBack(row, set, say, state);
        }
        // After `publish` it looks, at once if that costs nothing: `doing`
        // stays until it is seen.
        else if (paced) wait(paced);
        else set({ retryAt: null });
        break;
      case "looked": {
        set({ lookedAt: new Date(now), retryAt: null });
        this.looked(c, row, answer.look, now, {
          set,
          say,
          wait,
          state,
          stuck,
          ask,
          unsure,
          fail,
          refused,
          failedOnce,
          overdue,
          exposed,
          owed,
          paced,
        });
        if (answer.look.state === "online") {
          its.news.push({ type: "post_published" });
          // It was faster than the Stop.
          if (!row.postedAt && row.state === "stopped")
            its.news.push({ type: "post_stuck" });
        }
        break;
      }
      case "problem": {
        const { problem } = answer;
        const known = !["no_answer", ...REFUSALS].includes(problem);
        if (problem === "no_answer" && row.story.at(-1)?.what !== "no_answer")
          say("no_answer");
        if (c.call === "look") {
          // Who does not answer now is asked again; after the limit, the owner is.
          wait(paced ?? MINUTE);
          // An allowance can be used up for days: once an hour it still sees
          // whether the owner has to be asked.
          if (paced && answer.retryAt)
            wait(
              Math.min(Math.max(answer.retryAt.getTime() - now, paced), HOUR),
            );
          if (owed) failedOnce();
          else if (exposed) overdue();
        } else if (known) {
          // It said why not, so nothing was done.
          undone();
          set({
            retryAt:
              c.call !== "take_back" && answer.retryAt
                ? answer.retryAt
                : new Date(now + (problem === "limit" ? 15 : 1) * MINUTE),
          });
          if (c.call === "take_back") wait(MINUTE);
          if (owed || (c.call === "take_back" && row.remote === "scheduled"))
            stuck();
        } else if (c.call === "start") {
          undone();
          if (problem === "no_answer") wait(MINUTE);
          else refused(problem);
        } else if (c.call === "cover") {
          set({ doing: null });
          if (problem === "no_answer") wait(MINUTE);
          else {
            set({ coverAssetId: c.out.cover!.id });
            say("cover_failed");
          }
        } else {
          // Done or not: `doing` stays, and the next step looks, at once.
          set({ retryAt: null, tries: row.tries + 1 });
          if (problem !== "no_answer") {
            say("refused", { problem });
            set({ problem });
          }
        }
      }
    }
    return its;
  }

  private takenBack(
    row: Row,
    set: (c: Change) => void,
    say: Say,
    state: (to: Row["state"]) => void,
  ): void {
    if (row.remote === "scheduled") say("taken_back");
    set({ ...NOTHING, retryAt: null, tries: 0 });
    if (row.state !== "ask") set({ problem: null });
    state("planned");
  }

  private looked(c: Claim, row: Row, look: PostLook, now: number, h: Hands) {
    const { set, say, wait, state } = h;
    const doing = row.doing;
    const again = doing === "publish" || doing === "schedule";
    switch (look.state) {
      case "online":
        set({
          remote: "online",
          remoteRef: look.ref,
          // With an id it is the address for its cover, which can still come.
          sealedUpload: row.remoteRef ? row.sealedUpload : null,
          remoteAt: null,
          doing: null,
          state: "handed",
          problem: null,
          stuckAt: null,
          tries: 0,
          postedAt: row.postedAt ?? new Date(now),
          link: row.link ?? look.link,
        });
        say("online");
        return;
      case "waiting":
        // Nobody wants it: an address that nobody uses any more leaves nothing.
        if (!c.wanted && !h.exposed) {
          set(NOTHING);
          state("planned");
          return;
        }
        {
          const long = now - (row.calledAt?.getTime() ?? 0) >= 5 * MINUTE;
          wait(h.paced ?? (long ? MINUTE : 10 * SECOND));
          if (h.owed) {
            if (long) h.failedOnce();
          } else if (h.exposed) h.overdue();
        }
        return;
      case "ready":
      case "scheduled": {
        const there = {
          remote: look.state,
          remoteRef: look.ref,
          sealedUpload: row.remoteRef ? row.sealedUpload : null,
          ...(look.state === "ready" && { remoteAt: null }),
        } satisfies Change;
        if (doing === "publish") {
          const called = row.calledAt?.getTime() ?? 0;
          if (now - called < SETTLES_MS) {
            set({ retryAt: new Date(called + SETTLES_MS) });
            return;
          }
          say("not_online");
          set({ ...there, doing: null });
          // The owner was asked, and now it can be told: they still decide.
          if (row.state === "ask") return;
          // Where it stays hidden after `publish`, another one is no help.
          if (
            h.paced &&
            isSending(row) &&
            !refusalOf(row.problem) &&
            timesHidden(row) + 1 >= MAX_TRIES
          ) {
            h.unsure();
            set({ doing: "publish" });
            wait(h.paced);
            return;
          }
          if (row.problem === "unsure") set({ problem: null });
          state(look.state === "scheduled" ? "handed" : "planned");
          if (row.tries >= MAX_TRIES)
            h.fail(refusalOf(row.problem) ?? "refused");
          return;
        }
        set({ ...there, doing: null });
        if (doing === "schedule") {
          wait(MINUTE);
          const enough = row.tries >= MAX_TRIES;
          if (look.state === "ready") {
            if (enough) h.fail(refusalOf(row.problem) ?? "refused");
          }
          // Whether it has the new hour and the new texts is not told: once
          // more. After that nothing is known of it, and it is taken back.
          else
            set({
              remoteTexts: enough ? null : (row.remoteTexts?.[0] ?? null),
              // The old or the new one: before a change it is looked at.
              remoteAt: null,
            });
        } else if (doing === "take_back") {
          wait(MINUTE);
          if (look.state === "scheduled") {
            set({ remoteTexts: unknownHour(row) });
            // One answer that got lost says nothing, unless its hour is near.
            if (
              row.tries < MAX_TRIES &&
              !refusalOf(row.problem) &&
              (row.remoteAt?.getTime() ?? 0) > now + SCHEDULE_MS + MINUTE
            )
              wait(5 * SECOND);
            else h.stuck();
          }
        } else if (
          look.state === "scheduled" &&
          c.wanted &&
          row.plannedAt.getTime() <= now
        )
          wait(20 * SECOND);
        return;
      }
      case "refused":
        h.refused(look.problem);
        return;
      case "gone":
        if (
          doing === "take_back" ||
          // Before its hour nobody can have seen it.
          (!again &&
            (!c.wanted || !isSending(row)) &&
            !(
              row.remote === "scheduled" &&
              (row.remoteAt?.getTime() ?? 0) <= now
            ))
        ) {
          this.takenBack(row, set, say, state);
          return;
        }
        if (!isSending(row)) {
          // Stopped, but it may have been online: another copy only on their word.
          set({ ...NOTHING, retryAt: null, tries: 0 });
          if (row.postedAt || row.problem === "unsure") return;
          h.ask();
          return;
        }
        if (h.exposed) {
          // It had an hour, or was being published: it may have been online.
          h.unsure();
          set(NOTHING);
          return;
        }
        set({ ...NOTHING, tries: row.tries + 1 });
        state("planned");
        if (row.tries + 1 >= MAX_TRIES) h.fail("refused");
        else wait(MINUTE);
        return;
      case "unknown":
        if (h.owed) {
          h.failedOnce();
          wait(MINUTE);
        } else if (h.exposed) {
          if (row.problem !== "unsure") h.unsure();
          set({ doing: doing ?? "publish" });
          // It looks on, quietly: once it is seen online, nobody needs to decide.
          wait(
            h.paced ??
              (now > row.plannedAt.getTime() + 48 * HOUR
                ? 6 * HOUR
                : 15 * MINUTE),
          );
        } else wait(h.paced ?? MINUTE);
    }
  }

  // What the owner hears.

  private record(tx: Tx, k: Key, { type, why }: News): Promise<void> {
    return recordEvent(tx, {
      type,
      actor: "system",
      videoId: k.videoId,
      data: {
        platforms: [k.platform],
        ...(why && { why }),
        ...(type === "post_published" && { on: true }),
      },
    });
  }

  /** In the log of the Autopilot, for a video it began. */
  private async logPosted(tx: Tx, k: Key): Promise<void> {
    const [its] = await tx
      .select({
        channelId: video.channelId,
        title: video.title,
        yesAt: autopilotStart.yesAt,
      })
      .from(autopilotStart)
      .innerJoin(video, eq(video.id, autopilotStart.videoId))
      .where(eq(autopilotStart.videoId, k.videoId));
    if (its)
      await logDecision(tx, {
        kind: "posted",
        channelId: its.channelId,
        videoId: k.videoId,
        details: {
          title: its.title,
          platforms: [k.platform],
          approved: its.yesAt !== null,
        },
      });
  }

  // Whether the Studio was away, and who does not answer.

  private async seen(): Promise<void> {
    const now = new Date(this.now());
    const missed = await this.o.db.transaction(async (tx) => {
      const [before] = await tx.select().from(postingRun).for("update");
      if (!before) {
        await tx
          .insert(postingRun)
          .values({ id: 1, seenAt: now })
          .onConflictDoNothing();
        return [];
      }
      const away = now.getTime() - before.seenAt.getTime() > AWAY_MS;
      // Never back: the clock of the Mac can be set.
      if (now <= before.seenAt) return [];
      const missed = away
        ? await tx
            .select({ videoId: post.videoId, platform: post.platform })
            .from(post)
            .where(
              and(
                inArray(post.state, [...SENDS]),
                isNull(post.postedAt),
                gt(post.plannedAt, before.seenAt),
                lte(post.plannedAt, now),
              ),
            )
        : [];
      await tx.update(postingRun).set({
        seenAt: now,
        ...(missed.length > 0 && { awayFrom: before.seenAt, awayTo: now }),
      });
      return missed;
    });
    const said = JSON.stringify([line("missed", now.getTime())]);
    for (const k of missed)
      await this.o.db
        .update(post)
        .set({ story: sql`${post.story} || ${said}::jsonb` })
        .where(
          and(
            eq(post.videoId, k.videoId),
            eq(post.platform, k.platform),
            isNull(post.remote),
          ),
        );
  }
  /** Since when a platform gives no answer; an answer ends it. */
  private async hear(p: PostingPlatform, answered: boolean): Promise<void> {
    const since = new Date(this.now()).toISOString();
    await this.o.db
      .update(postingRun)
      .set({
        silent: answered
          ? sql`${postingRun.silent} - ${p}::text`
          : sql`${postingRun.silent} || jsonb_build_object(${p}::text, ${since}::text)`,
      })
      .where(
        answered
          ? sql`${postingRun.silent} ? ${p}`
          : sql`not (${postingRun.silent} ? ${p})`,
      );
  }

  /** Nobody asks it anything any more: whether it answers now is not known. */
  private async forgetSilence(): Promise<void> {
    await this.o.db
      .update(postingRun)
      .set({ silent: {} })
      .where(
        sql`${postingRun.silent} <> '{}'::jsonb and not exists (
        select 1 from ${post} where ${postingRun.silent} ? ${post.platform}
          and (${post.doing} is not null or (${post.retryAt} is not null and ${post.postedAt} is null)))`,
      );
  }

  // The bytes a worker sends (TC-6, ADR-M20).

  /**
   * Its bytes may go to the platform: the cover of a post that is online, or
   * what the Studio still sends, with no Stop and on the list. Asked again here, as the Studio
   * may have been cut off before it took the address back.
   */
  private mayArrive(): SQL | undefined {
    const stopped = this.o.db
      .select({ one: sql`1` })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .leftJoin(channelPosting, eq(channelPosting.channelId, video.channelId))
      .leftJoin(settings, eq(settings.id, 1))
      .where(
        and(
          eq(video.id, post.videoId),
          or(
            sql`${post.platform} <> all(${channel.platforms})`,
            eq(settings.postingStopped, true),
            eq(channelPosting.paused, true),
          ),
        ),
      );
    return or(
      eq(post.remote, "online"),
      and(inArray(post.state, [...SENDS]), notExists(stopped)),
    );
  }

  /** A film or a cover that waits for a worker. The address and the link are secrets. */
  async upload(): Promise<UploadClaim | undefined> {
    // Development: nothing leads to those addresses.
    if (this.o.platforms.receive) return undefined;
    const now = new Date(this.now());
    const id = randomUUID();
    const next = async (tx: Tx) => {
      // A Stop waits until this film is handed out, or it is not. Before the
      // post, unlike elsewhere: this never waits for one (`skipLocked`).
      await holdStops(tx);
      const [row] = await tx
        .select()
        .from(post)
        .where(
          and(
            isNotNull(post.sealedUpload),
            or(isNull(post.uploadUntil), lt(post.uploadUntil, now)),
            this.mayArrive(),
          ),
        )
        .orderBy(asc(post.plannedAt), asc(post.videoId))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!row) return undefined;
      const k = row as Row & Key;
      const which = and(
        eq(post.videoId, k.videoId),
        eq(post.platform, k.platform),
      );
      const to = this.address(k, row);
      if (!to) {
        // The key is another one: a new address, and no other upload waits for it.
        await tx
          .update(post)
          .set({
            sealedUpload: null,
            uploadKey: null,
            uploadUntil: null,
            retryAt: null,
            ...(row.remoteRef && { coverAssetId: null }),
          })
          .where(which);
        return "again" as const;
      }
      const out = await outgoing(tx, k.videoId, k.platform, true);
      const file = row.remoteRef
        ? out.cover
        : out.film && { ...out.film, mime: "video/mp4" };
      await tx
        .update(post)
        .set({
          uploadKey: id,
          uploadUntil: new Date(now.getTime() + UPLOAD_LEASE_MS),
        })
        .where(which);
      return file && { file, to };
    };
    let found: Awaited<ReturnType<typeof next>>;
    do found = await this.o.db.transaction(next);
    while (found === "again");
    if (!found) return undefined;
    const { file, to } = found;
    return {
      id,
      from: (await this.o.files.downloadUrl(file.id)).url,
      bytes: file.bytes,
      mime: file.mime,
      to,
    };
  }

  /** What the worker says about it. False: nobody wants it any more, so it stops. */
  async uploadNews(id: string, { state }: UploadNews): Promise<boolean> {
    const now = this.now();
    const [row] = await this.o.db
      .select()
      .from(post)
      .where(and(eq(post.uploadKey, id), isNotNull(post.sealedUpload)));
    if (!row) return false;
    const k = row as Row & Key;
    const cover = row.remoteRef !== null;
    if (state === "sent" && cover) return this.coverSent(k, id);
    const tries = row.uploadTries + 1;
    const givenUp = state === "failed" && cover && tries >= COVER_TRIES;
    const [saved] = await this.o.db
      .update(post)
      .set({
        ...(state === "sending" && {
          uploadUntil: new Date(now + UPLOAD_LEASE_MS),
        }),
        // Not handed out again before the platform was asked for it.
        ...(state === "sent" && {
          uploadUntil: new Date(now + 10 * MINUTE),
          retryAt: null,
        }),
        ...(state === "failed" && {
          uploadUntil: new Date(now + Math.min(tries, 10) * MINUTE),
          uploadTries: tries,
          retryAt: null,
        }),
        // Told once for each copy: the owner sees why its hour may pass.
        ...(state === "failed" &&
          !cover &&
          tries === FILM_TRIES && {
            story: [...row.story, line("not_arrived", now)],
          }),
        ...(givenUp && {
          sealedUpload: null,
          story: [...row.story, line("cover_failed", now)],
        }),
      })
      .where(
        and(
          eq(post.uploadKey, id),
          isNotNull(post.sealedUpload),
          state === "sending" ? this.mayArrive() : undefined,
        ),
      )
      .returning({ id: post.videoId });
    if (saved && state !== "sending" && !cover)
      await this.withLimit(this.advanceAfter(k));
    return saved !== undefined;
  }

  private async coverSent(k: Key, id?: string): Promise<boolean> {
    const said = JSON.stringify([line("cover_sent", this.now())]);
    const done = await this.o.db
      .update(post)
      .set({
        sealedUpload: null,
        story: sql`${post.story} || ${said}::jsonb`,
      })
      .where(
        and(
          eq(post.videoId, k.videoId),
          eq(post.platform, k.platform),
          isNotNull(post.sealedUpload),
          isNotNull(post.remoteRef),
          id ? eq(post.uploadKey, id) : undefined,
        ),
      )
      .returning({ id: post.videoId });
    return done.length > 0;
  }
}

type Say = (what: PostStoryLine["what"], more?: Partial<PostStoryLine>) => void;
/** What `after` does with the row, for the answers to a look. */
interface Hands {
  set: (c: Change) => void;
  say: Say;
  wait: (ms: number) => void;
  state: (to: Row["state"]) => void;
  stuck: () => void;
  /** Whether it is online, whatever its state is. */
  ask: () => void;
  unsure: () => void;
  fail: (problem: PostProblem) => void;
  refused: (problem: PlatformProblem) => void;
  failedOnce: () => void;
  overdue: () => void;
  exposed: boolean;
  owed: boolean;
  paced: number | null;
}

const REFUSALS: readonly PlatformProblem[] = [
  "film_refused",
  "text_refused",
  "refused",
];
const refusalOf = (p: PostProblem | null): PostProblem | undefined =>
  REFUSALS.find((r) => r === p);

/** How often `publish` was followed by "not online", for this copy and since the owner's last word. */
const timesHidden = ({ story }: Row): number =>
  story
    .slice(
      story.findLastIndex((l) => ["sent", "not_there"].includes(l.what)) + 1,
    )
    .filter((l) => l.what === "not_online").length;

/** Its hour there may be removed already: let go on after all, it is given again. */
const unknownHour = (row: Row) => row.remoteTexts?.[0] ?? null;

const line = (what: PostStoryLine["what"], now: number): PostStoryLine => ({
  ...storyLine(what),
  at: new Date(now).toISOString(),
});
