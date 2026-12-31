import { useCallback, useState } from "react";

// What the calendar shows by its own room, not by the device (PRD FR-UI-13).

/**
 * Seven days side by side: 128 px each, so that a line of a card keeps about 14
 * letters. A tablet on its side has it once the menu is folded (1024 - 56 - 64).
 */
export const WEEK_ROOM = 900;
/** The chosen post beside them: 320 and the 16 between. With less it opens as a dialog. */
export const SIDE_ROOM = WEEK_ROOM + 336;

/** A list by day; seven days; seven days with the chosen post beside them. */
export type Fit = "list" | "week" | "side";

export const fitOf = (room: number): Fit =>
  room < WEEK_ROOM ? "list" : room < SIDE_ROOM ? "week" : "side";

/** Asks the page how wide it is, from its first paint on. */
export function useFit() {
  const [fit, setFit] = useState<Fit>("side");
  const page = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const measure = () => {
      if (!el.offsetWidth) return;
      // The bar at the side counts as room: a list can need it and seven days
      // not, and then the page would go to and fro between the two.
      const main = el.closest("main");
      const bar = main ? main.offsetWidth - main.clientWidth : 0;
      setFit(fitOf(el.offsetWidth + bar));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [page, fit] as const;
}
