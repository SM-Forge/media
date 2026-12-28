// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  ClaimedJob,
  EventType,
  STEP_LABELS,
  type StepKind,
  type StudioEvent,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { recordEvent } from "../../src/activity/events.js";
import { channel, step, video } from "../../src/db/schema.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { TrendService } from "../../src/trends/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { actorOf, sentence } from "../../src/web/events.js";
import { jobWords, workersState } from "../../src/web/jobs.js";
import { urgent } from "../../src/web/inbox.js";
import {
  age,
  dayLabel,
  duration,
  moment,
  shortMoment,
} from "../../src/web/live.js";
import { setTheme } from "../../src/web/theme.js";
import { freshDatabase } from "../helpers/db.js";
import { channelInput } from "../helpers/fixtures.js";
import {
  button,
  cleanup,
  click,
  dialog,
  heading,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-05b Done when: the Inbox is the start page and a gate opens in one
// click; running jobs show their phase and elapsed time and can be cancelled;
// notifications are read or unread; the activity log is filtered by channel
// and by video (PRD FR-UI-2, FR-UI-3, FR-UI-4, FR-NT-2, FR-PL-10).
const TOKEN = "test-worker-token";
const brief = {
  topic: "Git aliases",
  angle: "Three aliases cover most of the 30 daily git status calls",
  facts: [
    {
      claim: "A developer runs git status about 30 times a day.",
      source: "https://example.org/survey",
    },
    {
      claim: "Three aliases cover the commands typed most often.",
      source: "https://git-scm.com/book/en/v2/Git-Basics-Git-Aliases",
    },
  ],
  avoid: [],
};

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
const db = () => fresh.database.db;

// Each test has its own Studio, so what it counts is only what it made.
beforeEach(async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  setTheme("system");
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  const trends = new TrendService(db(), queue);
  const jobs = new JobService(db(), queue, undefined, trends);
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    trends,
    workerToken: TOKEN,
    claimWaitMs: 200,
    claimPollMs: 20,
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

async function newChannel(name: string) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(name.toLowerCase().replaceAll(" ", "-")),
      name,
      topicSources: [{ type: "hacker_news" }],
      topicBrief: "Terminal tips.",
    })
    .returning({ id: channel.id });
  return c!.id;
}
const newVideo = (channelId: string, title: string) =>
  api.createVideo({
    channelId,
    title,
    topic: { type: "text", text: "git aliases" },
  });
const worker = async (path: string, payload: object = {}) =>
  app.inject({
    method: "POST",
    url: `/api/worker/jobs/${path}`,
    headers: { authorization: `Bearer ${TOKEN}` },
    payload,
  });
async function claim(): Promise<ClaimedJob> {
  const r = await worker("claim", {
    worker: { runtime: "macos-gpu", commit: "fdffb16aaaa" },
  });
  expect(r.statusCode).toBe(200);
  return ClaimedJob.parse(r.json().job);
}
async function complete(job: ClaimedJob) {
  const r = await worker(`${job.id}/complete`, { output: brief, assetIds: [] });
  expect(r.statusCode, r.body).toBe(200);
}
/** Empties the queue: what is left in it belongs to steps the test has moved on. */
async function claimAll() {
  while ((await worker("claim")).statusCode === 200);
}
const part = (title: string) =>
  document.querySelector(`section[aria-label="${title}"]`);
const card = (title: string) => part(title)?.textContent ?? "";
/** The line of numbers, those that are 0 left out. */
const numbers = () =>
  [...document.querySelectorAll(".stats a")].map((a) => a.textContent);
