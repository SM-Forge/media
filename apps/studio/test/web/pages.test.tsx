// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  type RouterHistory,
} from "@tanstack/react-router";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import {
  ApiError,
  createApi,
  useApi,
  type StudioApi,
} from "../../src/web/api.js";
import { App } from "../../src/web/app.js";
import { seedCatalog } from "../helpers/catalog.js";
import { freshDatabase } from "../helpers/db.js";

// "Pages render against the API" (V1-10): a real Studio on a real port and a
// real database; the pages fetch over HTTP exactly as in the browser.

// jsdom has no layout: the router's scroll restoration has nothing to scroll.
window.scrollTo = () => undefined;
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Fresh = Awaited<ReturnType<typeof freshDatabase>>;
const databases: Fresh[] = [];
const servers: FastifyInstance[] = [];
let seed: Awaited<ReturnType<typeof seedCatalog>>;
let seeded: StudioApi;
let empty: StudioApi;
let noDatabase: StudioApi;

async function studio(db?: Fresh): Promise<StudioApi> {
  const app = buildServer({ db: db?.database.db });
  servers.push(app);
  return createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}

beforeAll(async () => {
  for (let i = 0; i < 2; i += 1) {
    const fresh = await freshDatabase();
    await runMigrations(fresh.database);
    databases.push(fresh);
  }
  seed = await seedCatalog(databases[0]!.database.db);
  seeded = await studio(databases[0]);
  empty = await studio(databases[1]);
  noDatabase = await studio();
}, 60_000);
afterAll(async () => {
  for (const app of servers) await app.close();
  for (const fresh of databases) await fresh.drop();
});

let root: Root | undefined;
let container: HTMLElement;
let history: RouterHistory;

let queryClient: QueryClient;

afterEach(async () => {
  // Let in-flight requests finish, so the servers close without open connections.
  await until(() => expect(queryClient.isFetching()).toBe(0));
  act(() => root?.unmount());
  root = undefined;
  container?.remove();
});

async function render(api: StudioApi, path: string): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  history = createMemoryHistory({ initialEntries: [path] });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    root = createRoot(container);
    root.render(<App api={api} queryClient={queryClient} history={history} />);
  });
}

/** Retries `check` until it passes, letting React and the network run in between. */
async function until(check: () => void, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    }
  }
}

const text = () => container.textContent ?? "";
const rows = () =>
  [...container.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );
/** Name, address and numbers of each channel. */
const cards = () =>
  [...container.querySelectorAll(".channel-text")].map((c) =>
    [...c.children].map((e) => e.textContent),
  );
/** Title, channel and status of each video. */
const videoRows = () =>
  [...container.querySelectorAll("tbody tr")].map((tr) => [
    tr.querySelector("a")!.textContent,
    tr.querySelectorAll("td")[1]!.textContent,
    tr.querySelector(".status")!.textContent,
  ]);
const heading = () => container.querySelector("h1")?.textContent;
const location = () => `${history.location.pathname}${history.location.search}`;

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
  });
}

async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const link = (label: string) =>
  [...container.querySelectorAll("a")].find((a) => a.textContent === label);

describe("channels page", () => {
  test("lists the channels, without the archived ones", async () => {
    await render(seeded, "/channels");
    await until(() => expect(cards()).toHaveLength(2));
    expect(location()).toBe("/channels");
    expect(heading()).toBe("Channels");
    await until(() => expect(cards()[0]![2]).toContain("done"));
    const [chaine, dev] = cards();
    expect(chaine!.slice(0, 2)).toEqual(["Chaîne FR", "chaine-fr · French"]);
    expect(chaine![2]).toMatch(/YouTube Shorts$/);
    expect(dev).toEqual([
      "Dev Shorts",
      "dev-shorts · English",
      "2 videos0 doneInstagram · TikTok",
    ]);
    expect(text()).not.toContain("Smoke test");
    expect(link("Channels")?.getAttribute("aria-current")).toBe("page");
  });

  test("a channel's Videos tab leads to all of them", async () => {
    await render(seeded, "/channels");
    await until(() => expect(cards()).toHaveLength(2));
    await click(
      [...container.querySelectorAll(".channel-card a")].find(
        (a) => a.textContent === "Dev Shorts",
      ),
    );
    await until(() => expect(heading()).toBe("Dev Shorts"));
    await click(
      [...container.querySelectorAll(".tabs a")].find(
        (a) => a.textContent === "Videos",
      ),
    );
    await until(() => expect(link("Open in Videos")).toBeTruthy());
    await click(link("Open in Videos"));
    // The channel names load after the rows: wait for both.
    await until(() =>
      expect(videoRows()).toEqual([
        ["Git bisect", "Dev Shorts", "Rejected"],
        ["Git rebase", "Dev Shorts", "In progress"],
      ]),
    );
    expect(location()).toBe(`/videos?channel=${seed.devShorts.id}`);
    expect(heading()).toBe("Videos");
    const select = container.querySelector("select")!;
    expect(select.value).toBe(seed.devShorts.id);
  });

  test("says so when there are no channels", async () => {
    await render(empty, "/channels");
    await until(() => expect(text()).toContain("No channels yet."));
    expect(container.querySelector("table")).toBeNull();
  });
});

