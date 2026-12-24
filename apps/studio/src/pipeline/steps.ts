import { effectiveMode, type StepKind } from "@media/schema";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel, settings, step, video } from "../db/schema.js";
import { downstreamOf, transition } from "../domain/index.js";
import { RejectedError } from "../errors.js";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type StepRow = typeof step.$inferSelect;

export async function lockStep(tx: Tx, stepId: string): Promise<StepRow> {
  const [row] = await tx
    .select()
    .from(step)
    .where(eq(step.id, stepId))
    .for("update");
  if (!row) throw new RejectedError(`unknown step ${stepId}`);
  return row;
}

/** FR-PL-4, from the settings row, the step's video and its channel. */
export async function modeFor(tx: Tx, row: StepRow) {
  const [s] = await tx
    .select({ globalAuto: settings.globalAuto })
    .from(settings);
  const [c] = await tx
    .select({ modes: video.modes, defaultModes: channel.defaultModes })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, row.videoId));
  return effectiveMode({
    globalAuto: s?.globalAuto ?? false,
    stepOverride: c?.modes[row.kind],
    channelDefault: c?.defaultModes[row.kind],
  });
}

/** FR-PL-6: the latest version of every later step goes stale (unless it has not started). */
export async function markDownstreamStale(tx: Tx, row: StepRow): Promise<void> {
  for (const kind of downstreamOf(row.kind) as StepKind[]) {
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
        .set({ status: next.to, stale: true })
        .where(eq(step.id, latest.id));
  }
}
