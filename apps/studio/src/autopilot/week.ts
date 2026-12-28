import { autopilotModes } from "@media/schema";
import { AiLimitService } from "../ai-limits/service.js";
import type { Db } from "../db/client.js";
import { planWeek, type Draft } from "./plan-facts.js";

/** A private reader never registers demand with the worker's AiLimitService. */
export async function previewWeek(
  db: Db,
  id: string,
  draft: Draft = {},
  now = Date.now(),
) {
  const budget = await new AiLimitService(db, false).budget(now);
  const { facts, slots, cap } = await planWeek(db, { id, draft, now, budget });
  const videos = slots.filter((s) => s.topic).length;
  const ai = facts.order.map((agent) => ({
    agent,
    ...budget.costs[agent],
    weekForVideos: videos * budget.costs[agent].week,
  }));
  const hours = slots.map(
    ({ hour, makeAt, notice, yes, ask, options, reason, topic }) => ({
      hour: new Date(hour).toISOString(),
      makeAt: new Date(makeAt).toISOString(),
      tellAt:
        facts.settings.before === "stop"
          ? new Date(notice).toISOString()
          : null,
      yes,
      ask,
      topic: topic?.title ?? null,
      options: options.map(({ topicId, title, needsYes }) => ({
        topicId,
        title,
        sensitive: !!needsYes,
      })),
      reason,
    }),
  );
  return {
    hours,
    ai,
    weekShare: budget.weekShare,
    remainingToday: cap.remaining,
    modes: autopilotModes(facts.settings),
  };
}
