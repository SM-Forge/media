import {
  PLATFORM_LABELS,
  type ChannelDelete,
  type ChannelDeletionPlan,
  type VoiceConfig,
} from "@media/schema";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { need } from "../api/errors.js";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import {
  asset,
  channel,
  channelReference,
  event,
  libraryItem,
  post,
  step,
  styleRun,
  trendScan,
  video,
  voice,
  voiceVersion,
} from "../db/schema.js";
import {
  CANCELLED,
  ConflictError,
  errorCode,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import type { Sending } from "../posting/sending.js";
import type { JobService } from "../jobs/service.js";
import type { Tx } from "../pipeline/steps.js";
import { notInSample } from "../samples/guard.js";
import { queueDeletion, type AssetService } from "../storage/assets.js";
import { notUsedOutside } from "../videos/delete.js";
import type { VideoService } from "../videos/service.js";
import { samplesOf } from "../voices/samples.js";

export const BEING_DELETED =
  "This channel is being deleted. Open it to go on with that.";

/** One text scan for so many videos, and no longer lock than theirs. */
const BATCH = 20;
/** A film kept at the same moment locks its file before its video. */
const DEADLOCK_TRIES = 3;

type Named = { id: string; name: string };

/**
 * Deletes a channel with all that is in it (V12-93, PRD FR-CH-6). Four stages,
 * each committed on its own, so no lock lasts as long as the whole:
 *
 * 1. mark: the channel is archived for good, and `deleting_at` says why;
 * 2. stop: every job of its videos, scans and style runs ends;
 * 3. its videos go, a few at a time, as the deletion of one video;
 * 4. `finish`: the rest, the channel itself, and the files only it used.
 *
 * Nothing after the mark needs it to have been this call that made it: asked
 * again, a deletion that stopped goes on with what is left.
 *
 * Locks: `mark` takes the channel's row and nothing else. Whoever creates a
 * video, a scan or a style run holds that row while it does, so it is over
 * before the mark, or sees it. Stages 2 and 3 never lock the channel: video,
 * step, queue, then files, as everywhere. `finish` takes what locks before its
 * channel elsewhere (library items, scans, style runs), then the channel, then
 * voices and files.
 */
export class ChannelDeletion {
  constructor(
    private readonly db: Db,
    private readonly jobs?: JobService,
    private readonly videos?: VideoService,
    private readonly assets?: AssetService,
    private readonly sending?: Sending,
  ) {}

  /** What a deletion takes with it, for the owner to agree to. Changes nothing. */
  async plan(id: string): Promise<ChannelDeletionPlan> {
    const c = await this.known(id);
    const its = eq(video.channelId, id);
    const [videos] = await this.db
      .select({
        all: count(),
        making:
          sql`count(*) filter (where ${video.status} = 'in_progress')`.mapWith(
            Number,
          ),
      })
      .from(video)
      .where(its);
    const [posts] = await this.db
      .select({ all: count(), posted: count(post.postedAt) })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(its);
    const recording = sql`${asset.kind} = 'voice_sample'`;
    const kept = sql`${asset.kind} = 'final' and ${asset.ttlClass} = 'keep' and ${asset.videoId} is not null`;
    const [files] = await this.db
      .select({
        all: count(),
        bytes: sql`coalesce(sum(${asset.bytes}), 0)`.mapWith(Number),
        recordings: sql`count(*) filter (where ${recording})`.mapWith(Number),
        keptFilms: sql`count(*) filter (where ${kept})`.mapWith(Number),
      })
      .from(asset)
      .where(
        and(
          isNotNull(asset.verifiedAt),
          filesOf(c),
          notUsedOutside({ channelId: id }),
        ),
      );
    return {
      videos: videos!.all,
      making: videos!.making,
      planned: posts!.all - posts!.posted,
      posted: posts!.posted,
      keptFilms: files!.keptFilms,
      references: await this.db.$count(
        channelReference,
        eq(channelReference.channelId, id),
      ),
      libraryItems: await this.db.$count(
        libraryItem,
        eq(libraryItem.channelId, id),
      ),
      files: files!.all,
      bytes: files!.bytes,
      recordings: files!.recordings,
      voices: await this.ownVoices(id),
    };
  }

  async remove(
    id: string,
    { name, voiceIds = [] }: ChannelDelete,
  ): Promise<void> {
    const c = await this.known(id);
    notInSample(c);
    if (!this.assets && (await this.db.$count(asset, filesOf(c))) > 0)
      need(this.assets, "object storage");
    const shared = await usedElsewhere(this.db, id, voiceIds);
    if (shared.length > 0)
      throw new ConflictError(
        `Another channel uses ${shared.map((v) => v.name).join(", ")}, so it cannot be deleted.`,
      );
    await this.mark(id, name);
    await this.takeBack(id, c.deletingAt !== null);
    await this.stop(id);
    for (;;) {
      const ids = await this.db
        .select({ id: video.id })
        .from(video)
        .where(eq(video.channelId, id))
        .orderBy(asc(video.id))
        .limit(BATCH);
      if (ids.length === 0) break;
      await this.removeVideos(ids.map((v) => v.id));
    }
    await this.finish(id, { voiceIds });
  }

  /**
   * What a platform would still publish by itself comes back first (FR-PO-5):
   * with the channel goes all that could do it. If it does not, the owner is
   * told where to delete it there; asked once more after that, they have.
   */
  private async takeBack(id: string, again: boolean): Promise<void> {
    const there = () =>
      this.db.transaction(async (tx) => {
        // A post claimed before the mark is written down first, and one
        // claimed after it sees the mark.
        await tx
          .select({ id: video.id })
          .from(video)
          .where(eq(video.channelId, id))
          .orderBy(asc(video.id))
          .for("update");
        return tx
          .select({
            title: video.title,
            platform: post.platform,
            ref: post.remoteRef,
            stuckAt: post.stuckAt,
          })
          .from(post)
          .innerJoin(video, eq(video.id, post.videoId))
          .where(
            and(
              eq(video.channelId, id),
              or(
                eq(post.remote, "scheduled"),
                inArray(post.doing, ["publish", "schedule"]),
              ),
            ),
          );
      });
    if ((await there()).length === 0) return;
    await this.sending?.settle({ channelId: id });
    const left = (await there()).filter((p) => !again || !p.stuckAt);
    if (left.length === 0) return;
    // Now the owner knows: the next time, it is their decision.
    await this.db
      .update(post)
      .set({ stuckAt: new Date() })
      .where(
        and(
          isNull(post.stuckAt),
          isNull(post.postedAt),
          inArray(
            post.videoId,
            this.db
              .select({ id: video.id })
              .from(video)
              .where(eq(video.channelId, id)),
          ),
          or(
            eq(post.remote, "scheduled"),
            inArray(post.doing, ["publish", "schedule"]),
          ),
        ),
      );
    const names = left
      .map((p) => {
        const link =
          p.platform !== "tiktok" && this.sending?.manage(p.platform, p.ref);
        return `“${p.title}” on ${PLATFORM_LABELS[p.platform]}${link ? ` (${link})` : ""}`;
      })
      .join(", ");
    throw new ConflictError(
      `Nothing was deleted yet: ${names} may still go online by itself. Delete it there, then delete the channel again.`,
    );
  }

  private async known(id: string) {
    const [c] = await this.db.select().from(channel).where(eq(channel.id, id));
    if (!c) throw new NotFoundError(`unknown channel ${id}`);
    return c;
  }

  private async mark(id: string, name: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // It waits for a video, scan or style run being created. Not "for update":
      // an event of a running job may still name the channel.
      const [c] = await tx
        .select()
        .from(channel)
        .where(eq(channel.id, id))
        .for("no key update");
      if (!c) throw new NotFoundError(`unknown channel ${id}`);
      if (name.trim() !== c.name.trim())
        throw new RejectedError("This is not the name of the channel.");
      const now = new Date();
      await tx
        .update(channel)
        .set({
          archivedAt: c.archivedAt ?? now,
          deletingAt: c.deletingAt ?? now,
        })
        .where(eq(channel.id, id));
    });
  }

  /**
   * Ends all its work at once, long before its last video is gone. A discarded
   * video with no step running is one that nothing moves on: not an approval,
   * not a late report, not the repair pass.
   */
  private async stop(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const ids = (
        await tx
          .select({ id: video.id })
          .from(video)
          .where(eq(video.channelId, id))
          .orderBy(asc(video.id))
          .for("update")
      ).map((v) => v.id);
      if (ids.length === 0) return;
      const jobs = need(this.jobs, "the job queue");
      await tx
        .select({ id: step.id })
        .from(step)
        .where(inArray(step.videoId, ids))
        .orderBy(asc(step.id))
        .for("update");
      await jobs.stopVideos(tx, ids);
      await tx
        .update(step)
        .set({ status: "failed", failure: CANCELLED })
        .where(
          and(
            inArray(step.videoId, ids),
            inArray(step.status, ["running", "paused_usage_limit"]),
          ),
        );
      await tx
        .update(video)
        .set({ status: "rejected" })
        .where(and(inArray(video.id, ids), eq(video.status, "in_progress")));
    });
    await this.db.transaction((tx) => this.removeRuns(tx, id));
  }

  /** Scans with their topics, and style runs: locked, stopped, deleted. */
  private async removeRuns(tx: Tx, id: string): Promise<void> {
    const ids: string[] = [];
    for (const runs of [trendScan, styleRun])
      ids.push(
        ...(
          await tx
            .select({ id: runs.id })
            .from(runs)
            .where(eq(runs.channelId, id))
            .orderBy(asc(runs.id))
            .for("update")
        ).map((r) => r.id),
      );
    if (ids.length === 0) return;
    // One whose job is sent only now finds no run when it is claimed.
    await this.jobs?.stopRuns(tx, ids);
    await tx.delete(trendScan).where(inArray(trendScan.id, ids));
    await tx.delete(styleRun).where(inArray(styleRun.id, ids));
  }

  /** Planned and posted ones too: the calendar goes with them. */
  private async removeVideos(ids: string[]): Promise<void> {
    const videos = need(this.videos, "the job queue");
    for (let left = DEADLOCK_TRIES; ; left -= 1)
      try {
        const keys = await this.db.transaction((tx) =>
          videos.deleteMany(tx, ids),
        );
        await this.assets?.removeCommitted(keys);
        return;
      } catch (error) {
        if (errorCode(error) !== "40P01" || left <= 1) throw error;
      }
  }

  /**
   * The last stage: a channel without videos, with all it still has. `quiet`
   * leaves no trace in the activity, for a channel that was a sample.
   */
  async finish(
    id: string,
    {
      voiceIds = [],
      quiet = false,
    }: { voiceIds?: string[]; quiet?: boolean } = {},
  ): Promise<void> {
    const items = eq(libraryItem.channelId, id);
    const work = async (tx: Tx) => {
      await tx.delete(libraryItem).where(items);
      await this.removeRuns(tx, id);
      const [c] = await tx
        .select()
        .from(channel)
        .where(eq(channel.id, id))
        .for("update");
      // Asked twice: the other one has just finished.
      if (!c) return [];
      // Added while this waited for the channel; none can be now.
      await tx.delete(libraryItem).where(items);
      const voices = await lockUnused(tx, id, voiceIds);
      const going = voices.map((v) => v.id);
      const its = filesOf(c, await samplesIn(tx, going));
      // Whoever is giving one of these files a new use now ends first.
      await tx
        .select({ id: asset.id })
        .from(asset)
        .where(its)
        .orderBy(asc(asset.id))
        .for("update");
      const files = await tx
        .delete(asset)
        .where(and(its, notUsedOutside({ channelId: id, voiceIds: going })))
        .returning({ objectKey: asset.objectKey, createdAt: asset.createdAt });
      // Its history goes with it; one line says that it was deleted.
      await tx.delete(event).where(eq(event.channelId, id));
      await tx.delete(channel).where(eq(channel.id, id));
      await tx.delete(voice).where(inArray(voice.id, going));
      const said = quiet ? [] : [c, ...voices];
      for (const gone of said)
        await recordEvent(tx, {
          type: gone === c ? "channel_deleted" : "voice_deleted",
          actor: "owner",
          data: { name: gone.name.slice(0, 200) },
        });
      return queueDeletion(tx, files);
    };
    let keys: string[];
    try {
      keys = await this.db.transaction(work);
    } catch (error) {
      if (errorCode(error) === "23503")
        throw new ConflictError(
          "Something has just started to use a file of this channel. Go on with the deletion.",
        );
      throw error;
    }
    await this.assets?.removeCommitted(keys);
  }

  /** The saved voices of the channel, its videos and its recordings that no other channel uses. */
  private async ownVoices(id: string): Promise<Named[]> {
    const versions = await this.db
      .select({
        id: voice.id,
        name: voice.name,
        config: voiceVersion.config,
        speaks: sql<boolean>`exists (select 1 from ${channel} where ${channel.id} = ${id} and ${channel.voiceVersionId} = ${voiceVersion.id})
          or exists (select 1 from ${video} where ${video.channelId} = ${id} and ${video.voiceVersionId} = ${voiceVersion.id})`,
      })
      .from(voice)
      .innerJoin(voiceVersion, eq(voiceVersion.voiceId, voice.id))
      .orderBy(asc(voice.name));
    const recorded = new Set(
      (
        await this.db
          .select({ id: asset.id })
          .from(asset)
          .where(and(eq(asset.channelId, id), eq(asset.kind, "voice_sample")))
      ).map((a) => a.id),
    );
    const own = new Map(
      versions
        .filter(
          (v) => v.speaks || samplesOf(v.config).some((s) => recorded.has(s)),
        )
        .map((v) => [v.id, v.name]),
    );
    for (const { id: used } of await usedElsewhere(this.db, id, [
      ...own.keys(),
    ]))
      own.delete(used);
    return [...own].map(([voiceId, name]) => ({ id: voiceId, name }));
  }
}

