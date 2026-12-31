// @vitest-environment jsdom
import {
  topicKeys,
  type TopicScoring,
  type WeekHour,
  type WeekPreview,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { autopilotDecision } from "../../src/db/autopilot.js";
import { trendScan, trendTopic } from "../../src/db/schema.js";
import { recordTopicHistory } from "../../src/trends/history.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { TrendService } from "../../src/trends/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V15-09 (#445): one topic's own page.

const DAY = 86_400_000;
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;
let scored: string;
let legacy: string;

const scoring: TopicScoring = {
  version: 1,
  agent: "claude-cli",
  criteria: {
    relevance: { score: 90, explanation: "Right for the audience." },
    momentum: { score: 80, explanation: "Much talked about." },
    shortVideo: { score: 70, explanation: "One idea." },
    verifiability: { score: 60, explanation: "There are public pages." },
  },
};

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const trends = new TrendService(fresh.database.db, queue);
  app = buildServer({ db: fresh.database.db, trends });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "page",
      name: "Channel page",
      ctaKeyword: "TOP",
      topicSources: [{ type: "hacker_news" }],
    })
  ).id;
  const db = fresh.database.db;
  const [scan] = await db
    .insert(trendScan)
    .values({
      channelId,
      date: new Date().toISOString().slice(0, 10),
      status: "done",
      input: {} as never,
      completedAt: new Date(),
    })
    .returning();
  const rows = await db
    .insert(trendTopic)
    .values(
      ["Scored topic", "Legacy topic"].map((title, i) => ({
        scanId: scan!.id,
        channelId,
        rank: i + 1,
        title,
        url: `https://example.org/${i}`,
        source: { type: "hacker_news" as const },
        signal: "12 points",
        score: 80,
        why: "Because.",
        angle: "Show it.",
        keys: topicKeys({ url: `https://example.org/${i}`, title }),
        ...(i === 0 && { summary: "What the source said.", scoring }),
      })),
    )
    .returning();
  [scored, legacy] = rows.map((r) => r.id) as [string, string];
  for (let i = 0; i < 21; i++)
    await recordTopicHistory(db, scored, {
      kind: i === 0 ? "discovered" : "restored",
      actor: "owner",
    });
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

const url = (id: string) => `/topics/${channelId}/${id}`;

test("the title in the list opens the topic, and Back returns to the same view", async () => {
  await render(api, `/topics?channel=${channelId}&tab=new`);
  await until(() => expect(link("Scored topic")).toBeTruthy());
  expect(link("Scored topic")!.getAttribute("href")).toBe(url(scored));
  expect(
    document
      .querySelector('[aria-label="Source of Scored topic"]')!
      .getAttribute("href"),
  ).toBe("https://example.org/0");
  const box = document.getElementById("content")!;
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  box.scrollTop = 120;
  box.dispatchEvent(new Event("scroll"));
  await click(link("Scored topic"));
  expect(location()).toBe(url(scored));
  await until(() => expect(text()).toContain("Back to topics"));
  expect(box.scrollTop).toBe(0);
  await click(link("Back to topics"));
  expect(location()).toBe(`/topics?channel=${channelId}&tab=new`);
  await until(() => expect(box.scrollTop).toBe(120));
});

test("shows the source, the four scores and older activity", async () => {
  await render(api, url(scored));
  await until(() => expect(text()).toContain("What the source said."));
  expect(text()).toContain("scoring version 1 · scored by Claude");
  expect(text()).toContain("90 × 40% = 36 points");
  expect(text()).toContain("The four add up to 80");
  expect(text()).toContain("It was not checked for sensitivity.");
  expect(text()).toContain("No video has been made from it yet.");
  expect(button("Make a video")).toBeTruthy();
  const entries = () => document.querySelectorAll(".topic-log li").length;
  expect(entries()).toBe(20);
  await click(button("Load more"));
  await until(() => expect(entries()).toBe(21));
  expect(button("Load more")).toBeUndefined();
});

test("an older topic says what is missing, and command search opens it", async () => {
  await render(api, url(legacy));
  await until(() =>
    expect(text()).toContain("before the four separate scores were kept"),
  );
  expect(text()).toContain("No summary was kept for this topic.");
  expect(document.querySelector("meter")).toBeNull();
  await click(button("Dismiss"));
  await until(() => expect(button("Restore")).toBeTruthy());

  await press("k", { ctrlKey: true });
  await type(document.querySelector('[role="combobox"]')!, "Scored top");
  const hit = () =>
    [...document.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent!.includes("Scored topic"),
    );
  await until(() => expect(hit()).toBeTruthy());
  await click(hit()!);
  await until(() => expect(location()).toBe(url(scored)));
});

