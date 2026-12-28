import {
  PostingPlatform,
  PostNumbers,
  type Counts,
  type NumbersProblem,
  type PlatformProblem,
} from "@media/schema";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  account,
  accountFollowers,
  channel,
  post,
  postNumbers,
  postNumbersDay,
  video,
} from "../db/schema.js";
import { nextReading, withOlder } from "../domain/numbers.js";
import type { NotifyLog } from "../notify/notifications.js";
import { place } from "./accounts.js";
import { PLANNED_STATES } from "./planning.js";
import { PlatformError, timed, type Platforms, type Who } from "./platform.js";
import type { Vault } from "./vault.js";

// Collects the numbers of the posts and the followers of the accounts (PRD
// FR-ST-1, ADR-M22). It only reads at the platforms. For each one: a short
// transaction moves its next time on, so that nobody else asks; the platform is
// asked with no lock; and the answer is stored if that time is still the one
// it was moved to. A cut leaves nothing behind: it is asked again after the lease.

/** Every ten minutes, and never in the minute of a full or half hour, when videos go out. */
export const NUMBERS_CRON = "7-59/10 * * * *";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Longer than the three calls one post can need. */
const LEASE_MS = 5 * MINUTE;
/** For each platform in one run: after a long sleep it catches up over some runs. */
const PER_RUN = 10;
/** This near to the hour of a post, its platform is left to the posting. */
const POSTING_MS = 10 * MINUTE;
const SILENT_MS = 30 * MINUTE;
/** The first reading: before it there is little to tell. */
const FIRST_MS = HOUR;

/** What names the post at its platform; null: nobody knows where it is. */
export const SOURCE = sql<
  string | null
>`case when ${post.remote} = 'online' then 'id:' || ${post.remoteRef} else 'link:' || ${post.link} end`;

type Account = typeof account.$inferSelect;
type Failed = {
  problem: PlatformProblem;
  retryAt: Date | null;
};
/** What came of asking for one post. */
type Told =
  | { ref: string; numbers: PostNumbers }
  | {
      ref: string | null;
      why: "not_found" | "gone" | "refused" | "odd_answer";
    };

export interface NumbersOptions {
  db: Db;
  vault: Vault;
  platforms: Platforms;
  log?: NotifyLog;
  now?: () => number;
}

export class Numbers {
  private readonly now: () => number;

  constructor(private readonly o: NumbersOptions) {
    this.now = o.now ?? Date.now;
  }

  /** One pass: at each platform, what is due, one call after the other. */
  async run(): Promise<void> {
    await Promise.all(
      PostingPlatform.options.map(async (platform) => {
        try {
          await this.follow(platform);
          for (let i = 0; i < PER_RUN; i += 1) {
            if (await this.mustWait(platform)) return;
            const went =
              (await this.followers(platform)) ?? (await this.post(platform));
            if (!went) return;
          }
        } catch {
          // The database, or a video that was deleted meanwhile.
          this.o.log?.warn({}, "numbers: tried again in ten minutes");
        }
      }),
    );
  }

  /** Every post that is out and can be found; one that is another post now starts anew. */
  private async follow(platform: PostingPlatform): Promise<void> {
    const its = and(
      eq(post.videoId, postNumbers.videoId),
      eq(post.platform, postNumbers.platform),
    );
    await this.o.db.delete(postNumbers).where(
      and(
        eq(postNumbers.platform, platform),
        inArray(
          postNumbers.videoId,
          this.o.db
            .select({ id: post.videoId })
            .from(post)
            .where(
              and(
                its,
                isNotNull(post.postedAt),
                sql`${SOURCE} is distinct from ${postNumbers.source}`,
              ),
            ),
        ),
      ),
    );
    const found = await this.o.db
      .select({
        videoId: post.videoId,
        postedAt: post.postedAt,
        source: SOURCE,
        ref: sql<
          string | null
        >`case when ${post.remote} = 'online' then ${post.remoteRef} end`,
        externalId: account.externalId,
      })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .innerJoin(
        account,
        and(
          eq(account.channelId, channel.id),
          eq(account.platform, sql`${post.platform}`),
        ),
      )
      .leftJoin(postNumbers, its)
      .where(
        and(
          eq(post.platform, platform),
          isNotNull(post.postedAt),
          isNotNull(SOURCE),
          isNull(postNumbers.videoId),
          eq(account.state, "connected"),
          isNull(channel.archivedAt),
          eq(channel.sample, false),
        ),
      );
    if (found.length > 0)
      await this.o.db
        .insert(postNumbers)
        .values(
          found.map(({ postedAt, source, ...row }) => ({
            ...row,
            platform,
            source: source!,
            nextAt: new Date(postedAt!.getTime() + FIRST_MS),
          })),
        )
        .onConflictDoNothing();
  }

