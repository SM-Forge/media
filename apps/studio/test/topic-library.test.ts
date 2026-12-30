import {
  TopicDetail,
  TopicLibraryPage,
  TopicLibraryQuery,
} from "@media/schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildServer } from "../src/api/server.js";
import { autopilotDecision } from "../src/db/autopilot.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  channelPosting,
  post,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { TopicLibrary } from "../src/trends/library.js";
import { recordTopicHistory } from "../src/trends/history.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V15-07 (#443): the topic library and one topic's detail.

const DAY = 86_400_000;
const NOW = new Date("2027-03-04T21:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let library: TopicLibrary;
const db = () => fresh.database.db;
const ids: Record<string, string> = {};
let alpha: string;
let beta: string;
let rank = 0;

async function makeChannel(slug: string) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), name: slug, topicSources: [] })
    .returning();
  return c!.id;
}
async function scan(channelId: string, age: number) {
  const [s] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: ago(age).toISOString().slice(0, 10),
      status: "done",
      input: {} as never,
      createdAt: ago(age),
    })
    .returning();
  return s!.id;
}
async function topic(
  title: string,
  channelId: string,
  scanId: string,
  age: number,
  score: number,
  more: Partial<typeof trendTopic.$inferInsert> = {},
) {
  const [t] = await db()
    .insert(trendTopic)
    .values({
      scanId,
      channelId,
      rank: ++rank,
      title,
      url: "https://example.org/a",
      source: { type: "hacker_news" },
      signal: "s",
      score,
      why: "why",
      angle: "angle",
      keys: [title],
      createdAt: ago(age),
      ...more,
    })
    .returning();
  ids[title] = t!.id;
  return t!.id;
}

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  library = new TopicLibrary(db(), () => NOW);
  alpha = await makeChannel("alpha");
  beta = await makeChannel("beta");
  await db()
    .insert(channelPosting)
    .values({ channelId: beta, timeZone: "Pacific/Auckland" } as never);
  const old = await scan(alpha, 3);
  const last = await scan(alpha, 0);
  const other = await scan(beta, 0);
  await topic("Fresh Éclair", alpha, last, 0, 80);
  await topic("earlier", alpha, old, 3, 70);
  await topic("archived", alpha, old, 40, 99);
  await topic("picked", alpha, old, 3, 60);
  await topic("gone", alpha, last, 0, 50, {
    status: "dismissed",
    source: { type: "youtube_search", query: "quiet rivers" },
  });
  await topic("asked", beta, other, 0, 90);
  const [v] = await db()
    .insert(video)
    .values({
      channelId: beta,
      title: "made",
      topic: { type: "url", url: "https://example.org/a" },
      createdAt: new Date("2027-03-01T20:00:00Z"),
    })
    .returning();
  await topic("made", beta, other, 0, 40, { status: "used", videoId: v!.id });
  await recordTopicHistory(db(), ids.made!, {
    kind: "video_created",
    actor: "owner",
  });
  await db().insert(post).values({
    videoId: v!.id,
    platform: "youtube_shorts",
    plannedAt: NOW,
    sealedUpload: "SEALED",
  });
  const hour = new Date(NOW.getTime() + DAY);
  await db()
    .insert(autopilotDecision)
    .values([
      { channelId: alpha, topicId: ids.picked!, kind: "topic_chosen", hour },
      { channelId: beta, topicId: ids.asked!, kind: "topic_asked", hour },
    ]);
}, 60_000);
afterAll(async () => {
  await fresh?.drop();
});

const list = async (q: Record<string, unknown> = {}) =>
  TopicLibraryPage.parse(await library.list(TopicLibraryQuery.parse(q)));
const titles = async (q: Record<string, unknown>) =>
  (await list(q)).items.map((i) => i.title);

