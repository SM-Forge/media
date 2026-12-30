// @vitest-environment jsdom
import { topicKeys, type TrendScanInput } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { trendScan, trendTopic } from "../../src/db/schema.js";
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
  dialog,
  field,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-95: the New video dialog offers the channel's 3 best topics (FR-TP-2).

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let full: string;
let bare: string;
let quiet: string;

async function newChannel(slug: string, withSource: boolean) {
  return (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug,
      name: `Channel ${slug}`,
      ctaKeyword: "TOP",
      topicSources: withSource ? [{ type: "hacker_news" }] : [],
    })
  ).id;
}

async function scan(channelId: string, status: "done" | "failed") {
  const [row] = await fresh.database.db
    .insert(trendScan)
    .values({
      channelId,
      date: "2026-01-05",
      status,
      input: {} as TrendScanInput,
      createdAt: new Date(status === "done" ? "2026-01-05" : "2026-01-06"),
    })
    .returning();
  return row!.id;
}

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const trends = new TrendService(fresh.database.db, queue);
  const jobs = new JobService(fresh.database.db, queue, undefined, trends);
  await jobs.start();
  app = buildServer({ db: fresh.database.db, jobs, trends });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  full = await newChannel("full", true);
  bare = await newChannel("bare", false);
  quiet = await newChannel("quiet", true);
  const scanId = await scan(full, "done");
  const titles = [
    "Used one",
    "Dismissed one",
    "First",
    "Second",
    "Third",
    "4th",
  ];
  await fresh.database.db.insert(trendTopic).values(
    titles.map((title, i) => ({
      scanId,
      channelId: full,
      rank: i + 1,
      title,
      url: `https://example.org/${i}`,
      source: { type: "hacker_news" as const },
      signal: "12 points",
      publishedAt: null,
      score: 90 - i,
      why: `Why ${title}.`,
      angle: `Angle ${title}.`,
      keys: topicKeys({ title, url: `https://example.org/${i}` }),
      status: (["used", "dismissed"] as const)[i] ?? ("new" as const),
    })),
  );
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const offered = () =>
  [...dialog()!.querySelectorAll(".top-topics li span")].map(
    (e) => e.textContent,
  );
const choose = (title: string) =>
  click(
    [
      ...dialog()!.querySelectorAll<HTMLButtonElement>(".top-topics li button"),
    ].find((b) => b.textContent!.includes(title))!,
  );
const channel = (id: string) => type(field<HTMLSelectElement>("channel"), id);
const values = () => [
  field<HTMLSelectElement>("topicType").value,
  field<HTMLTextAreaElement>("topic").value,
  field("title").value,
];

async function open(id: string) {
  await render(api, "/videos");
  await click(button("New video"));
  await until(() =>
    expect(dialog()!.querySelectorAll("option").length).toBeGreaterThan(3),
  );
  await channel(id);
}

test("the 3 best new topics, filled in by a tap, undone, and dropped by a subject of one's own", async () => {
  await open(full);
  await until(() => expect(offered()).toEqual(["First", "Second", "Third"]));
  expect(text()).toContain("Best topics of 5 Jan");

  await type(field<HTMLTextAreaElement>("topic"), "My draft");
  await choose("First");
  expect(values()).toEqual(["url", "https://example.org/2", "First"]);
  await choose("Second");
  await click(button("Undo"));
  expect(values()).toEqual(["text", "My draft", ""]);

  await choose("First");
  await type(field("topic"), "https://example.org/mine");
  expect(values()).toEqual(["url", "https://example.org/mine", ""]);
  expect(button("Undo")).toBeFalsy();

  await choose("First");
  await type(field<HTMLSelectElement>("topicType"), "text");
  expect(values()).toEqual(["text", "https://example.org/mine", ""]);

  await choose("First");
  await channel(bare);
  expect(values()).toEqual(["text", "https://example.org/mine", ""]);
  await until(() =>
    expect(text()).toContain("This channel has no topic source."),
  );
});

test("each empty case says why", async () => {
  await open(quiet);
  await until(() => expect(text()).toContain("No scan of this channel yet."));
  await cleanup();
  await scan(quiet, "done");
  await open(quiet);
  await until(() =>
    expect(text()).toContain("The last scan has no topic to show."),
  );
  await cleanup();
  await scan(quiet, "failed");
  await open(quiet);
  await until(() => expect(text()).toContain("The last scan failed."));
});

test("a chosen topic starts through the topic with the title as edited; a taken one says so", async () => {
  await open(full);
  await until(() => expect(offered()).toContain("First"));
  await choose("First");
  await type(field("title"), "My title");
  await click(button("Start video"));
  await until(() => expect(text()).toContain("Started: research is queued."));
  expect(await api.videos(full)).toMatchObject([
    { title: "My title", topic: { type: "url" } },
  ]);

  await cleanup();
  await open(full);
  await until(() => expect(offered()).toEqual(["Second", "Third", "4th"]));
  await choose("Second");
  // Another tab takes it first.
  const [taken] = await fresh.database.db
    .select()
    .from(trendTopic)
    .where(eq(trendTopic.title, "Second"));
  await api.videoFromTopic(taken!.id);
  await click(button("Start video"));
  await until(() =>
    expect(alert()).toContain("a video was already made from this topic"),
  );
  expect(await api.videos(full)).toHaveLength(2);
});
