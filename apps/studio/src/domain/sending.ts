import {
  BEHIND_MS,
  lateAfter,
  type PostingSettings,
  type PostProblem,
  type PostState,
} from "@media/schema";

// What the Studio does next for one post (PRD FR-PO-5 to FR-PO-7, ADR-M20).
// One rule for every run, every restart and every change of the owner: it
// compares what is wanted with what the platform has. It knows no past, so it
// does not matter where a run was cut off.

/** What the platform has of a post, as far as the Studio was told. */
export type Remote =
  /** It takes or prepares the film. Nobody can see it. */
  | "film"
  /** It is prepared and has no hour. Nobody can see it. */
  | "ready"
  /** It publishes it by itself, at `remoteAt`. */
  | "scheduled"
  | "online";

/** A call to the platform, written down before it is made. */
export type Doing = "start" | "publish" | "schedule" | "take_back" | "cover";

export type Move =
  | { type: "none" }
  /** A call: `Doing`, or a look at what became of it. */
  | { type: "call"; call: Doing | "look" }
  /** What the platform has can never go online by itself: let it go. */
  | { type: "forget" }
  /** Its hour is too long ago: the owner decides. */
  | { type: "ask" };

export interface SendingPost {
  state: PostState;
  posted: boolean;
  plannedAt: number;
  approved: boolean;
  problem: PostProblem | null;
  /** The platform takes it early, moves it and gives it back. */
  early: boolean;
  /** How long before the hour a hidden copy may be prepared. */
  prepareMs: number;
  remote: Remote | null;
  remoteAt: number | null;
  /** The platform has the texts of now. */
  sameTexts: boolean;
  /** It says of the video what the channel says now: made with AI, or not. Only a new video can. */
  sameLabel: boolean;
  doing: Doing | null;
  lookedAt: number | null;
  retryAt: number | null;
  /** Another cover than the one it has must be sent on its own. */
  coverDue: boolean;
  /** Its channel and its video are there and in use. */
  alive: boolean;
  /** Nothing stands in the way: the account, the texts, the film. */
  clear: boolean;
}

type Rules = Pick<PostingSettings, "before" | "lateHours" | "paused"> & {
  stopped: boolean;
  /** When the owner last ended the Stop for everything, or for the channel (ADR-M25). */
  wentOnAt?: number | undefined;
};

const MINUTE = 60_000;
/** The usual time to prepare a film. TikTok gets it only at its hour (ADR-M33). */
export const PREPARE_MS = 4 * MINUTE;
/** Nearer than this, the Studio publishes at the hour itself: no hour is given that may be past on arrival. */
export const SCHEDULE_MS = 2 * MINUTE;

const HOUR = 60 * MINUTE;
/**
 * Buffer counts every question, 1,000 in 30 days (ADR-M33). So each wait is twice
 * as long as all before it: at first some seconds, then a quarter of an hour,
 * and after six hours a few times a day.
 */
export const lookAgainMs = (sinceCallMs: number): number =>
  sinceCallMs >= 6 * HOUR
    ? 6 * HOUR
    : Math.min(Math.max(2 * sinceCallMs, 20_000), 15 * MINUTE);

const SENDS: readonly PostState[] = ["planned", "handed", "sending"];

/** Whether it may go out at all, whatever the hour is. */
export const wanted = (p: SendingPost, rules: Rules): boolean =>
  !p.posted &&
  SENDS.includes(p.state) &&
  p.alive &&
  p.clear &&
  !rules.stopped &&
  !rules.paused &&
  (rules.before !== "yes" || p.approved);

const none: Move = { type: "none" };
const call = (what: Doing | "look"): Move => ({ type: "call", call: what });

export function nextMove(p: SendingPost, rules: Rules, now: number): Move {
  if (p.remote === "online") return p.coverDue ? call("cover") : none;
  // An answer is missing: nothing else before it is known what happened. A cut
  // `start` left nothing that can go online, and a cover is no post.
  if (p.doing && p.doing !== "start" && p.doing !== "cover")
    return waits(p, now) ? none : call("look");

  // An hour that passed during a Stop is never made up for by itself.
  const missed =
    !rules.stopped && !rules.paused && p.plannedAt <= (rules.wentOnAt ?? 0);
  const late = now > lateAfter(p.plannedAt, rules.lateHours);
  if (
    (missed || (late && p.remote !== "scheduled")) &&
    p.alive &&
    !p.posted &&
    SENDS.includes(p.state)
  ) {
    // The Stop did not get it back, and its hour there has come: it may be out.
    if (mayBeOut(p, now)) return waits(p, now) ? none : call("look");
    return { type: "ask" };
  }
  if (!wanted(p, rules)) return back(p, now);
  if (waits(p, now)) return none;

  switch (p.remote) {
    case null:
      return p.early || now >= p.plannedAt - p.prepareMs ? call("start") : none;
    case "film":
      return call("look");
    case "ready":
      return prepared(p, now);
    case "scheduled":
      return scheduled(p, now);
  }
}

const waits = (p: SendingPost, now: number): boolean =>
  p.retryAt !== null && p.retryAt > now;

/** Its hour there has come, and nobody has just seen that it is still hidden. */
const mayBeOut = (p: SendingPost, now: number): boolean => {
  const at = p.remoteAt ?? 0;
  return (
    p.remote === "scheduled" &&
    at <= now &&
    (p.lookedAt === null || p.lookedAt < Math.max(at, now - MINUTE))
  );
};

/** It should not go out: the platform gives back what it has. */
function back(p: SendingPost, now: number): Move {
  if (p.remote === null) return none;
  // The owner is asked whether it is online: the same video is kept for that.
  if (p.state === "ask" && p.problem === "unsure" && p.remote === "ready")
    return none;
  if (!p.early) return { type: "forget" };
  if (waits(p, now)) return none;
  // Without its id it cannot be named yet; and what may be online is not deleted.
  return call(p.remote === "film" || mayBeOut(p, now) ? "look" : "take_back");
}

function prepared(p: SendingPost, now: number): Move {
  // Neither can change in what is prepared: the texts only with an hour.
  if (!p.sameTexts || !p.sameLabel)
    return p.early ? call("take_back") : { type: "forget" };
  if (p.plannedAt <= now) return call("publish");
  if (p.early) return p.plannedAt - now > SCHEDULE_MS ? call("schedule") : none;
  // Moved to a later hour: what it prepared may not last until then.
  return p.plannedAt - p.prepareMs > now ? { type: "forget" } : none;
}

function scheduled(p: SendingPost, now: number): Move {
  const at = p.remoteAt ?? 0;
  // Its hour there has come: it may be online, so look before any change.
  if (at <= now && (p.lookedAt === null || p.lookedAt < at))
    return call("look");
  if (p.plannedAt <= now)
    return at > now || now > at + BEHIND_MS ? call("publish") : call("look");
  if (mayBeOut(p, now)) return call("look");
  const near = p.plannedAt - now <= SCHEDULE_MS;
  if (!p.sameLabel) return call("take_back");
  // Too near to be sure that a change arrives before it: back, and then again.
  if (!p.sameTexts) return call(near ? "take_back" : "schedule");
  if (at !== p.plannedAt && !near) return call("schedule");
  return p.coverDue ? call("cover") : none;
}
