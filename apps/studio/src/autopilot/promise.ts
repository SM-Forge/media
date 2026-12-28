import type { AutopilotAsk } from "@media/schema";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilotDecision, autopilotStart } from "../db/schema.js";
import { NotFoundError } from "../errors.js";
import { logDecision } from "./log.js";
import { lockAutopilot } from "./settings.js";

/**
 * "You see it before it goes out": written down before the owner reads it, so
 * it holds for that topic at that hour whatever they answer or change
 * (`plan.ts` reads it). False: its video has begun meanwhile, without it.
 */
export function promise(db: Db, ask: AutopilotAsk): Promise<boolean> {
  const { channelId } = ask;
  const { title, topicId } = ask.options[0]!;
  const hour = new Date(ask.hour);
  return db
    .transaction(async (tx) => {
      // The planner takes the same lock, and reads its plan again under it.
      await lockAutopilot(tx, channelId);
      const begun = await tx.$count(
        autopilotStart,
        and(
          eq(autopilotStart.channelId, channelId),
          eq(autopilotStart.hour, hour),
        ),
      );
      if (begun) return false;
      const before = await tx
        .select()
        .from(autopilotDecision)
        .where(
          and(
            ...[
              eq(autopilotDecision.channelId, channelId),
              eq(autopilotDecision.hour, hour),
            ],
            eq(autopilotDecision.kind, "topic_asked"),
          ),
        );
      const its = before.some(
        (d) =>
          d.topicId === topicId &&
          (d.details as { title: string }).title === title,
      );
      if (!its)
        await logDecision(tx, {
          ...{ channelId, hour, topicId: topicId ?? undefined },
          kind: "topic_asked",
          details: { title, why: "sensitive" },
        });
      return true;
    })
    .catch((e) => {
      if (e instanceof NotFoundError) return false;
      throw e;
    });
}
