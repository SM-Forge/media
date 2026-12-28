import { DEFAULT_POSTING, HourEmpty } from "@media/schema";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channelPosting,
  post,
  video,
} from "../db/schema.js";
import { hoursBetween } from "../domain/posting.js";
import type { Tx } from "../pipeline/steps.js";
import { logDecision } from "./log.js";
import type { Notice } from "./notices.js";

/** The owner set these: the log has them, and no message says so. A pause has its own when it begins. */
const PLANNED_EMPTY: ReadonlySet<Notice["why"]> = new Set([
  "weekly_maximum",
  "stopped",
  "paused",
  "owner",
]);

/**
 * Gives every hour that is over since the last look its decision, under the
 * hours, time zone and settings as they are stored now. Whoever changes one of
 * them calls it first, in the same transaction: an hour that was missed under
 * the old ones would be forgotten otherwise.
 *
 * It holds the channel's `channel_posting` row, then its `autopilot_channel`
 * row (ADR-M24). An hour with a post of the owner has its record in that post.
 */
export async function settleHours(
  tx: Tx,
  channelId: string,
  now = Date.now(),
): Promise<void> {
  const [p] = await tx
    .select()
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId))
    .for("update");
  const [a] = await tx
    .select()
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, channelId))
    .for("update");
  const from = a?.plannedThrough?.getTime() ?? now;
  // The clock went back, or another pass was here first.
  if (!a?.on || from > now + 1) return;
  const between = (
    at:
      | typeof post.plannedAt
      | typeof autopilotStart.hour
      | typeof autopilotDecision.hour,
  ) => and(gte(at, new Date(from)), lte(at, new Date(now)));
  const starts = await tx
    .select({
      hour: autopilotStart.hour,
      videoId: autopilotStart.videoId,
      noAt: autopilotStart.noAt,
      ended: autopilotStart.ended,
      title: video.title,
    })
    .from(autopilotStart)
    .leftJoin(video, eq(video.id, autopilotStart.videoId))
    .where(
      and(
        eq(autopilotStart.channelId, channelId),
        between(autopilotStart.hour),
      ),
    )
    .orderBy(autopilotStart.hour);
  const notices: Notice[] = [];
  const hours = hoursBetween(p ?? DEFAULT_POSTING, from, now + 1);
  if (hours.length) {
    const posts = await tx
      .select({ at: post.plannedAt })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(and(eq(video.channelId, channelId), between(post.plannedAt)));
    const decided = await tx
      .select({ at: autopilotDecision.hour, kind: autopilotDecision.kind })
      .from(autopilotDecision)
      .where(
        and(
          eq(autopilotDecision.channelId, channelId),
          between(autopilotDecision.hour),
          inArray(autopilotDecision.kind, [
            "hour_filled",
            "hour_empty",
            "hour_opened",
          ]),
        ),
      )
      .orderBy(autopilotDecision.id);
    // The last word counts: an hour the owner left empty can be opened again.
    const last = new Map(decided.map((d) => [Number(d.at), d.kind]));
    const taken = new Set([
      ...posts.map((p) => +p.at),
      ...[...last].flatMap(([at, kind]) => (kind === "hour_opened" ? [] : at)),
      ...starts.map((v) => Number(v.hour)),
    ]);
    for (const at of hours) {
      if (taken.has(at)) continue;
      const hour = new Date(at);
      // What the last look before it saw; without one the Studio was away.
      const why = HourEmpty.catch("too_late").parse(a.pending[at]);
      await logDecision(tx, {
        kind: "hour_empty",
        channelId,
        hour,
        details: { why },
      });
      if (!PLANNED_EMPTY.has(why))
        notices.push({ hour: hour.toISOString(), why });
    }
  }
  for (const { hour, videoId, noAt, ended, title } of starts) {
    if (!videoId || noAt || ended === "done" || title === null) continue;
    await logDecision(tx, {
      kind: "hour_missed",
      channelId,
      hour: hour!,
      videoId,
      details: { title },
    });
    notices.push({ hour: hour!.toISOString(), why: "missed" });
  }
  await tx
    .update(autopilotChannel)
    .set({
      plannedThrough: new Date(now + 1),
      pending: Object.fromEntries(
        Object.entries(a.pending).filter(([at]) => Number(at) > now),
      ),
      ...(notices.length > 0 && {
        // Only added to: a message on its way takes off what it told.
        notices: sql`${autopilotChannel.notices} || ${JSON.stringify(notices)}::jsonb`,
      }),
    })
    .where(eq(autopilotChannel.channelId, channelId));
}
