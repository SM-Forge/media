import {
  foldText,
  SUBJECT_REST_DAYS,
  type AutopilotSettings,
  type SensitiveKind,
  type StoredMark,
  type TopicLeftOut,
} from "@media/schema";
import type { z } from "zod";
import { sensitivityOf, type Sensitivity } from "./topics-sensitive.js";
import { areaKey, sameSubject } from "./topics-subject.js";
import { saidIn } from "./topics-words.js";

// Choosing topics (#399): a pure function over stored facts. The same facts
// give the same list, whatever their order; nothing here reads a clock, the
// database or the internet, and nothing starts a video.

/** A found topic, or one of the owner's own ideas. */
export interface Candidate {
  /** Null: an own idea, which has no row. */
  topicId: string | null;
  title: string;
  /** The video's idea, from the search; an own idea is its own. */
  angle: string;
  /** Why it suits the channel. */
  why: string;
  /** Null: an own idea needs none. */
  points: number | null;
  /** When it was found, in ms; an own idea: its place in the owner's list. */
  order: number;
  /** Past its days of eligibility: only for the hour it was selected for. */
  selectedOnly?: boolean;
  /** Not from the day of the latest search that was done. */
  older?: boolean;
  /** The owner took it out of the plan, and did not choose it since. */
  removed?: boolean;
  /** What it is known by: see `topicKeys` and `textKey`. */
  keys: readonly string[];
  mark: StoredMark | null;
}

type Named = Pick<Candidate, "topicId" | "title">;
/** The owner's own ideas are the same whatever their capitals. */
export const sameTopic = (a: Named, b: Named) =>
  a.topicId === b.topicId &&
  (a.topicId !== null || a.title.toLowerCase() === b.title.toLowerCase());

/** A video of the channel, also one made by hand, or a topic already planned. */
export interface UsedTopic {
  title: string;
  keys: readonly string[];
  /** Empty: not known yet. */
  subject: string;
  area: string;
  /** When the viewers see it, or when it was made, in ms. */
  at: number;
}

export interface TopicFacts {
  /** The posting hour it is for, in ms. */
  at: number;
  settings: Pick<
    AutopilotSettings,
    "floor" | "never" | "variety" | "sensitive"
  >;
  candidates: readonly Candidate[];
  used: readonly UsedTopic[];
  /** What the owner chose for this hour: neither its points nor "leave it out" is a reason against it. */
  wanted?: { title: string; topicId: string | null } | undefined;
  /** Topics from before the latest search: as good as the others (absent), only after them, or not at all. */
  older?: "last" | "never" | undefined;
}

export interface ChosenTopic extends Candidate {
  /** Set: it never goes on without the owner's yes. */
  needsYes: Sensitivity | null;
}
export interface LeftOutTopic extends Candidate {
  leftOut: z.infer<typeof TopicLeftOut>;
  /** The entry of the owner's list. */
  word?: string;
  /** The video, or the better idea, it is like. */
  like?: string;
  sensitive?: Sensitivity;
}
export interface TopicChoice {
  /** Best first: the owner's own ideas in their order, then by points. */
  ranked: ChosenTopic[];
  leftOut: LeftOutTopic[];
  /** Null when there is a topic. The bar is never lowered to get one. */
  empty: null | {
    why: "nothing_found" | "nothing_fits";
    /** The most points a found topic had. */
    best: number | null;
  };
  /** Videos within the rest time whose subject no search has named yet: only their words were compared. */
  unnamed: string[];
}

const DAY = 86_400_000;

const byText = (a: string, b: string) => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};
/** Never the order they came in: two equal ones go by their words. */
function better(a: Candidate, b: Candidate): number {
  if (a.points === null || b.points === null)
    return (
      Number(b.points === null) - Number(a.points === null) ||
      a.order - b.order ||
      byText(a.title, b.title)
    );
  return (
    b.points - a.points ||
    b.order - a.order ||
    byText(a.title, b.title) ||
    byText(a.topicId ?? "", b.topicId ?? "")
  );
}

const textOf = ({ title, angle, mark }: Candidate) =>
  [title, angle, mark?.subject, mark?.area].filter(Boolean).join("\n");

/** The entry of the owner's list it touches: by its words, or as the AI understood it. */
function neverWord(c: Candidate, never: readonly string[]): string | undefined {
  const says = saidIn(textOf(c));
  const understood = new Set(c.mark?.never.map(foldText));
  return never.find((n) => says(n) || understood.has(foldText(n)));
}

/** The videos just before and just after the hour; both would be in a row with it. */
function neighbours(used: readonly UsedTopic[], at: number): UsedTopic[] {
  const sorted = [...used].sort(
    (a, b) => a.at - b.at || byText(a.title, b.title),
  );
  return [
    sorted.findLast((u) => u.at <= at),
    sorted.find((u) => u.at > at),
  ].filter((u) => u !== undefined);
}

