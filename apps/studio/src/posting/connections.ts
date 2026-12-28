import {
  DEFAULT_POSTING,
  PostingPlatform,
  type AccountAction,
  type ChannelAccounts,
} from "@media/schema";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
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
import { isUnsure, lockHours } from "./planning.js";
import type { Sending } from "./sending.js";
import { PlatformError, timed, type Platforms } from "./platform.js";
import { SealError, type Vault } from "./vault.js";

const WEEK = 7 * 86400000;
const ending = (end: Date | null) =>
  end !== null && end.getTime() <= Date.now() + WEEK;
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

/** FR-PO-1. Only the simulator can complete a sign-in here. #373 owns redirects. */
export class Connections {
  constructor(
    private readonly db: Db,
    private readonly vault?: Vault,
    private readonly platforms?: Platforms,
    private readonly assets?: AssetService,
    /** Takes back what a platform has before its account goes. */
    private readonly sending?: Sending,
  ) {}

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
    const [posting] = await this.db
      .select({ aiLabel: channelPosting.aiLabel })
      .from(channelPosting)
      .where(eq(channelPosting.channelId, id));
    return {
      available: !!this.vault && !!this.platforms,
      aiLabel: posting?.aiLabel ?? DEFAULT_POSTING.aiLabel,
      accounts: rows.map((a) => ({
        ...a,
        state: a.state === "connected" && ending(a.endsAt) ? "ending" : a.state,
        endsAt: a.endsAt?.toISOString() ?? null,
        connectedAt: a.connectedAt.toISOString(),
        checkedAt: a.checkedAt.toISOString(),
        planned: posts.filter((p) => p.platform === a.platform).length,
      })),
    };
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
    } else if (input.action === "ai_label") {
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
    } else if (input.action === "connect") await this.connect(id, input);
    else if (input.action === "disconnect") await this.disconnect(id, input);
    else await this.check(id, input.platform);
    return this.list(id);
  }

  private async simulated(platform: PostingPlatform, instagramOnly: boolean) {
    const platforms = need(this.platforms, "simulated sign-in");
    if (!this.vault)
      throw new ConflictError("Accounts cannot be connected yet.");
    const signIn = platforms.signIns.find((s) =>
      s.platforms.includes(platform),
    )!;
    // Simulator answers are repeatable. A real authorization code is single-use.
    const choices = await signIn
      .finish({ code: "simulated", redirectUri: "" })
      .catch(() => {
        throw new ConflictError("Sign-in failed. Try again.");
      });
    if (instagramOnly && platform !== "youtube_shorts") {
      for (const choice of choices) {
        delete choice.accounts.facebook;
        choice.missing.facebook = "not_allowed";
      }
    }
    return {
      signIn,
      choices: choices.filter((c) => Object.keys(c.accounts).length),
    };
  }

  async options(platform: PostingPlatform, instagramOnly: boolean) {
    const { choices } = await this.simulated(platform, instagramOnly);
    // Expose only which simulator portraits to copy, never the source links.
    return Promise.all(
      choices.map(async (c) => ({
        name: c.name,
        profiles: await Promise.all(
          order
            .filter((p) => c.accounts[p])
            .map(async (p) => {
              const profile = await timed(p, c.accounts[p]!, (who) =>
                this.platforms!.parts[p].account(who),
              ).catch(() => {
                throw new ConflictError(
                  "Could not read the profile. Try again.",
                );
              });
              return {
                platform: p,
                name: profile.name,
                picture: profile.pictureUrl !== null,
              };
            }),
        ),
        missing: c.missing,
      })),
    );
  }

  private async connect(
    id: string,
    input: Extract<AccountAction, { action: "connect" }>,
  ) {
    const { choices, signIn } = await this.simulated(
      input.platform,
      input.instagramOnly,
    );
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
    await this.verify(id, Object.values(input.pictures));
    await this.db.transaction(async (tx) => {
      const c = await editable(tx, id);
      const access = new Accounts(tx, this.vault);
      for (const p of selected) {
        await access.connect(
          id,
          p,
          choice.accounts[p]!,
          input.pictures[p] ?? null,
        );
      }
      for (const p of signIn.platforms.filter((p) => choice.missing[p])) {
        await tx
          .update(account)
          .set({ state: "sign_in" })
          .where(and(eq(account.channelId, id), eq(account.platform, p)));
      }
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
      if (ending(a.endsAt)) {
        const next = await timed(p, who, (w) => part.renew(w));
        who = { ...who, secret: next.secret };
        renewed = access.sealed(a.id, next);
        // At once: the old access may end with the new one.
        const kept = await this.db
          .update(account)
          .set(renewed)
          .where(same)
          .returning({ id: account.id });
        if (kept.length === 0) return;
      }
      const profile = await timed(p, who, (w) => part.account(w));
      await this.db
        .update(account)
        .set({
          name: profile.name,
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
      if (rows.some((r) => isUnsure(r) || r.state === "sending"))
        throw new ConflictError("Check whether the video is online first.");
      return { a, rows };
    };
    /** With one that is stopped and not given back yet: only this account can do that. */
    const there = (db: Db | Tx) =>
      db.$count(
        post,
        and(
          eq(post.platform, p),
          inArray(
            post.videoId,
            db
              .select({ id: video.id })
              .from(video)
              .where(eq(video.channelId, id)),
          ),
          or(
            inArray(post.remote, ["film", "ready", "scheduled"]),
            isNotNull(post.doing),
          ),
        ),
      );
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
      if ((await there(this.db)) > 0)
        await this.sending?.settle({ channelId: id });
      await this.db.transaction(async (tx) => {
        const { a, rows } = await planned(tx);
        if ((await there(tx)) > 0)
          throw new ConflictError("Could not take the video back. Try again.");
        for (const r of rows)
          if (input.keep)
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
        if (!input.keep && rows.length)
          await tx.delete(post).where(
            and(
              eq(post.platform, p),
              inArray(
                post.videoId,
                rows.map((r) => r.videoId),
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
}