  /** Posting comes first; and a limit of the platform is waited for. */
  private async mustWait(platform: PostingPlatform): Promise<boolean> {
    const now = this.now();
    const limited = await this.o.db.$count(
      account,
      and(
        eq(account.platform, platform),
        gt(account.numbersAfter, new Date(now)),
      ),
    );
    if (limited > 0) return true;
    const posting = await this.o.db.$count(
      post,
      and(
        eq(post.platform, platform),
        inArray(post.state, PLANNED_STATES),
        isNull(post.postedAt),
        // One that is left over, without an account, holds nothing for ever.
        gt(post.plannedAt, new Date(now - DAY)),
        or(
          eq(post.state, "sending"),
          isNotNull(post.doing),
          gt(post.retryAt, new Date(now)),
          and(
            gt(post.plannedAt, new Date(now - POSTING_MS)),
            lt(post.plannedAt, new Date(now + POSTING_MS)),
          ),
        ),
      ),
    );
    return posting > 0;
  }

  /** The accounts that can be asked now. */
  private usable(platform: PostingPlatform) {
    return and(
      eq(account.platform, platform),
      eq(account.state, "connected"),
      or(
        isNull(account.closingAt),
        lt(account.closingAt, new Date(this.now() - 2 * MINUTE)),
      ),
      isNull(channel.archivedAt),
      eq(channel.sample, false),
    );
  }

  /** Asks the platform. What it refuses comes back as an answer. */
  private async ask<T>(
    a: Account,
    work: (call: <R>(w: (who: Who) => Promise<R>) => Promise<R>) => Promise<T>,
  ): Promise<{ told: T } | { failed: Failed }> {
    try {
      const who = {
        externalId: a.externalId,
        secret: this.o.vault.open(a.sealed, place(a.id)),
      };
      return { told: await work((w) => timed(a.platform, who, w)) };
    } catch (error) {
      if (error instanceof PlatformError)
        return { failed: { problem: error.problem, retryAt: error.retryAt } };
      // Sealed with a key that is not there any more.
      if (error instanceof Error && error.name === "SealError")
        return { failed: { problem: "sign_in", retryAt: null } };
      throw error;
    }
  }

  /**
   * What a refusal means for the account, and when to ask again; null: that
   * depends on what was asked for. It never says that an account may not post:
   * it only learned that the numbers cannot be read.
   */
  private async after(
    a: Account,
    { problem, retryAt }: Failed,
  ): Promise<Date | null> {
    const now = this.now();
    const same = and(eq(account.id, a.id), eq(account.sealed, a.sealed));
    if (problem === "sign_in") {
      await this.o.db
        .update(account)
        .set({ state: "sign_in", checkedAt: new Date(now) })
        .where(same);
      // Due at once after the new sign-in: until then nobody asks.
      return new Date(now);
    }
    if (problem === "limit") {
      const until = new Date(
        Math.min(
          Math.max(retryAt?.getTime() ?? now + HOUR, now + MINUTE),
          now + DAY,
        ),
      );
      await this.o.db
        .update(account)
        .set({ numbersAfter: until })
        .where(eq(account.id, a.id));
      return until;
    }
    return problem === "no_answer" ? new Date(now + SILENT_MS) : null;
  }

  // The followers of one account, once on each day (UTC). Undefined: none is
  // due; false: the platform is left alone until the next run.

