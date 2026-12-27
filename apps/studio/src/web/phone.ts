import { useSyncExternalStore } from "react";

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