const labelled = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`);
const answers = (label: string) =>
  [...dialog()!.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );

describe("the Inbox (FR-UI-3)", () => {
  test("is the start page; an empty Studio asks for a channel, then for a video", async () => {
    await render(api, "/");
    await until(() => expect(text()).toContain("Start with a channel."));
    expect(location()).toBe("/inbox");
    expect(heading()).toBe("Inbox");
    expect(link("Create a channel")?.getAttribute("href")).toBe(
      "/channels/new",
    );
    await until(() => expect(text()).toContain("No worker yet"));
    await cleanup();

    await newChannel("Dev Shorts");
    await render(api, "/");
    await until(() => expect(text()).toContain("Make your first video."));
    const [, inPage] = [...document.querySelectorAll("button")].filter(
      (b) => b.textContent === "New video",
    );
    await click(inPage);
    expect(dialog()?.textContent).toContain("New video");
  });

  test("a waiting gate opens in one click", async () => {
    const video = await newVideo(await newChannel("Dev Shorts"), "Git aliases");
    await complete(await claim());
    await render(api, "/");
    await until(() => expect(card("Needs you")).toContain("Git aliases"));
    expect(heading()).toBe("1 video needs you");
    expect(document.title).toMatch(/^Inbox · /);
    expect(card("Needs you")).toContain(
      "The research is done.Check its facts, then approve it.",
    );
    expect(card("Needs you")).toContain("Dev Shortswaiting 1 min");
    expect(labelled("1 need you")?.textContent).toBe("1");
    expect(card("Being made")).toContain("Nothing is being made.");
    expect(numbers()).toEqual([]);
    await click(link("Check the facts"));
    await until(() => expect(text()).toContain("Your turn: check it"));
    expect(location()).toBe(`/videos/${video.id}`);
  });

  test("a running job: its phase, its time and its percentage; stopped, then started again", async () => {
    await newVideo(await newChannel("Dev Shorts"), "Git aliases");
    await render(api, "/");
    await until(() =>
      expect(card("Being made")).toContain("Waiting: no worker is connected"),
    );
    const job = await claim();
    await worker(`${job.id}/heartbeat`, {
      progress: { phase: "working", agent: "claude-cli" },
    });
    await until(
      () =>
        expect(card("Being made")).toContain("The agent is working (Claude)"),
      8_000,
    );
    expect(document.querySelector(".toon-face.claude")).toBeTruthy();
    await worker(`${job.id}/heartbeat`, {
      progress: {
        phase: "reading",
        agent: "claude-cli",
        site: "git-scm.com",
        pages: 1,
      },
    });
    await until(
      () =>
        expect(card("Being made")).toContain("Reading git-scm.com (Claude)"),
      8_000,
    );
    expect(card("Being made")).toMatch(/\d+ s/);
    expect(card("Being made")).not.toContain("%");
    expect(document.querySelector("progress")).toBeNull();
    expect(card("Being made")).not.toContain("not connected");
    expect(labelled("Research: step 2 of 9")).toBeTruthy();
    // Nothing waits: the page shows who is at work instead.
    expect(heading()).toBe("Nothing needs you");
    await until(() => expect(numbers()).toEqual(["1 being made"]));
    expect(card("Needs you")).toContain(
      "Git aliases. It comes here when it needs you.",
    );
    expect(text()).toContain("The worker is working");

    await click(labelled("Stop the research of Git aliases"));
    expect(dialog()?.textContent).toContain("Stop the research?");
    await click(answers("Cancel"));
    expect((await api.status()).jobs[0]!.state).toBe("running");
    await click(labelled("Stop the research of Git aliases"));
    await click(answers("Yes, stop it"));
    await until(() =>
      expect(card("Needs you")).toContain("You stopped the research."),
    );
    expect((await worker(`${job.id}/heartbeat`)).statusCode).toBe(409);
    // It did not fail: the owner stopped it.
    await until(() => expect(numbers()).toEqual([]));
    await click(labelled("Start again: the research of Git aliases"));
    await until(() => expect(heading()).toBe("Nothing needs you"));
    await until(() => expect(card("Being made")).toContain("Git aliases"));
    expect((await api.status()).jobs[0]!.stepVersion).toBe(2);
  }, 30_000);

  test("a measured percentage has a bar; a paused job says until when", async () => {
    const id = await newChannel("Dev Shorts");
    await newVideo(id, "Rendered");
    const rendering = await claim();
    const pictures = {
      ...(await api.status()).jobs[0]!,
      kind: "pictures" as const,
      percent: 42,
    };
    expect(jobWords(pictures, "busy")).toBe("Pictures of the film, 42 %");
    await worker(`${rendering.id}/heartbeat`, {
      progress: { phase: "rendering", percent: 42 },
    });
    await newVideo(id, "Limited");
    const limited = await claim();
    await worker(`${limited.id}/fail`, {
      reason: "usage_limit",
      detail: "limited",
      retryAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    await render(api, "/inbox");
    await until(() =>
      expect(card("Being made")).toContain("Rendering the video, 42 %"),
    );
    expect(card("Being made")).toMatch(
      /Paused until \w+, \d+ \w+, \d\d:\d\d|Paused until \w+ \d+ \w+, \d\d:\d\d/,
    );
  });

  test("a topic scan is a job too, and it can be stopped from its page", async () => {
    const id = await newChannel("Dev Shorts");
    await api.scanTopics(id);
    await render(api, "/inbox");
    await until(() =>
      expect(card("Being made")).toContain("Topics for Dev Shorts"),
    );
    await click(link("Topics for Dev Shorts"));
    await until(() => expect(labelled("Stop the topic scan")).toBeTruthy());
    expect(location()).toBe(`/topics?channel=${id}`);
    await click(labelled("Stop the topic scan"));
    await click(answers("Yes, stop it"));
    await until(() => expect(labelled("Stop the topic scan")).toBeNull());
    expect((await api.topics(id)).latest!.status).toBe("failed");
    await click(button("Start again"));
    await until(() => expect(labelled("Stop the topic scan")).toBeTruthy());
  });

  test("closest to done first, one channel at a time, and a failure is tried again from here", async () => {
    const [dev, ops] = [
      await newChannel("Dev Shorts"),
      await newChannel("Ops"),
    ];
    const reviewed = await newVideo(dev, "Has its script");
    await complete(await claim());
    const [research] = (await api.video(reviewed.id)).steps.filter(
      (s) => s.kind === "research",
    );
    await api.gate(research!.id, { action: "approve" });
    // Its script is written; the others are still at their research.
    await db()
      .update(step)
      .set({ status: "waiting_owner", updatedAt: new Date() })
      .where(eq(step.kind, "script"));
    await claimAll();
    await newVideo(ops, "Failed one");
    await api.cancelStep((await api.videos(ops))[0]!.step!.id);
    await db()
      .update(step)
      .set({
        failure: { reason: "timeout", detail: "claude-cli: too slow" },
        updatedAt: new Date(Date.now() - 3 * 3_600_000),
      })
      .where(eq(step.id, (await api.videos(ops))[0]!.step!.id));
    await newVideo(ops, "In line");

    await render(api, "/inbox");
    await until(() => expect(heading()).toBe("2 videos need you"));
    expect(numbers()).toEqual(["1 in line", "1 failed"]);
    const next = () => document.querySelector(".next")?.textContent;
    expect(next()).toContain("Has its script");
    expect(next()).toContain("Choose its hook, then approve it.");
    const rows = () =>
      [...part("Needs you")!.querySelectorAll(".rows li")].map(
        (li) => li.textContent,
      );
    expect(rows()).toEqual([
      expect.stringContaining("Ops · The research did not work3 h"),
    ]);
    await until(() =>
      expect(card("Recent")).toContain("You approved the research"),
    );

    await click(button("Ops"));
    await until(() => expect(heading()).toBe("1 video needs you"));
    expect(location()).toBe(`/inbox?channel=${ops}`);
    expect(next()).toContain("It took too long, each time it tried.");
    expect(link("See what happened")).toBeTruthy();
    expect(card("Recent")).not.toContain("Has its script");
    expect(link("See what happened")!.className).toBe("btn");
    const { step: at } = (await api.videos(ops)).find(
      (v) => v.title === "Failed one",
    )!;
    await db()
      .update(step)
      .set({
        failure: { reason: "error", detail: "/secret", cause: "app_folder" },
      })
      .where(eq(step.id, at!.id));
    await cleanup();
    await render(api, `/inbox?channel=${ops}`);
    // Trying again would not help: what happened comes first.
    await until(() => expect(next()).toContain("with the web address"));
    expect(next()).not.toContain("/secret");
    expect(link("See what happened")!.className).toBe("btn primary");
    await click(labelled("Try again: the research of Failed one"));
    await until(() => expect(heading()).toBe("Nothing needs you"));
    expect(text()).toContain("The research starts again");
    await until(() => expect(numbers()).toEqual(["2 in line"]));
    await click(button("Dev Shorts"));
    await until(() => expect(next()).toContain("Has its script"));
    expect(card("Being made")).toContain("Nothing is being made.");
    await click(button("All channels"));
    await until(() => expect(location()).toBe("/inbox"));
  }, 30_000);

  test("without a worker the page says so; with nothing to do it suggests what is next", async () => {
    const id = await newChannel("Dev Shorts");
    const v = await newVideo(id, "Git aliases");
    await render(api, "/inbox");
    await until(() =>
      expect(card("Being made")).toContain("No worker has connected yet"),
    );
    await cleanup();
    await complete(await claim());
    await db().update(video).set({ status: "done" }).where(eq(video.id, v.id));
    const offline = async () => {
      const s = await api.status();
      return {
        ...s,
        workers: s.workers.map((w) => ({ ...w, state: "offline" as const })),
      };
    };
    await render({ ...api, status: offline }, "/inbox");
    await until(() =>
      expect(card("Being made")).toContain("The worker is not connected"),
    );
    expect(card("Being made")).toContain("Last seen:");
    expect(heading()).toBe("Nothing needs you");
    expect(numbers()).toEqual(["1 finished"]);
    expect(card("Finished")).toContain("Git aliases");
    expect(card("Needs you")).toContain("What is the next video about?");
    const here = [...part("Needs you")!.querySelectorAll("button")];
    await click(here.find((b) => b.textContent === "New video"));
    expect(dialog()?.textContent).toContain("New video");
  });

  test("the order of what waits: the step, then the time; what was stopped comes last", () => {
    const at = (kind: StepKind, since: string, failure: null | "cancelled") =>
      ({
        title: `${kind} ${since}`,
        step: { kind, since: `2026-12-${since}T10:00:00.000Z`, failure },
      }) as unknown as Parameters<typeof urgent>[0];
    expect(
      [
        at("final", "24", "cancelled"),
        at("script", "24", null),
        at("voice", "24", null),
        at("script", "22", null),
      ]
        .sort(urgent)
        .map((v) => v.title),
    ).toEqual(["voice 24", "script 22", "script 24", "final 24"]);
  });

  test("a job that ended meanwhile: the owner is told, and nothing breaks", async () => {
    await newVideo(await newChannel("Dev Shorts"), "Git aliases");
    const job = await claim();
    await render(api, "/inbox");
    await until(() =>
      expect(labelled("Stop the research of Git aliases")).toBeTruthy(),
    );
    await click(labelled("Stop the research of Git aliases"));
    await complete(job);
    await click(answers("Yes, stop it"));
    await until(() => expect(text()).toContain("The research did not stop"));
    await until(() => expect(card("Needs you")).toContain("Git aliases"));
  });
});

describe("the notification centre (FR-NT-2)", () => {
  test("unread until opened or all marked read", async () => {
    const id = await newChannel("Dev Shorts");
    const videos = [];
    for (const title of ["First", "Second", "Third"]) {
      videos.push(await newVideo(id, title));
      await complete(await claim());
    }
    await render(api, "/channels");
    await until(() => expect(labelled("Notifications, 3 unread")).toBeTruthy());
    await click(labelled("Notifications, 3 unread"));
    const items = () => [
      ...dialog()!.querySelectorAll<HTMLAnchorElement>("a.event"),
    ];
    expect(items().map((a) => a.textContent)).toEqual(
      ["Third", "Second", "First"].map((title) =>
        expect.stringContaining(
          `The research is waiting for youThe worker · ${title} · Dev Shorts`,
        ),
      ),
    );
    // Opening one marks it read and shows what it is about.
    await click(items()[1]);
    await until(() => expect(heading()).toBe("Second"));
    expect(location()).toBe(`/videos/${videos[1]!.id}`);
    expect(dialog()).toBeNull();
    await until(() => expect(labelled("Notifications, 2 unread")).toBeTruthy());
    await click(labelled("Notifications, 2 unread"));
    expect(items().map((a) => a.classList.contains("unread"))).toEqual([
      true,
      false,
      true,
    ]);
    await click(button("Mark all read"));
    await until(() => expect(dialog()!.querySelector(".unread")).toBeNull());
    expect(button("Mark all read")).toBeUndefined();
    await press("Escape");
    expect(dialog()).toBeNull();
    expect(labelled("Notifications")).toBeTruthy();
    expect((await api.notifications()).unread).toBe(0);
  });

  test("all cleared at once, with an undo", async () => {
    const id = await newChannel("Dev Shorts");
    await newVideo(id, "First");
    await complete(await claim());
    await render(api, "/channels");
    await until(() => expect(labelled("Notifications, 1 unread")).toBeTruthy());
    await click(labelled("Notifications, 1 unread"));
    await click(button("Clear all"));
    await until(() => expect(text()).toContain("Notifications cleared"));
    expect(dialog()).toBeNull();
    await click(labelled("Notifications"));
    expect(dialog()!.textContent).toContain("Nothing new.");
    expect(button("Clear all")).toBeUndefined();
    await press("Escape");
    await click(button("Undo"));
    await until(() => expect(labelled("Notifications, 1 unread")).toBeTruthy());

    await cleanup();
    const refused = () => Promise.reject(new Error("no answer"));
    await render({ ...api, clearNotifications: refused }, "/channels");
    await until(() => expect(labelled("Notifications, 1 unread")).toBeTruthy());
    await click(labelled("Notifications, 1 unread"));
    await click(button("Clear all"));
    await until(() =>
      expect(text()).toContain("The notifications were not cleared"),
    );
    expect(dialog()!.querySelectorAll("a.event")).toHaveLength(1);
  });

  test("an empty one says what will come", async () => {
    await render(api, "/inbox");
    await until(() => expect(text()).toContain("Start with a channel."));
    await click(labelled("Notifications"));
    // Its own query: it can arrive after the page's.
    await until(() => expect(dialog()!.textContent).toContain("Nothing new."));
  });
});

describe("the activity log (FR-UI-4)", () => {
  test("filtered by channel and by video, with older events on demand", async () => {
    const [dev, ops] = [
      await newChannel("Dev Shorts"),
      await newChannel("Ops"),
    ];
    const a = await newVideo(dev, "Git aliases");
    await newVideo(dev, "Git bisect");
    await newVideo(ops, "Cron jobs");
    await render(api, "/activity");
    const rows = () =>
      [...document.querySelectorAll(".events a small")].map(
        (s) => s.textContent,
      );
    await until(() =>
      expect(rows()).toEqual([
        "Cron jobs · Ops",
        "Git bisect · Dev Shorts",
        "Git aliases · Dev Shorts",
      ]),
    );
    const selects = () => document.querySelectorAll("select");
    await type(selects()[0]!, dev);
    await until(() => expect(rows()).toHaveLength(2));
    expect(location()).toBe(`/activity?channel=${dev}`);
    await until(() => expect(selects()[1]!.options).toHaveLength(3));
    await type(selects()[1]!, a.id);
    await until(() => expect(rows()).toEqual(["Git aliases · Dev Shorts"]));
    expect(location()).toBe(`/activity?channel=${dev}&video=${a.id}`);

    for (let i = 0; i < 60; i += 1)
      await recordEvent(db(), {
        type: "topic_dismissed",
        actor: "owner",
        channelId: ops,
      });
    await type(selects()[0]!, ops);
    await until(() => expect(rows()).toHaveLength(50));
    await click(button("Show older"));
    await until(() => expect(rows()).toHaveLength(61));
    expect(button("Show older")).toBeUndefined();
  });

  test("a video's page leads to its activity; a filter with nothing says so", async () => {
    const v = await newVideo(await newChannel("Dev Shorts"), "Git aliases");
    await render(api, `/videos/${v.id}`);
    await until(() => expect(link("This video's activity")).toBeTruthy());
    await click(link("This video's activity"));
    await until(() => expect(text()).toContain("You started the video"));
    expect(location()).toBe(`/activity?video=${v.id}`);
    await cleanup();
    await render(api, `/activity?video=${randomUUID()}`);
    await until(() => expect(text()).toContain("Nothing here."));
  });
});

describe("the words", () => {
  const event = (over: Partial<StudioEvent>): StudioEvent => ({
    id: 1,
    at: "2026-12-24T10:00:00.000Z",
    type: "video_created",
    actor: "owner",
    agent: null,
    channelId: null,
    channelName: "Dev Shorts",
    videoId: null,
    videoTitle: null,
    stepKind: null,
    stepVersion: null,
    data: {},
    read: true,
    ...over,
  });

  test("every kind of event has its own sentence", () => {
    const all = EventType.options.map((t) =>
      sentence(event({ type: t, stepKind: "script" })),
    );
    for (const s of all) expect(s).toMatch(/^(You|The) .{6,}/);
    expect(new Set(all).size).toBeGreaterThan(EventType.options.length - 4);
    expect(all.join()).not.toContain("undefined");
    expect(all).toContain(
      `You approved the ${STEP_LABELS.script.toLowerCase()}`,
    );
  });

  test("details: attempts, reasons, names, counts", () => {
    const say = (over: Partial<StudioEvent>) => sentence(event(over));
    expect(
      say({ type: "job_started", stepKind: "voice", data: { attempt: 2 } }),
    ).toBe("The worker started the voice, attempt 2");
    expect(
      say({
        type: "step_failed",
        stepKind: "script",
        data: { reason: "timeout" },
      }),
    ).toBe("The script failed: it took too long");
    expect(
      say({
        type: "step_failed",
        stepKind: "research",
        data: { reason: "error", cause: "app_folder" },
      }),
    ).toBe("The research failed: the worker cannot read the folder of the app");
    expect(say({ type: "channel_deleted", data: { name: "Old one" } })).toBe(
      "You deleted the channel Old one",
    );
    expect(
      say({ type: "account_problem", data: { platforms: ["instagram"] } }),
    ).toContain("The account on Instagram needs you");
    expect(
      say({
        type: "account_problem",
        data: { platforms: ["youtube_shorts"], why: "ends" },
      }),
    ).toContain("ends soon: sign in again");
    const asked = (why: "yes" | "stop") =>
      say({ type: "post_asked", data: { platforms: ["instagram"], why } });
    expect(asked("yes")).toBe("The post on Instagram needs your yes");
    expect(asked("stop")).toBe(
      "The post on Instagram goes out unless you stop it",
    );
    expect(say({ type: "scan_done", data: { topics: 1 } })).toBe(
      "The topic scan found 1 topic",
    );
    expect(say({ type: "scan_started", actor: "system" })).toBe(
      "The Studio started a topic scan",
    );
    expect(say({ type: "storage_high", data: { bytes: 8.24e9 } })).toBe(
      "The storage is almost full: 8.2 GB used",
    );
    expect(
      say({
        type: "step_mode_changed",
        stepKind: "script",
        data: { mode: null },
      }),
    ).toBe("You set the script to the channel's own mode");
    expect(actorOf(event({ actor: "agent", agent: "codex-cli" }))).toBe(
      "Codex",
    );
    expect(actorOf(event({ actor: "agent" }))).toBe("An agent");
  });

  test("how long ago, and a time where there is little room", () => {
    const now = new Date(2026, 11, 24, 9, 0);
    const ago = (min: number) =>
      age(new Date(now.getTime() - min * 60_000).toISOString(), now.getTime());
    expect([0, 20, 185, 1_500, 5_000].map(ago)).toEqual([
      "1 min",
      "20 min",
      "3 h",
      "1 day",
      "3 days",
    ]);
    const at = (day: number) => new Date(2026, 11, day, 8, 5).toISOString();
    expect([24, 23, 20].map((d) => shortMoment(at(d), now))).toEqual([
      "08:05",
      "Yesterday",
      "20 Dec",
    ]);
  });

  test("times and durations", () => {
    expect([0, 42_900, 185_000, 3_725_000].map(duration)).toEqual([
      "0 s",
      "42 s",
      "3 min 05 s",
      "1 h 02 min",
    ]);
    expect(duration(-5_000)).toBe("0 s");
    const now = new Date(2026, 11, 24, 9, 0);
    const at = (day: number) => new Date(2026, 11, day, 8, 5).toISOString();
    expect([24, 23].map((d) => dayLabel(at(d), now))).toEqual([
      "Today",
      "Yesterday",
    ]);
    expect(dayLabel(at(20), now)).toContain("20 December");
    expect(moment(at(24), now)).toBe("08:05");
    expect(moment(at(23), now)).toBe("Yesterday, 08:05");
  });

  test("several workers: the best one counts", () => {
    const w = (state: "busy" | "idle" | "offline") => ({
      id: state,
      runtime: null,
      commit: null,
      state,
      lastSeenAt: "2026-12-24T10:00:00.000Z",
    });
    const state = (...workers: ReturnType<typeof w>[]) =>
      workersState({ workers, jobs: [] });
    expect(state(w("offline"), w("idle"))).toBe("idle");
    expect(state(w("idle"), w("busy"))).toBe("busy");
    expect(state(w("offline"))).toBe("offline");
    expect(state()).toBe("none");
    expect(workersState(undefined)).toBeUndefined();
  });
});