describe("videos page", () => {
  test("lists every video, newest first, archived channels named too", async () => {
    await render(seeded, "/videos");
    await until(() => expect(rows()).toHaveLength(4));
    await until(() => expect(rows()[0]![1]).toBe("Smoke test"));
    expect(videoRows()).toEqual([
      ["Smoke", "Smoke test", "In progress"],
      ["Git bisect", "Dev Shorts", "Rejected"],
      ["Git en français", "Chaîne FR", "Done"],
      ["Git rebase", "Dev Shorts", "In progress"],
    ]);
    const time = container.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe("2026-12-20T10:04:00.000Z");
    expect(time.textContent).toMatch(/20 December, /);
    expect(link("Videos")?.getAttribute("aria-current")).toBe("page");
  });

  test("the channel filter changes the list and the URL", async () => {
    await render(seeded, "/videos");
    await until(() => expect(rows()).toHaveLength(4));
    const select = container.querySelector("select")!;
    await until(() => expect(select.options).toHaveLength(4));
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "All channels",
      "Chaîne FR",
      "Dev Shorts",
      "Smoke test",
    ]);
    await choose(select, seed.chaine.id);
    await until(() => expect(rows()).toHaveLength(1));
    expect(videoRows()[0]![0]).toBe("Git en français");
    expect(location()).toBe(`/videos?channel=${seed.chaine.id}`);
    await choose(select, "");
    await until(() => expect(rows()).toHaveLength(4));
    expect(location()).toBe("/videos");
  });

  test("the nav link shows every video again", async () => {
    await render(seeded, `/videos?channel=${seed.chaine.id}`);
    await until(() => expect(rows()).toHaveLength(1));
    await click(link("Videos"));
    await until(() => expect(rows()).toHaveLength(4));
    expect(location()).toBe("/videos");
  });

  test("says so when there are no videos", async () => {
    await render(empty, "/videos");
    await until(() => expect(text()).toContain("No videos yet."));
  });
});

describe("errors", () => {
  test("shows the Studio's error when the API fails", async () => {
    await render(noDatabase, "/channels");
    await until(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Could not load: the database is not configured",
      ),
    );
    await render(noDatabase, "/videos");
    await until(() =>
      expect(text()).toContain(
        "Could not load: the database is not configured",
      ),
    );
  });

  test("shows a plain message when the Studio cannot be reached", async () => {
    // Fails a moment later, as a real network error does, so "Loading…" shows first.
    const offline = createApi(
      "",
      () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new TypeError("fetch failed")), 200),
        ),
    );
    await render(offline, "/channels");
    expect(text()).toContain("Loading…");
    await until(() =>
      expect(text()).toContain("Could not load: the Studio did not answer"),
    );
  });

  test("an unknown page says so and links back", async () => {
    await render(seeded, "/nowhere");
    await until(() => expect(heading()).toBe("Page not found"));
    await click(link("Back to the Inbox"));
    await until(() => expect(heading()).toBe("Inbox"));
  });
});

describe("API client", () => {
  test("turns a non-JSON error into an ApiError with the status", async () => {
    const api = createApi(
      "http://studio",
      async () => new Response("<html>Bad gateway</html>", { status: 502 }),
    );
    const error = await api.channels().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, message: "HTTP 502" });
  });

  test("rejects an answer that does not match the shared schema", async () => {
    const api = createApi("http://studio", async () =>
      Response.json([{ id: "not-a-uuid" }]),
    );
    await expect(api.videos()).rejects.toThrow();
  });

  test("encodes the channel id and asks for JSON", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const api = createApi("http://studio", async (input, init) => {
      calls.push([String(input), init]);
      return Response.json([]);
    });
    await api.videos("a b");
    await api.channels({ archived: true });
    expect(calls.map((c) => c[0])).toEqual([
      "http://studio/api/videos?channelId=a%20b",
      "http://studio/api/channels?archived=true",
    ]);
    expect(calls[0]![1]?.headers).toEqual({ accept: "application/json" });
  });

  test("the default client calls the global fetch on the same origin", async () => {
    const original = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = async (input) => {
      seen.push(String(input));
      return Response.json([]);
    };
    try {
      await createApi().channels();
    } finally {
      globalThis.fetch = original;
    }
    expect(seen).toEqual(["/api/channels"]);
  });

  test("useApi needs a provider", () => {
    function Probe() {
      useApi();
      return null;
    }
    expect(() => renderToString(<Probe />)).toThrow(/ApiContext.Provider/);
  });
});
