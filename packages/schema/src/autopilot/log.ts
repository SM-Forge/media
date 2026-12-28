import { z } from "zod";
import { Id } from "../common.js";
import { filmDecisions } from "./decisions/film.js";
import type {
  DecisionSort,
  DecisionWords,
  KindOfDecision,
} from "./decisions/kind.js";
import { planDecisions } from "./decisions/plan.js";
import { postDecisions } from "./decisions/posts.js";
import { settingsDecisions } from "./decisions/settings.js";
import { stopDecisions } from "./decisions/stop.js";
import { topicDecisions } from "./decisions/topics.js";

// The log of decisions (#396): what the Autopilot did or left out, and why. A
// kind is stored for good; its words are only here, in `decisions/`.

export const DECISIONS = {
  ...settingsDecisions,
  ...stopDecisions,
  ...topicDecisions,
  ...planDecisions,
  ...filmDecisions,
  ...postDecisions,
};
export type DecisionKind = keyof typeof DECISIONS;
export const DECISION_KINDS = Object.keys(DECISIONS) as DecisionKind[];
export type DecisionDetails<K extends DecisionKind> =
  (typeof DECISIONS)[K] extends KindOfDecision<infer D> ? D : never;

const known = (kind: string): KindOfDecision<unknown> | undefined =>
  Object.hasOwn(DECISIONS, kind)
    ? (DECISIONS[kind as DecisionKind] as KindOfDecision<unknown>)
    : undefined;

/** Another version of the Studio wrote it: the rest of the log still shows. */
const UNKNOWN: DecisionWords & { sort: DecisionSort } = {
  sort: "tell",
  text: "Something this version of the Studio cannot read",
  why: "Another version wrote it.",
};

/** A stored decision in plain words. */
export function sayDecision(
  { kind, details }: { kind: string; details: unknown },
  when: (iso: string) => string,
): DecisionWords & { sort: DecisionSort } {
  const its = known(kind);
  const read = its?.details.safeParse(details);
  return its && read?.success
    ? { sort: its.sort, ...its.say(read.data, when) }
    : UNKNOWN;
}

/** What the page can narrow the log to. */
export const DecisionShow = z.enum(["videos", "guardrails"]);
const SHOWN: Record<z.infer<typeof DecisionShow>, DecisionSort[]> = {
  videos: ["made", "post"],
  guardrails: ["guard"],
};
export const kindsShown = (show: z.infer<typeof DecisionShow>) =>
  DECISION_KINDS.filter((k) => SHOWN[show].includes(DECISIONS[k].sort));

/** `GET /api/autopilot/log`: newest first; `before` is the `next` of the previous page. */
export const DecisionQuery = z.strictObject({
  channelId: Id.optional(),
  videoId: Id.optional(),
  show: DecisionShow.optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type DecisionQuery = z.infer<typeof DecisionQuery>;

export const Decision = z.strictObject({
  id: z.number().int().positive(),
  at: z.iso.datetime(),
  /** Null: about all channels. */
  channelId: Id.nullable(),
  /** Null: about no video, or it was deleted since. */
  videoId: Id.nullable(),
  topicId: Id.nullable(),
  /** The posting hour it is about. */
  hour: z.iso.datetime().nullable(),
  kind: z.string(),
  sort: z.enum(["you", "pick", "made", "post", "tell", "guard"]),
  /** What, and why: in plain words. */
  text: z.string(),
  why: z.string(),
});
export type Decision = z.infer<typeof Decision>;
export const DecisionPage = z.strictObject({
  decisions: z.array(Decision),
  next: z.number().int().positive().nullable(),
});
export type DecisionPage = z.infer<typeof DecisionPage>;
