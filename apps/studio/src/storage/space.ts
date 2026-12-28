import type {
  FilmBreak,
  StorageFreed,
  StorageOverview,
  StoragePart,
  TtlClass,
  VideoFiles,
} from "@media/schema";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  min,
  sql,
} from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { asset, channel, post, step, video } from "../db/schema.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { outputAssetIds } from "../pipeline/outputs.js";
import type { Tx } from "../pipeline/steps.js";
import { notInSample } from "../samples/guard.js";
import { readSettings } from "../settings.js";
import { exclusiveFiles, onlyUsedBy } from "../videos/delete.js";
import {
  CAPACITY_ALERT_BYTES,
  queueDeletion,
  STORAGE_LIMIT_BYTES,
  type AssetService,
} from "./assets.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** As long as the shortest TTL: nothing made since has expired, so all of it still counts. */
const PACE_DAYS = 14;

const sumBytes = sql<number>`coalesce(sum(${asset.bytes}), 0)`.mapWith(Number);
const stored = isNotNull(asset.verifiedAt);
const iso = (d: Date | null) => d?.toISOString() ?? null;

/** The film of a video's approved final: its asset id, what is broken in it, and its row while it is stored. */
export async function filmOf(db: Db | Tx, videoId: string) {
  const [final] = await db
    .select({
      id: sql<string | null>`${step.output} ->> 'videoAssetId'`,
      broken: sql<FilmBreak[] | null>`${step.output} -> 'broken'`,
    })
    .from(step)
    .where(
      and(
        eq(step.videoId, videoId),
        eq(step.kind, "final"),
        eq(step.status, "approved"),
      ),
    )
    .orderBy(desc(step.version))
    .limit(1);
  if (!final?.id) return undefined;
  const [row] = await db
    .select()
    .from(asset)
    .where(and(eq(asset.id, final.id), stored));
  return { id: final.id, row, broken: final.broken ?? [] };
}

/** What takes the space, freeing it, and keeping a film past its days (V12-94, TRD §9). */
export class SpaceService {
  constructor(
    private readonly db: Db,
    private readonly assets: AssetService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async overview(): Promise<StorageOverview> {
    const channelId = sql<
      string | null
    >`coalesce(${video.channelId}, ${asset.channelId})`;
    const kept = sql<boolean>`bool_or(${asset.kind} = 'final' and ${asset.ttlClass} = 'keep' and not ${asset.keptForPost})`;
    const rows = await this.db
      .select({
        videoId: asset.videoId,
        channelId,
        kind: asset.kind,
        files: count(),
        bytes: sumBytes,
        firstExpiry: min(asset.expiresAt),
        lastExpiry: max(asset.expiresAt),
        kept,
      })
      .from(asset)
      .leftJoin(video, eq(video.id, asset.videoId))
      .where(stored)
      .groupBy(asset.videoId, channelId, asset.kind)
      .orderBy(desc(sumBytes));
    const keptIds = new Set(rows.flatMap((r) => (r.kept ? r.videoId : [])));
    const parts = rows.map(
      ({ firstExpiry, lastExpiry, ...r }): StoragePart => ({
        videoId: r.videoId,
        channelId: r.channelId,
        kind: r.kind,
        files: r.files,
        bytes: r.bytes,
        firstExpiry: iso(firstExpiry),
        lastExpiry: iso(lastExpiry),
      }),
    );
    const videos = await this.db
      .select({
        id: video.id,
        title: video.title,
        status: video.status,
        planned: sql<boolean>`exists (select 1 from ${post} where ${post.videoId} = ${video.id} and ${post.postedAt} is null)`,
      })
      .from(video)
      .where(
        inArray(
          video.id,
          parts.flatMap((p) => p.videoId ?? []),
        ),
      );
    return {
      // Summed from the parts, so that the page always adds up.
      bytes: parts.reduce((sum, p) => sum + p.bytes, 0),
      limitBytes: STORAGE_LIMIT_BYTES,
      alertBytes: CAPACITY_ALERT_BYTES,
      heading: await this.heading(),
      parts,
      videos: videos.map((v) => ({ ...v, kept: keptIds.has(v.id) })),
      channels: await this.db
        .select({ id: channel.id, name: channel.name })
        .from(channel)
        .orderBy(asc(channel.name)),
    };
  }

  /**
   * Where the total settles: what is kept, and for each TTL class what the
   * last two weeks made in a day, times the days it stays.
   */
  private async heading(): Promise<StorageOverview["heading"]> {
    const since = new Date(this.now().getTime() - PACE_DAYS * DAY_MS);
    const [first] = await this.db
      .select({ at: min(video.createdAt) })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(channel.sample, false));
    if (!first?.at || first.at > since) return null;
    const made = await this.db
      .select({ ttlClass: asset.ttlClass, bytes: sumBytes })
      .from(asset)
      .where(and(stored, gte(asset.createdAt, since)))
      .groupBy(asset.ttlClass);
    const { ttlDays } = await readSettings(this.db);
    const { keep } = await this.assets.usage();
    const lasting = (c: Exclude<TtlClass, "keep">) =>
      ((made.find((m) => m.ttlClass === c)?.bytes ?? 0) * ttlDays[c]) /
      PACE_DAYS;
    return {
      days: PACE_DAYS,
      bytes: Math.round(keep + lasting("14d") + lasting("60d")),
    };
  }

