import type {
  DecisionKind,
  SelectionReplaced,
  TopicSelection,
} from "@media/schema";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { autopilotDecision, trendTopic } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import { recordTopicHistory } from "../trends/history.js";
import { logDecision } from "./log.js";
import type { ChannelFacts, Slot } from "./plan.js";
import { sameTopic } from "./topics-choose.js";

// The topic selected for each hour ahead (V15-10). It has no table: the log of
// decisions is its store, written under the channel's lock, and this is the only
// place that reads it as selections. `trends/selection.ts` is the same in SQL.

export type Replaced = z.infer<typeof SelectionReplaced>;
type Row = Pick<
  typeof autopilotDecision.$inferSelect,
  "id" | "kind" | "topicId" | "details" | "hour"
>;

/** The kinds that make, change or end a selection. */
export const SELECTING = [
  "topic_chosen",
  "topic_planned",
  "topic_unplanned",
  "topic_released",
  "hour_filled",
  "hour_missed",
] as const satisfies readonly DecisionKind[];

/**
 * Adds one row of the log, the oldest first. An hour that is left empty keeps
 * its selection, for when the owner takes that back.
 */
export function select(all: Map<number, TopicSelection>, d: Row): void {
  const hour = Number(d.hour);
  const { title, state } = d.details as {
    title: string;
    state?: TopicSelection["state"];
  };
  const its = { id: d.id, topicId: d.topicId, title };
  switch (d.kind) {
    case "topic_chosen":
      all.set(hour, { ...its, state: state ?? "confirmed", actor: "owner" });
      break;
    case "topic_planned":
      if (all.get(hour)?.actor !== "owner")
        all.set(hour, { ...its, state: state!, actor: "autopilot" });
      break;
    case "topic_unplanned":
      if (all.get(hour)?.actor !== "owner") all.delete(hour);
      break;
    case "topic_released":
    case "hour_filled":
    case "hour_missed":
      all.delete(hour);
  }
}

/** By hour ahead, what is selected in a channel. An hour can be taken by a post meanwhile. */
export async function selectionsIn(
  db: Db | Tx,
  channelId: string,
  now: Date,
): Promise<ReadonlyMap<number, TopicSelection>> {
  const d = autopilotDecision;
  const rows = await db
    .select()
    .from(d)
    .where(
      and(
        eq(d.channelId, channelId),
        gt(d.hour, now),
        inArray(d.kind, [...SELECTING]),
      ),
    )
    .orderBy(asc(d.id));
  const all = new Map<number, TopicSelection>();
  for (const row of rows) select(all, row);
  return all;
}

/** Why a topic that was selected for this hour is not the one any more. */
export async function whyNot(
  tx: Tx,
  was: Pick<TopicSelection, "topicId" | "title">,
  slot: Pick<Slot, "hour" | "choice" | "full" | "dead">,
  { chosen }: Pick<ChannelFacts, "chosen">,
): Promise<Replaced> {
  const its = (t: { topicId: string | null; title: string }) =>
    sameTopic(t, was);
  if ([...chosen].some(([hour, t]) => hour !== slot.hour && its(t)))
    return "chosen_elsewhere";
  if (slot.full || slot.dead) return "no_room";
  const out = slot.choice?.leftOut.find(its);
  if (out) return out.leftOut;
  if (slot.choice?.ranked.some(its)) return "better_topic";
  if (was.topicId === null) return "idea_removed";
  const [row] = await tx
    .select({ status: trendTopic.status })
    .from(trendTopic)
    .where(eq(trendTopic.id, was.topicId));
  return !row || row.status === "new" ? "expired" : row.status;
}

const history = async (
  tx: Tx,
  topicId: string | null,
  hour: number,
  entry: Pick<Parameters<typeof recordTopicHistory>[2], "kind" | "actor">,
  code?: Replaced,
) => {
  if (topicId)
    await recordTopicHistory(tx, topicId, {
      ...entry,
      data: { hour: new Date(hour).toISOString(), ...(code && { code }) },
    });
};

/** In the topic's own history: another one took its hour, or nothing did. */
export const lost = (
  tx: Tx,
  was: Pick<TopicSelection, "topicId">,
  hour: number,
  why: Replaced,
  by: "owner" | "autopilot",
  replaced: boolean,
) =>
  history(
    tx,
    was.topicId,
    hour,
    {
      kind: replaced ? "selection_replaced" : "selection_released",
      actor: by === "owner" ? "owner" : "system",
    },
    why,
  );

/** What the owner chose holds no more. */
export async function release(
  tx: Tx,
  channelId: string,
  hour: number,
  was: Pick<TopicSelection, "topicId" | "title">,
  why: Replaced,
  actor: "owner" | "autopilot",
): Promise<number> {
  await lost(tx, was, hour, why, actor, actor === "autopilot");
  return logDecision(tx, {
    channelId,
    hour: new Date(hour),
    topicId: was.topicId ?? undefined,
    kind: "topic_released",
    details: { title: was.title, actor, why },
  });
}

/**
 * Writes down what the plan selects for its hours now, where that changed. The
 * owner's choices stay, unless the plan says that one gave way (`gaveWay`).
 * The channel is locked, and the plan was made under that lock.
 */
export async function keepSelections(
  tx: Tx,
  facts: ChannelFacts,
  slots: readonly Slot[],
): Promise<void> {
  const { id: channelId, selections } = facts;
  for (const slot of slots) {
    const { hour, topic } = slot;
    let was = selections.get(hour);
    const about = { channelId, hour: new Date(hour) };
    if (was?.actor === "owner") {
      if (!slot.gaveWay || slot.dead) continue;
      const why = await whyNot(tx, was, slot, facts);
      await release(tx, channelId, hour, was, why, "autopilot");
      was = undefined;
    }
    // Too late to begin: what was planned stays on record until the hour is settled.
    if (slot.late) continue;
    if (!topic || slot.dead) {
      if (!was) continue;
      const why = await whyNot(tx, was, slot, facts);
      await lost(tx, was, hour, why, "autopilot", false);
      await logDecision(tx, {
        ...about,
        topicId: was.topicId ?? undefined,
        kind: "topic_unplanned",
        details: { title: was.title, why },
      });
      continue;
    }
    const state = slot.ask ? "awaiting_approval" : "provisional";
    const same = was && sameTopic(was, topic);
    if (same && was!.state === state) continue;
    const why = was && !same ? await whyNot(tx, was, slot, facts) : undefined;
    if (was && why) await lost(tx, was, hour, why, "autopilot", true);
    await logDecision(tx, {
      ...about,
      topicId: topic.topicId ?? undefined,
      kind: "topic_planned",
      details: {
        title: topic.title,
        state,
        ...(was && why && { replaces: was.title, why }),
      },
    });
    await history(tx, topic.topicId, hour, {
      kind: `selection_${state}`,
      actor: "system",
    });
  }
  // The hours were changed, or a post of the owner has one.
  for (const [hour, was] of selections) {
    if (was.actor === "owner" || slots.some((s) => s.hour === hour)) continue;
    await lost(tx, was, hour, "hour_gone", "autopilot", false);
    await logDecision(tx, {
      ...{ channelId, hour: new Date(hour) },
      topicId: was.topicId ?? undefined,
      kind: "topic_unplanned",
      details: { title: was.title, why: "hour_gone" },
    });
  }
}
