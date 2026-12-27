import type { VideoSummary } from "@media/schema";
import { besideOf } from "@media/schema";

// Which videos the list shows and in which order (PRD FR-UI-1). It is in the
// address, so the browser's Back and a saved view both come back to it.

export const SHOWS = {
  all: ["All", () => true],
  needs_you: ["Needs you", needsYou],
  in_progress: ["In progress", (v) => v.status === "in_progress"],
  done: ["Done", (v) => v.status === "done"],
  rejected: ["Rejected", (v) => v.status === "rejected"],
} as const satisfies Record<string, [string, (v: VideoSummary) => boolean]>;
export type Show = keyof typeof SHOWS;

/** The storyboard and the voice both wait for the owner. */
export function bothWait(v: VideoSummary): boolean {
  return (
    v.status === "in_progress" &&
    v.steps.filter(
      (s) => besideOf(s.kind) !== undefined && s.status === "waiting_owner",
    ).length === 2
  );
}

/** At a gate, or stopped by a failure. */
export function needsYou(v: VideoSummary): boolean {
  return (
    v.status === "in_progress" &&
    (v.step?.status === "waiting_owner" || v.step?.status === "failed")
  );
}

const newest = (a: VideoSummary, b: VideoSummary) =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);
export const SORTS = {
  newest: ["Newest", newest],
  oldest: ["Oldest", (a, b) => newest(b, a)],
  needs_you: [
    "Needs you first",
    (a, b) => Number(needsYou(b)) - Number(needsYou(a)) || newest(a, b),
  ],
  title: ["Title A–Z", (a, b) => a.title.localeCompare(b.title)],
  longest: ["Longest", (a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0)],
} as const satisfies Record<
  string,
  [string, (a: VideoSummary, b: VideoSummary) => number]
>;
export type Sort = keyof typeof SORTS;

/** What is not set is the default: every channel, all videos, newest first. */
export interface VideoFilter {
  channel?: string;
  show?: Show;
  sort?: Sort;
  q?: string;
}

const word = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";

/** Reads a filter from an address or from a saved view; drops what it does not know. */
export function videoFilter(raw: Record<string, unknown>): VideoFilter {
  const show = word(raw.show);
  const sort = word(raw.sort);
  const channel = word(raw.channel);
  const q = word(raw.q);
  return {
    ...(channel ? { channel } : {}),
    ...(show !== "all" && Object.hasOwn(SHOWS, show)
      ? { show: show as Show }
      : {}),
    ...(sort !== "newest" && Object.hasOwn(SORTS, sort)
      ? { sort: sort as Sort }
      : {}),
    ...(q ? { q } : {}),
  };
}

export const sameFilter = (a: VideoFilter, b: VideoFilter) =>
  a.channel === b.channel &&
  a.show === b.show &&
  a.sort === b.sort &&
  a.q === b.q;

export interface SavedView {
  name: string;
  filter: VideoFilter;
}

const KEY = "video-views";

/** The owner's views, kept in this browser. */
export function savedViews(): SavedView[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return (Array.isArray(kept) ? kept : []).flatMap(
      (v: { name?: unknown; filter?: Record<string, unknown> } | null) =>
        typeof v?.name === "string" && v.name
          ? [{ name: v.name, filter: videoFilter(v.filter ?? {}) }]
          : [],
    );
  } catch {
    // Blocked or broken storage: only the views every studio has.
    return [];
  }
}

/** A view of a channel that is deleted would show nothing. */
export function forgetChannel(channelId: string): void {
  const views = savedViews();
  const left = views.filter((v) => v.filter.channel !== channelId);
  if (left.length < views.length) keepViews(left);
}

export function keepViews(views: readonly SavedView[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(views));
  } catch {
    // Blocked storage: they last until the page reloads.
  }
}