  async files(videoId: string): Promise<VideoFiles> {
    const [v] = await this.db
      .select({ status: video.status })
      .from(video)
      .where(eq(video.id, videoId));
    if (!v) throw new NotFoundError(`unknown video ${videoId}`);
    const [held] = await this.db
      .select({ bytes: sumBytes })
      .from(asset)
      .where(and(eq(asset.videoId, videoId), stored));
    const film = await filmOf(this.db, videoId);
    let gone = false;
    if (v.status === "done") gone = film !== undefined && !film.row;
    else if (v.status === "rejected") {
      const steps = await this.db
        .select({ output: step.output })
        .from(step)
        .where(eq(step.videoId, videoId));
      const made = steps.flatMap((s) => outputAssetIds(s.output));
      gone =
        made.length > 0 &&
        (await this.db.$count(asset, inArray(asset.id, made))) === 0;
    }
    return {
      bytes: held!.bytes,
      gone,
      film: film?.row
        ? {
            bytes: film.row.bytes,
            kept: film.row.ttlClass === "keep" && !film.row.keptForPost,
            expiresAt: iso(film.row.expiresAt),
          }
        : null,
    };
  }

  /**
   * Deletes the files of these videos; the videos stay, with their texts. All
   * of them or none: the owner agreed to one list. `check` changes nothing.
   */
  async free(ids: string[], check: boolean): Promise<StorageFreed> {
    const { keys, ...freed } = await this.db.transaction(async (tx) => {
      // The order of `deleteMany`. A post is planned under the same lock
      // (CalendarService.plan), so none can appear before the commit.
      const rows = await tx
        .select({
          id: video.id,
          title: video.title,
          status: video.status,
          sample: channel.sample,
        })
        .from(video)
        .innerJoin(channel, eq(channel.id, video.channelId))
        .where(inArray(video.id, ids))
        .orderBy(video.id)
        .for("update", { of: video });
      if (rows.length !== new Set(ids).size)
        throw new NotFoundError("One of these videos has been deleted.");
      const locked = rows.map((r) => r.id);
      const planned = await tx
        .selectDistinct({ id: post.videoId })
        .from(post)
        .where(and(inArray(post.videoId, locked), isNull(post.postedAt)));
      // A finished video may be getting another thumbnail (V12-99).
      const making = new Set(
        (
          await tx
            .select({ id: step.videoId })
            .from(step)
            .where(
              and(
                inArray(step.videoId, locked),
                inArray(step.status, [
                  "pending",
                  "running",
                  "paused_usage_limit",
                ]),
              ),
            )
        ).map((s) => s.id),
      );
      for (const row of rows) {
        notInSample(row);
        if (row.status === "in_progress" || making.has(row.id))
          throw new ConflictError(`“${row.title}” is still being made.`);
        if (planned.some((p) => p.id === row.id))
          throw new ConflictError(
            `“${row.title}” is planned in the calendar and not posted yet. Take it off the calendar first.`,
          );
      }
      const held = and(inArray(asset.videoId, locked), stored);
      const sum = async (which: typeof held) =>
        (await tx.select({ bytes: sumBytes }).from(asset).where(which))[0]!
          .bytes;
      const all = await sum(held);
      if (check) {
        const bytes = await sum(and(held, onlyUsedBy(locked)));
        return { bytes, sharedBytes: all - bytes, keys: [] };
      }
      const files = await exclusiveFiles(tx, locked);
      // Read from what was deleted: a film may have been kept a moment ago.
      if (
        files.some(
          (f) => f.kind === "final" && f.ttlClass === "keep" && !f.keptForPost,
        )
      )
        throw new ConflictError(
          "You keep the film of one of these videos. Let it go first.",
        );
      const bytes = files.reduce(
        (total, f) => total + (f.verifiedAt ? f.bytes : 0),
        0,
      );
      for (const videoId of locked)
        await recordEvent(tx, {
          type: "video_files_deleted",
          actor: "owner",
          videoId,
        });
      return {
        bytes,
        sharedBytes: await sum(held),
        keys: await queueDeletion(tx, files),
      };
    });
    await this.assets.removeCommitted(keys);
    return freed;
  }

  /** Keeps the film of a finished video past its days, or lets it go: it then expires like a new one. */
  async keep(videoId: string, keep: boolean): Promise<void> {
    const [v] = await this.db
      .select({ status: video.status })
      .from(video)
      .where(eq(video.id, videoId));
    if (!v) throw new NotFoundError(`unknown video ${videoId}`);
    if (v.status !== "done")
      throw new ConflictError("Only the film of a finished video can be kept.");
    const film = await filmOf(this.db, videoId);
    if (!film?.row)
      throw new ConflictError("This film is not stored any more.");
    // From now on it is the owner's choice, not the Studio's (FR-PO-7).
    if (film.row.keptForPost)
      await this.db
        .update(asset)
        .set({ keptForPost: false })
        .where(eq(asset.id, film.id));
    await this.assets.reclass(film.id, keep ? "keep" : "60d", (tx) =>
      recordEvent(tx, {
        type: "video_film_kept",
        actor: "owner",
        videoId,
        data: { on: keep },
      }),
    );
  }
}