test("the making time is an estimate, only of the same hour and topic", async () => {
  const hour = new Date(Date.now() + 2 * DAY).toISOString();
  const makeAt = new Date(Date.now() + DAY).toISOString();
  await fresh.database.db.insert(autopilotDecision).values({
    channelId,
    topicId: scored,
    kind: "topic_chosen",
    hour: new Date(hour),
  });
  const line = (topicId: string, at = hour): WeekHour => ({
    hour: at,
    decision: null,
    makeAt,
    requestedMakeAt: null,
    earlyStarts: [],
    tellAt: null,
    yes: false,
    yesWhy: null,
    ask: false,
    topic: "A topic",
    topicId,
    chosen: true,
    selection: null,
    searchAt: null,
    warnings: ["search_failed"],
    options: [],
    reason: null,
    latest: makeAt,
    empty: null,
  });
  const shows = async (hours: WeekHour[] | null, expected: string) => {
    const preview = { timeZone: "UTC", held: null, hours } as WeekPreview;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    await render(
      {
        ...api,
        autopilot: async () => {
          await ready;
          return api.autopilot();
        },
        autopilotWeek: async () => {
          if (!hours) throw new Error("no preview");
          return preview;
        },
      },
      url(scored),
    );
    if (expected === "(estimate)") {
      try {
        await until(() => expect(text()).toContain("Checking Autopilot"));
        expect(text()).not.toContain("(estimate)");
      } finally {
        release();
      }
    } else release();
    await until(() => expect(text()).toContain(expected));
  };
  await shows([line(scored)], "(estimate)");
  expect(text()).toContain("The latest search failed.");
  expect(text()).toContain("Autopilot is off for this channel.");
  await cleanup();
  await shows([line(legacy)], "does not plan this topic");
  expect(text()).not.toContain("(estimate)");
  await cleanup();
  await shows([line(scored, makeAt)], "no free slot at this posting hour");
  await cleanup();
  await shows(null, "the week preview is unavailable");
});

test("command search finds a previous topic and opens it", async () => {
  await fresh.database.db.insert(trendScan).values({
    channelId,
    date: new Date().toISOString().slice(0, 10),
    status: "done",
    input: {} as never,
    createdAt: new Date(Date.now() + 1000),
  });
  await render(api, "/topics");
  await press("k", { ctrlKey: true });
  await type(document.querySelector('[role="combobox"]')!, "Legacy top");
  const hit = () =>
    [...document.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent!.includes("Legacy topic"),
    );
  await until(() => expect(hit()?.textContent).toContain("Channel page"));
  await click(hit()!);
  await until(() => expect(location()).toBe(url(legacy)));
});

test("a topic that is not there says so", async () => {
  await render(api, url("0f9b6c1e-0000-4000-8000-000000000002"));
  await until(() => expect(text()).toContain("This topic is not here."));
});

