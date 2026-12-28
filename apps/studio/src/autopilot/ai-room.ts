import { eq } from "drizzle-orm";
import { videoFits, type Budget } from "../ai-limits/decision.js";
import { channel } from "../db/schema.js";
import type { AiCheck } from "./start.js";

/**
 * The AI check of a start (#398) with a budget the planner has just asked for
 * (`AiLimitService.planningBudget`). That reads a lot and may ask for a new
 * reading, so it comes before the start and not under its locks. Here the age
 * of its readings is looked at again, with the share and the AIs of now.
 */
export const roomFor =
  (budget: Budget): AiCheck =>
  async ({ tx, channelId, weekShare, now }) => {
    const [c] = await tx
      .select({ order: channel.agentOrder })
      .from(channel)
      .where(eq(channel.id, channelId));
    const order = c!.order;
    const fit = videoFits(budget, now.getTime(), weekShare, order);
    switch (fit.reason) {
      case "fits":
      case "only fits":
        return null;
      case "from":
        return { why: "limits", until: new Date(fit.from) };
      case "over budget":
        return {
          why: order.every((id) => budget.costs[id].week > weekShare)
            ? "week_share"
            : "limits",
        };
      case "not known":
        return { why: "limits_unknown" };
    }
  };
