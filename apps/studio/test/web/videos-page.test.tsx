// @vitest-environment jsdom
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { step, trendScan, trendTopic, video } from "../../src/db/schema.js";
import { buildServer } from "../../src/index.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { keepViews, savedViews } from "../../src/web/video-filter.js";
import { seedCatalog } from "../helpers/catalog.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  dialog,
  field,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-08a in the browser: find, filter and sort the videos, keep a view, and
// search the content from the page and from ⌘K (PRD FR-UI-1, FR-UI-6).

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let api: StudioApi;
let seed: Awaited<ReturnType<typeof seedCatalog>>;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const { db } = fresh.database;
  seed = await seedCatalog(db);
  const [rebase, francais, , smoke] = seed.videos;
  await db.insert(step).values([
    { videoId: rebase!.id, kind: "topic", version: 1, status: "approved" },
    {
      videoId: rebase!.id,
      kind: "script",
      version: 1,
      status: "waiting_owner",
      output: {
        sections: [
          { kind: "hook", text: "Stop merging blindly" },
          { kind: "point", text: "Rebase keeps a straight history" },
        ],
      },
    },
    { videoId: smoke!.id, kind: "research", version: 1, status: "running" },
    {
      videoId: francais!.id,
      kind: "final",
      version: 1,
      status: "approved",
      output: { durationMs: 41_600 },
    },
  ]);
  const [scan] = await db
    .insert(trendScan)
    .values({
      channelId: seed.devShorts.id,
      date: "2026-12-21",
      status: "done",
      input: {} as typeof trendScan.$inferInsert.input,
      completedAt: new Date(),
    })
    .returning();
  await db.insert(trendTopic).values({
    scanId: scan!.id,
    channelId: seed.devShorts.id,
    rank: 1,
    title: "Zellij layouts",
    url: "https://example.org/zellij",
    source: { type: "hacker_news" },
    signal: "10 points",
    score: 88,
    why: "Straight to the point.",
    angle: "One file.",
    keys: ["zellij"],
  });
  app = buildServer({ db });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
beforeEach(() => localStorage.clear());
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});

const titles = () =>
  [...document.querySelectorAll(".cover-link")].map((a) => a.textContent);
const show = (label: string) =>
  [...document.querySelectorAll('[aria-label="Show"] button')].find((b) =>
    b.textContent!.startsWith(label),
  );
const ALL = ["Smoke", "Git bisect", "Git en français", "Git rebase"];

