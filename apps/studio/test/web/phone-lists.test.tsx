// @vitest-environment jsdom
import { topicKeys } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import {
  channel,
  step,
  trendScan,
  trendTopic,
  video,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { TrendService } from "../../src/trends/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { PHONE } from "../../src/web/phone.js";
import { freshDatabase } from "../helpers/db.js";
import { channelInput } from "../helpers/fixtures.js";
import { forgetJobs } from "../helpers/jobs.js";
import {
  button,
  cleanup,
  click,
  dialog,
  field,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-86 in the browser (PRD FR-UI-12): Inbox, Videos, Topics and New video on
// a phone. Sizes and sideways scroll are measured by test/phone/check.ts.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const trends = new TrendService(db(), queue);
  const jobs = new JobService(db(), queue, undefined, trends);
  await jobs.start();
  app = buildServer({ db: db(), jobs, trends });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  const [c] = await db()
    .insert(channel)
    .values([
      { ...channelInput("pocket"), name: "Pocket" },
      { ...channelInput("other"), name: "Other" },
    ])
    .returning();
  channelId = c!.id;
}, 60_000);
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
  }));
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  await forgetJobs(db());
  await db().delete(trendTopic);
  await db().delete(video);
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const part = (title: string) =>
  document.querySelector(`section[aria-label="${title}"]`);

/** Videos whose script waits, the first one the longest. */
async function waiting(titles: string[]) {
  const made = await db()
    .insert(video)
    .values(
      titles.map((title) => ({
        channelId,
        title,
        topic: { type: "text" as const, text: title },
      })),
    )
    .returning();
  await db()
    .insert(step)
    .values(
      made.map((v, i) => ({
        videoId: v.id,
        kind: "script" as const,
        version: 1,
        status: "waiting_owner" as const,
        updatedAt: new Date(Date.UTC(2026, 11, 20, 10, i)),
      })),
    );
  return made;
}

describe("the Inbox", () => {
  test("one card with one button, five rows, the rest on demand; what is made comes before what is finished", async () => {
    const titles = Array.from({ length: 8 }, (_, i) => `Waiting ${i + 1}`);
    await waiting(titles);
    await render(api, "/inbox");
    await until(() => expect(part("Needs you")).toBeTruthy());
    const card = document.querySelector(".next")!;
    expect(card.querySelector("h2")!.textContent).toBe("Waiting 1");
    expect(
      [...card.querySelectorAll(".actions > *")].map((e) => e.textContent),
    ).toEqual(["Read the script"]);
    const rows = () =>
      [...document.querySelectorAll(".boxed .row b")].map((b) => b.textContent);
    expect(rows()).toEqual(titles.slice(1, 6));
    await click(button("Show 2 more"));
    expect(rows()).toEqual(titles.slice(1));
    expect(
      [...document.querySelectorAll(".inbox-phone > section")].map((s) =>
        s.getAttribute("aria-label"),
      ),
    ).toEqual(["Needs you", "Being made", "Finished", "Recent"]);
  });

  test("a video that waits for its hour says so, and the channel is chosen from a list", async () => {
    await api.createVideo({
      channelId,
      title: "Tonight's video",
      topic: { type: "text", text: "Why bread smells" },
      startAt: new Date(Date.now() + 7_200_000).toISOString(),
    });
    await render(api, "/inbox");
    await until(() =>
      expect(part("Being made")?.textContent).toMatch(
        /Tonight's video.*Starts /,
      ),
    );
    await type(field<HTMLSelectElement>("channel"), channelId);
    await until(() => expect(location()).toBe(`/inbox?channel=${channelId}`));
  });
});

describe("Videos", () => {
  test("a grid without a table; the filters are one tap away or in a sheet, and always in the address", async () => {
    const [first] = await waiting(["Zebra", "Apple"]);
    await render(api, "/videos");
    const shown = () =>
      [...document.querySelectorAll(".grid-v .cover-link")].map(
        (a) => a.textContent,
      );
    await until(() => expect(shown()).toHaveLength(2));
    expect(document.querySelector("table")).toBeNull();
    expect(document.querySelector(".vcard .status")!.textContent).toBe(
      "Script: your turn",
    );
    await click(button("Done 0"));
    await until(() => expect(location()).toBe("/videos?show=done"));
    expect(shown()).toEqual([]);

    await click(button("Filters"));
    const inSheet = (words: string) =>
      [...dialog()!.querySelectorAll("button")].find(
        (b) => b.textContent === words,
      );
    await click(inSheet("In progress 2"));
    await until(() => expect(location()).toBe("/videos?show=in_progress"));
    await type(field<HTMLSelectElement>("sort"), "title");
    await type(field<HTMLSelectElement>("channel"), channelId);
    await until(() => expect(location()).toContain("sort=title"));
    await click(inSheet("Show 2 videos"));
    expect(dialog()).toBeNull();
    expect(shown()).toEqual(["Apple", "Zebra"]);
    expect(first!.title).toBe("Zebra");
    // What the row of chips cannot show is a number on the button.
    expect(button("Filters, 2 set")).toBeTruthy();
    expect(button("In progress 2")!.getAttribute("aria-pressed")).toBe("true");

    await click(button("Filters, 2 set"));
    await click(inSheet("Clear"));
    await until(() => expect(location()).toBe("/videos"));
  });

  test("a view is saved from the sheet", async () => {
    await waiting(["Zebra"]);
    await render(api, "/videos?sort=title");
    await until(() => expect(button("Filters, 1 set")).toBeTruthy());
    await click(button("Filters, 1 set"));
    await click(button("Save this view"));
    await click(button("Save the view"));
    await until(() =>
      expect(button("Remove the view All · Title A–Z")).toBeTruthy(),
    );
  });
});