  private async followers(
    platform: PostingPlatform,
  ): Promise<boolean | undefined> {
    const now = this.now();
    const lease = new Date(now + LEASE_MS);
    const a = await this.o.db.transaction(async (tx) => {
      const [due] = await tx
        .select({ account })
        .from(account)
        .innerJoin(channel, eq(channel.id, account.channelId))
        .where(
          and(
            this.usable(platform),
            or(
              isNull(account.followersNextAt),
              lte(account.followersNextAt, new Date(now)),
            ),
          ),
        )
        .orderBy(asc(account.id))
        .limit(1)
        .for("update", { of: account, skipLocked: true });
      if (!due) return undefined;
      await tx
        .update(account)
        .set({ followersNextAt: lease })
        .where(eq(account.id, due.account.id));
      return due.account;
    });
    if (!a) return undefined;
    const part = this.o.platforms.parts[platform];
    const answer = await this.ask(a, (call) => call((w) => part.account(w)));
    if ("failed" in answer) {
      const next = await this.after(a, answer.failed);
      await this.o.db
        .update(account)
        .set({ followersNextAt: next ?? new Date(this.now() + DAY) })
        .where(and(eq(account.id, a.id), eq(account.followersNextAt, lease)));
      return !leavesAlone(answer.failed);
    }
    const at = new Date(this.now());
    const told = answer.told.followers;
    const known = told === null || (Number.isSafeInteger(told) && told >= 0);
    await this.o.db.transaction(async (tx) => {
      // The channel first, as whoever deletes it does.
      const [c] = await tx
        .select({ id: channel.id })
        .from(channel)
        .where(eq(channel.id, a.channelId))
        .for("key share");
      if (!c) return;
      const [still] = await tx
        .update(account)
        .set({
          followersNextAt: new Date(
            known
              ? (Math.floor(at.getTime() / DAY) + 1) * DAY
              : at.getTime() + DAY,
          ),
        })
        .where(and(eq(account.id, a.id), eq(account.followersNextAt, lease)))
        .returning({ id: account.id });
      if (!still || !known) return;
      await tx
        .insert(accountFollowers)
        .values({
          channelId: a.channelId,
          platform,
          externalId: a.externalId,
          day: dayOf(at),
          at,
          followers: told,
        })
        .onConflictDoUpdate({
          target: [
            accountFollowers.channelId,
            accountFollowers.platform,
            accountFollowers.externalId,
            accountFollowers.day,
          ],
          set: {
            at,
            followers: sql`coalesce(excluded.followers, ${accountFollowers.followers})`,
          },
        });
    });
    return true;
  }

  // One post. False: nothing is due, or the platform is left alone.

