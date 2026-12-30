// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import type { StepKind } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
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
import { timeOf } from "../../src/web/calendar-week.js";
import { nextAt, startsShort, startsWhen } from "../../src/web/start-hour.js";
import { freshDatabase } from "../helpers/db.js";
import { channelInput } from "../helpers/fixtures.js";
import { forgetJobs } from "../helpers/jobs.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  field,
  heading,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-66 Done when (PRD FR-PL-12): "Start now" or "Make tonight" for a new
// video and for a topic; a video that waits says its hour and can be started,
// moved or discarded; the Inbox opens with what was made last night.

const HOUR = 60 * 60 * 1000;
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
  api = {
    ...createApi(await app.listen({ port: 0, host: "127.0.0.1" })),
    assetUrl: async (id) => `https://files.example/${id}`,
  };
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput("night"), name: "Night Channel" })
    .returning();
  channelId = c!.id;
}, 60_000);
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  await forgetJobs(db());
  await db().delete(trendTopic);
  await db().delete(video);
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

/** An hour that has not come, as the owner types it. */
const ahead = (ms: number) => timeOf(new Date(Date.now() + ms));
const inDialog = (words: string) =>
  [...dialog()!.querySelectorAll("button")].find(
    (b) => b.textContent === words,
  );
const REMINDER = "Leave the Mac plugged in and open.";
const PROMISE =
  "It is made without stops. Only the finished video waits for you.";

const waiting = (title: string, inMs = 2 * HOUR) =>
  api.createVideo({
    channelId,
    title,
    topic: { type: "text", text: title },
    startAt: new Date(Date.now() + inMs).toISOString(),
  });

test("a new video is set for the night; the hour is remembered, the choice is not", async () => {
  await render(api, `/videos?channel=${channelId}`);
  await click(button("New video"));
  await until(() => expect(button("Start video")?.disabled).toBe(false));
  expect(dialog()!.textContent).toContain("The research starts at once.");
  expect(dialog()!.textContent).not.toContain(REMINDER);

  await click(button("Make tonight"));
  expect(field("startHour").value).toBe("23:00");
  expect(dialog()!.textContent).toContain(PROMISE);
  expect(dialog()!.textContent).toContain(REMINDER);
  expect(dialog()!.textContent).toContain(
    `Starts ${startsWhen(nextAt("23:00", new Date())!, new Date())}`,
  );
  // Without an hour there is nothing to send.
  await type(field("startHour"), "");
  expect(dialog()!.textContent).toContain("Choose an hour");
  expect(button("Make it tonight")!.disabled).toBe(true);

  const hour = ahead(2 * HOUR);
  const at = nextAt(hour, new Date())!;
  await type(field("startHour"), hour);
  await type(field<HTMLTextAreaElement>("topic"), "Git aliases");
  await type(field("title"), "Tonight's aliases");
  await click(button("Make it tonight"));
  await until(() =>
    expect(text()).toContain(`Set: it starts ${startsWhen(at, new Date())}.`),
  );
  const [made] = await api.videos(channelId);
  expect([made!.startAt, made!.startedAt]).toEqual([at.toISOString(), null]);

  await click(button("New video"));
  await until(() => expect(button("Start video")).toBeTruthy());
  await click(button("Make tonight"));
  expect(field("startHour").value).toBe(hour);
});

test("a topic of the trends offers the same; after 'tonight' the list stays, for the next one", async () => {
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: "2026-12-23",
      status: "done",
      input: {} as typeof trendScan.$inferInsert.input,
      completedAt: new Date(),
    })
    .returning();
  await db()
    .insert(trendTopic)
    .values(
      ["First topic", "Second topic"].map((title, i) => ({
        scanId: scan!.id,
        channelId,
        rank: i + 1,
        title,
        url: `https://example.org/${i}`,
        source: { type: "hacker_news" as const },
        signal: "10 points",
        score: 80 - i,
        why: "Why.",
        angle: "Angle.",
        keys: [title],
      })),
    );
  await render(api, `/topics?channel=${channelId}`);
  await until(() => expect(button("Make a video")).toBeTruthy());
  await click(button("Make a video"));
  expect(dialog()!.textContent).toContain("First topic");
  await click(button("Make tonight"));
  expect(dialog()!.textContent).toContain(PROMISE);
  expect(dialog()!.textContent).toContain(REMINDER);
  await type(field("startHour"), ahead(3 * HOUR));
  await click(button("Make it tonight"));
  // It leaves New for Used; the other one stays.
  await until(() =>
    expect(document.querySelectorAll(".topic")).toHaveLength(1),
  );
  expect(dialog()).toBeNull();
  expect(location()).toContain("/topics");
  expect((await api.videos(channelId))[0]).toMatchObject({
    title: "First topic",
    startedAt: null,
  });

  // The other one, now: its page opens, as before.
  await click(button("Make a video"));
  await press("Escape");
  expect(dialog()).toBeNull();
  await click(button("Make a video"));
  await click(button("Start video"));
  await until(() => expect(location()).toMatch(/^\/videos\/[0-9a-f-]{36}$/));
  expect((await api.videos(channelId))[0]).toMatchObject({
    title: "Second topic",
    startAt: null,
  });
});

