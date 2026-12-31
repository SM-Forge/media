// @vitest-environment jsdom
import { topicKeys, type TrendScanInput } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { channelPosting, trendScan, trendTopic } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { TrendService } from "../../src/trends/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  alert,
  button,
  cleanup,
  click,
  field,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V11-01c Done when (PRD FR-TP-2): the Topics page lists the day's topics by
// score with why and angle; scan now, make a video, dismiss; the channel form
// edits the topic sources and the brief.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const trends = new TrendService(fresh.database.db, queue);
  const jobs = new JobService(fresh.database.db, queue, undefined, trends);
  await jobs.start();
  app = buildServer({ db: fresh.database.db, jobs, trends });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
afterEach(async () => {
  await cleanup();
  sessionStorage.clear();
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const db = () => fresh.database.db;
const tabButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".topic-tabs button")].find(
    (b) => b.textContent!.startsWith(`${label} `),
  );
const tabCount = (label: string) =>
  tabButton(label)?.querySelector("small")!.textContent;
const titles = () =>
  [...document.querySelectorAll(".topic h3")].map((h) => h.textContent);

async function newChannel(slug: string, withSources = true) {
  return (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug,
      name: `Channel ${slug}`,
      ctaKeyword: "TOP",
      topicBrief: "Terminal tips.",
      topicSources: withSources
        ? [
            { type: "hacker_news" },
            { type: "youtube_search", query: "terminal tips" },
          ]
        : [],
    })
  ).id;
}

const topic = (title: string, url: string, score: number, rank: number) => ({
  rank,
  title,
  url,
  source: { type: "hacker_news" as const },
  signal: `${score * 3} points, 12 comments on Hacker News`,
  publishedAt: new Date("2026-12-22T20:00:00Z"),
  score,
  why: `Why ${title}.`,
  angle: `Angle ${title}.`,
  keys: topicKeys({ title, url }),
});

/** A finished scan with two topics, as the worker would leave it. */
async function finishedScan(channelId: string) {
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: "2026-12-23",
      status: "done",
      input: {} as TrendScanInput,
      candidates: 61,
      sources: [
        {
          source: { type: "hacker_news" },
          status: "ok",
          items: 25,
          detail: "0 already seen",
        },
        {
          source: { type: "youtube_search", query: "terminal tips" },
          status: "skipped",
          items: 0,
          detail: "YOUTUBE_API_KEY is not set on this worker",
        },
      ],
      completedAt: new Date("2026-12-23T05:31:00Z"),
    })
    .returning();
  await db()
    .insert(trendTopic)
    .values([
      {
        ...topic(
          "Zellij layouts in a minute",
          "https://example.org/zellij",
          88,
          1,
        ),
        scanId: scan!.id,
        channelId,
      },
      {
        ...topic(
          "The new git switch flags",
          "https://example.org/git-switch",
          64,
          2,
        ),
        scanId: scan!.id,
        channelId,
      },
    ]);
  return scan!.id;
}

