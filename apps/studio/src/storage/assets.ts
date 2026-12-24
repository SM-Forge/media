import { randomUUID } from "node:crypto";
import {
  ASSET_TTL,
  type AssetCreateRequest,
  type TtlClass,
} from "@media/schema";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { asset, settings } from "../db/schema.js";
import { NotFoundError, RejectedError } from "../errors.js";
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
    const [s] = await this.db.select({ ttl: settings.ttl }).from(settings);
    const days =
      ttlClass === "keep"
        ? undefined
        : (s?.ttl[ttlClass] ?? Number.parseInt(ttlClass, 10));
    const id = randomUUID();
    const objectKey = `${PREFIX[ttlClass]}${owner.channelSlug ?? "global"}/${id}`;
    await this.db.insert(asset).values({
      id,
      kind: request.kind,
      objectKey,
      ttlClass,
      bytes: request.bytes,
      sha256: request.sha256,
      mime: request.mime,
      expiresAt:
        days === undefined
          ? null
          : new Date(this.now().getTime() + days * DAY_MS),
      videoId: owner.videoId,
      channelId: owner.channelId,
      createdAt: this.now(),
    });
    return {
      assetId: id,
      uploadUrl: await this.store.presignPut(
        objectKey,
        request.mime,
        request.bytes,
      ),
    };
  }

  async downloadUrl(
    id: string,
    download?: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const [row] = await this.db.select().from(asset).where(eq(asset.id, id));
    if (!row) throw new NotFoundError(`unknown asset ${id}`);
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

  /**
   * The daily job (TRD §9): deletes the rows whose expires_at has passed (the
   * bucket's lifecycle rules delete the objects) and uploads never verified.
   * keep/ objects are never touched.
   */
  async sweep(): Promise<number> {
    const now = this.now();
    const deleted = await this.db
      .delete(asset)
      .where(
        or(
          lt(asset.expiresAt, now),
          and(
            isNull(asset.verifiedAt),
            lt(asset.createdAt, new Date(now.getTime() - UNVERIFIED_GRACE_MS)),
          ),
        ),
      )
      .returning({ id: asset.id });
    return deleted.length;
  }
}