/**
 * The files of a channel, used elsewhere or not: those of its videos, those
 * given to it, and those a deleted video left in its folder because another one
 * used them. Never a file of another channel's video, and no recording that
 * only shares the folder: the Voice Lab lists it.
 */
function filesOf(c: { id: string; slug: string }, samples: string[] = []): SQL {
  const inFolder = and(
    isNull(asset.channelId),
    ne(asset.kind, "voice_sample"),
    // The files of no channel are in `global`.
    ne(sql`${c.slug}::text`, "global"),
    eq(sql`split_part(${asset.objectKey}, '/', 2)`, c.slug),
  );
  return or(
    sql`${asset.videoId} in (select ${video.id} from ${video} where ${video.channelId} = ${c.id})`,
    and(
      isNull(asset.videoId),
      or(eq(asset.channelId, c.id), inFolder, inArray(asset.id, samples)),
    ),
  )!;
}

/** Those of these voices another channel, or a video of one, speaks with. */
const usedElsewhere = (
  db: Db | Tx,
  channelId: string,
  voiceIds: string[],
): Promise<Named[]> =>
  db
    .selectDistinct({ id: voice.id, name: voice.name })
    .from(voice)
    .innerJoin(voiceVersion, eq(voiceVersion.voiceId, voice.id))
    .where(
      and(
        inArray(voice.id, voiceIds),
        sql`(exists (select 1 from ${channel} where ${channel.voiceVersionId} = ${voiceVersion.id} and ${channel.id} <> ${channelId})
          or exists (select 1 from ${video} where ${video.voiceVersionId} = ${voiceVersion.id} and ${video.channelId} <> ${channelId}))`,
      ),
    );

/** Locks the voices that go; one another channel took since stays. */
async function lockUnused(
  tx: Tx,
  channelId: string,
  voiceIds: string[],
): Promise<Named[]> {
  const voices = await tx
    .select({ id: voice.id, name: voice.name })
    .from(voice)
    .where(inArray(voice.id, voiceIds))
    .orderBy(asc(voice.id))
    .for("update");
  // Its versions too: a channel that takes one holds it, not the voice.
  await tx
    .select({ id: voiceVersion.id })
    .from(voiceVersion)
    .where(inArray(voiceVersion.voiceId, voiceIds))
    .orderBy(asc(voiceVersion.id))
    .for("update");
  const used = await usedElsewhere(tx, channelId, voiceIds);
  return voices.filter((v) => !used.some((u) => u.id === v.id));
}

const samplesIn = async (tx: Tx, voiceIds: string[]): Promise<string[]> =>
  (
    await tx
      .select({ config: sql<VoiceConfig>`${voiceVersion.config}` })
      .from(voiceVersion)
      .where(inArray(voiceVersion.voiceId, voiceIds))
  ).flatMap((v) => samplesOf(v.config));