describe("Topics page", () => {
  test("the shape of the list is never shown beside the list", async () => {
    const channelId = await newChannel("slow");
    await finishedScan(channelId);
    let answer: () => void;
    const later = new Promise<void>((resolve) => (answer = resolve));
    const channels: StudioApi["channels"] = (q) =>
      later.then(() => api.channels(q));
    await render({ ...api, channels }, `/topics?channel=${channelId}`);
    await until(() => expect(text()).toContain("Zellij layouts in a minute"));
    expect(document.querySelector("main .skeleton")).toBeNull();
    answer!();
  });

  test("lists the topics best first with why and angle, and the sources that did not answer", async () => {
    const channelId = await newChannel("list");
    await finishedScan(channelId);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(text()).toContain("Zellij layouts in a minute"));
    const items = [...document.querySelectorAll(".topic")];
    expect(items.map((li) => li.querySelector("a")!.textContent)).toEqual([
      "Zellij layouts in a minute",
      "The new git switch flags",
    ]);
    const first = items[0]!;
    expect(first.querySelector(".score")!.textContent).toBe("88");
    expect(
      [...first.querySelectorAll("dd")].map((dd) => dd.textContent),
    ).toEqual([
      "Why Zellij layouts in a minute.",
      "Angle Zellij layouts in a minute.",
    ]);
    expect(first.textContent).toContain(
      "Hacker News · 264 points, 12 comments",
    );
    const external = first.querySelector(
      '[aria-label="Source of Zellij layouts in a minute"]',
    )!;
    expect(external.getAttribute("href")).toBe("https://example.org/zellij");
    expect(external.getAttribute("rel")).toBe("noopener noreferrer");
    expect(external.getAttribute("target")).toBe("_blank");
    // The last search is asked for on its own, and may come after the topics.
    await until(() =>
      expect(document.querySelector(".scanbar")?.textContent).toContain(
        "61 new items scored",
      ),
    );
    expect(
      [...document.querySelectorAll(".sources li")].map((li) => li.textContent),
    ).toEqual(["Hacker News 25", 'YouTube "terminal tips" skipped']);
    expect(text()).toContain(
      'YouTube "terminal tips" skipped: YOUTUBE_API_KEY is not set on this worker',
    );
  });

  test("compact hides why and angle until asked, and is remembered", async () => {
    const channelId = await newChannel("compact");
    await finishedScan(channelId);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(document.querySelectorAll("dl")).toHaveLength(2));
    // The layouts come with the channels, which load on their own.
    await until(() => expect(button("Compact")).toBeTruthy());
    await click(button("Compact"));
    expect(document.querySelectorAll("dl")).toHaveLength(0);
    const more = document.querySelector(
      '[aria-label="Why and angle of Zellij layouts in a minute"]',
    );
    await click(more);
    expect(document.querySelector("dl")!.textContent).toContain(
      "Angle Zellij layouts in a minute.",
    );
    await click(more);
    expect(document.querySelector("dl")).toBeNull();
    await cleanup();
    await render(api, `/topics?channel=${channelId}`);
    await until(() =>
      expect(document.querySelectorAll(".topic")).toHaveLength(2),
    );
    expect(document.querySelector("dl")).toBeNull();
    await until(() => expect(button("Detailed")).toBeTruthy());
    await click(button("Detailed"));
    expect(document.querySelectorAll("dl")).toHaveLength(2);
  });

  test("dismiss keeps the topic, marked; make a video opens the new video", async () => {
    const channelId = await newChannel("actions");
    await finishedScan(channelId);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(button("Dismiss")).toBeTruthy());
    await click(button("Dismiss"));
    await until(() => expect(tabCount("Dismissed")).toBe("1"));
    await click(tabButton("Dismissed"));
    await until(() =>
      expect(document.querySelector(".topic-dismissed")!.textContent).toContain(
        "Zellij layouts in a minute",
      ),
    );
    await click(button("Restore"));
    await until(() => expect(tabCount("Dismissed")).toBe("0"));
    await click(tabButton("New"));
    await until(() =>
      expect(document.querySelectorAll(".topic")).toHaveLength(2),
    );
    await click(button("Make a video"));
    await click(button("Start video"));
    await until(() => expect(location()).toMatch(/^\/videos\/[0-9a-f-]{36}$/));
    const videoId = location().split("/").pop()!;
    const video = await api.video(videoId);
    expect([video.title, video.topic]).toEqual([
      "Zellij layouts in a minute",
      { type: "url", url: "https://example.org/zellij" },
    ]);
    // Back on the list, the topic links to its video.
    await cleanup();
    await render(api, `/topics?channel=${channelId}&tab=used`);
    await until(() => expect(link("Open its video")).toBeTruthy());
    expect(link("Open its video")!.getAttribute("href")).toBe(
      `/videos/${videoId}`,
    );
  });

  test("scan now: the scan is queued and the button waits for it", async () => {
    const channelId = await newChannel("scan-now");
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(text()).toContain("No scan yet"));
    await click(button("Scan now"));
    await until(() => expect(text()).toContain("Scan queued"));
    expect(button("Scanning…")!.disabled).toBe(true);
    const [row] = await db()
      .select()
      .from(trendScan)
      .where(eq(trendScan.channelId, channelId));
    expect(row!.status).toBe("queued");
  });

  test("a channel with no sources: the Studio's reason is shown", async () => {
    const channelId = await newChannel("no-sources", false);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(button("Scan now")).toBeTruthy());
    await click(button("Scan now"));
    await until(() => expect(alert()).toMatch(/no topic sources/));
    expect(link("Sources and brief")!.getAttribute("href")).toBe(
      `/channels/${channelId}?tab=sources`,
    );
  });

  test("a failed scan says why; a finished scan with nothing says so", async () => {
    const failed = await newChannel("failed");
    await db()
      .insert(trendScan)
      .values({
        channelId: failed,
        date: "2026-12-23",
        status: "failed",
        input: {} as TrendScanInput,
        failure: { reason: "error", detail: "no source answered" },
      });
    await render(api, `/topics?channel=${failed}`);
    await until(() =>
      expect(alert()).toBe("The last scan failed (error): no source answered"),
    );
    await cleanup();
    const empty = await newChannel("empty");
    await db()
      .insert(trendScan)
      .values({
        channelId: empty,
        date: "2026-12-23",
        status: "done",
        input: {} as TrendScanInput,
        candidates: 0,
        sources: [],
        completedAt: new Date(),
      });
    await render(api, `/topics?channel=${empty}`);
    await until(() =>
      expect(text()).toContain("No topic of the last scan to show."),
    );
  });

  test("the menu opens the first channel; the switch changes the channel", async () => {
    const other = await newChannel("switch");
    await render(api, "/channels");
    await until(() => expect(link("Topics")).toBeTruthy());
    await click(link("Topics"));
    await until(() => expect(location()).toBe("/topics"));
    await until(() =>
      expect(
        document.querySelector(`select option[value="${other}"]`),
      ).toBeTruthy(),
    );
    await type(document.querySelector("select")!, other);
    await until(() => expect(location()).toBe(`/topics?channel=${other}`));
  });
});

