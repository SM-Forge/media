import { z } from "zod";
import { SENSITIVE_LABELS, SensitiveKind } from "../../topic-mark.js";
import { Count, kind, plural, Title } from "./kind.js";

// Choosing topics (#399).

const Points = z.number().int().min(0).max(100);

const LEFT_OUT = {
  /** Under the points the owner asks for. */
  points: "It has too few points.",
  word: "It touches something on your “never about” list.",
  /** The same kind of subject as the video before. */
  alike: "It is too much like the video before it.",
  repeat: "This subject had a video not long ago.",
  /** Of two ideas about one subject only the better one stays. */
  double: "A better idea is about the same subject.",
  made: "There is a video about exactly this.",
  sensitive: "It is a sensitive topic.",
  sources: "Its sources contradict each other on the main point.",
} as const;
export const TopicLeftOut = z.enum(
  Object.keys(LEFT_OUT) as [keyof typeof LEFT_OUT],
);

const sensitive = (kind?: SensitiveKind) =>
  kind && kind !== "unsure"
    ? `It is a sensitive topic: ${SENSITIVE_LABELS[kind]}.`
    : LEFT_OUT.sensitive;

export const topicDecisions = {
  topic_picked: kind(
    "pick",
    z.strictObject({
      title: Title,
      /** Null: the owner's own idea. */
      points: Points.nullable(),
      /** How many it chose from. */
      ideas: Count.optional(),
    }),
    ({ title, points, ideas }) => ({
      text: `Picked the topic “${title}”`,
      why:
        points === null
          ? "It is from your own list."
          : `${points} points${ideas ? `, the best of ${plural(ideas, "idea")} that fit` : ""}.`,
    }),
  ),
  /** The owner answered "Ask me". */
  topic_chosen: kind(
    "you",
    z.strictObject({
      title: Title,
      /** It was asked about as sensitive: whatever changes since, it waits for a yes. */
      seeFirst: z.literal(true).optional(),
    }),
    ({ title, seeFirst }) => ({
      text: `Picked the topic “${title}”`,
      why: `You chose it.${seeFirst ? " You see the video before it goes out." : ""}`,
    }),
  ),
  /** The owner does not want it, now or later. */
  topic_refused: kind("you", z.strictObject({ title: Title }), ({ title }) => ({
    text: `Left out “${title}”`,
    why: "You don’t want this topic. The next best idea takes its place.",
  })),
  topic_left_out: kind(
    "guard",
    z.strictObject({
      title: Title,
      why: TopicLeftOut,
      points: Points.optional(),
      /** What the owner asks for. */
      floor: Points.optional(),
      /** The word of the owner's list. */
      word: z.string().optional(),
      /** The video or the better idea with the same subject. */
      like: Title.optional(),
      sensitive: SensitiveKind.optional(),
    }),
    ({ title, why, points, floor, word, like, sensitive: kind }) => ({
      text: `Left out “${title}”`,
      why:
        why === "points" && points !== undefined && floor !== undefined
          ? `It has ${points} points; you ask for ${floor}.`
          : why === "word" && word
            ? `“${word}” is on your “never about” list.`
            : why === "sensitive"
              ? sensitive(kind)
              : `${LEFT_OUT[why]}${like ? ` “${like}”` : ""}`,
    }),
  ),
  /** Sensitive, or its sources contradict: the owner decides. */
  topic_asked: kind(
    "guard",
    z.strictObject({
      title: Title,
      why: TopicLeftOut.extract(["sensitive", "sources"]),
      sensitive: SensitiveKind.optional(),
    }),
    ({ title, why, sensitive: kind }) => ({
      text: `Did not decide alone about “${title}”`,
      why: `${why === "sensitive" ? sensitive(kind) : LEFT_OUT[why]} It waits for your answer.`,
    }),
  ),
};
