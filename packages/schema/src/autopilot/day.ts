import { z } from "zod";
import { AGENT_IDS, FreeText, Id, StepKind } from "../common.js";

// The Autopilot's daily view (#404): what waits, what comes, and what stopped it.

const Hour = z.iso.datetime();
/**
 * The latest decision about an hour, by its number in the log; null: there is
 * none. Every view of an hour has it, and every answer brings it back: once
 * another one was made, the answer is refused (409).
 */
export const HourDecision = z.number().int().positive().nullable();
export type HourDecision = z.infer<typeof HourDecision>;

/** A guardrail that stops the Autopilot, or a part of it. */
export const AUTOPILOT_NOTES = [
  /** Three failures in a row. */
  "paused",
  /** A film with a fault: not posted, left out, or waiting for an answer. */
  "film",
  /** The sources contradict each other. */
  "sources",
  "no_topic",
  "sensitive",
  "limits",
  "week_share",
  "account",
  /** A post missed its hour while the Studio was away. */
  "asleep",
] as const;
export const AutopilotNoteKind = z.enum(AUTOPILOT_NOTES);
export type AutopilotNoteKind = z.infer<typeof AutopilotNoteKind>;

export const OfferedTopic = z.strictObject({
  /** Null: the owner's own idea. */
  topicId: Id.nullable(),
  title: z.string(),
  points: z.number().nullable(),
  why: z.string(),
  /** Why it is sensitive; null: it is not. */
  sensitive: z.string().nullable(),
});
export type OfferedTopic = z.infer<typeof OfferedTopic>;

export const AutopilotNote = z.strictObject({
  /** For "seen": the same as long as it is the same matter. */
  key: z.string(),
  kind: AutopilotNoteKind,
  /** Null: about all channels. */
  channelId: Id.nullable(),
  videoId: Id.nullable(),
  /** The posting hour it is about. */
  hour: Hour.nullable(),
  decision: HourDecision,
  /** Of the AIs' limits: when the window that is used up begins anew. */
  until: Hour.optional(),
  bad: z.boolean(),
  /** What happened; then what it means and what the owner can do. */
  title: z.string(),
  text: z.string(),
  /** The topics it did not take (`no_topic`, `sensitive`). */
  topics: z.array(OfferedTopic),
  /** What went wrong, one by one (`paused`). */
  failures: z.array(z.strictObject({ text: z.string(), why: z.string() })),
});
export type AutopilotNote = z.infer<typeof AutopilotNote>;

/** An hour that waits for the owner's topic. */
export const AutopilotAsk = z.strictObject({
  channelId: Id,
  hour: Hour,
  decision: HourDecision,
  /** Without an answer until then the hour stays empty. */
  until: Hour,
  /** The best first, three at most. A sensitive one first: the question is about it. */
  options: z.array(OfferedTopic).min(1),
  /** The Studio picks here, and asks only because the first topic is sensitive. */
  sensitive: z.boolean(),
  /**
   * It is written down that they see a video about the first topic before it
   * goes out. Until then nobody says so.
   */
  promised: z.literal(true).optional(),
  /** What the owner chose for this hour before, and why it cannot be made any more. */
  gone: z
    .strictObject({ title: z.string(), why: z.string().nullable() })
    .optional(),
});
export type AutopilotAsk = z.infer<typeof AutopilotAsk>;

/** A step of a video of the Autopilot that waits for the owner, or that failed. */
export const AutopilotStep = z.strictObject({
  videoId: Id,
  channelId: Id,
  title: z.string(),
  step: StepKind,
  version: z.number().int(),
  failed: z.boolean(),
});
export type AutopilotStep = z.infer<typeof AutopilotStep>;

export const ComingHour = z.strictObject({
  channelId: Id,
  hour: Hour,
  /** Null: nothing is made for it yet. */
  videoId: Id.nullable(),
  /** The film is finished. */
  finished: z.boolean(),
  /** Of an hour that asks: an example. Null: it stays empty. */
  title: z.string().nullable(),
  is: z.enum(["yes", "needs_yes", "by_itself", "ask", "stopped", "empty"]),
  /** Why it stays empty, or is not made yet. */
  why: z.string().nullable(),
});
export type ComingHour = z.infer<typeof ComingHour>;

const Percent = z.number().min(0).max(100);
/** `GET /api/autopilot/day`. It writes nothing, and asks no AI. */
export const AutopilotDay = z.strictObject({
  asks: z.array(AutopilotAsk),
  steps: z.array(AutopilotStep),
  notes: z.array(AutopilotNote),
  /** The next seven days of every channel that is switched on. */
  coming: z.array(ComingHour),
  ai: z.array(
    z.strictObject({
      agent: z.enum(AGENT_IDS),
      /** Percent used; null: not known now. */
      fiveHours: Percent.nullable(),
      week: Percent.nullable(),
      /** How many more videos fit in its week, up to the owner's share. */
      fits: z.number().int().min(0).nullable(),
    }),
  ),
});
export type AutopilotDay = z.infer<typeof AutopilotDay>;

/** `GET /api/autopilot/count`: what the menu and the Inbox say of it, on every page. */
export const AutopilotCount = z.strictObject({
  asks: z.array(AutopilotAsk),
  steps: z.number().int().min(0),
  notes: z.number().int().min(0),
  /** Videos with an hour that is still to come, those planned by hand too. */
  planned: z.number().int().min(0),
  stopped: z.strictObject({
    /** The Stop for everything. */
    all: z.boolean(),
    /** Since when that is; null: it is not. */
    at: z.string().nullable(),
    /** Posting: with the Stop for everything, or alone. */
    posting: z.boolean(),
  }),
});
export type AutopilotCount = z.infer<typeof AutopilotCount>;

/** `PUT /api/autopilot/notes/seen`. */
export const NoteSeen = z.strictObject({
  key: FreeText.min(1).max(200),
  /** That of the note the owner saw. */
  until: Hour.optional(),
});
export type NoteSeen = z.infer<typeof NoteSeen>;
/** The hour an answer is about, as the owner saw it. */
export const HourSeen = z.strictObject({ hour: Hour, decision: HourDecision });
export type HourSeen = z.infer<typeof HourSeen>;
/** The answer to each: the decision it became. */
export const HourDecided = z.strictObject({
  decision: HourDecision.unwrap(),
});
export type HourDecided = z.infer<typeof HourDecided>;
/** `PUT /api/channels/:id/autopilot/hour`: left empty by the owner, or filled again. */
export const HourLeft = HourSeen.extend({ empty: z.boolean() });
export type HourLeft = z.infer<typeof HourLeft>;
/** `POST /api/channels/:id/autopilot/topic`: the owner's own topic for an hour. */
export const TopicGiven = HourSeen.extend({
  title: FreeText.trim().min(3).max(200),
});
export type TopicGiven = z.infer<typeof TopicGiven>;
/** `POST /api/channels/:id/autopilot/refuse`: never this topic. */
export const TopicRefused = HourSeen.extend({
  title: FreeText.min(1).max(300),
  topicId: Id.nullable(),
});
export type TopicRefused = z.infer<typeof TopicRefused>;
