import {
  ACCESS_WARN_MS,
  DEFAULT_POSTING,
  PostingPlatform,
  type AccountAction,
  type BufferSignIn,
  type ChannelAccounts,
  type Platform,
  type SignInRequest,
} from "@media/schema";
import {
  and,
  asc,
  eq,
  ne,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
} from "drizzle-orm";
import { recordEvent, settlePostNews } from "../activity/events.js";
import { recordVideoHistory } from "../trends/history.js";
import { need } from "../api/errors.js";
import type { Db } from "../db/client.js";
import {
  account,
  asset,
  channel,
  channelPosting,
  post,
  video,
} from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import { notInSample } from "../samples/guard.js";
import type { AssetService } from "../storage/assets.js";
import { Accounts } from "./accounts.js";
import type { Tx } from "../pipeline/steps.js";
import {
  hourThere,
  isExposed,
  isUnsure,
  lockHours,
  storyLine,
} from "./planning.js";
import { NOTHING, type Sending } from "./sending.js";
import { PlatformError, timed, type Platforms } from "./platform.js";
import { BACK_PATH, SignIns, type Taken } from "./sign-ins.js";
import { SealError, type Vault } from "./vault.js";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const within = (end: Date | null, ms: number) =>
  end !== null && end.getTime() <= Date.now() + ms;
const order = PostingPlatform.options;

function pending(db: Db, id: string) {
  return and(
    inArray(
      post.videoId,
      db.select({ id: video.id }).from(video).where(eq(video.channelId, id)),
    ),
    isNull(post.postedAt),
    inArray(post.state, ["planned", "handed", "sending", "ask"]),
  );
}

/** Locks a channel whose posting may change. */
export async function editable(db: Db, id: string) {
  const [c] = await db
    .select()
    .from(channel)
    .where(eq(channel.id, id))
    .for("no key update");
  if (!c) throw new NotFoundError("Channel not found");
  notInSample(c);
  if (c.archivedAt || c.deletingAt)
    throw new ConflictError("Restore the channel first.");
  return c;
}

/** The owner puts them on the channel's list. Nothing that was stopped comes back by that (FR-PO-12). */
async function addPlatforms(
  tx: Tx,
  id: string,
  list: readonly Platform[],
  add: readonly PostingPlatform[],
): Promise<void> {
  const platforms = [...new Set([...list, ...add])];
  if (platforms.length === list.length) return;
  const [c] = await tx
    .update(channel)
    .set({ platforms })
    .where(eq(channel.id, id))
    .returning({ name: channel.name });
  await recordEvent(tx, {
    type: "channel_updated",
    actor: "owner",
    channelId: id,
    data: { name: c!.name },
  });
}

type Connect = Extract<AccountAction, { action: "connect" }>;

/** Of a post its platform still has, or may have. */
const isThere = or(
  inArray(post.remote, ["film", "ready", "scheduled"]),
  isNotNull(post.doing),
);

/** The accounts of a channel, for the pages (FR-PO-1). */
export class Connections {
  private readonly signIns: SignIns | undefined;

  constructor(
    private readonly db: Db,
    private readonly vault?: Vault,
    private readonly platforms?: Platforms,
    private readonly assets?: AssetService,
    /** Takes back what a platform has before its account goes. */
    private readonly sending?: Sending,
    /** The Studio's own address, as the companies know it. */
    address = "http://localhost:8080",
  ) {
    this.signIns = platforms && new SignIns(platforms, address + BACK_PATH);
  }

