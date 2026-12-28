import { autopilotModes } from "@media/schema";
import { AiLimitService } from "../ai-limits/service.js";
import type { Db } from "../db/client.js";
import { plan } from "./plan.js";
import { factsOf, capacity, type Draft } from "./plan-facts.js";

/** A private reader never registers demand with the worker's AiLimitService. */
export async function previewWeek(
  db: Db,
  id: string,
  draft: Draft = {},
  now = Date.now(),
) {
  const { facts } = await factsOf(db, id, now, draft);
  const budget = await new AiLimitService(db, false).budget(now);
  const cap = await capacity(db, budget, now);
  const { slots } = plan([facts], cap);
  const videos = slots.filter((s) => !s.full && s.topic).length;
  const ai = facts.order.map((agent) => ({
    agent,
    ...budget.costs[agent],
    weekForVideos: videos * budget.costs[agent].week,
  }));
  const hours = slots.map(
    ({ hour, makeAt, notice, yes, ask, options, reason, topic, full }) => ({
      hour: new Date(hour).toISOString(),
      makeAt: new Date(makeAt).toISOString(),
      tellAt:
        facts.settings.before === "stop"
          ? new Date(notice).toISOString()
          : null,
      yes,
      ask: ask && !full,
      topic: full ? null : (topic?.title ?? null),
      options: full
        ? []
        : options.map(({ topicId, title, needsYes }) => ({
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
