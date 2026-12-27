import { randomUUID } from "node:crypto";
import {
  ASSET_TTL,
  type AssetCreateRequest,
  type TtlClass,
} from "@media/schema";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  not,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import type { Tx } from "../pipeline/steps.js";
import { asset, objectDeletion, post, settings } from "../db/schema.js";
import {
  ConflictError,
  errorCode,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import { PRESIGN_SECONDS, type ObjectStore } from "./object-store.js";

/** TRD §9: what R2 stores for free. */
export const STORAGE_LIMIT_BYTES = 10 * 10 ** 9;
/** TRD §9: alert at 8 GB, 80 % of R2's 10 GB free tier. */
export const CAPACITY_ALERT_BYTES = 8 * 10 ** 9;
/** An upload that was never verified is forgotten after a day. */
export const UNVERIFIED_GRACE_MS = 24 * 60 * 60 * 1000;

/** Object key prefix per TTL class; the bucket lifecycle rules match these (TRD §9). */
export const PREFIX: Record<TtlClass, string> = {
  keep: "keep/",
  "14d": "ttl-14d/",
  "60d": "ttl-60d/",
};
const DAY_MS = 24 * 60 * 60 * 1000;
/** A copy inside the bucket takes seconds; it holds a database connection. */
const COPY_TIMEOUT_MS = 60_000;

export interface AssetOwner {
  videoId?: string | undefined;
  channelId?: string | undefined;
  /** Object keys are `<prefix><channelSlug>/<assetId>`; `global` when there is no channel. */
  channelSlug?: string | undefined;
}

export interface Capacity {
  bytes: number;
  alert: boolean;
}

// Backups share the bucket but only the backup service owns their retention.
const isAssetKey = (key: string) =>
  Object.values(PREFIX).some((prefix) => key.startsWith(prefix));

/** Keep recent keys for a second pass: a signed PUT may land after the first DELETE. */
export async function queueDeletion(
  tx: Tx,
  files: { objectKey: string; createdAt: Date }[],
) {
  const owned = files.filter((f) => isAssetKey(f.objectKey));
  if (owned.length)
    await tx.insert(objectDeletion).values(
      owned.map(({ objectKey, createdAt }) => ({
        objectKey,
        finishAfter: new Date(createdAt.getTime() + UNVERIFIED_GRACE_MS),
      })),
    );
  return owned.map((f) => f.objectKey);
}

/** The film of a video the Studio still has to post (FR-PO-7). One the owner posts keeps its days, as before. */
const neededForPost = sql`(${asset.kind} = 'final' and exists (select 1 from ${post} where ${post.videoId} = ${asset.videoId} and ${post.postedAt} is null and ${post.state} not in ('hand', 'stopped')))`;
/** Before the bucket's own rule deletes it by its age. */
const KEEP_AHEAD_MS = 3 * DAY_MS;

/** Asset rows and their objects (TRD §9): presigned upload and download, verification, capacity, TTL sweep. */
export class AssetService {
  constructor(
    private readonly db: Db,
    private readonly store: ObjectStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(
    request: AssetCreateRequest,
    owner: AssetOwner,
  ): Promise<{ assetId: string; uploadUrl: string }> {
    const ttlClass = ASSET_TTL[request.kind];
    const id = randomUUID();
    const objectKey = `${PREFIX[ttlClass]}${owner.channelSlug ?? "global"}/${id}`;
    const uploadUrl = await this.store.presignPut(
      objectKey,
      request.mime,
      request.bytes,
    );
    try {
      await this.db.insert(asset).values({
        id,
        kind: request.kind,
        objectKey,
        ttlClass,
        bytes: request.bytes,
        sha256: request.sha256,
        mime: request.mime,
        expiresAt: await this.expiry(this.db, ttlClass),
        videoId: owner.videoId,
        channelId: owner.channelId,
        createdAt: this.now(),
      });
    } catch (error) {
      // The FK takes a key-share lock. Either deletion collects this row,
      // or the video disappeared between resolving the job and registering it.
      // The same for a channel (V12-93).
      if (errorCode(error) === "23503")
        throw new NotFoundError(
          `This ${owner.videoId ? "video" : "channel"} has been deleted.`,
        );
      throw error;
    }
    return { assetId: id, uploadUrl };
  }

  private async expiry(db: Db | Tx, ttlClass: TtlClass): Promise<Date | null> {
    if (ttlClass === "keep") return null;
    const [s] = await db.select({ ttl: settings.ttl }).from(settings);
    const days = s?.ttl[ttlClass] ?? Number.parseInt(ttlClass, 10);
    return new Date(this.now().getTime() + days * DAY_MS);
  }

  /**
   * Gives a file another TTL class (V12-94). The bucket's rules delete by
   * prefix, so its object is copied under the prefix of that class, and its age
   * starts again there. The row points to the old object until the new one is
   * checked, and one commit changes the row and queues the old object for
   * deletion. The new key is queued for deletion before the copy: whatever
   * stops this, the daily sweep removes a copy no row points to. The lock on
   * that queued key keeps the sweep away while the copy is made.
   * `then` runs in the commit that changes the row.
   */
  async reclass(
    id: string,
    ttlClass: TtlClass,
    then: (tx: Tx) => Promise<void>,
  ): Promise<void> {
    const gone = () => new ConflictError("This film is not stored any more.");
    const [row] = await this.db.select().from(asset).where(eq(asset.id, id));
    if (!row) throw gone();
    if (row.ttlClass === ttlClass) return;
    const { objectKey: from, bytes } = row;
    const to = `${PREFIX[ttlClass]}${from.split("/")[1]}/${id}/${randomUUID()}`;
    await this.db.insert(objectDeletion).values({
      objectKey: to,
      finishAfter: new Date(this.now().getTime() + UNVERIFIED_GRACE_MS),
    });
    let old: string[];
    try {
      old = await this.db.transaction(async (tx) => {
        const queued = eq(objectDeletion.objectKey, to);
        await tx.select().from(objectDeletion).where(queued).for("update");
        const signal = AbortSignal.timeout(COPY_TIMEOUT_MS);
        if ((await this.store.size(from, signal)) === undefined) throw gone();
        await this.store.copy(from, to, signal);
        if ((await this.store.size(to, signal)) !== bytes)
          throw new Error("the copy of the film is not complete");
        const [moved] = await tx
          .update(asset)
          .set({
            objectKey: to,
            ttlClass,
            expiresAt: await this.expiry(tx, ttlClass),
          })
          .where(and(eq(asset.id, id), eq(asset.objectKey, from)))
          .returning({ id: asset.id });
        // Deleted, expired or moved by somebody else in the meantime.
        if (!moved)
          throw new ConflictError("The film has just changed. Try again.");
        await tx.delete(objectDeletion).where(queued);
        await then(tx);
        return queueDeletion(tx, [
          { objectKey: from, createdAt: row.createdAt },
        ]);
      });
    } catch (error) {
      // Never blindly: a commit whose answer was lost has made it the film.
      await this.removeQueued([to]).catch(() => undefined);
      throw error;
    }
    await this.removeCommitted(old);
  }

  async downloadUrl(
    id: string,
    download?: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const [row] = await this.db.select().from(asset).where(eq(asset.id, id));
    if (!row) throw new NotFoundError("This file is not stored any more.");
    const expiresAt = new Date(
      this.now().getTime() + PRESIGN_SECONDS * 1000,
    ).toISOString();
    return {
      url: await this.store.presignGet(row.objectKey, download),
      expiresAt,
    };
  }

  /** TRD §4.2: every reported object must exist with the declared size. Marks them verified. */
  async verify(ids: string[]): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const rows = await this.db
      .select()
      .from(asset)
      .where(inArray(asset.id, unique));
    if (rows.length !== unique.length)
      throw new RejectedError("unknown asset in assetIds");
    for (const row of rows) {
      const size = await this.store.size(row.objectKey);
      if (size === undefined)
        throw new RejectedError(`asset ${row.id} was not uploaded`);
      if (size !== row.bytes)
        throw new RejectedError(
          `asset ${row.id} is ${size} bytes, ${row.bytes} declared`,
        );
    }
    await this.db
      .update(asset)
      .set({ verifiedAt: this.now() })
      .where(inArray(asset.id, unique));
  }

  /** Bytes held by verified assets, per TTL class. */
  async usage(): Promise<Record<TtlClass, number>> {
    const rows = await this.db
      .select({
        ttlClass: asset.ttlClass,
        bytes: sql<string>`sum(${asset.bytes})`,
      })
      .from(asset)
      .where(isNotNull(asset.verifiedAt))
      .groupBy(asset.ttlClass);
    const usage = { keep: 0, "14d": 0, "60d": 0 };
    for (const r of rows) usage[r.ttlClass] = Number(r.bytes);
    return usage;
  }

  /** All of it, and whether the 8 GB alert applies. */
  async capacity(): Promise<Capacity> {
    const usage = await this.usage();
    const bytes = usage.keep + usage["14d"] + usage["60d"];
    return { bytes, alert: bytes >= CAPACITY_ALERT_BYTES };
  }

  /** A failed or partial batch stays durable. DELETE is idempotent on a missing key. */
  async removeCommitted(
    pending: string[],
    db: Db | Tx = this.db,
  ): Promise<void> {
    const keys = pending.filter(isAssetKey);
    if (!keys.length) return;
    try {
      await this.store.remove(keys);
      await db
        .delete(objectDeletion)
        .where(
          and(
            inArray(objectDeletion.objectKey, keys),
            lt(objectDeletion.finishAfter, this.now()),
          ),
        );
    } catch {
      // Already committed. The daily sweep retries even after a restart.
    }
  }

  /**
   * Removes those of these keys that still wait for it. A locked one is where a
   * copy is being made (`reclass`); one not in the queue any more is in use.
   */
  private async removeQueued(keys: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const free = await tx
        .select({ key: objectDeletion.objectKey })
        .from(objectDeletion)
        .where(inArray(objectDeletion.objectKey, keys))
        .for("update", { skipLocked: true });
      await this.removeCommitted(
        free.map((r) => r.key),
        tx,
      );
    });
  }

  /**
   * The film of a planned video stays until it is out (FR-PO-7), then it has its
   * days again. The bucket deletes by prefix and age, so the row alone would not
   * help: the film moves (`reclass`). One that fails is tried again the next day.
   */
  async keepPlanned(): Promise<void> {
    const which = {
      id: asset.id,
      kept: asset.keptForPost,
    };
    const rows = await this.db
      .select(which)
      .from(asset)
      .where(
        and(
          isNotNull(asset.verifiedAt),
          or(
            and(
              neededForPost,
              lt(
                asset.expiresAt,
                new Date(this.now().getTime() + KEEP_AHEAD_MS),
              ),
            ),
            and(asset.keptForPost, not(neededForPost)),
          ),
        ),
      );
    for (const { id, kept } of rows)
      await this.reclass(id, kept ? "60d" : "keep", async (tx) => {
        await tx
          .update(asset)
          .set({ keptForPost: !kept })
          .where(eq(asset.id, id));
      }).catch(() => undefined);
  }

  /**
   * The daily job (TRD §9): deletes the rows whose expires_at has passed (the
   * bucket's lifecycle rules delete the objects) and uploads never verified.
   * Only explicit deletions and abandoned uploads may remove keep/ objects.
   */
  async sweep(): Promise<number> {
    const now = this.now();
    const deleted = await this.db.transaction(async (tx) => {
      const rows = await tx
        .delete(asset)
        .where(
          or(
            and(lt(asset.expiresAt, now), not(neededForPost)),
            and(
              isNull(asset.verifiedAt),
              lt(
                asset.createdAt,
                new Date(now.getTime() - UNVERIFIED_GRACE_MS),
              ),
            ),
          ),
        )
        .returning({
          objectKey: asset.objectKey,
          createdAt: asset.createdAt,
          ttl: asset.ttlClass,
          videoId: asset.videoId,
        });
      await queueDeletion(
        tx,
        rows.filter((r) => r.videoId && r.ttl === "keep"),
      );
      return rows.length;
    });
    const pending = await this.db.select().from(objectDeletion);
    for (let i = 0; i < pending.length; i += 1000)
      await this.removeQueued(
        pending.slice(i, i + 1000).map((r) => r.objectKey),
      );
    return deleted;
  }
}
