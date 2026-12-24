import { SEARCH_MIN_CHARS } from "@media/schema";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useApi } from "./api.js";

/** Long enough to type the next letter. */
export const TYPING_MS = 200;

/** `value`, once it has not changed for a moment. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** PRD FR-UI-6: titles, topics and script lines. Nothing is asked for a single letter. */
export function useSearch(query: string) {
  const api = useApi();
  const q = query.trim();
  const enabled = q.length >= SEARCH_MIN_CHARS;
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ["search", q],
    queryFn: () => api.search(q),
    enabled,
    placeholderData: keepPreviousData,
  });
  return enabled
    ? { on: true, data, error, pending: isPending, refetch }
    : { on: false, data: undefined, error: null, pending: false, refetch };
}
