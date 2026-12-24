import { useSyncExternalStore } from "react";

/** The owner's choice; `system` follows macOS (PRD FR-UI-1). */
export type ThemeChoice = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const KEY = "theme";
const listeners = new Set<() => void>();

const systemQuery = () =>
  typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: light)")
    : undefined;

/** Storage can be blocked: the choice then lasts until the page reloads. */
let unsaved: ThemeChoice | undefined;

export function themeChoice(): ThemeChoice {
  if (unsaved) return unsaved;
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Blocked storage: follow the system.
  }
  return "system";
}

export function resolvedTheme(): Theme {
  const choice = themeChoice();
  if (choice !== "system") return choice;
  return systemQuery()?.matches ? "light" : "dark";
}

function apply(): void {
  document.documentElement.dataset.theme = resolvedTheme();
  for (const listener of listeners) listener();
}

export function setTheme(choice: ThemeChoice): void {
  try {
    if (choice === "system") window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, choice);
    unsaved = undefined;
  } catch {
    unsaved = choice;
  }
  apply();
}

/** Called once, before the first render, so the page never flashes the other theme. */
export function startTheme(): void {
  apply();
  systemQuery()?.addEventListener("change", apply);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): { choice: ThemeChoice; theme: Theme } {
  return {
    choice: useSyncExternalStore(subscribe, themeChoice),
    theme: useSyncExternalStore(subscribe, resolvedTheme),
  };
}