  async list(id: string): Promise<ChannelAccounts> {
    const rows = await this.db
      .select({
        platform: account.platform,
        name: account.name,
        state: account.state,
        endsAt: account.endsAt,
        connectedAt: account.connectedAt,
        checkedAt: account.checkedAt,
        pictureAssetId: account.pictureAssetId,
      })
      .from(account)
      .where(eq(account.channelId, id));
    const posts = await this.db
      .select({ platform: post.platform })
      .from(post)
      .where(pending(this.db, id));
    const left = await this.left(this.db, id);
    const [its] = await this.db
      .select({ platforms: channel.platforms })
      .from(channel)
      .where(eq(channel.id, id));
    const [posting] = await this.db
      .select({ aiLabel: channelPosting.aiLabel })
      .from(channelPosting)
      .where(eq(channelPosting.channelId, id));
    return {
      ...(this.platforms?.bufferChoices &&
        this.vault && {
          bufferKeys: await this.db
            .select({
              accountId: account.id,
              channel: channel.name,
            })
            .from(account)
            .innerJoin(channel, eq(channel.id, account.channelId))
            .where(
              and(
                eq(account.platform, "tiktok"),
                ne(account.channelId, id),
                isNull(channel.archivedAt),
                isNull(channel.deletingAt),
              ),
            ),
        }),
      available: !!this.vault && !!this.platforms,
      platforms: its?.platforms ?? [],
      kind: this.platforms?.kind ?? null,
      on: [...(this.platforms?.on ?? [])],
      aiLabel: posting?.aiLabel ?? DEFAULT_POSTING.aiLabel,
      accounts: rows.map((a) => ({
        ...a,
        state:
          a.state === "connected" && within(a.endsAt, ACCESS_WARN_MS)
            ? "ending"
            : a.state,
        endsAt: a.endsAt?.toISOString() ?? null,
        connectedAt: a.connectedAt.toISOString(),
        checkedAt: a.checkedAt.toISOString(),
        planned: posts.filter((p) => p.platform === a.platform).length,
        left: left
          .filter((l) => l.platform === a.platform)
          .map((l) => ({
            videoId: l.videoId,
            title: l.title,
            // The hour it has there: the owner may have moved it since.
            plannedAt: (hourThere(l) ?? l.plannedAt).toISOString(),
            what: whatIsLeft(l),
            link: this.sending?.manage(a.platform, l.ref) ?? null,
          })),
      })),
    };
  }

  /** What the platforms of a channel still have of its videos, or may have. */
  private left(db: Db | Tx, id: string) {
    return db
      .select({
        videoId: post.videoId,
        platform: post.platform,
        title: video.title,
        plannedAt: post.plannedAt,
        remote: post.remote,
        doing: post.doing,
        problem: post.problem,
        ref: post.remoteRef,
        remoteAt: post.remoteAt,
        story: post.story,
      })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(
        and(
          eq(video.channelId, id),
          inArray(post.platform, [...PostingPlatform.options]),
          isThere,
        ),
      )
      .orderBy(asc(post.plannedAt), asc(post.videoId));
  }

  private async verify(id: string, ids: string[]) {
    if (!ids.length) return;
    const rows = await this.db
      .select()
      .from(asset)
      .where(
        and(
          eq(asset.channelId, id),
          eq(asset.kind, "brand"),
          inArray(asset.id, ids),
        ),
      );
    if (
      rows.length !== ids.length ||
      rows.some(
        (r) =>
          !["image/png", "image/jpeg", "image/webp"].includes(r.mime) ||
          r.bytes > 5242880,
      )
    )
      throw new RejectedError(
        "Choose a PNG, JPEG or WebP of up to 5 MB for this channel.",
      );
    await need(this.assets, "object storage").verify(ids);
  }

  async change(id: string, input: AccountAction) {
    if (input.action === "picture") {
      if (input.assetId) await this.verify(id, [input.assetId]);
      await this.db.transaction(async (tx) => {
        await editable(tx, id);
        await tx
          .update(channel)
          .set({ pictureSource: "owner", pictureAssetId: input.assetId })
          .where(eq(channel.id, id));
      });
    } else if (input.action === "add_platform")
      await this.db.transaction(async (tx) => {
        const { platforms } = await editable(tx, id);
        await addPlatforms(tx, id, platforms, [input.platform]);
      });
    else if (input.action === "ai_label") {
      const { on: aiLabel } = input;
      await this.db.transaction(async (tx) => {
        await editable(tx, id);
        // Without a row the channel has the defaults; the new one keeps them.
        await tx
          .insert(channelPosting)
          .values({ channelId: id, aiLabel })
          .onConflictDoUpdate({
            target: channelPosting.channelId,
            set: { aiLabel },
          });
      });
      // What a platform has already carries the old one, and may be about to go out.
      await this.sending?.settle({ channelId: id });
    } else if (input.action === "connect") {
      const unchanged = await this.connect(id, input);
      return {
        ...(await this.list(id)),
        ...(unchanged.length && { unchanged }),
      };
    } else if (input.action === "disconnect") await this.disconnect(id, input);
    else await this.check(id, input.platform);
    return this.list(id);
  }