test("the page of a video that waits says its hour, and moves it, starts it or discards it", async () => {
  const v = await waiting("Waits");
  await render(api, `/videos/${v.id}`);
  const bar = () => document.querySelector(".gatebar")?.textContent ?? "";
  const says = (iso: string) =>
    `It starts ${startsWhen(new Date(iso), new Date())}. ${PROMISE}`;
  await until(() => expect(bar()).toContain(says(v.startAt!)));
  expect(document.querySelector(".rail-head")!.textContent).toContain(
    startsShort(new Date(v.startAt!), new Date()),
  );

  await click(button("Change the hour"));
  expect(field("startHour").value).toBe(timeOf(new Date(v.startAt!)));
  expect(inDialog("Discard")).toBeUndefined();
  const hour = ahead(5 * HOUR);
  const moved = nextAt(hour, new Date())!.toISOString();
  await type(field("startHour"), hour);
  await click(button("Save"));
  await until(() => expect(dialog()).toBeNull());
  await until(() => expect(bar()).toContain(says(moved)));
  expect((await api.video(v.id)).startAt).toBe(moved);

  await cleanup();
  await render(api, `/videos/${v.id}?step=research`);
  await until(() => expect(text()).toContain("Waiting for its hour"));
  await click(button("Start now"));
  await until(() => expect(text()).toContain("The video starts now"));
  await until(() => expect(document.querySelector(".gatebar")).toBeNull());
  expect((await api.video(v.id)).startedAt).not.toBeNull();

  const other = await waiting("Not this one");
  await cleanup();
  await render(api, `/videos/${other.id}`);
  await until(() => expect(button("Discard")).toBeTruthy());
  await click(button("Discard"));
  await click(button("Cancel"));
  expect((await api.video(other.id)).status).toBe("in_progress");
  await click(button("Discard"));
  await click(button("Discard it"));
  await until(() => expect(text()).toContain("Video discarded"));
  expect((await api.video(other.id)).status).toBe("rejected");
});

test("the lists say the hour, and change it, start it or discard it from there", async () => {
  await waiting("In the list");
  await render(api, "/videos");
  const change = "Change the start of In the list";
  await until(() => expect(button(change)).toBeTruthy());
  const [listed] = await api.videos();
  const hour = startsShort(new Date(listed!.startAt!), new Date());
  expect(document.querySelector("tbody .status")!.textContent).toBe(hour);
  await click(button(change));
  await click(inDialog("Start now"));
  await until(() => expect(text()).toContain("The video starts now"));
  await until(() => expect(button(change)).toBeUndefined());

  // It started meanwhile: the owner is told, and the page follows.
  const late = await waiting("Too late");
  await cleanup();
  await render(api, "/inbox");
  const inCard = () =>
    document.querySelector('[aria-label="Being made"]')?.textContent ?? "";
  await until(() => expect(inCard()).toContain("Too lateStarts"));
  await click(button("Change the start of Too late"));
  await api.startVideo(late.id);
  await click(inDialog("Save"));
  await until(() => expect(alert()).toContain("the video has already started"));
});

/** A video of the last night, at `kind`. */
async function made(
  title: string,
  kind: StepKind,
  status: "waiting_owner" | "failed" | "running" | "paused_usage_limit",
  extra: Partial<typeof step.$inferInsert> = {},
) {
  const at = new Date(Date.now() - 6 * HOUR);
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title,
      topic: { type: "text", text: title },
      startAt: at,
      startedAt: at,
    })
    .returning();
  await db()
    .insert(step)
    .values([
      { videoId: v!.id, kind: "topic", version: 1, status: "approved" },
      { videoId: v!.id, kind, version: 1, status, ...extra },
    ]);
  return v!.id;
}
const film = randomUUID();
const finished = (title: string) =>
  made(title, "final", "waiting_owner", {
    output: {
      videoAssetId: film,
      durationMs: 42_000,
      integratedLufs: -14,
      truePeakDb: -1.4,
    },
  });