/** One area for everything tells nothing apart: then it is no reason. */
const areasDiffer = ({ candidates, used }: TopicFacts) =>
  new Set(
    [...candidates.map((c) => c.mark?.area ?? ""), ...used.map((u) => u.area)]
      .map(areaKey)
      .filter(Boolean),
  ).size > 1;

type Reason = Omit<LeftOutTopic, keyof Candidate>;

export function chooseTopics(facts: TopicFacts): TopicChoice {
  const { at, settings, candidates, used } = facts;
  const { floor, never, variety } = settings;
  const resting = used.filter(
    (u) => Math.abs(u.at - at) < SUBJECT_REST_DAYS * DAY,
  );
  const beside = areasDiffer(facts) ? neighbours(used, at) : [];
  const ranked: ChosenTopic[] = [];
  const leftOut: LeftOutTopic[] = [];

  /** Against what is there already, and so one after the other. */
  const seenBefore = (c: Candidate): Reason | undefined => {
    const its = { title: c.title, subject: c.mark?.subject ?? "" };
    const repeat = variety && resting.find((u) => sameSubject(its, u));
    if (repeat) return { leftOut: "repeat", like: repeat.title };
    const area = areaKey(c.mark?.area ?? "");
    const alike =
      variety && area && beside.find((u) => areaKey(u.area) === area);
    if (alike) return { leftOut: "alike", like: alike.title };
    const double = ranked.find((r) =>
      sameSubject(its, { title: r.title, subject: r.mark?.subject ?? "" }),
    );
    return double && { leftOut: "double", like: double.title };
  };
  const isWanted = (c: Candidate) =>
    !!facts.wanted && sameTopic(facts.wanted, c);
  const reason = (
    c: Candidate,
    sensitive: Sensitivity | null,
  ): Reason | undefined => {
    const made = used.find((u) => u.keys.some((k) => c.keys.includes(k)));
    if (made) return { leftOut: "made", like: made.title };
    const word = neverWord(c, never);
    if (word !== undefined) return { leftOut: "word", word };
    const wanted = isWanted(c);
    if (c.removed && !wanted) return { leftOut: "removed" };
    if (c.older && facts.older === "never" && !wanted)
      return { leftOut: "older" };
    if (c.points !== null && c.points < floor && !wanted)
      return { leftOut: "points" };
    // "Leave it out" is the only other answer: there is no third (ADR-M24).
    if (sensitive && settings.sensitive !== "ask" && !wanted)
      return { leftOut: "sensitive", sensitive };
    return seenBefore(c);
  };

  // What the owner chose first: no better idea about its subject takes its place.
  const order = (a: Candidate, b: Candidate) =>
    Number(isWanted(b)) - Number(isWanted(a)) ||
    (facts.older === "last" ? Number(!!a.older) - Number(!!b.older) : 0) ||
    better(a, b);
  for (const c of [...candidates].sort(order)) {
    const sensitive = sensitivityOf(c.mark, textOf(c), never);
    const why = reason(c, sensitive);
    if (why) leftOut.push({ ...c, ...why });
    else ranked.push({ ...c, needsYes: sensitive });
  }
  const points = candidates.flatMap((c) => c.points ?? []);
  return {
    ranked,
    leftOut,
    empty:
      ranked.length > 0
        ? null
        : {
            why: candidates.length === 0 ? "nothing_found" : "nothing_fits",
            best: points.length > 0 ? Math.max(...points) : null,
          },
    unnamed: resting.filter((u) => !u.subject).map((u) => u.title),
  };
}

/** What "Ask me" offers. Fewer when fewer are good enough. */
export const bestThree = (choice: TopicChoice): ChosenTopic[] =>
  choice.ranked.slice(0, 3);

const sensitiveKind = (s: Sensitivity | null | undefined) =>
  s ? { sensitive: s.kind satisfies SensitiveKind } : {};
const about = (c: Candidate) => (c.topicId ? { topicId: c.topicId } : {});

/** The line of the log for one that was left out; for `logDecision`. */
export const leftOutDecision = (t: LeftOutTopic, floor: number) => ({
  kind: "topic_left_out" as const,
  ...about(t),
  details: {
    title: t.title,
    why: t.leftOut,
    ...(t.points !== null && { points: t.points }),
    ...(t.leftOut === "points" && { floor }),
    ...(t.word !== undefined && { word: t.word }),
    ...(t.like !== undefined && { like: t.like }),
    ...sensitiveKind(t.sensitive),
  },
});

/** The line for the one that is taken: picked, or put to the owner because it is sensitive. */
export const pickedDecision = (t: ChosenTopic, choice: TopicChoice) =>
  t.needsYes
    ? {
        kind: "topic_asked" as const,
        ...about(t),
        details: {
          title: t.title,
          why: "sensitive" as const,
          ...sensitiveKind(t.needsYes),
        },
      }
    : {
        kind: "topic_picked" as const,
        ...about(t),
        details: {
          title: t.title,
          points: t.points,
          ideas: choice.ranked.length,
        },
      };