describe("channel form", () => {
  test("edits the topic brief", async () => {
    const channelId = await newChannel("brief-form");
    await render(api, `/channels/${channelId}?tab=sources`);
    await until(() =>
      expect(field<HTMLTextAreaElement>("topicBrief").value).toBe(
        "Terminal tips.",
      ),
    );
    expect(
      document
        .querySelector("main .actions a[href^='/topics']")!
        .getAttribute("href"),
    ).toBe(`/topics?channel=${channelId}`);
    await type(
      field<HTMLTextAreaElement>("topicBrief"),
      "Git and shell, for beginners.",
    );
    await click(button("Save"));
    await until(() => expect(text()).toContain("Saved."));
    expect((await api.channel(channelId)).topicBrief).toBe(
      "Git and shell, for beginners.",
    );
  });
});

describe("topic library", () => {
  test("counts all tabs under the filters, clears them and keeps each tab's view", async () => {
    const channelId = await newChannel("library");
    await finishedScan(channelId);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(tabCount("New")).toBe("2"));
    expect(tabCount("Used")).toBe("0");
    await type(field("topicSearch"), "git switch");
    await until(() => expect(titles()).toEqual(["The new git switch flags"]));
    expect(tabCount("New")).toBe("1");
    await click(button("Clear filters"));
    await until(() => expect(titles()).toHaveLength(2));

    await click(document.querySelector(".topic-group h2 button"));
    expect(titles()).toEqual([]);
    await click(tabButton("Previous"));
    await until(() => expect(text()).toContain("Nothing in Previous."));
    await type(field<HTMLSelectElement>("group"), "source");
    await click(tabButton("New"));
    await until(() => expect(tabCount("New")).toBe("2"));
    expect(field<HTMLSelectElement>("group").value).toBe("day");
    expect(titles()).toEqual([]);
    await cleanup();
    await render(api, "/topics?tab=previous");
    await until(() =>
      expect(field<HTMLSelectElement>("group").value).toBe("source"),
    );
    expect(document.querySelector("[name=sort]")).toHaveProperty(
      "value",
      "day.desc",
    );
  });

  test("score range, a wrong range and no matches", async () => {
    const channelId = await newChannel("ranges");
    await finishedScan(channelId);
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(titles()).toHaveLength(2));
    await click(button("Filters"));
    await type(field("minScore"), "80");
    await until(() => expect(titles()).toEqual(["Zellij layouts in a minute"]));
    await type(field("maxScore"), "70");
    await until(() => expect(alert()).toMatch(/above the highest/));
    await type(field("maxScore"), "");
    await type(field("minScore"), "95");
    await until(() => expect(text()).toContain("No matches in New."));
  });

  test("says whose today a date preset counts from", async () => {
    const channelId = await newChannel("zones");
    await finishedScan(channelId);
    await db()
      .insert(channelPosting)
      .values({ channelId, timeZone: "Pacific/Auckland" } as never);
    const asked: (string | undefined)[] = [];
    const spy: StudioApi = {
      ...api,
      topicLibrary: (q) => (asked.push(q.from), api.topicLibrary(q)),
    };
    await render(spy, `/topics?channel=${channelId}`);
    await until(() => expect(titles()).toHaveLength(2));
    await click(button("Filters"));
    await type(field<HTMLSelectElement>("date"), "today");
    await until(() =>
      expect(text()).toContain(
        "Days are counted on the channel’s posting clock (Pacific/Auckland).",
      ),
    );
    const auckland = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Pacific/Auckland",
    }).format(new Date());
    await until(() => expect(asked.filter(Boolean)).toContain(auckland));
    expect(asked.filter((d) => d && d !== auckland)).toEqual([]);
    await cleanup();
    await render(api, "/topics?channel=all");
    await until(() => expect(button("Filters (2)")).toBeTruthy());
    await click(button("Filters (2)"));
    expect(text()).toContain("is this device’s date");
  });

  test("loads the next page, over all channels", async () => {
    const channelId = await newChannel("pages");
    const scanId = await finishedScan(channelId);
    await db()
      .insert(trendTopic)
      .values(
        Array.from({ length: 58 }, (_, i) => ({
          ...topic(`Paged ${i}`, `https://example.org/p${i}`, 10, i + 3),
          scanId,
          channelId,
        })),
      );
    await render(api, "/topics?channel=all");
    await until(() => expect(button("Load more")).toBeTruthy());
    expect(titles()).toHaveLength(50);
    expect(button("Scan now")).toBeUndefined();
    await click(button("Load more"));
    await until(() => expect(titles().length).toBeGreaterThanOrEqual(60));
    expect(button("Load more")).toBeUndefined();
  });
});

