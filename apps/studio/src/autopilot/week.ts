import { autopilotModes } from "@media/schema";
import { AiLimitService } from "../ai-limits/service.js";
import type { Db } from "../db/client.js";
import { plan, wantsTopics } from "./plan.js";
import {
  capacity,
  readChannels,
  readTopics,
  type Draft,
} from "./plan-facts.js";

/** A private reader never registers demand with the worker's AiLimitService. */
export async function previewWeek(
  db: Db,
  id: string,
  draft: Draft = {},
  now = Date.now(),
) {
  // All channels share the day and the AIs: the plan is that of the planner,
  // with this draft in the place of what is saved.
  const { reads, starts } = await readChannels(db, {
    now,
    draft: { id, draft },
    problem: () => undefined,
  });
  const budget = await new AiLimitService(db, false).budget(now);
  const cap = await capacity(db, budget, now, starts);
  const all = [];
  for (const { facts } of reads)
    all.push(
      facts.id === id || wantsTopics(facts, cap)
        ? await readTopics(db, facts, now)
        : facts,
    );
  const facts = all.find((c) => c.id === id)!;
  const slots = plan(all, cap).slots.filter((s) => s.channelId === id);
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
