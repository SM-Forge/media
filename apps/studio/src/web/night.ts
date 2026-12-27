import type { LastNight, VideoSummary } from "@media/schema";
import { addDays, dayOf } from "./calendar-week.js";
import { needsYou } from "./video-filter.js";

// The Inbox's card of the last night (PRD FR-PL-12): what to call it, and what
// in it the owner has not looked at. What they looked at is kept in this
// browser; what they decided is known everywhere.

export type NightVideo = LastNight[number];

const KEY = "night-looked";
const KEPT = 100;

/** A step that failed, was tried again and is ready since is new again. */
const keyOf = (step: { id: string; status: string }) =>
  `${step.id}:${step.status}`;

export function looked(): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(
      Array.isArray(kept) ? kept.filter((k) => typeof k === "string") : [],
    );
  } catch {
    // Blocked or broken storage: a decision still puts the card away.
    return new Set();
  }
}

export function lookedAt(
  step: { id: string; status: string } | null | undefined,
): void {
  if (step?.status !== "waiting_owner" && step?.status !== "failed") return;
  const all = [...new Set([...looked(), keyOf(step)])].slice(-KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Blocked storage: the card stays until the owner decides.
  }
}

/**
 * The card asks for this video what the list of the Inbox would ask, so the
 * list leaves it out. Its posts are asked for there only.
 */
export const askedByCard = (v: VideoSummary) =>
  needsYou(v) && v.step?.kind !== "publish_pack";

/** Something came of it, and the owner has neither looked at it nor decided. */
export const isNews = (v: NightVideo, seen: ReadonlySet<string>) =>
  askedByCard(v) &&
  v.step?.failure !== "cancelled" &&
  !seen.has(keyOf(v.step!));

/** "Made last night", for as long as that is true; then the day it was. */
export function nightTitle(videos: readonly NightVideo[], now: Date): string {
  const last = new Date(
    Math.max(...videos.map((v) => Date.parse(v.startAt ?? v.createdAt))),
  );
  const morning = last.getHours() < 12;
  if (!morning && dayOf(last) === dayOf(now)) return "Made today";
  const evening = addDays(last, morning ? -1 : 0);
  if (dayOf(evening) === dayOf(addDays(now, -1))) return "Made last night";
  const day = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(evening);
  return `Made in the night of ${day}`;
}