  private need(): SignIns {
    if (!this.vault || !this.signIns)
      throw new ConflictError("Accounts cannot be connected yet.");
    return this.signIns;
  }

  async bufferSignIn(input: BufferSignIn) {
    const attempts = this.need();
    if (!this.platforms?.bufferChoices)
      throw new ConflictError("Buffer is off.");
    const key =
      "key" in input
        ? input.key
        : await new Accounts(this.db, this.vault).bufferKey(input.accountId);
    return attempts.fromKey(key);
  }

  async signIn({ platform, instagramOnly }: SignInRequest) {
    return this.need().begin(platform, instagramOnly);
  }
  signInNow(id: string) {
    return this.need().get(id);
  }
  async cameBack(answer: Parameters<SignIns["cameBack"]>[0]) {
    return (await this.signIns?.cameBack(answer)) ?? false;
  }

  /** The sign-in is used up, unless the connection does not come about. */
  private async connect(id: string, input: Connect) {
    const taken = this.need().take(input.signIn);
    try {
      const unchanged = await this.connectOne(id, input, taken);
      if (unchanged !== undefined) this.need().forgetKeys();
      return unchanged ?? [];
    } catch (error) {
      taken.giveBack();
      throw error;
    }
  }

  private async connectOne(
    id: string,
    input: Connect,
    { choices, signIn }: Taken,
  ) {
    const choice = choices[input.choice];
    if (!choice)
      throw new ConflictError("No account came back. Try signing in again.");
    const selected = order.filter((p) => choice.accounts[p]);
    if (
      Object.keys(input.pictures).some(
        (p) => !selected.includes(PostingPlatform.parse(p)),
      )
    )
      throw new RejectedError("Choose pictures for these accounts only.");
    const { add = [] } = input;
    if (add.some((p) => !selected.includes(p)))
      throw new RejectedError("Add the platforms of these accounts only.");
    await this.verify(id, Object.values(input.pictures));
    return this.db.transaction(async (tx) => {
      const c = await editable(tx, id);
      const access = new Accounts(tx, this.vault);
      const unchanged = signIn
        ? undefined
        : await access.replaceBufferKey(
            id,
            choice.accounts.tiktok!,
            choices.map((c) => c.accounts.tiktok!),
          );
      for (const p of selected) {
        await access.connect(
          id,
          p,
          choice.accounts[p]!,
          input.pictures[p] ?? null,
        );
      }
      for (const p of signIn?.platforms.filter((p) => choice.missing[p]) ??
        []) {
        await tx
          .update(account)
          .set({ state: "sign_in" })
          .where(and(eq(account.channelId, id), eq(account.platform, p)));
      }
      await addPlatforms(tx, id, c.platforms, add);
      const first = selected.find((p) => input.pictures[p]);
      if (
        first &&
        c.pictureSource !== "owner" &&
        (!c.pictureSource ||
          order.indexOf(first) <= order.indexOf(c.pictureSource))
      ) {
        await tx
          .update(channel)
          .set({ pictureSource: first, pictureAssetId: input.pictures[first]! })
          .where(eq(channel.id, id));
      }
      return unchanged;
    });
  }

