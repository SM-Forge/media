import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useApi } from "./api.js";

// What the pages follow while they are open (PRD FR-UI-3, FR-PL-10, FR-NT-2).
// A hidden tab asks for nothing.

export const REFRESH_MS = 5_000;

/** The workers and the jobs that have not finished. */
export function useStatus() {
  const api = useApi();
  return useQuery({
    queryKey: ["status"],
    queryFn: api.status,
    refetchInterval: REFRESH_MS,
  });
}

/** ADR-M31. Prefer connected workers over old registrations. */
export function useLinuxVoices() {
  const workers = useStatus().data?.workers ?? [];
  const online = workers.filter((w) => w.state !== "offline");
  const pool = online.length ? online : workers;
  return pool.length > 0 && pool.every((w) => w.runtime === "linux-cpu");
}

export function useNotifications() {
  const api = useApi();
  return useQuery({
    queryKey: ["notifications"],
    queryFn: api.notifications,
    refetchInterval: REFRESH_MS,
  });
}

/** The time, again every second, for what counts up on the page; less often for hours. */
export function useNow(every = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** `42 s`, `3 min 05 s`, `1 h 02 min`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1_000));
  const two = (n: number) => String(n).padStart(2, "0");
  if (s < 60) return `${s} s`;
  if (s < 3_600) return `${Math.floor(s / 60)} min ${two(s % 60)} s`;
  return `${Math.floor(s / 3_600)} h ${two(Math.floor((s % 3_600) / 60))} min`;
}

/** How long ago, in one unit: `20 min`, `3 h`, `2 days`. */
export function age(iso: string, now = Date.now()): string {
  const min = Math.max(1, Math.floor((now - Date.parse(iso)) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const days = Math.floor(h / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

const timeFormat = new Intl.DateTimeFormat("en-GB", { timeStyle: "short" });
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
export const clock = (iso: string) => timeFormat.format(new Date(iso));

/** `Today`, `Yesterday`, or the date. */
export function dayLabel(iso: string, now = new Date()): string {
  const day = new Date(iso).toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === now.toDateString()) return "Today";
  if (day === yesterday.toDateString()) return "Yesterday";
  return dayFormat.format(new Date(iso));
}

const shortDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
/** `14:05`, `Yesterday` or `20 Dec`: where there is no room for more. */
export function shortMoment(iso: string, now = new Date()): string {
  const day = dayLabel(iso, now);
  if (day === "Today") return clock(iso);
  return day === "Yesterday" ? day : shortDay.format(new Date(iso));
}

/** `14:05`, with the day when it is not today. */
export function moment(iso: string, now = new Date()): string {
  const day = dayLabel(iso, now);
  return day === "Today" ? clock(iso) : `${day}, ${clock(iso)}`;
}
