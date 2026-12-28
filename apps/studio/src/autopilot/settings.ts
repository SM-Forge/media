import {
  AUTOPILOT_OFF,
  DEFAULT_AUTOPILOT_FOR_ALL,
  readAutopilotChanges,
  type AutopilotForAll,
  type AutopilotState,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilot, autopilotChannel, channel } from "../db/schema.js";
import { NotFoundError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";

// The stored settings of the Autopilot. Locks (ADR-M24): the video, the
// channel's `channel_posting` row, posts, `settings`, then the channel's
// `autopilot_channel` row, then the one row of `autopilot`, then the queue.

export const stateOf = (
  row: typeof autopilotChannel.$inferSelect | undefined,
): AutopilotState =>
  row
    ? {
        on: row.on,
        mode: row.mode,
        changes: readAutopilotChanges(row.changes),
      }
    : { ...AUTOPILOT_OFF };

/** Of every channel that has a row; read one with `stateIn`. */
export async function autopilots(
  db: Db | Tx,
): Promise<ReadonlyMap<string, AutopilotState>> {
  const rows = await db.select().from(autopilotChannel);
  return new Map(rows.map((r) => [r.channelId, stateOf(r)]));
}
export const stateIn = (
  all: ReadonlyMap<string, AutopilotState>,
  channelId: string,
): AutopilotState => all.get(channelId) ?? stateOf(undefined);

/** Until the transaction ends, only it changes this channel's Autopilot. */
export async function lockAutopilot(
  tx: Tx,
  channelId: string,
): Promise<AutopilotState> {
  // The channel first, as its deletion does: a line in the log needs it too.
  const [c] = await tx
    .select({ id: channel.id })
    .from(channel)
    .where(eq(channel.id, channelId))
    .for("key share");
  if (!c) throw new NotFoundError("Channel not found");
  await tx.insert(autopilotChannel).values({ channelId }).onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, channelId))
    .for("update");
  return stateOf(row);
}

const forAll = ({ dailyMax, weekShare }: AutopilotForAll): AutopilotForAll => ({
  dailyMax,
  weekShare,
});

/** The daily maximum and the share of the AI's week. */
export async function autopilotForAll(db: Db | Tx): Promise<AutopilotForAll> {
  const [row] = await db.select().from(autopilot);
  return forAll(row ?? DEFAULT_AUTOPILOT_FOR_ALL);
}

/** The same, held: two starts that count against the maximum come one after the other. */
export async function lockAutopilotForAll(tx: Tx): Promise<AutopilotForAll> {
  await tx.insert(autopilot).values({ id: 1 }).onConflictDoNothing();
  const [row] = await tx.select().from(autopilot).for("update");
  return forAll(row!);
}
