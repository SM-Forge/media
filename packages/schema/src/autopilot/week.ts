import { z } from "zod";
import { AgentId, FreeText, Id, Mode, StepKind } from "../common.js";
import { PostingHours } from "../posting.js";
import { HourEmpty } from "./decisions/plan.js";
import { TopicLeftOut } from "./decisions/topics.js";
import { HourDecision, HourSeen } from "./day.js";
import { PlanWarning, SelectionState, TopicSelection } from "./selection.js";
import { AutopilotChange } from "./settings.js";

export const WeekDraft = z.strictObject({
  change: AutopilotChange.optional(),
  posting: PostingHours.optional(),
});
export type WeekDraft = z.infer<typeof WeekDraft>;
export const TopicPick = HourSeen.extend({
  title: FreeText.min(1).max(300),
  topicId: z.uuid().nullable(),
  /** The owner was told that they see the video before it goes out. */
  seeFirst: z.literal(true).optional(),
  /**
   * Absent: confirmed, or as it is when it is chosen already. With the topic
   * chosen already it locks or unlocks it.
   */
  state: SelectionState.extract(["confirmed", "locked"]).optional(),
});
export type TopicPick = z.infer<typeof TopicPick>;
/** `POST /api/channels/:id/autopilot/release`: the owner's choice for the hour holds no more. */
export const TopicReleased = HourSeen;
export type TopicReleased = z.infer<typeof TopicReleased>;

/** The topic the owner saw for an hour, selected or only planned. */
export const TopicOfHour = HourSeen.extend({
  title: FreeText.min(1).max(300),
  topicId: Id.nullable(),
});
export type TopicOfHour = z.infer<typeof TopicOfHour>;
/**
 * `POST /api/channels/:id/autopilot/move`: the topic goes to another free hour,
 * chosen by the owner there, or nothing changes at all. What that hour had
 * gives way.
 */
export const TopicMoved = TopicOfHour.extend({ to: HourSeen }).refine(
  (m) => Date.parse(m.hour) !== Date.parse(m.to.hour),
  { message: "it is this hour already", path: ["to"] },
);
export type TopicMoved = z.infer<typeof TopicMoved>;
/** The answer to `POST /api/channels/:id/autopilot/start`. */
export const TopicStarted = z.strictObject({ videoId: Id });
export type TopicStarted = z.infer<typeof TopicStarted>;

const When = z.iso.datetime();
/**
 * Why nobody can say yet that it is harmless, in a sentence: until it was
 * checked, it is handled like a sensitive one.
 */
const Unsure = z.string().nullable();
const Percent = z.number().min(0);

/** Why a finished video waits for the owner's yes. */
export const WeekYes = z.enum([
  /** The setting: every one does. */
  "always",
  "sensitive",
  /** The owner chose it, and was told that they see it first. */
  "promised",
  /** One of the first of the channel. */
  "first",
  /** There is no account, so the owner posts it. */
  "by_hand",
  /** No time is left to tell the owner before its hour. */
  "short",
]);

export const WeekHour = z.strictObject({
  hour: When,
  decision: HourDecision,
  /** When making it begins. */
  makeAt: When,
  /** The configured local time as an instant; null for immediate mode. */
  requestedMakeAt: When.nullable(),
  /** Why the plan can begin before that configured time. */
  earlyStarts: z.array(
    z.enum(["production_deadline", "owner_notice", "reserve"]),
  ),
  /** When the owner is told; null: it waits for a yes, or nobody is asked. */
  tellAt: When.nullable(),
  yes: z.boolean(),
  yesWhy: WeekYes.nullable(),
  /** The owner chooses: the topic, or whether a sensitive one is made. */
  ask: z.boolean(),
  topic: z.string().nullable(),
  /** Of `topic`; null: there is none, or it is the owner's own idea. */
  topicId: Id.nullable(),
  /** The owner chose this topic for this hour. */
  chosen: z.boolean(),
  /** As it is stored; null: nothing was selected yet, and `topic` is only what the plan would take now. */
  selection: TopicSelection.nullable(),
  /** The daily search on the day it is made; null: none at a known time. */
  searchAt: When.nullable(),
  warnings: z.array(PlanWarning),
  /** The best three, the best first, and what the owner chose. */
  options: z.array(
    z.strictObject({
      topicId: Id.nullable(),
      title: z.string(),
      /** Null: the owner's own idea. */
      points: z.number().nullable(),
      why: z.string(),
      sensitive: z.boolean(),
      unsure: Unsure,
    }),
  ),
  /** What is in the way now. */
  reason: HourEmpty.nullable(),
  /** Until when making it can begin, and so until when the owner can answer. */
  latest: When,
  /** Why this hour gets no video; null: it gets one, if nothing holds the channel. */
  empty: HourEmpty.nullable(),
});
export type WeekHour = z.infer<typeof WeekHour>;

/** `POST /api/channels/:id/autopilot/week`. */
export const WeekPreview = z.strictObject({
  /** The clock of the channel. */
  timeZone: z.string(),
  /** It has an account the Studio can post to. */
  connected: z.boolean(),
  /** What holds the whole channel now, also once it is switched on. */
  held: z.enum(["stopped", "paused"]).nullable(),
  /** The free hours of the next seven days. */
  hours: z.array(WeekHour),
  /** The hours that are not free any more; no title: nothing is there. */
  taken: z.array(
    z.strictObject({
      hour: When,
      decision: HourDecision,
      title: z.string().nullable(),
      videoId: Id.nullable(),
      /** The owner left it empty, and can open it again. */
      left: z.boolean(),
    }),
  ),
  /** What it can choose from today, the best first, and what it leaves out. */
  ideas: z.array(
    z.strictObject({
      title: z.string(),
      points: z.number().nullable(),
      why: z.string(),
      leftOut: TopicLeftOut.nullable(),
      unsure: Unsure,
    }),
  ),
  /** New videos of the week. */
  videos: z.number().int().min(0),
  /** The AIs in the channel's order, each as if it made all of them. */
  ai: z.array(
    z.strictObject({
      agent: AgentId,
      /** Of one video, in percent of the five hours and of the week. */
      fiveHours: Percent,
      week: Percent,
      weekForVideos: Percent,
      /** Of its week, now; null: not known. */
      used: Percent.nullable(),
    }),
  ),
  weekShare: Percent,
  remainingToday: z.number().int(),
  modes: z.partialRecord(StepKind, Mode),
});
export type WeekPreview = z.infer<typeof WeekPreview>;