describe("Topics", () => {
  beforeEach(async () => {
    const [scan] = await db()
      .insert(trendScan)
      .values({
        channelId,
        date: new Date().toISOString().slice(0, 10),
        status: "done",
        input: {} as typeof trendScan.$inferInsert.input,
        completedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    await db()
      .insert(trendTopic)
      .values({
        scanId: scan!.id,
        channelId,
        rank: 1,
        title: "An idea",
        url: "https://example.org/idea",
        source: { type: "hacker_news" },
        signal: "9 points",
        score: 80,
        why: "Why it fits.",
        angle: "Its angle.",
        keys: topicKeys({ title: "An idea", url: "https://example.org/idea" }),
      });
  });
  const status = async () => (await api.topics(channelId)).topics[0]!.status;

  test("dismiss one, take it back, then make a video of it", async () => {
    // The layout a computer remembers does not hide the reasons here.
    localStorage.setItem("topics-compact", "1");
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(text()).toContain("Why it fits."));
    await click(button("Dismiss"));
    await until(() => expect(text()).toContain("Topic dismissed"));
    expect(await status()).toBe("dismissed");
    await click(button("Undo"));
    await until(() => expect(button("Dismiss")?.disabled).toBe(false));
    expect(await status()).toBe("new");

    await click(button("Make a video"));
    await click(button("Start video"));
    await until(() => expect(location()).toMatch(/^\/videos\/[0-9a-f-]{36}$/));
    expect(await status()).toBe("used");
  });

  test("an idea of one's own opens the form with the channel", async () => {
    await render(api, `/topics?channel=${channelId}`);
    await until(() => expect(document.querySelector(".own-idea")).toBeTruthy());
    await click(document.querySelector(".own-idea button"));
    await until(() =>
      expect(field<HTMLSelectElement>("channel").value).toBe(channelId),
    );
  });
});

describe("New video", () => {
  const open = async () => {
    await render(api, "/calendar");
    await click(document.querySelector(".phone-bar .new"));
    await type(field<HTMLSelectElement>("channel"), channelId);
  };

  test("a tap outside and Return lose and send nothing; the night is set with its hour", async () => {
    await open();
    expect(dialog()!.textContent).toMatch(/^New video/);
    await click(button("URL"));
    await type(field("topic"), "https://example.org/bread");
    await type(field("title"), "The smell of bread");
    await click(document.querySelector(".overlay"));
    expect(field("title").value).toBe("The smell of bread");

    field("title").focus();
    await press("Enter");
    // Return puts the keyboard away.
    expect(document.activeElement).not.toBe(field("title"));
    expect(await api.videos(channelId)).toEqual([]);

    await click(button("Make tonight"));
    const at = new Date(Date.now() + 7_200_000);
    await type(
      field("startHour"),
      `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`,
    );
    await click(button("Make it tonight"));
    await until(() => expect(text()).toContain("Set: it starts"));
    at.setSeconds(0, 0);
    expect((await api.videos(channelId))[0]).toMatchObject({
      title: "The smell of bread",
      topic: { type: "url", url: "https://example.org/bread" },
      startAt: at.toISOString(),
      startedAt: null,
    });
  });

  test("the sheet goes above a keyboard that covers the page, and back", async () => {
    const view = Object.assign(new EventTarget(), {
      height: 844,
      offsetTop: 0,
      scale: 1,
    });
    vi.stubGlobal("visualViewport", view);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      844,
    );
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    await open();
    const room = () =>
      ["--view-top", "--view-height"].map((name) =>
        document.documentElement.style.getPropertyValue(name),
      );
    const become = (to: Partial<typeof view>) =>
      act(async () => {
        Object.assign(view, to);
        view.dispatchEvent(new Event("resize"));
      });
    expect(room()).toEqual(["", ""]);
    field("title").focus();
    await become({ height: 420, offsetTop: 30 });
    expect(room()).toEqual(["30px", "420px"]);
    expect(seen).toHaveBeenCalled();
    // Zoomed in with two fingers: no keyboard.
    await become({ scale: 2 });
    expect(room()).toEqual(["", ""]);
    // Only a bar of the browser.
    await become({ scale: 1, height: 780, offsetTop: 0 });
    expect(room()).toEqual(["", ""]);
    vi.restoreAllMocks();
  });
});