test("used topic shows step problems, posts, sensitivity and deleted history", async () => {
  const d = await api.topicDetail(channelId, scored, {});
  const at = d.topic.foundAt;
  const video = {
    id: crypto.randomUUID(),
    title: "Ocean currents",
    status: "in_progress" as const,
  };
  const post = {
    plannedAt: at,
    postedAt: at,
    state: "published",
    link: null,
    problem: null,
  };
  await render(
    {
      ...api,
      topicDetail: async () => ({
        ...d,
        topic: {
          ...d.topic,
          tab: "used",
          video,
          eligible: false,
          selection: null,
          selector: "autopilot",
        },
        mark: {
          subject: "Ocean currents",
          area: "Science",
          sensitive: "unsure",
          reason: "Review source",
          never: ["storms"],
        },
        videos: [
          {
            ...video,
            createdAt: at,
            startAt: at,
            // So its research, which stopped at its gate, waits for nobody.
            status: "rejected",
            steps: [
              {
                kind: "research",
                status: "waiting_owner",
                version: 1,
                stale: false,
                updatedAt: at,
                failure: null,
              },
              {
                kind: "script",
                status: "failed",
                version: 1,
                stale: false,
                updatedAt: at,
                failure: {
                  reason: "timeout",
                  detail: "Script ran out of time",
                },
              },
              {
                kind: "voice",
                status: "approved",
                version: 1,
                stale: true,
                updatedAt: at,
                failure: null,
              },
            ],
            posts: [
              {
                ...post,
                platform: "instagram",
                link: "https://example.org/post",
              },
              { ...post, platform: "facebook" },
              {
                ...post,
                platform: "youtube_shorts",
                state: "failed",
                postedAt: null,
                problem: "Upload interrupted",
              },
            ],
          },
        ],
        deletedVideos: [
          { id: crypto.randomUUID(), createdAt: at, deletedAt: at },
        ],
        timeline: [
          {
            id: 1,
            at,
            kind: "step_failed",
            actor: "worker",
            agent: "claude",
            videoId: video.id,
            data: {
              stepKind: "script",
              attempt: 2,
              reason: "timeout",
              hour: at,
              platforms: ["instagram"],
            },
          },
        ],
        timelineNext: null,
      }),
    },
    url(scored),
  );
  await until(() => expect(text()).toContain("Script ran out of time"));
  expect(link("Open its video")?.getAttribute("href")).toBe(
    "/videos/" + video.id,
  );
  expect(link("Open the post")?.getAttribute("href")).toBe(
    "https://example.org/post",
  );
  for (const label of [
    "Research: Rejected",
    "Upload interrupted",
    "No link was recorded",
    "A video made from it was deleted",
    "Review source",
    "storms",
    "attempt 2",
    "Kept for good",
    "No, it has been used",
  ])
    expect(text()).toContain(label);
});

test("older decisions load separately from activity and can be retried", async () => {
  const d = await api.topicDetail(channelId, legacy, {});
  let attempts = 0;
  await render(
    {
      ...api,
      topicDetail: async (_channel, _topic, q) => {
        if (!q.decisionsBefore)
          return {
            ...d,
            decisions: [],
            decisionsNext: 42,
            timeline: [],
            timelineNext: null,
            archived: true,
          };
        expect(q.decisionsBefore).toBe(42);
        if (++attempts === 1) throw new Error("offline");
        return {
          ...d,
          decisionsNext: null,
          decisions: [
            {
              id: 41,
              at: d.topic.foundAt,
              kind: "unknown",
              hour: null,
              videoId: null,
              details: {},
            },
          ],
        };
      },
    },
    url(legacy),
  );
  await until(() => expect(button("Older decisions")).toBeTruthy());
  expect(text()).toContain("No activity was recorded");
  await click(button("Older decisions"));
  await until(() => expect(text()).toContain("Could not load older decisions"));
  await click(button("Older decisions"));
  await until(() => expect(text()).toContain("Another version wrote it"));
  expect(button("Older decisions")).toBeUndefined();
  expect(attempts).toBe(2);
});

test("no estimate when the channel status is unavailable", async () => {
  const d = await api.topicDetail(channelId, scored, {});
  const hour = new Date(Date.now() + DAY).toISOString();
  await render(
    {
      ...api,
      topicDetail: async () => ({
        ...d,
        topic: {
          ...d.topic,
          tab: "selected",
          selection: { actor: "owner", status: "locked", hour },
        },
      }),
      autopilot: async () => {
        throw new Error("offline");
      },
      autopilotWeek: async () => ({ hours: [] }) as unknown as WeekPreview,
    },
    url(scored),
  );
  await until(() =>
    expect(text()).toContain("Autopilot status is unavailable"),
  );
  expect(text()).not.toContain("(estimate)");
});

test("a missing legacy video has no fabricated use date or link", async () => {
  const d = await api.topicDetail(channelId, legacy, {});
  await render(
    {
      ...api,
      topicDetail: async () => ({
        ...d,
        topic: {
          ...d.topic,
          tab: "used",
          daySource: "discovery",
          eligible: false,
          selector: null,
          selection: null,
          video: null,
        },
        mark: {
          subject: "",
          area: "",
          sensitive: "none",
          never: [],
          reason: "",
        },
      }),
    },
    url(legacy),
  );
  await until(() => expect(text()).toContain("no record of its video remains"));
  expect(text()).toContain("No time was recorded for when it was used");
  expect(link("Open its video")).toBeFalsy();
});