const failed = (title: string) =>
  made(title, "voice", "failed", {
    failure: { reason: "timeout", detail: "too slow" },
  });
const night = () => document.querySelector(".night");
const others = () =>
  document.querySelector('[aria-label="Needs you"]')?.textContent;

test("the Inbox opens with one card of the night; it leaves once all was looked at", async () => {
  const good = await finished("The good one");
  const bad = await failed("The bad one");
  await made("The slow one", "storyboard", "running");
  const own = await api.createVideo({
    channelId,
    title: "Of the day",
    topic: { type: "text", text: "Day" },
  });
  await db()
    .update(step)
    .set({ status: "waiting_owner" })
    .where(eq(step.videoId, own.id));

  await render(api, "/inbox");
  await until(() => expect(night()).toBeTruthy());
  const card = night()!.textContent!;
  expect(card).toContain("1 finished · 1 did not work · 1 being made");
  expect(card).toContain("Finished, 0:42");
  expect(card).toContain("The voice did not work");
  expect(card).toContain("It took too long, each time it tried.");
  expect(card).toContain("Still being made: storyboard");
  // Before everything else, and what else waits is right under it, once each.
  expect(night()!.nextElementSibling!.getAttribute("aria-label")).toBe(
    "Needs you",
  );
  expect(others()).toContain("Of the day");
  expect(others()).not.toContain("The good one");
  expect(heading()).toBe("3 videos need you");

  // It plays there; watched to its end, it was looked at.
  await click(button("Play The good one"));
  await until(() =>
    expect(night()!.querySelector("video")?.getAttribute("src")).toBe(
      `https://files.example/${film}`,
    ),
  );
  await act(async () => {
    night()!.querySelector("video")!.dispatchEvent(new Event("ended"));
  });
  await click(button("Close The good one"));
  expect(night()!.querySelector("video")).toBeNull();
  expect(night()).toBeTruthy();
  expect(
    night()!
      .querySelector('a[aria-label="Check and approve: The good one"]')!
      .getAttribute("href"),
  ).toBe(`/videos/${good}`);

  // The other one leads to its page, and then there is nothing new left.
  await click(
    night()!.querySelector('a[aria-label="See what happened: The bad one"]'),
  );
  await until(() => expect(location()).toBe(`/videos/${bad}`));
  await until(() => expect(text()).toContain("The voice did not work"));
  await cleanup();
  await render(api, "/inbox");
  await until(() => expect(others()).toContain("The good one"));
  expect(others()).toContain("The bad one");
  expect(night()).toBeNull();
});

test("a decision puts the card away too, on any device; nothing else hides with it", async () => {
  const id = await finished("Decided");
  await made("Paused", "script", "paused_usage_limit");
  await made("At a gate", "script", "waiting_owner");
  await render(api, "/inbox");
  await until(() => expect(night()).toBeTruthy());
  expect(night()!.textContent).toContain(
    "Paused at a usage limit. It goes on by itself",
  );
  expect(night()!.textContent).toContain("Script: it waits for you");
  await cleanup();

  await db()
    .update(step)
    .set({ status: "approved" })
    .where(eq(step.kind, "final"));
  await db().insert(step).values({
    videoId: id,
    kind: "publish_pack",
    version: 1,
    status: "waiting_owner",
  });
  await render(api, "/inbox");
  await until(() => expect(night()?.textContent).toContain("Approved"));
  // Its posts wait, and only the list says so.
  expect(others()).toContain("Decided");
  await cleanup();
  await db()
    .update(step)
    .set({ status: "approved" })
    .where(eq(step.kind, "script"));
  await render(api, "/inbox");
  await until(() => expect(others()).toContain("Decided"));
  expect(night()).toBeNull();
});

test("the Help page says both", async () => {
  await render(api, "/help");
  await until(() => expect(text()).toContain("Make tonight"));
  expect(text()).toContain("Leave the Mac plugged in and open.");
  expect(text()).toContain("Made last night");
});
