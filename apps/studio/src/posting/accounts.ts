import { randomUUID } from "node:crypto";
import { PLATFORM_LABELS, type PostingPlatform } from "@media/schema";
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { need } from "../api/errors.js";
import type { Db } from "../db/client.js";
import type { Tx } from "../pipeline/steps.js";
import { account, channel, post, video } from "../db/schema.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { notInSample } from "../samples/guard.js";
import {
  PlatformError,
  type Access,
  type NewAccount,
  type Who,
} from "./platform.js";
import { lockHours } from "./planning.js";
import { bufferAccess } from "./real/buffer.js";
import { SealError, type Vault } from "./vault.js";

export const place = (accountId: string) => `account/${accountId}`;

/**
 * The accounts of the channels (FR-PO-1, FR-PO-2). The only code that seals
 * and opens their secrets. Without the key the Studio works, but no account
 * can be connected or used.
 */
export class Accounts {
  constructor(
    private readonly db: Db,
    private readonly vault: Vault | undefined,
  ) {}

  get canConnect(): boolean {
    return this.vault !== undefined;
  }

  /** Connects the account, or the one that takes its place. Answers with the row's id. */
  async connect(
    channelId: string,
    platform: PostingPlatform,
    given: NewAccount,
    pictureAssetId: string | null = null,
  ): Promise<string> {
    const vault = this.key();
    return this.db.transaction(async (tx) => {
      // Two sign-ins come one after the other, and none during a deletion.
      const [c] = await tx
        .select({
          archivedAt: channel.archivedAt,
          deletingAt: channel.deletingAt,
          sample: channel.sample,
        })
        .from(channel)
        .where(eq(channel.id, channelId))
        .for("no key update");
      if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
      if (c.archivedAt || c.deletingAt)
        throw new ConflictError("the channel is archived: restore it first");
      notInSample(c);
      const [before] = await tx
        .select({ id: account.id, externalId: account.externalId })
        .from(account)
        .where(
          and(eq(account.channelId, channelId), eq(account.platform, platform)),
        );
      if (before && before.externalId !== given.externalId)
        await this.leavesNothing(tx, channelId, platform);
      // The same row for a new sign-in: what hangs on it stays.
      const id = before?.id ?? randomUUID();
      const now = new Date();
      const row = {
        pictureAssetId,
        externalId: given.externalId,
        name: given.name,
        sealed: vault.seal(given.secret, place(id)),
        endsAt: given.endsAt,
        state: "connected" as const,
        closingAt: null,
        // Another account has its own followers: they are asked for now.
        followersNextAt: null,
        connectedAt: now,
        checkedAt: now,
      };
      await tx
        .insert(account)
        .values({ id, channelId, platform, ...row })
        .onConflictDoUpdate({ target: account.id, set: row });
      return id;
    });
  }

  /**
   * Another account takes the place of this one, and only this one can take
   * back or find what it has: it would go online with nobody who can stop it.
   */
  private async leavesNothing(
    tx: Tx,
    channelId: string,
    platform: PostingPlatform,
  ): Promise<void> {
    // No video is handed over meanwhile.
    await lockHours(tx, channelId);
    const [there] = await tx
      .select({ title: video.title })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(
        and(
          eq(video.channelId, channelId),
          eq(post.platform, platform),
          or(
            inArray(post.remote, ["film", "ready", "scheduled"]),
            isNotNull(post.doing),
          ),
        ),
      )
      .limit(1);
    const name = PLATFORM_LABELS[platform];
    if (there)
      throw new ConflictError(
        `“${there.title}” is with the ${name} account you have now, and only that account can take it back. Sign in with the same account, or disconnect ${name} first: that takes it back, or shows you what stays there.`,
      );
  }

  /** In whose name to call the platform. Only for the call: never stored, logged or answered. */
  async who(id: string): Promise<Who> {
    this.key();
    const [a] = await this.db.select().from(account).where(eq(account.id, id));
    if (!a) throw new NotFoundError(`unknown account ${id}`);
    return this.open(a);
  }

  open(
    a: Pick<typeof account.$inferSelect, "id" | "externalId" | "sealed">,
  ): Who {
    return {
      externalId: a.externalId,
      secret: this.key().open(a.sealed, place(a.id)),
    };
  }

  private storedKey(row: typeof account.$inferSelect) {
    try {
      return bufferAccess(this.open(row).secret).key;
    } catch (error) {
      if (error instanceof SealError || error instanceof PlatformError)
        return undefined;
      throw error;
    }
  }

  async bufferKey(id: string) {
    const [row] = await this.db
      .select({ account })
      .from(account)
      .innerJoin(channel, eq(channel.id, account.channelId))
      .where(
        and(
          eq(account.id, id),
          eq(account.platform, "tiktok"),
          isNull(channel.archivedAt),
          isNull(channel.deletingAt),
        ),
      );
    const key = row && this.storedKey(row.account);
    if (!key) throw new ConflictError("Choose a connected TikTok account.");
    return key;
  }

  /** Lock in one order before changing any shared key, including the chosen row. */
  async replaceBufferKey(
    channelId: string,
    chosen: NewAccount,
    choices: NewAccount[],
  ) {
    const rows = await this.db
      .select({ row: account, channel: channel.name })
      .from(account)
      .innerJoin(channel, eq(channel.id, account.channelId))
      .where(eq(account.platform, "tiktok"))
      .orderBy(account.id)
      .for("update", { of: account });
    const here = rows.find(({ row }) => row.channelId === channelId)?.row;
    if (!here) return undefined;
    const old = this.storedKey(here);
    if (!old) return [];
    if (old === bufferAccess(chosen.secret).key) return undefined;
    const unchanged: string[] = [];
    for (const { row, channel } of rows) {
      if (row.id === here.id || this.storedKey(row) !== old) continue;
      const next = choices.find((c) => c.externalId === row.externalId);
      if (!next) unchanged.push(channel);
      else
        await this.db
          .update(account)
          .set(this.sealed(row.id, next))
          .where(eq(account.id, row.id));
    }
    return unchanged;
  }

  /** What to store of a new access. */
  sealed(id: string, access: Access) {
    return {
      sealed: this.key().seal(access.secret, place(id)),
      endsAt: access.endsAt,
      state: "connected" as const,
      checkedAt: new Date(),
    };
  }

  async renewed(id: string, access: Access): Promise<void> {
    await this.db
      .update(account)
      .set(this.sealed(id, access))
      .where(eq(account.id, id));
  }

  private key(): Vault {
    return need(this.vault, "the key for accounts (POSTING_TOKEN_KEY)");
  }
}
