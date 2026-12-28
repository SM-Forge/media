import type { Platform, PostingSettings } from "@media/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
} from "../db/schema.js";
import { hoursBetween } from "../domain/posting.js";
import type { Db } from "../db/client.js";
import type { Tx } from "../pipeline/steps.js";
import { logDecision } from "./log.js";
import { settleHours } from "./settle.js";

/** What was decided last about an hour. */
export async function lastWord(tx: Db | Tx, channelId: string, hour: Date) {
  const [last] = await tx
    .select({
      kind: autopilotDecision.kind,
      details: autopilotDecision.details,
    })
    .from(autopilotDecision)
    .where(
      and(
        eq(autopilotDecision.channelId, channelId),
        eq(autopilotDecision.hour, hour),
        inArray(autopilotDecision.kind, [
          "hour_filled",
          "hour_empty",
          "hour_opened",
        ]),
      ),
    )
    .orderBy(desc(autopilotDecision.id))
    .limit(1);
  if (!last) return undefined;
  const { why } = last.details as { why?: string };
  return last.kind === "hour_empty" && why === "owner" ? "left" : last.kind;
}

/** A move or removal can erase the last post at an hour. Remember it under the
 * calendar's lock, even if the owner deletes that video a moment later. */
export async function leaveHours(
  tx: Tx,
  v: {
    channelId: string;
    settings: PostingSettings;
    platforms: Platform[];
    planned: ReadonlyMap<Platform, { plannedAt: Date }>;
  },
  to: string | null,
) {
  const hours = new Set(
    v.platforms.flatMap((p) => v.planned.get(p)?.plannedAt.getTime() ?? []),
  );
  if (to) hours.delete(Date.parse(to));
  if (!hours.size) return;
  const { channelId } = v;
  const [row] = await tx
    .select({ on: autopilotChannel.on })
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, channelId));
  if (!row?.on) return;
  await settleHours(tx, channelId);
  for (const at of hours) {
    if (at < Date.now() || !hoursBetween(v.settings, at, at + 1).length)
      continue;
    const hour = new Date(at);
    // A film already started for this hour keeps its reservation after a move.
    if (
      await tx.$count(
        autopilotStart,
        and(
          eq(autopilotStart.channelId, channelId),
          eq(autopilotStart.hour, hour),
        ),
      )
    )
      continue;
    const last = await lastWord(tx, channelId, hour);
    if (!last || last === "hour_opened")
      await logDecision(tx, {
        channelId,
        hour,
        kind: "hour_empty",
        details: { why: "owner" },
      });
  }
}
