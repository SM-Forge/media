import { z } from "zod";
import { PostingHours } from "../posting.js";
import { AutopilotChange } from "./settings.js";

export const WeekDraft = z.strictObject({
  change: AutopilotChange.optional(),
  posting: PostingHours.optional(),
});
export const TopicPick = z.strictObject({
  hour: z.iso.datetime(),
  title: z.string().min(1).max(300),
  topicId: z.uuid().nullable(),
});
export type TopicPick = z.infer<typeof TopicPick>;