// V15-01: the discovery settings are changed on the Topics page.
describe("discovery settings", () => {
  test("shows the defaults, saves a change and keeps it", async () => {
    const id = await newChannel("discovery");
    await render(api, `/topics?channel=${id}`);
    await until(() => expect(button("Change")).toBeTruthy());
    await click(button("Change"));
    const limit = () => field("resultLimit");
    await until(() => expect(limit().value).toBe("10"));
    expect(text()).toContain("Choosing a topic");
    expect(text()).toContain("Next search: off");
    expect(text()).toContain("Last search: none yet");
    expect(field("scanTime").disabled).toBe(true);
    await type(limit(), "4");
    await click(button("Save discovery settings")!);
    await until(() => expect(text()).toContain("Saved for this channel."));
    expect((await api.discovery(id)).preferences).toMatchObject({
      resultLimit: 4,
      studioSchedule: true,
    });
  });

  test("V15-02: takes its own schedule, says the next and last search, and goes back to the Studio's", async () => {
    const id = await newChannel("own-schedule");
    await db()
      .insert(trendScan)
      .values({
        channelId: id,
        date: "2026-01-05",
        status: "done",
        input: {} as TrendScanInput,
        candidates: 12,
        sources: [
          {
            source: { type: "hacker_news" },
            status: "ok",
            items: 12,
            detail: "",
          },
          {
            source: { type: "youtube_search", query: "x" },
            status: "failed",
            items: 0,
            detail: "no answer",
          },
        ],
        createdAt: new Date("2026-01-05T05:30:00Z"),
        completedAt: new Date("2026-01-05T05:34:05Z"),
      });
    await render(api, `/topics?channel=${id}`);
    await until(() =>
      expect(text()).toContain(
        "took 4 min 05 s with its waiting; kept 0 of 12 new items; 1 of 2 sources answered",
      ),
    );
    await click(button("Change"));
    await until(() => expect(field("studioSchedule")).toBeTruthy());
    await click(field("studioSchedule"));
    await click(field("dailyScan"));
    await type(field("resultLimit"), "4");
    await click(button("Save discovery settings")!);
    await until(() => expect(text()).toContain("Saved for this channel."));
    expect(text()).not.toContain("Next search: off");
    await click(field("studioSchedule"));
    await click(button("Save discovery settings")!);
    await until(() => expect(text()).toContain("Next search: off"));
    expect((await api.discovery(id)).preferences.resultLimit).toBe(4);
  });

  test("#454: the own schedule comes back after saving on the Studio's and reloading", async () => {
    const id = await newChannel("own-roundtrip");
    const daily = () => field("dailyScan").checked;
    const time = () => field("scanTime").value;
    const studio = () => click(field("studioSchedule"));
    const open = async () => {
      await render(api, `/topics?channel=${id}`);
      await until(() => expect(button("Change")).toBeTruthy());
      await click(button("Change"));
      await until(() => expect(field("studioSchedule")).toBeTruthy());
    };
    const save = async () => {
      const before = (await api.discovery(id)).preferences.resultLimit;
      await type(field("resultLimit"), String(before - 1));
      await click(button("Save discovery settings")!);
      await until(async () =>
        expect((await api.discovery(id)).preferences.resultLimit).toBe(
          before - 1,
        ),
      );
    };

    await open();
    await studio();
    await click(field("dailyScan"));
    await type(field("scanTime"), "07:15");
    await save();
    await studio();
    await save();
    // Saved, the Studio's own is shown; it is off here.
    await until(() => expect([daily(), time()]).toEqual([false, "05:30"]));

    cleanup();
    await open();
    expect([daily(), time()]).toEqual([false, "05:30"]);
    await studio();
    expect([daily(), time()]).toEqual([true, "07:15"]);
    // Unsaved edits stay over two more toggles.
    await type(field("scanTime"), "21:40");
    await click(field("dailyScan"));
    await studio();
    expect([daily(), time()]).toEqual([false, "05:30"]);
    await studio();
    expect([daily(), time()]).toEqual([false, "21:40"]);
    await studio();
    await studio();
    expect([daily(), time()]).toEqual([false, "21:40"]);
  });
});
