import { z } from "zod";
import { Id } from "../common.js";

// The topic selected for a posting hour, before its video begins (V15-10).

export const SelectionState = z.enum([
  /** The Autopilot's best topic so far: the next search can replace it. */
  "provisional",
  /** It is made only once the owner says so. */
  "awaiting_approval",
  /**
   * The owner chose it. No search and no expiry replaces it. When it cannot be
   * made any more, `lockConfirmed` decides: ask the owner, or take the next best.
   */
  "confirmed",
  /** As confirmed, and never replaced by the Autopilot, whatever the settings say. */
  "locked",
]);
export type SelectionState = z.infer<typeof SelectionState>;

export const TopicSelection = z.strictObject({
  /** The number of the decision that made it (`autopilot_decision`). */
  id: z.number().int().positive(),
  /** Null: the owner's own idea. */
  topicId: Id.nullable(),
  title: z.string(),
  state: SelectionState,
  actor: z.enum(["owner", "autopilot"]),
});
export type TopicSelection = z.infer<typeof TopicSelection>;

/** Where search, making and posting do not fit together for an hour. */
export const PlanWarning = z.enum([
  /** Making it begins only after the day's search, later than set. */
  "waits_for_search",
  /** It should wait, but that search comes too late for the hour: it does not wait. */
  "search_too_late",
  /** It should wait, but no daily search is planned at a known time. */
  "no_daily_search",
  /** The day's search begins after the making: its topics are not considered. */
  "search_after_making",
  /** The latest search failed: the topics from before are used. */
  "search_failed",
  /** The topic is past its days of eligibility before the making begins. */
  "topic_expires",
  /** No time is left to tell the owner before it goes out, so it waits for a yes. */
  "no_time_to_tell",
]);
export type PlanWarning = z.infer<typeof PlanWarning>;