describe("the list", () => {
  test("shows the topic, the current step, the steps so far and the length", async () => {
    await render(api, "/videos");
    await until(() => expect(titles()).toEqual(ALL));
    const row = (i: number) => document.querySelectorAll("tbody tr")[i]!;
    expect(row(3).querySelector(".status")!.textContent).toBe(
      "Script: your turn",
    );
    expect(
      [...row(3).querySelectorAll(".track i")].map((i) =>
        i.getAttribute("title"),
      ),
    ).toEqual(["Topic: approved", "Script: waiting for you"]);
    expect(row(3).textContent).toContain("Your own topic");
    expect(row(0).querySelector(".status")!.textContent).toBe(
      "Research: running",
    );
    expect(row(2).textContent).toContain("0:42");
  });

  test("a rejected video waits for nobody: not in its marks, its status or the counts", async () => {
    const { db } = fresh.database;
    const its = eq(video.id, seed.videos[0]!.id);
    await db.update(video).set({ status: "rejected" }).where(its);
    try {
      await render(api, "/videos");
      await until(() => expect(titles()).toEqual(ALL));
      const row = document.querySelectorAll("tbody tr")[3]!;
      expect(row.querySelector(".status")!.textContent).toBe("Rejected");
      expect(
        [...row.querySelectorAll(".track i")].map((i) => [
          i.className,
          i.getAttribute("title"),
        ]),
      ).toEqual([
        ["track-approved", "Topic: approved"],
        ["track-rejected", "Script: rejected"],
      ]);
      expect(show("Needs you")!.textContent).toBe("Needs you 0");
      expect(document.querySelector('[aria-label$="need you"]')).toBeNull();
    } finally {
      await db.update(video).set({ status: "in_progress" }).where(its);
    }
  });

  test("filters by state, with the counts, and sorts; the address keeps both", async () => {
    await render(api, "/videos");
    await until(() => expect(titles()).toEqual(ALL));
    expect(
      [...document.querySelectorAll('[aria-label="Show"] button')].map(
        (b) => b.textContent,
      ),
    ).toEqual([
      "All 4",
      "Needs you 1",
      "In progress 2",
      "Done 1",
      "Rejected 1",
    ]);
    await click(show("Needs you"));
    expect(titles()).toEqual(["Git rebase"]);
    expect(location()).toBe("/videos?show=needs_you");
    await click(show("All"));
    expect(location()).toBe("/videos");
    const order = async (value: string) => {
      await type(field<HTMLSelectElement>("sort"), value);
      return titles();
    };
    expect(await order("oldest")).toEqual([...ALL].reverse());
    expect(await order("title")).toEqual([
      "Git bisect",
      "Git en français",
      "Git rebase",
      "Smoke",
    ]);
    expect((await order("needs_you"))[0]).toBe("Git rebase");
    expect((await order("longest"))[0]).toBe("Git en français");
    expect(location()).toBe("/videos?sort=longest");
    await order("newest");
    expect(location()).toBe("/videos");
  });

  test("shows a grid instead, and remembers it", async () => {
    await render(api, "/videos");
    await until(() => expect(titles()).toEqual(ALL));
    await click(button("Grid"));
    expect(document.querySelector("table")).toBeNull();
    expect(titles()).toEqual(ALL);
    await cleanup();
    await render(api, "/videos");
    await until(() =>
      expect(document.querySelectorAll(".vcard")).toHaveLength(4),
    );
    await click(button("List"));
    expect(document.querySelector("table")).toBeTruthy();
  });

  test("the whole title is on its link, and the channel also below it", async () => {
    await render(api, "/videos");
    await until(() => expect(titles()).toEqual(ALL));
    const row = document.querySelectorAll("tbody tr")[3]!;
    expect(row.querySelector(".cover-link")!.getAttribute("title")).toBe(
      "Git rebase",
    );
    const names = [...row.querySelectorAll(".chan-name")];
    expect(names.map((n) => n.getAttribute("title"))).toEqual([
      "Dev Shorts",
      "Dev Shorts",
    ]);
    // Each cell has a head, also the bin's.
    expect(row.children).toHaveLength(document.querySelectorAll("th").length);
  });

  test("the bin of the list and of the grid asks before it deletes", async () => {
    const [extra] = await fresh.database.db
      .insert(video)
      .values({
        channelId: seed.devShorts.id,
        title: "Not this one",
        topic: { type: "text", text: "A test" },
      })
      .returning();
    const deleted: string[] = [];
    const deleteVideo = async (id: string) => {
      await fresh.database.db.delete(video).where(eq(video.id, id));
      deleted.push(id);
    };
    const bin = () =>
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Delete “Not this one”"]',
      );
    await render({ ...api, deleteVideo }, "/videos");
    await until(() => expect(bin()).toBeTruthy());
    for (const layout of ["List", "Grid"]) {
      await click(button(layout));
      expect(
        bin()!.closest(layout === "List" ? "td.v-bin" : ".vcard-foot"),
      ).toBeTruthy();
      await click(bin());
      expect(dialog()!.textContent).toContain("Delete “Not this one”?");
      await click(button("Cancel"));
      expect(dialog()).toBeNull();
      expect(deleted).toEqual([]);
    }
    await click(bin());
    await click(button("Delete video"));
    await until(() => expect(titles()).toEqual(ALL));
    expect(deleted).toEqual([extra!.id]);
  });

  test("pages through a long list, and starts again when the filter changes", async () => {
    const extra = await fresh.database.db
      .insert(video)
      .values(
        Array.from({ length: 14 }, (_, i) => ({
          channelId: seed.chaine.id,
          title: `Série ${String(i + 1).padStart(2, "0")}`,
          topic: { type: "url" as const, url: "https://example.org/serie" },
          createdAt: new Date(Date.UTC(2026, 10, 1, 0, i)),
        })),
      )
      .returning();
    expect(extra).toHaveLength(14);
    await render(api, `/videos?channel=${seed.chaine.id}&sort=title`);
    await until(() => expect(titles()).toHaveLength(12));
    expect(text()).toContain("1–12 of 15");
    const next = () => document.querySelector('[aria-label="Next page"]');
    await click(next());
    expect(titles()).toEqual(["Série 12", "Série 13", "Série 14"]);
    expect((next() as HTMLButtonElement).disabled).toBe(true);
    await click(document.querySelector('[aria-label="Previous page"]'));
    expect(titles()).toHaveLength(12);
    await click(next());
    await click(show("In progress"));
    expect(text()).toContain("1–12 of 14");
    expect(text()).toContain("Page: example.org");
  });
});

