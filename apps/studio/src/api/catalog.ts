import {
  VideoListQuery,
  type ChannelSummary,
  type VideoSummary,
} from "@media/schema";
import { asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { channel, step, video } from "../db/schema.js";
import { currentStep } from "../domain/index.js";
import { RejectedError } from "../errors.js";
import { need } from "./errors.js";

/** The most rows one list returns, until the UI needs paging. */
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
          archivedAt: channel.archivedAt,
          voiceVersionId: channel.voiceVersionId,
        })
        .from(channel)
        .where(all ? undefined : isNull(channel.archivedAt))
        .orderBy(asc(channel.name), asc(channel.slug))
        .limit(LIST_LIMIT);
      return rows.map((r) => ({
        ...r,
        archivedAt: r.archivedAt?.toISOString() ?? null,
      }));
    },
  );

  app.get("/api/videos", async (request): Promise<VideoSummary[]> => {
    const query = VideoListQuery.safeParse(request.query);
    if (!query.success)
      throw new RejectedError("invalid query", query.error.issues);
    const rows = await db()
      .select({
        id: video.id,
        channelId: video.channelId,
        title: video.title,
        topic: video.topic,
        status: video.status,
        createdAt: video.createdAt,
      })
      .from(video)
      .where(
        query.data.channelId
          ? eq(video.channelId, query.data.channelId)
          : undefined,
      )
      .orderBy(desc(video.createdAt), desc(video.id))
      .limit(LIST_LIMIT);
    // Never the inputs and outputs: a list needs only where each video is.
    const steps =
      rows.length === 0
        ? []
        : await db()
            .select({
              id: step.id,
              videoId: step.videoId,
              kind: step.kind,
              version: step.version,
              status: step.status,
              failure: step.failure,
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
    return rows.map((r) => {
      const at = currentStep(byVideo.get(r.id) ?? []);
      return {
        ...r,
        createdAt: r.createdAt.toISOString(),
        step: at
          ? {
              id: at.id,
              kind: at.kind,
              version: at.version,
              status: at.status,
              failure: at.failure?.reason ?? null,
            }
          : null,
      };
    });
  });
}
