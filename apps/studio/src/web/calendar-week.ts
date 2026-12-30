import { isDue, type CalendarPost, type Platform } from "@media/schema";

// Days and posts of the calendar (PRD FR-CA-1), in the browser's time zone.
// A day is `2026-12-24`, a time `18:30`, as the date and time fields write them.

/** When a post is planned unless the owner says otherwise. */
const USUAL_TIME = "18:30";

const two = (n: number) => String(n).padStart(2, "0");

export const dayOf = (d: Date) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const timeOf = (d: Date) =>
  `${two(d.getHours())}:${two(d.getMinutes())}`;

/** Midnight that day; undefined when it is no date. */
export function dateOf(day: unknown): Date | undefined {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day))
    return undefined;
  const d = new Date(`${day}T00:00`);
  return dayOf(d) === day ? d : undefined;
}

export function addDays(d: Date, days: number): Date {
  const moved = new Date(d);
  moved.setDate(d.getDate() + days);
  return moved;
}

/** The Monday of its week, at midnight. */
export const mondayOf = (d: Date): Date =>
  addDays(
    new Date(d.getFullYear(), d.getMonth(), d.getDate()),
    -((d.getDay() + 6) % 7),
  );

const label = (d: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", options).format(d);
export const longDay = (d: Date) => label(d, { weekday: "long" });
export const weekday = (d: Date) => label(d, { weekday: "short" });
/** `Thu 24 Dec`. */
export const shortDay = (d: Date) =>
  label(d, { weekday: "short", day: "numeric", month: "short" }).replace(
    ",",
    "",
  );

/** `21 – 27 Dec 2026`, `28 Dec 2026 – 3 Jan 2027`. */
export function weekLabel(monday: Date): string {
  const sunday = addDays(monday, 6);
  const full = { day: "numeric", month: "short", year: "numeric" } as const;
  const start =
    monday.getFullYear() !== sunday.getFullYear()
      ? label(monday, full)
      : monday.getMonth() !== sunday.getMonth()
        ? label(monday, { day: "numeric", month: "short" })
        : String(monday.getDate());
  return `${start} – ${label(sunday, full)}`;
}

/** The usual time that day; on a day where it is gone, the next half hour. */
export function slotOn(day: Date, now: Date): Date {
  const usual = new Date(`${dayOf(day)}T${USUAL_TIME}`);
  if (dayOf(day) !== dayOf(now) || usual > now) return usual;
  const next = new Date(now);
  next.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0);
  return dayOf(next) === dayOf(now) ? next : new Date(`${dayOf(now)}T23:59`);
}

/** What one card shows: a video on the platforms it goes out on together, by hand or by the Studio. */
export interface Outing {
  key: string;
  videoId: string;
  channelId: string;
  title: string;
  thumbnailAssetId: string | null;
  at: Date;
  /** The owner posts it. */
  hand: boolean;
  posts: CalendarPost[];
}

/** By time, like the posts. */
export function outings(posts: readonly CalendarPost[]): Outing[] {
  const all = new Map<string, Outing>();
  for (const p of posts) {
    const hand = p.state === "hand";
    const key = `${p.videoId}@${p.plannedAt}${hand ? "" : "/studio"}`;
    const outing = all.get(key);
    if (outing) outing.posts.push(p);
    else
      all.set(key, {
        key,
        videoId: p.videoId,
        channelId: p.channelId,
        title: p.title,
        thumbnailAssetId: p.thumbnailAssetId,
        at: new Date(p.plannedAt),
        hand,
        posts: [p],
      });
  }
  return [...all.values()];
}

export type OutingState = "planned" | "due" | "posted";

/** Of one posted by hand. */
export function stateOf(
  { posts }: Outing,
  now: number,
): { state: OutingState; tone: string; text: string } {
  const out = posts.filter((p) => p.postedAt).length;
  if (out === posts.length)
    return { state: "posted", tone: "done", text: "Posted" };
  if (posts.some((p) => isDue(p, now)))
    return {
      state: "due",
      tone: "waiting_owner",
      text: out > 0 ? `${out} of ${posts.length} posted` : "Post it now",
    };
  return { state: "planned", tone: "in_progress", text: "Planned" };
}

/** The first day of the week still to come with nothing on it, else its first one to come, else tomorrow. */
export function freeDay(monday: Date, all: readonly Outing[], now: Date): Date {
  const taken = new Set(all.map((o) => dayOf(o.at)));
  const ahead = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter(
    (d) => d > now,
  );
  return (
    ahead.find((d) => !taken.has(dayOf(d))) ??
    ahead[0] ??
    new Date(`${dayOf(addDays(now, 1))}T00:00`)
  );
}

/** TikTok's short links do not name the video, so they cannot be matched (ADR-M33). */
export const pasteLink = (platform: Platform): string =>
  platform === "tiktok"
    ? "Paste the full link, with /video/ in it"
    : "Paste the link";
