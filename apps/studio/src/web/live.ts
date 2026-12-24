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

export function useNotifications() {
  const api = useApi();
  return useQuery({
    queryKey: ["notifications"],
    queryFn: api.notifications,
    refetchInterval: REFRESH_MS,
  });
}

/** The time, again every second, for what counts up on the page. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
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

/** `14:05`, with the day when it is not today. */
export function moment(iso: string, now = new Date()): string {
  const day = dayLabel(iso, now);
  return day === "Today" ? clock(iso) : `${day}, ${clock(iso)}`;
}
