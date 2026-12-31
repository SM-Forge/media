import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  type RouterHistory,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { expect, vi } from "vitest";
import type { StudioApi } from "../../src/web/api.js";
import { App } from "../../src/web/app.js";
import { REFRESH_MS } from "../../src/web/live.js";
import { FOLDS, PHONE } from "../../src/web/phone.js";

// DOM helpers for the page tests (jsdom): render the app on a memory history,
// wait for the network, and act like a user.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout: the router's scroll restoration has nothing to scroll.
window.scrollTo = () => undefined;
// Its window is as wide as a tablet, and stays so: these pages are a computer's,
// unless a test says otherwise.
window.matchMedia = (media) =>
  Object.assign(new EventTarget(), { matches: false, media }) as MediaQueryList;
// No fonts either: the scenes ask for theirs.
globalThis.FontFace ??= class {} as unknown as typeof FontFace;
if (!("fonts" in document))
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: new Set(),
  });

/** Makes the window this wide until `vi.unstubAllGlobals`; the answer changes it. */
export function windowOf(width: number): (to: number) => void {
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return (
        (query === PHONE && width < 768) ||
        (query === FOLDS && width >= 768 && width < 1280)
      );
    },
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  }));
  return (to) => {
    width = to;
    for (const listener of listeners) listener();
  };
}

export interface Page {
  container: HTMLElement;
  history: RouterHistory;
  queryClient: QueryClient;
  root: Root;
}

let current: Page | undefined;

export async function render(
  api: StudioApi,
  path: string,
  { firstVisit = false } = {},
): Promise<Page> {
  // The welcome comes once: only its own tests are a first visit.
  if (firstVisit) localStorage.removeItem("onboarded");
  else localStorage.setItem("onboarded", "1");
  const container = document.createElement("div");
  document.body.append(container);
  const history = createMemoryHistory({ initialEntries: [path] });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(container);
  await act(async () => {
    root.render(<App api={api} queryClient={queryClient} history={history} />);
  });
  current = { container, history, queryClient, root };
  return current;
}

/** Call from afterEach: waits for in-flight requests, so servers close cleanly. */
export async function cleanup(): Promise<void> {
  if (!current) return;
  const page = current;
  current = undefined;
  await until(() => expect(page.queryClient.isFetching()).toBe(0));
  await until(() => expect(page.queryClient.isMutating()).toBe(0));
  act(() => page.root.unmount());
  page.container.remove();
}

/** Retries `check` until it passes, letting React and the network run in between. */
export async function until(
  check: () => void,
  // A page asks for news every REFRESH_MS: with only that, a slow machine misses it.
  timeoutMs = 2 * REFRESH_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    }
  }
}

const page = (): Page => {
  if (!current) throw new Error("render() first");
  return current;
};
export const text = () => page().container.textContent ?? "";
export const heading = () => page().container.querySelector("h1")?.textContent;
export const location = () =>
  `${page().history.location.pathname}${page().history.location.search}`;
export const field = <T extends Element = HTMLInputElement>(name: string) => {
  const el = page().container.querySelector<T>(`[name="${name}"]`);
  if (!el) throw new Error(`no field ${name}`);
  return el;
};
export const link = (label: string) =>
  [...page().container.querySelectorAll("a")].find(
    (a) => a.textContent === label,
  );
/** By its words, without the shortcut shown on it, or by its label. */
export const button = (label: string) =>
  [...page().container.querySelectorAll("button")].find(
    (b) =>
      b.getAttribute("aria-label") === label ||
      [...b.childNodes]
        .filter((n) => n.nodeName !== "KBD")
        .map((n) => n.textContent)
        .join("") === label,
  );
export const alert = () =>
  page().container.querySelector('[role="alert"]')?.textContent;

export const dialog = () =>
  page().container.querySelector('[aria-modal="true"]');

/** A key press where the focus is, as the browser sends it. */
export async function press(
  key: string,
  init: KeyboardEventInit = {},
): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

export async function click(
  element: Element | null | undefined,
): Promise<void> {
  expect(element, "element to click").toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
  });
}

/** Sets a value the way a user does, so React's change tracking sees it. */
export async function type(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): Promise<void> {
  // Like a user, only once it can be changed: a save before it may still run.
  await until(() => expect(element.disabled, "it is disabled").toBe(false));
  // Like a user, pick an option only once it is there: lists load on their own.
  if (element instanceof HTMLSelectElement)
    await until(() =>
      expect([...element.options].map((o) => o.value)).toContain(value),
    );
  const proto = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter!.call(element, value);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}

export async function choose(
  input: HTMLInputElement,
  file: File,
): Promise<void> {
  await act(async () => {
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