describe("views", () => {
  test("a filter is saved with a name, opened again, and removed with an undo", async () => {
    await render(api, `/videos?channel=${seed.devShorts.id}&show=rejected`);
    await until(() => expect(titles()).toEqual(["Git bisect"]));
    await click(button("Save this view"));
    expect(field("viewName").value).toBe("Dev Shorts · Rejected");
    await type(field("viewName"), " ");
    expect(button("Save the view")!.disabled).toBe(true);
    await type(field("viewName"), "To redo");
    await click(button("Save the view"));
    expect(dialog()).toBeNull();
    expect(button("Save this view")).toBeUndefined();
    expect(button("To redo")!.getAttribute("aria-pressed")).toBe("true");
    await click(button("All videos"));
    await until(() => expect(location()).toBe("/videos"));
    await cleanup();
    await render(api, "/videos");
    await until(() => expect(button("To redo")).toBeTruthy());
    await click(button("To redo"));
    await until(() => expect(titles()).toEqual(["Git bisect"]));
    const remove = '[aria-label="Remove the view To redo"]';
    await click(document.querySelector(remove));
    expect(button("To redo")).toBeUndefined();
    await click(button("Undo"));
    expect(button("To redo")).toBeTruthy();
    expect(savedViews()).toHaveLength(1);
  });

  test("broken or unknown saved values are dropped", () => {
    for (const raw of ["{", "null", '"x"', "[null, 3, {}]"]) {
      localStorage.setItem("video-views", raw);
      expect(savedViews(), raw).toEqual([]);
    }
    localStorage.setItem(
      "video-views",
      '[{"name":"A","filter":{"show":"toString","sort":"title","x":1}},{"name":"B"}]',
    );
    expect(savedViews()).toEqual([
      { name: "A", filter: { sort: "title" } },
      { name: "B", filter: {} },
    ]);
    keepViews([]);
    expect(savedViews()).toEqual([]);
  });
});

describe("search", () => {
  test("finds a script line, shows it, and says when nothing matches", async () => {
    await render(api, "/videos");
    await until(() => expect(titles().length).toBeGreaterThan(3));
    await type(field("q"), "straight HISTORY");
    await until(() => expect(titles()).toEqual(["Git rebase"]));
    expect(document.querySelector("tbody")!.textContent).toContain(
      "“Rebase keeps a straight history”",
    );
    expect(location()).toBe("/videos?q=straight+HISTORY");
    await type(field("q"), "nowhere to be found");
    await until(() => expect(text()).toContain("No videos match."));
    await click(button("Show all videos"));
    await until(() => expect(titles().length).toBeGreaterThan(3));
    expect(field("q").value).toBe("");
  });

  test("an address with a search opens it; the menu clears it", async () => {
    await render(api, "/videos?q=francais");
    await until(() => expect(titles()).toEqual(["Git en français"]));
    expect(field("q").value).toBe("francais");
    await click(link("Videos"));
    await until(() => expect(titles().length).toBeGreaterThan(3));
    expect(field("q").value).toBe("");
  });

  test("⌘K finds script lines and topics, and opens them", async () => {
    const options = () =>
      [...document.querySelectorAll('[role="option"] > span')].map(
        (o) => o.textContent,
      );
    const option = (label: string) =>
      [...document.querySelectorAll('[role="option"]')].find((o) =>
        o.textContent!.startsWith(label),
      );
    const search = async (words: string) => {
      await press("k", { metaKey: true });
      await type(document.querySelector('[role="combobox"]')!, words);
    };
    await render(api, "/settings");
    await search("straight");
    await until(() =>
      expect(options()).toEqual([
        "Rebase keeps a straight history",
        "Zellij layouts",
        "Every video with “straight”",
      ]),
    );
    await click(option("Rebase keeps"));
    await until(() =>
      expect(location()).toBe(`/videos/${seed.videos[0]!.id}?step=script`),
    );
    await search("straight");
    await until(() => expect(option("Zellij")).toBeTruthy());
    await click(option("Zellij"));
    await until(() =>
      expect(location()).toMatch(
        new RegExp(`^/topics/${seed.devShorts.id}/[0-9a-f-]{36}$`),
      ),
    );
    await search("straight");
    await until(() => expect(option("Every video")).toBeTruthy());
    await click(option("Every video"));
    await until(() => expect(location()).toBe("/videos?q=straight"));
  });
});
