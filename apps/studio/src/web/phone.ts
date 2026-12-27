import { useEffect, useSyncExternalStore } from "react";

/**
 * What "a phone" is, said once (PRD FR-UI-12): a window under 768 px wide. A
 * tablet and a computer keep the computer layout. phone/index.css asks the
 * same question for every phone rule, and phone.test.tsx compares the two.
 */
export const PHONE = "(width < 768px)";

const query = () =>
  typeof window.matchMedia === "function"
    ? window.matchMedia(PHONE)
    : undefined;

/** For an event handler; a component uses `usePhone`. */
export const isPhone = () => query()?.matches ?? false;

function subscribe(listener: () => void): () => void {
  const media = query();
  media?.addEventListener?.("change", listener);
  return () => media?.removeEventListener?.("change", listener);
}

/**
 * For the few places where a phone needs other markup. What only looks
 * different belongs in phone/*.css.
 */
export const usePhone = () => useSyncExternalStore(subscribe, isPhone);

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