  /**
   * The platform is asked with nothing locked. What it says counts only for the
   * access it was asked with: a reconnect meanwhile is newer.
   */
  private async check(id: string, p: PostingPlatform) {
    const part = need(this.platforms, "platforms").parts[p];
    const a = await this.db.transaction(async (tx) => {
      await editable(tx, id);
      const [row] = await tx
        .select()
        .from(account)
        .where(and(eq(account.channelId, id), eq(account.platform, p)));
      if (!row) throw new NotFoundError("Account not connected.");
      return row;
    });
    const access = new Accounts(this.db, this.vault);
    const same = and(eq(account.id, a.id), eq(account.sealed, a.sealed));
    try {
      let who = access.open(a);
      let renewed: Partial<typeof account.$inferInsert> = {};
      let { endsAt } = a;
      if (within(endsAt, WEEK)) {
        const next = await timed(p, who, (w) => part.renew(w));
        who = { ...who, secret: next.secret };
        // An end that is not named again is still the one that was.
        if (next.endsAt !== undefined) endsAt = next.endsAt;
        renewed = access.sealed(a.id, { secret: next.secret, endsAt });
        // At once: the old access may end with the new one.
        const kept = await this.db
          .update(account)
          .set(renewed)
          .where(same)
          .returning({ id: account.id });
        if (kept.length === 0) return;
      }
      const profile = await timed(p, who, (w) => part.account(w));
      if (profile.endsAt !== undefined) endsAt = profile.endsAt;
      // It is good after its end, and longer than an access of an hour lives:
      // it has none (any more).
      else if (within(endsAt, -2 * HOUR)) endsAt = null;
      await this.db
        .update(account)
        .set({
          name: profile.name,
          endsAt,
          state: "connected",
          checkedAt: new Date(),
        })
        .where(
          and(
            eq(account.id, a.id),
            eq(account.sealed, renewed.sealed ?? a.sealed),
          ),
        );
    } catch (error) {
      const problem =
        error instanceof PlatformError ? error.problem : undefined;
      if (
        !(error instanceof SealError) &&
        problem !== "sign_in" &&
        problem !== "account_refused"
      )
        throw new ConflictError(
          "The account could not be checked. Try again later.",
        );
      await this.db
        .update(account)
        .set({ state: problem === "account_refused" ? "refused" : "sign_in" })
        .where(same);
    }
  }

  async renewDue() {
    if (!this.platforms || !this.vault) return;
    const due = await this.db
      .select({ id: account.channelId, platform: account.platform })
      .from(account)
      .innerJoin(channel, eq(channel.id, account.channelId))
      .where(
        and(
          isNull(channel.archivedAt),
          isNull(channel.deletingAt),
          eq(account.state, "connected"),
          or(
            lte(account.endsAt, new Date(Date.now() + WEEK)),
            lte(account.checkedAt, new Date(Date.now() - 86400000)),
          ),
        ),
      );
    for (const a of due) {
      try {
        await this.check(a.id, a.platform);
      } catch (error) {
        if (!(error instanceof ConflictError || error instanceof NotFoundError))
          throw error;
      }
    }
  }

  /**
   * First everything comes back from the platform. What does not, because the
   * account is lost, stays there only when the owner has seen the list and says
   * so: each of those keeps a line that tells it.
   */
  private async disconnect(
    id: string,
    input: Extract<AccountAction, { action: "disconnect" }>,
  ) {
    const p = input.platform;
    const its = and(eq(account.channelId, id), eq(account.platform, p));
    const planned = async (tx: Tx) => {
      await editable(tx, id);
      const [a] = await tx.select().from(account).where(its);
      if (!a) throw new NotFoundError("Account not connected.");
      const videos = await tx
        .select({ id: video.id })
        .from(video)
        .innerJoin(post, eq(post.videoId, video.id))
        .where(
          and(eq(video.channelId, id), pending(tx, id), eq(post.platform, p)),
        )
        .orderBy(asc(video.id))
        .for("update", { of: video });
      // No video takes an hour with this account meanwhile.
      await lockHours(tx, id);
      const rows = await tx
        .select()
        .from(post)
        .where(and(pending(tx, id), eq(post.platform, p)))
        .for("update");
      if (rows.length !== input.planned || rows.length !== videos.length)
        throw new ConflictError("The plans changed. Check them again.");
      if (
        !input.anyway &&
        rows.some((r) => isUnsure(r) || r.state === "sending")
      )
        throw new ConflictError("Check whether the video is online first.");
      return { a, rows };
    };
    /** With those that are stopped and not given back yet: only this account can do that. */
    const there = async (db: Db | Tx) =>
      (await this.left(db, id)).filter((l) => l.platform === p);
    // First nothing more goes there, and what is there comes back: with the
    // calls to the platform outside of any transaction.
    await this.db.transaction(async (tx) => {
      const { a } = await planned(tx);
      await tx
        .update(account)
        .set({ closingAt: new Date() })
        .where(eq(account.id, a.id));
    });
    try {
      if ((await there(this.db)).length > 0)
        await this.sending?.settle({ channelId: id });
      await this.db.transaction(async (tx) => {
        const { a, rows } = await planned(tx);
        const left = await there(tx);
        if (left.length > 0) {
          if (!input.anyway)
            throw new ConflictError(
              "Could not take the video back. Try again.",
            );
          await this.leave(tx, p, left, input);
        }
        const gone = new Set(left.map((l) => l.videoId));
        // One that an earlier account left there keeps its question.
        const back = rows.filter((r) => !gone.has(r.videoId) && !isUnsure(r));
        for (const r of back)
          if (input.keep) {
            await recordVideoHistory(tx, r.videoId, {
              kind: "post_by_hand",
              actor: "owner",
              data: { platforms: [p] },
            });
            await tx
              .update(post)
              .set({
                state: "hand",
                remoteRef: null,
                sealedUpload: null,
                retryAt: null,
                approvedAt: null,
                problem: null,
                story: [
                  ...r.story,
                  { at: new Date().toISOString(), what: "left_to_owner" },
                ],
              })
              .where(and(eq(post.videoId, r.videoId), eq(post.platform, p)));
          }
        if (!input.keep)
          for (const r of back)
            await recordVideoHistory(tx, r.videoId, {
              kind: "post_removed",
              actor: "owner",
              data: { platforms: [p] },
            });
        if (!input.keep && back.length)
          await tx.delete(post).where(
            and(
              eq(post.platform, p),
              inArray(
                post.videoId,
                back.map((r) => r.videoId),
              ),
            ),
          );
        await tx.delete(account).where(eq(account.id, a.id));
      });
    } catch (error) {
      await this.db.update(account).set({ closingAt: null }).where(its);
      throw error;
    }
  }

