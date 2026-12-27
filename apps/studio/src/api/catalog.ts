import {
  VIDEO_LIST_LIMIT,
  VideoListQuery,
  type ChannelSummary,
  type LastNight,
  type StepKind,
  type VideoSummary,
} from "@media/schema";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { asset, channel, step, styleRun, video } from "../db/schema.js";
import {
  currentStep,
  lastNight,
  latestSteps,
  nightState,
  type SetHour,
} from "../domain/index.js";
import { RejectedError } from "../errors.js";
import { chosenImages } from "../pipeline/thumbnail.js";
import { need } from "./errors.js";

/** The most rows one list returns; the pages filter, sort and page what they get. */
export const LIST_LIMIT = 200;

/** Read-only lists for the web pages (V1-10). Channel editing comes with V1-11. */
export function registerCatalogRoutes(
  app: FastifyInstance,
  deps: { db: Db | undefined },
): void {
  const db = (): Db => need(deps.db, "the database");

  app.get<{ Querystring: { archived?: string } }>(
    "/api/channels",
    async (request): Promise<ChannelSummary[]> => {
      // Archived channels (the smoke-test one, retired ones) only on request.
      const all = request.query.archived === "true";
      const rows = await db()
        .select({
          id: channel.id,
          slug: channel.slug,
          name: channel.name,
          language: channel.language,
          platforms: channel.platforms,
          ctaKeyword: channel.ctaKeyword,
          pictureAssetId: channel.pictureAssetId,
          archivedAt: channel.archivedAt,
          deletingAt: channel.deletingAt,
          voiceVersionId: channel.voiceVersionId,
          agentOrder: channel.agentOrder,
          brandKit: channel.brandKit,
          sample: channel.sample,
        })
        .from(channel)
        .where(all ? undefined : isNull(channel.archivedAt))
        .orderBy(asc(channel.name), asc(channel.slug))
        .limit(LIST_LIMIT);
      const waiting = await db()
        .selectDistinct({ id: styleRun.channelId })
        .from(styleRun)
        .where(and(eq(styleRun.status, "done"), isNull(styleRun.decision)));
      const toReview = new Set(waiting.map((w) => w.id));
      return rows.map(({ brandKit, pictureAssetId, ...r }) => ({
        ...(pictureAssetId && { pictureAssetId }),
        // An archived channel asks for nothing.
        styleToReview: r.archivedAt === null && toReview.has(r.id),
        ...r,
        archivedAt: r.archivedAt?.toISOString() ?? null,
        deletingAt: r.deletingAt?.toISOString() ?? null,
        palette: brandKit.palette,
      }));
    },
  );

  app.get("/api/videos", async (request): Promise<VideoSummary[]> => {
    const query = VideoListQuery.safeParse(request.query);
    if (!query.success)
      throw new RejectedError("invalid query", query.error.issues);
    return videoSummaries(
      db(),
      query.data.channelId
        ? eq(video.channelId, query.data.channelId)
        : undefined,
    );
  });

  app.get("/api/videos/last-night", async (): Promise<LastNight> => {
    const hours = await db()
      .select({
        id: video.id,
        startAt: video.startAt,
        startedAt: video.startedAt,
      })
      .from(video)
      .where(
        and(
          isNotNull(video.startAt),
          // One discarded before its hour is of no night.
          or(isNotNull(video.startedAt), eq(video.status, "in_progress")),
        ),
      )
      .orderBy(desc(video.startAt))
      .limit(LIST_LIMIT);
    const ids = lastNight(
      hours as (SetHour & { id: string })[],
      new Date(),
    ).map((v) => v.id);
    // One rejected since counts for which night was the last, and asks nothing.
    const videos = await videoSummaries(
      db(),
      and(inArray(video.id, ids), ne(video.status, "rejected")),
    );
    return videos
      .map((v) => ({ ...v, night: nightState(v) }))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  });
}

/** The newest videos of `which`, each with the step it is at. */
async function videoSummaries(
  db: Db,
  which: SQL | undefined,
): Promise<VideoSummary[]> {
  const rows = await db
    .select({
      id: video.id,
      channelId: video.channelId,
      title: video.title,
      topic: video.topic,
      status: video.status,
      createdAt: video.createdAt,
      startAt: video.startAt,
      startedAt: video.startedAt,
    })
    .from(video)
    .where(which)
    .orderBy(desc(video.createdAt), desc(video.id))
    .limit(VIDEO_LIST_LIMIT);
  // Never the whole inputs and outputs: a list needs only where each video is.
  const steps =
    rows.length === 0
      ? []
      : await db
          .select({
            id: step.id,
            videoId: step.videoId,
            kind: step.kind,
            version: step.version,
            status: step.status,
            failure: step.failure,
            updatedAt: step.updatedAt,
            durationMs: sql<
              number | null
            >`(${step.output} ->> 'durationMs')::int`,
            coverAssetId: sql<string | null>`${step.output} ->> 'coverAssetId'`,
          })
          .from(step)
          .where(
            inArray(
              step.videoId,
              rows.map((r) => r.id),
            ),
          );
  const byVideo = new Map<string, typeof steps>();
  for (const s of steps)
    byVideo.set(s.videoId, [...(byVideo.get(s.videoId) ?? []), s]);
  // A cover expires with its pack (TRD §9); its row goes with the daily sweep.
  const covers = steps.flatMap((s) => s.coverAssetId ?? []);
  const kept = new Set(
    covers.length === 0
      ? []
      : (
          await db
            .select({ id: asset.id })
            .from(asset)
            .where(inArray(asset.id, covers))
        ).map((a) => a.id),
  );
  const thumbnails = await chosenImages(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const latest = latestSteps(byVideo.get(r.id) ?? []);
    const at = currentStep(latest);
    const of = (kind: StepKind) => latest.find((s) => s.kind === kind);
    const cover = of("publish_pack")?.coverAssetId;
    return {
      ...r,
      createdAt: r.createdAt.toISOString(),
      startAt: r.startAt?.toISOString() ?? null,
      startedAt: r.startedAt?.toISOString() ?? null,
      steps: latest.map(({ kind, status }) => ({ kind, status })),
      durationMs: of("final")?.durationMs ?? of("voice")?.durationMs ?? null,
      coverAssetId: cover && kept.has(cover) ? cover : null,
      thumbnailAssetId: thumbnails.get(r.id) ?? null,
      step: at
        ? {
            id: at.id,
            kind: at.kind,
            version: at.version,
            status: at.status,
            failure: at.failure?.reason ?? null,
            ...(at.failure?.cause && { cause: at.failure.cause }),
            since: at.updatedAt.toISOString(),
          }
        : null,
    };
  });
}