test("five exclusive tabs with counts, and what each topic says", async () => {
  const page = await list();
  expect(page.counts).toEqual({
    new: 1,
    previous: 1,
    selected: 2,
    used: 1,
    dismissed: 1,
  });
  expect(page.total).toBe(6);
  const by = Object.fromEntries(page.items.map((i) => [i.title, i]));
  expect(by.picked!.selection).toMatchObject({
    status: "locked",
    actor: "owner",
  });
  expect(by.asked!.selection).toMatchObject({
    status: "awaiting_approval",
    actor: "autopilot",
  });
  expect(by.made).toMatchObject({ tab: "used", selector: "owner" });
  // Auckland is 13 hours ahead: its video was made on the 2nd, not the 1st.
  expect(by.made!.day).toBe("2027-03-02");
  expect(by.asked!.day).toBe("2027-03-06");
  const one = await list({ channelId: alpha, tab: "new" });
  expect(one.items.map((i) => i.title)).toEqual(["Fresh Éclair"]);
  expect(one.counts.selected).toBe(1);
});

test("filters", async () => {
  expect(await titles({ q: "eclair" })).toEqual(["Fresh Éclair"]);
  expect(await titles({ q: "quiet rivers" })).toEqual(["gone"]);
  expect(await titles({ source: "youtube_search" })).toEqual(["gone"]);
  expect(await titles({ selector: "autopilot" })).toEqual(["asked"]);
  expect(await titles({ selectionStatus: "locked" })).toEqual(["picked"]);
  expect(await titles({ videoStatus: "in_progress" })).toEqual(["made"]);
  expect(
    await titles({ minScore: "70", maxScore: "80", sort: "score" }),
  ).toEqual(["Fresh Éclair", "earlier"]);
  expect(await titles({ from: "2027-03-01", to: "2027-03-01" })).toEqual([
    "earlier",
  ]);
  expect(await titles({ eligibility: "ineligible", sort: "title" })).toEqual([
    "made",
    "gone",
  ]);
});

test("every grouping and sort pages through all topics once, in one order", async () => {
  const groups = [
    "day",
    "week",
    "month",
    "channel",
    "source",
    "status",
    "selector",
    "none",
  ];
  for (const group of groups)
    for (const sort of ["found", "day", "score", "title"])
      for (const order of ["asc", "desc"]) {
        const q = { group, sort, order };
        const whole = await list(q);
        const seen: string[] = [];
        let cursor: string | null | undefined;
        do {
          const page = await list({
            ...q,
            limit: 2,
            ...(cursor && { cursor }),
          });
          seen.push(...page.items.map((i) => i.id));
          cursor = page.next;
        } while (cursor);
        expect(seen).toEqual(whole.items.map((i) => i.id));
        expect(new Set(seen).size).toBe(6);
        expect(whole.groups.reduce((n, g) => n + g.count, 0)).toBe(6);
      }
  const byChannel = await list({ group: "channel" });
  expect(byChannel.groups.map((g) => [g.label, g.count])).toEqual([
    ["alpha", 4],
    ["beta", 2],
  ]);
  const { next } = await list({ limit: 1 });
  await expect(list({ sort: "title", cursor: next! })).rejects.toThrow(
    "invalid cursor",
  );
  await expect(list({ cursor: "nonsense" })).rejects.toThrow("invalid cursor");
});

test("detail: also archived, only in its channel, and no sealed fields", async () => {
  const app = buildServer({ db: db() });
  const get = (channelId: string, id: string) =>
    app.inject(`/api/channels/${channelId}/topics/${id}`);
  // The server's clock is the real one; the archive is asked at the test's.
  const archived = await library.detail(alpha, ids.archived!);
  expect(TopicDetail.parse(archived).archived).toBe(true);
  const made = await get(beta, ids.made!);
  const detail = TopicDetail.parse(made.json());
  expect(detail.timeline.map((e) => e.kind)).toEqual(["video_created"]);
  expect(detail.videos[0]!.posts[0]!.platform).toBe("youtube_shorts");
  expect(made.body).not.toContain("SEALED");
  expect((await get(alpha, ids.made!)).statusCode).toBe(404);
  expect((await get(alpha, "x")).statusCode).toBe(404);
  expect((await app.inject("/api/topic-library?tab=used")).statusCode).toBe(
    200,
  );
  expect((await app.inject("/api/topic-library?from=x")).statusCode).toBe(422);
  await app.close();
});
