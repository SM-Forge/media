import {
  TopicDetail,
  TopicLibraryPage,
  TopicLibraryQuery,
} from "@media/schema";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildServer } from "../src/api/server.js";
import { autopilotDecision } from "../src/db/autopilot.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  channelPosting,
  post,
  step,
  topicHistory,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { librarySql, TopicLibrary } from "../src/trends/library.js";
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
    status: "confirmed",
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
  expect(await titles({ selectionStatus: "confirmed" })).toEqual(["picked"]);
  expect(await titles({ selectionStatus: "locked" })).toEqual([]);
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
    for (const sort of ["found", "updated", "day", "score", "title"])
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

test("detail: the mark, the windows, step failures and deleted videos", async () => {
  const delta = await makeChannel("delta");
  const run = await scan(delta, 0);
  const id = await topic("told", delta, run, 1, 40, {
    status: "used",
    mark: {
      sensitive: "health",
      reason: "About a medicine.",
      subject: "sleep",
      area: "wellness",
      never: [],
      asked: ["gambling"],
    },
  });
  const plain = await library.detail(delta, id);
  expect(TopicDetail.parse(plain)).toMatchObject({
    scoredBy: null,
    channel: { eligibleDays: 7, retentionDays: 30, timeZone: "UTC" },
    deletedVideos: [],
  });
  expect(plain.mark).toEqual({
    sensitive: "health",
    reason: "About a medicine.",
    subject: "sleep",
    area: "wellness",
    never: [],
  });
  const [v] = await db()
    .insert(video)
    .values({ channelId: delta, title: "told video", topic: {} as never })
    .returning();
  await db()
    .insert(step)
    .values([
      { videoId: v!.id, kind: "script", version: 1, status: "approved" },
      {
        videoId: v!.id,
        kind: "script",
        version: 2,
        status: "failed",
        failure: { reason: "timeout", detail: "too slow" },
      },
      { videoId: v!.id, kind: "research", version: 1, status: "approved" },
    ]);
  await db()
    .update(trendTopic)
    .set({ videoId: v!.id })
    .where(sql`${trendTopic.id} = ${id}`);
  const gone = "0f9b6c1e-0000-4000-8000-000000000001";
  for (const kind of ["video_created", "video_deleted"] as const)
    await recordTopicHistory(db(), id, { kind, actor: "owner", videoId: gone });
  await recordTopicHistory(db(), id, {
    kind: "scored",
    actor: "agent",
    agent: "codex-cli",
  });
  const full = TopicDetail.parse(await library.detail(delta, id));
  expect(full.scoredBy).toBe("codex-cli");
  expect(
    full.videos[0]!.steps.map((x) => [x.kind, x.version, x.status]),
  ).toEqual([
    ["research", 1, "approved"],
    ["script", 2, "failed"],
  ]);
  expect(full.videos[0]!.steps[1]!.failure?.detail).toBe("too slow");
  expect(full.deletedVideos).toEqual([
    { id: gone, createdAt: expect.any(String), deletedAt: expect.any(String) },
  ]);
});

test("signal, last change, and a day that is only the finding", async () => {
  const gamma = await makeChannel("gamma");
  const run = await scan(gamma, 0);
  await topic("lost", gamma, run, 5, 10, { status: "used" });
  await topic("unsaid", gamma, run, 4, 10, { status: "dismissed" });
  await topic("said", gamma, run, 3, 10, { status: "dismissed" });
  await topic("by itself", gamma, run, 2, 10, { status: "used" });
  await topic("chosen", gamma, run, 1, 10, { status: "used" });
  await topic("mixed", gamma, run, 6, 10, { status: "used" });
  const note = (
    title: string,
    kind: "video_created" | "dismissed",
    actor: "owner" | "system",
  ) => recordTopicHistory(db(), ids[title]!, { kind, actor });
  await note("said", "dismissed", "owner");
  await note("by itself", "video_created", "system");
  await note("chosen", "video_created", "system");
  await note("mixed", "video_created", "system");
  await note("mixed", "video_created", "owner");
  // Two rows of one millisecond would look the same here, and not to the database.
  await db()
    .update(topicHistory)
    .set({
      at: sql`${ago(90)}::timestamptz + ${topicHistory.id} * interval '1 minute'`,
    })
    .where(eq(topicHistory.channelId, gamma));
  await db()
    .insert(autopilotDecision)
    .values({
      channelId: gamma,
      topicId: ids.chosen!,
      kind: "topic_chosen",
      hour: ago(1),
    });
  const { items } = await list({ channelId: gamma, sort: "updated" });
  const by = Object.fromEntries(items.map((i) => [i.title, i]));
  expect(by.lost).toMatchObject({
    signal: "s",
    daySource: "discovery",
    selector: null,
    updatedAt: by.lost!.foundAt,
  });
  expect(by.unsaid!.daySource).toBe("discovery");
  expect(by.said!.daySource).toBe("dismissal");
  expect(by["by itself"]).toMatchObject({
    daySource: "video",
    selector: "autopilot",
  });
  expect(by.chosen!.selector).toBe("owner");
  expect(by.mixed!.selector).toBeNull();
  // The history is long before these findings.
  expect(items.map((i) => i.title)).toEqual([
    "unsaid",
    "lost",
    "mixed",
    "chosen",
    "by itself",
    "said",
  ]);
});