  /** Nobody can take these back any more. Each keeps that, and is never sent again by itself. */
  private async leave(
    tx: Tx,
    p: PostingPlatform,
    left: Awaited<ReturnType<Connections["left"]>>,
    input: Extract<AccountAction, { action: "disconnect" }>,
  ): Promise<void> {
    if (left.some((l) => !input.anyway!.includes(l.videoId)))
      throw new ConflictError("The plans changed. Check them again.");
    for (const l of left) {
      const its = and(eq(post.videoId, l.videoId), eq(post.platform, p));
      const [row] = await tx.select().from(post).where(its).for("update");
      if (row!.busyUntil && row!.busyUntil.getTime() > Date.now())
        throw new ConflictError(
          "The Studio is talking to the platform right now. Try again in two minutes.",
        );
      const what = whatIsLeft(row!);
      const at = hourThere(row!);
      const open = row!.postedAt === null && row!.state !== "hand";
      const over = ["stopped", "failed"].includes(row!.state);
      const link = this.sending?.manage(p, row!.remoteRef);
      if (open && what === "hidden" && !over && input.keep)
        await recordVideoHistory(tx, l.videoId, {
          kind: "post_by_hand",
          actor: "owner",
          data: { platforms: [p] },
        });
      await tx
        .update(post)
        .set({
          ...NOTHING,
          // Until this has passed, "it is not there" proves nothing.
          remoteAt: at,
          retryAt: null,
          approvedAt: null,
          ...(open &&
            what === "hidden" &&
            !over && {
              state: input.keep ? ("hand" as const) : ("stopped" as const),
              problem: null,
            }),
          // It is, or will be, online without the Studio: only the owner can
          // say so, and no other one goes out before that. A Stop stays one.
          ...(open &&
            what !== "hidden" && {
              state:
                row!.state === "stopped"
                  ? ("stopped" as const)
                  : ("ask" as const),
              problem: "unsure" as const,
            }),
          story: [
            ...row!.story,
            {
              ...storyLine("left_there", what === "goes_out" ? at! : undefined),
              ...(link && { link }),
            },
          ],
        })
        .where(its);
      await settlePostNews(tx, l.videoId);
    }
  }
}

function whatIsLeft(
  p: Parameters<typeof hourThere>[0] &
    Pick<typeof post.$inferSelect, "problem">,
): ChannelAccounts["accounts"][number]["left"][number]["what"] {
  const at = hourThere(p);
  if (at && at.getTime() > Date.now()) return "goes_out";
  return isExposed(p) || isUnsure(p) ? "unsure" : "hidden";
}
