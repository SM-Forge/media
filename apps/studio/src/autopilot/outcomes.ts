import {
  FAILURES_BEFORE_PAUSE,
  filmFaults,
  type CheckedFilm,
  type StepFailure,
  type StepKind,
} from "@media/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import {
  autopilotChannel,
  autopilotStart,
  channel,
  video,
} from "../db/schema.js";
import { countsAsFailed, type FaultyFilm } from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";
import { logDecision } from "./log.js";
import { lockAutopilot } from "./settings.js";

// What became of the videos the Autopilot began, and the pause after failures in
// a row (PRD FR-AP-3, ADR-M25). Called in the transaction that ends the step or
// the video, which has locked both. A video the owner started changes nothing here.

/** A channel that has just paused itself, for the message to the owner. */
export interface PausedChannel {
  name: string;
  failures: number;
}

/**
 * A step ended as failed, or a film has a fault. `countsAsFailed` says whether that is a failure; a
 * video counts once, however often it is tried again.
 */
export async function videoFailed(
  tx: Tx,
  { videoId, kind }: { videoId: string; kind: StepKind },
  failure: StepFailure | FaultyFilm,
  /** False: the job expired without a word from a worker. */
  reported: boolean,
): Promise<PausedChannel | undefined> {
  if (!countsAsFailed(failure, reported)) return undefined;
  const [its] = await tx
    .update(autopilotStart)
    .set({ ended: "failed" })
    .where(
      and(eq(autopilotStart.videoId, videoId), isNull(autopilotStart.ended)),
    )
    .returning({ channelId: autopilotStart.channelId });
  if (!its?.channelId) return undefined;
  const { channelId } = its;
  await lockAutopilot(tx, channelId);
  const [row] = await tx
    .update(autopilotChannel)
    .set({ failures: sql`${autopilotChannel.failures} + 1` })
    .where(eq(autopilotChannel.channelId, channelId))
    .returning();
  const [about] = await tx
    .select({ title: video.title, name: channel.name })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, videoId));
  // What was done about a faulty film is in the log already (`judge`).
  if (!("repairs" in failure))
    await logDecision(tx, {
      kind: "video_failed",
      channelId,
      videoId,
      details: { title: about!.title, step: kind },
    });
  const { failures, pausedAt } = row!;
  if (pausedAt || failures < FAILURES_BEFORE_PAUSE) return undefined;
  await tx
    .update(autopilotChannel)
    .set({ pausedAt: new Date() })
    .where(eq(autopilotChannel.channelId, channelId));
  await logDecision(tx, { kind: "paused", channelId, details: { failures } });
  await recordEvent(tx, {
    type: "autopilot_paused",
    actor: "system",
    channelId,
    data: { name: about!.name.slice(0, 200) },
  });
  return { name: about!.name, failures };
}

/** The video is finished: the failures before it are no longer in a row. A pause stays until the owner ends it. */
export async function videoFinished(
  tx: Tx,
  videoId: string,
  /** Its approved film. */
  film: CheckedFilm = {},
): Promise<void> {
  const [its] = await tx
    .update(autopilotStart)
    .set({ ended: "done" })
    .where(eq(autopilotStart.videoId, videoId))
    .returning({
      channelId: autopilotStart.channelId,
      repairs: autopilotStart.repairs,
    });
  if (!its?.channelId) return;
  await lockAutopilot(tx, its.channelId);
  const [about] = await tx
    .select({ title: video.title })
    .from(video)
    .where(eq(video.id, videoId));
  await logDecision(tx, {
    kind: "video_made",
    channelId: its.channelId,
    videoId,
    details: {
      title: about!.title,
      repaired: its.repairs > 0,
      ...(filmFaults(film)
        ? { accepted: true as const }
        : film.broken === undefined && { unchecked: true as const }),
    },
  });
  await tx
    .update(autopilotChannel)
    .set({ failures: 0 })
    .where(eq(autopilotChannel.channelId, its.channelId));
}

/** The owner starts the channel again: the count begins anew. The caller has locked the row. */
export async function countAnew(tx: Tx, channelId: string): Promise<void> {
  await tx
    .update(autopilotChannel)
    .set({ failures: 0, pausedAt: null })
    .where(eq(autopilotChannel.channelId, channelId));
}