test("a capped timeline and decisions say where they go on", async () => {
  const id = ids.asked!;
  for (const kind of ["discovered", "scored", "restored"] as const)
    await recordTopicHistory(db(), id, { kind, actor: "owner" });
  await db()
    .insert(autopilotDecision)
    .values({
      channelId: beta,
      topicId: id,
      kind: "topic_asked",
      hour: ago(1),
    });
  const first = await library.detail(beta, id, {
    timelineLimit: 2,
    decisionsLimit: 1,
  });
  const rest = await library.detail(beta, id, {
    timelineLimit: 2,
    decisionsLimit: 1,
    timelineBefore: first.timelineNext!,
    decisionsBefore: first.decisionsNext!,
  });
  expect([...first.timeline, ...rest.timeline].map((e) => e.kind)).toEqual([
    "restored",
    "scored",
    "discovered",
  ]);
  expect(rest.timelineNext).toBeNull();
  expect(first.decisions).toHaveLength(1);
  expect(rest.decisions).toHaveLength(1);
  expect(rest.decisions[0]!.id).toBeLessThan(first.decisions[0]!.id);
  expect(rest.decisionsNext).toBeNull();
});

test("one channel's newest page is read from its index", async () => {
  const big = await makeChannel("big");
  const others = await makeChannel("others");
  for (const id of [big, others]) {
    const run = await scan(id, 0);
    await db().execute(sql`
      insert into trend_topic (scan_id, channel_id, rank, title, url, source,
        signal, score, why, angle, keys, created_at)
      select ${run}::uuid, ${id}::uuid, n, 't' || n, 'u', '{"type":"hacker_news"}',
        's', 50, 'w', 'a', '{}', ${NOW.toISOString()}::timestamptz - n * interval '10 minutes'
      from generate_series(1, 3000) n`);
  }
  await db().execute(sql`analyze`);
  const q = TopicLibraryQuery.parse({ channelId: big });
  const first = await list({ channelId: big });
  const next = JSON.parse(
    Buffer.from(first.next!, "base64url").toString(),
  ) as string[];
  const after = { asOf: NOW, g: next[2]!, k: next[3]!, id: next[4]! };
  for (const at of [undefined, after]) {
    const { rows } = await db().execute(
      sql`explain (analyze, format json) ${librarySql(q, NOW, at).page}`,
    );
    const plan = JSON.stringify(rows);
    expect(plan).toContain("trend_topic_channel_idx");
    expect(plan).not.toMatch(/"Seq Scan","[^}]*"Relation Name":"trend_topic"/);
    const scanned =
      /"Index Name":"trend_topic_channel_idx"[^}]*?"Actual Rows":([\d.]+)/.exec(
        plan,
      );
    // Only about a page of the channel's 3000 is read.
    expect(Number(scanned![1])).toBeLessThan(200);
    if (process.env.SHOW_PLAN) console.log(JSON.stringify(rows, null, 1));
  }
});

test("selected by day is in the order of its planned hours, across pages", async () => {
  const gamma = await makeChannel("by-hour");
  const s = await scan(gamma, 0);
  // Found one after the other, planned in another order, two on one day.
  const slots: [string, string, number][] = [
    ["found first", "2027-03-06T18:00:00Z", 90],
    ["found second", "2027-03-07T07:00:00Z", 30],
    ["found third", "2027-03-06T07:00:00Z", 50],
    ["found fourth", "2027-03-06T12:00:00Z", 70],
  ];
  for (const [i, [title, hour, score]] of slots.entries()) {
    const topicId = await topic(title, gamma, s, 1 - i / 10, score);
    await db()
      .insert(autopilotDecision)
      .values({
        channelId: gamma,
        topicId,
        kind: "topic_chosen",
        hour: new Date(hour),
      });
  }
  const paged = async (q: Record<string, unknown>) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list({
        channelId: gamma,
        tab: "selected",
        limit: 1,
        ...q,
        ...(cursor && { cursor }),
      });
      seen.push(...page.items.map((i) => i.title));
      cursor = page.next;
    } while (cursor);
    return seen;
  };
  const upcoming = [
    "found third",
    "found fourth",
    "found first",
    "found second",
  ];
  for (const group of ["day", "none"]) {
    expect(await paged({ group, sort: "day", order: "asc" })).toEqual(upcoming);
    expect(await paged({ group, sort: "day", order: "desc" })).toEqual(
      [...upcoming].reverse(),
    );
  }
  expect(await paged({ sort: "score" })).toEqual([
    "found first",
    "found fourth",
    "found third",
    "found second",
  ]);
  // A cursor of the days is not one of the hours.
  const all = await list({ channelId: gamma, sort: "day", limit: 1 });
  await expect(
    list({
      channelId: gamma,
      tab: "selected",
      sort: "day",
      cursor: all.next!,
    }),
  ).rejects.toThrow("invalid cursor");
});
