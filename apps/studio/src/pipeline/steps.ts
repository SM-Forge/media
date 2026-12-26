import { effectiveMode } from "@media/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel, settings, step, video } from "../db/schema.js";
import { stepsAfter, transition } from "../domain/index.js";
import { RejectedError } from "../errors.js";

/** A file that expires within this is not used again. */
export const KEPT_FILES_LAST_MS = 24 * 60 * 60 * 1000;

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type StepRow = typeof step.$inferSelect;

/**
 * Locks a step's video, then the step. Every change of a step takes its locks
 * in this order, and writes to the queue last (TRD §6): two changes of one
 * video come one after the other, and never wait for each other.
 */
export async function findStep(
  tx: Tx,
  stepId: string,
): Promise<StepRow | undefined> {
  const itsVideo = tx
    .select({ id: step.videoId })
    .from(step)
    .where(eq(step.id, stepId));
  await tx
    .select({ id: video.id })
    .from(video)
    .where(inArray(video.id, itsVideo))
    .for("update");
  const [row] = await tx
    .select()
    .from(step)
    .where(eq(step.id, stepId))
    .for("update");
  return row;
}

/** The same, for a step that must be there. */
export async function lockStep(tx: Tx, stepId: string): Promise<StepRow> {
  const row = await findStep(tx, stepId);
  if (!row) throw new RejectedError(`unknown step ${stepId}`);
  return row;
}

/** FR-PL-4, from the settings row, the step's video and its channel. */
export async function modeFor(tx: Tx, row: StepRow) {
  const [s] = await tx
    .select({ globalAuto: settings.globalAuto })
    .from(settings);
  const [c] = await tx
    .select({
      modes: video.modes,
      startAt: video.startAt,
      defaultModes: channel.defaultModes,
    })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, row.videoId));
  return effectiveMode({
    globalAuto: s?.globalAuto ?? false,
    stepOverride: c?.modes[row.kind],
    channelDefault: c?.defaultModes[row.kind],
    finalOfSetHour: row.kind === "final" && !!c?.startAt,
  });
}

/**
 * FR-PL-6: the latest version of every step that needs this one goes stale
 * (unless it has not started). Whether it is made again or kept is decided once
 * all it needs is approved (`PipelineService.advance`).
 */
export async function markDownstreamStale(tx: Tx, row: StepRow): Promise<void> {
  for (const kind of stepsAfter(row.kind)) {
    const [latest] = await tx
      .select()
      .from(step)
      .where(and(eq(step.videoId, row.videoId), eq(step.kind, kind)))
      .orderBy(desc(step.version))
      .limit(1)
      .for("update");
    if (!latest) continue;
    const next = transition(latest.status, { type: "upstream_approved" });
    if (next.to !== latest.status)
      await tx
        .update(step)
        .set({ status: next.to, stale: true, keepable: !!next.keepable })
        .where(eq(step.id, latest.id));
  }
}
