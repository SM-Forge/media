import { z } from "zod";
import { AGENT_IDS } from "../../common.js";
import { kind, Time, Title } from "./kind.js";

// The planner and the AI limits (#398, #400). The hour is the decision's own.

const EMPTY = {
  too_late: "There was no longer time to make and check a video.",
  no_topic: "No idea was good enough.",
  search_pending: "It waited for the day’s search.",
  no_answer: "You did not pick a topic in time.",
  daily_maximum: "The videos of that day are used up, over all channels.",
  weekly_maximum: "The channel has its videos for that week.",
  week_share: "The AI’s week is used up to the share you set.",
  limits: "The AI limits leave no room for a whole video before that hour.",
  limits_unknown: "It is not known how full the AI limits are.",
  account: "No account is connected, and you don’t post by hand.",
  stopped: "Everything is stopped.",
  paused: "The channel is paused.",
  owner: "You left it empty.",
} as const;
export const HOUR_EMPTY_LABELS: Readonly<Record<keyof typeof EMPTY, string>> =
  EMPTY;
export const HourEmpty = z.enum(Object.keys(EMPTY) as [keyof typeof EMPTY]);

export const planDecisions = {
  hour_filled: kind(
    "pick",
    z.strictObject({ title: Title, makeAt: Time }),
    ({ title, makeAt }, when) => ({
      text: `Planned “${title}”`,
      why: `The hour was free. Making it starts ${when(makeAt)}.`,
    }),
  ),
  hour_empty: kind("guard", z.strictObject({ why: HourEmpty }), ({ why }) => ({
    text: "Left an hour empty",
    why: EMPTY[why],
  })),
  /** The owner took back that they left it empty. */
  hour_opened: kind("you", z.strictObject({}), () => ({
    text: "Lets it fill an hour again",
    why: "You had left it empty.",
  })),
  hour_missed: kind("guard", z.strictObject({ title: Title }), ({ title }) => ({
    text: `“${title}” missed its hour`,
    why: "It was not finished in time. Its checks are never hurried, so the hour stays empty.",
  })),
  limits_wait: kind(
    "guard",
    z.strictObject({
      title: Title,
      agents: z.array(z.enum(AGENT_IDS)).min(1),
      /** Null: not known. */
      until: Time.nullable(),
    }),
    ({ title, until }, when) => ({
      text: `“${title}” waits`,
      why: `The AI is used up. It goes on by itself ${until ? `${when(until)}` : "when it is back"}; nothing is bought.`,
    }),
  ),
};
