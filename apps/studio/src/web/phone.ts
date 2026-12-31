import { useEffect, useSyncExternalStore } from "react";
import { FOLDS, PHONE } from "./phone-media.js";

export { FOLDS, PHONE };

function windowIs(media: string) {
  const query = () =>
    typeof window.matchMedia === "function"
      ? window.matchMedia(media)
      : undefined;
  return {
    now: () => query()?.matches ?? false,
    subscribe: (listener: () => void) => {
      const asked = query();
      asked?.addEventListener?.("change", listener);
      return () => asked?.removeEventListener?.("change", listener);
    },
  };
}
const phone = windowIs(PHONE);
const folds = windowIs(FOLDS);

/** For an event handler; a component uses `usePhone`. */
export const isPhone = phone.now;

/**
 * For the few places where a phone needs other markup. What only looks
 * different belongs in phone/*.css.
 */
export const usePhone = () => useSyncExternalStore(phone.subscribe, isPhone);

/** Whether the side panels open over the page: side-panels.tsx asks. */
export const useFolds = () => useSyncExternalStore(folds.subscribe, folds.now);

/** Less than this is a bar of the browser, not a keyboard. */
const KEYBOARD = 120;

/**
 * An iPhone lays its keyboard over the page and tells only `visualViewport`,
 * so the buttons of a sheet would be under it. While one is open this says
 * where the free part is, and phone/sheet.css puts the sheet there. (Android
 * makes the whole page shorter: index.html asks for it.)
 */
export function useKeyboardRoom(): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const fit = () => {
      const { style, clientHeight } = document.documentElement;
      // Two fingers that zoom make it smaller too.
      if (view.scale > 1.01 || clientHeight - view.height < KEYBOARD) {
        style.removeProperty("--view-top");
        style.removeProperty("--view-height");
        return;
      }
      style.setProperty("--view-top", `${view.offsetTop}px`);
      style.setProperty("--view-height", `${view.height}px`);
    };
    const resized = () => {
      fit();
      const at = document.activeElement;
      if (isPhone() && at?.matches(".modal :is(input, textarea)"))
        at.scrollIntoView({ block: "nearest" });
    };
    fit();
    view.addEventListener("resize", resized);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", resized);
      view.removeEventListener("scroll", fit);
    };
  }, []);
}

const TURN_MS = 400;

/**
 * Turning a phone makes every line longer or shorter, so the same distance
 * from the top is another place. This keeps what was at the top of each part
 * that scrolls (the page, a step, a sheet) at its top.
 */
export function useSamePlace(): void {
  useEffect(() => {
    /** Per part: what stands at its top, and how much of it is above that. */
    const places = new Map<Element, { at: Element; above: number }>();
    let width = window.innerWidth;
    /** While it turns, the frame, its sides and what measures itself come one after the other. */
    let turning = 0;
    /** Just under the top edge, or under a bar that stays there. */
    const edge = (part: Element) => part.getBoundingClientRect().top + 72;
    const stands = (e: Element, line: number) => {
      const { top, bottom } = e.getBoundingClientRect();
      return top <= line && bottom >= line;
    };
    const scrolled = ({ target: part }: Event) => {
      if (!(part instanceof Element) || !isPhone()) return;
      // A turn scrolls too, also before it says so.
      if (turning || window.innerWidth !== width) return;
      const { left, width: wide } = part.getBoundingClientRect();
      const line = edge(part);
      let at = document.elementFromPoint(left + wide / 4, line);
      // A link that covers its card answers for it, and can be further down.
      while (at && at !== part && !stands(at, line)) at = at.parentElement;
      if (part.scrollTop === 0 || !at || at === part || !part.contains(at))
        return void places.delete(part);
      const { top, height } = at.getBoundingClientRect();
      places.set(part, { at, above: (line - top) / (height || 1) });
    };
    const back = () => {
      for (const [part, { at, above }] of places) {
        if (!part.isConnected || !part.contains(at)) {
          places.delete(part);
          continue;
        }
        const { top, height } = at.getBoundingClientRect();
        part.scrollTop += top + above * height - edge(part);
      }
    };
    const resized = () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      cancelAnimationFrame(turning);
      const end = performance.now() + TURN_MS;
      const hold = () => {
        if (isPhone()) back();
        turning = performance.now() < end ? requestAnimationFrame(hold) : 0;
      };
      hold();
    };
    document.addEventListener("scroll", scrolled, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("scroll", scrolled, { capture: true });
      window.removeEventListener("resize", resized);
      cancelAnimationFrame(turning);
    };
  }, []);
}