  private async post(platform: PostingPlatform): Promise<boolean> {
    const lease = new Date(this.now() + LEASE_MS);
    const c = await this.claim(platform, lease);
    if (!c) return false;
    const answer = await this.ask(c.account, (call) => this.read(c, call));
    const now = this.now();
    const at = new Date(now);
    const next = nextReading(c.postedAt.getTime(), now);
    const later = next === null ? null : new Date(Math.max(next, now + DAY));
    const waits =
      "failed" in answer ? await this.after(c.account, answer.failed) : null;
    const mine = and(
      eq(postNumbers.videoId, c.row.videoId),
      eq(postNumbers.platform, platform),
      eq(postNumbers.source, c.row.source),
      eq(postNumbers.nextAt, lease),
    );
    if ("failed" in answer) {
      await this.o.db
        .update(postNumbers)
        .set({
          nextAt: waits ?? later,
          problem: problemOf(answer.failed.problem),
        })
        .where(mine);
      return !leavesAlone(answer.failed);
    }
    const { told } = answer;
    if ("why" in told) {
      await this.o.db
        .update(postNumbers)
        .set({ nextAt: later, ref: told.ref, problem: told.why })
        .where(mine);
      return true;
    }
    const { ref, numbers } = told;
    await this.o.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(postNumbers)
        .where(mine)
        .for("update");
      if (!row) return;
      const known = withOlder(
        row.readAt && {
          numbers: numbersIn(row),
          readAt: row.readAt,
          older: row.older,
        },
        numbers,
      );
      await tx
        .update(postNumbers)
        .set({
          ...known.numbers,
          older: known.older,
          ref,
          externalId: c.account.externalId,
          readAt: at,
          nextAt: next === null ? null : new Date(next),
          problem: null,
        })
        .where(mine);
      const counts = countsIn(numbers);
      const kept = <K extends keyof typeof counts>(field: K) =>
        sql`coalesce(${sql.raw(`excluded."${postNumbersDay[field].name}"`)}, ${postNumbersDay[field]})`;
      await tx
        .insert(postNumbersDay)
        .values({
          videoId: row.videoId,
          platform,
          day: dayOf(at),
          at,
          ...counts,
        })
        .onConflictDoUpdate({
          target: [
            postNumbersDay.videoId,
            postNumbersDay.platform,
            postNumbersDay.day,
          ],
          set: {
            at,
            final: counts.final,
            views: kept("views"),
            likes: kept("likes"),
            comments: kept("comments"),
            shares: kept("shares"),
            saves: kept("saves"),
            averageWatchMs: kept("averageWatchMs"),
            after3s: kept("after3s"),
          },
        });
    });
    return true;
  }

  /** The newest post that is due, with its account. */
  private claim(platform: PostingPlatform, lease: Date) {
    return this.o.db.transaction(async (tx) => {
      const [due] = await tx
        .select({ row: postNumbers, account, postedAt: post.postedAt })
        .from(postNumbers)
        .innerJoin(
          post,
          and(
            eq(post.videoId, postNumbers.videoId),
            eq(post.platform, postNumbers.platform),
          ),
        )
        .innerJoin(video, eq(video.id, post.videoId))
        .innerJoin(channel, eq(channel.id, video.channelId))
        .innerJoin(account, eq(account.channelId, channel.id))
        .where(
          and(
            this.usable(platform),
            eq(postNumbers.platform, platform),
            lte(postNumbers.nextAt, new Date(this.now())),
            isNotNull(post.postedAt),
            eq(postNumbers.source, SOURCE),
            // Never read yet: the account of now may be the right one.
            or(
              eq(postNumbers.externalId, account.externalId),
              isNull(postNumbers.readAt),
            ),
          ),
        )
        .orderBy(desc(post.postedAt), asc(post.videoId))
        .limit(1)
        .for("update", { of: postNumbers, skipLocked: true });
      if (!due) return undefined;
      await tx
        .update(postNumbers)
        .set({ nextAt: lease })
        .where(
          and(
            eq(postNumbers.videoId, due.row.videoId),
            eq(postNumbers.platform, platform),
          ),
        );
      return { ...due, postedAt: due.postedAt! };
    });
  }

  private async read(
    {
      row,
      account: a,
    }: { row: typeof postNumbers.$inferSelect; account: Account },
    call: <R>(w: (who: Who) => Promise<R>) => Promise<R>,
  ): Promise<Told> {
    const part = this.o.platforms.parts[a.platform];
    const ref =
      row.ref ??
      (await call((w) => part.find(w, row.source.slice("link:".length))));
    if (ref === null) return { ref, why: "not_found" };
    try {
      const answer = PostNumbers.safeParse(
        await call((w) => part.numbers(w, ref)),
      );
      return answer.success
        ? { ref, numbers: rounded(answer.data) }
        : { ref, why: "odd_answer" };
    } catch (error) {
      if (!(error instanceof PlatformError && error.problem === "refused"))
        throw error;
      // Whether the owner deleted it there, or it only does not tell.
      const look = await call((w) => part.look(w, { ref, upload: null }));
      return { ref, why: look.state === "gone" ? "gone" : "refused" };
    }
  }
}

/** The answer says something about the platform, not about this post or account. */
const leavesAlone = ({ problem }: Failed) =>
  problem === "no_answer" || problem === "limit";

/** The words of posting for what can also happen to a reading. */
const problemOf = (p: PlatformProblem): NumbersProblem =>
  p === "film_refused" || p === "text_refused" ? "refused" : p;

const round = (share: number) => Math.round(share * 10_000) / 10_000;
const rounded = (n: PostNumbers): PostNumbers => ({
  ...n,
  after3s: n.after3s === null ? null : round(n.after3s),
  watching: n.watching?.map(round) ?? null,
});

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** Without the curve, and without what else a row holds. */
export const countsIn = (n: Counts): Counts => ({
  views: n.views,
  likes: n.likes,
  comments: n.comments,
  shares: n.shares,
  saves: n.saves,
  averageWatchMs: n.averageWatchMs,
  after3s: n.after3s,
  final: n.final,
});
export const numbersIn = (n: PostNumbers): PostNumbers => ({
  ...countsIn(n),
  watching: n.watching,
});
