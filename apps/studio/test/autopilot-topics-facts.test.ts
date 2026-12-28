import type {
  AutopilotChanges,
  StoredMark,
  TopicMark,
  TrendScanInput,
  TrendScanOutput,
} from "@media/schema";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { chooseTopics } from "../src/autopilot/topics-choose.js";
import { topicFacts, toMark } from "../src/autopilot/topics.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilotChannel,
  autopilotMark,
  channel,
  channelPosting,
  post,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { TrendService } from "../src/trends/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V14-4 (#399): the stored facts, and the marks of the daily search.

const DAY = 86_400_000;
const NOW = new Date("2027-03-04T21:00:00Z");
const HOUR = new Date("2027-03-05T18:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let trends: TrendService;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  trends = new TrendService(
    db(),
    { send: async () => "job", cancel: async () => {} },
    () => NOW,
  );
}, 60_000);
afterAll(async () => {
  await fresh?.drop();
});
beforeEach(async () => {
  await db().delete(video);
  await db().delete(channel);
  channelId = await newChannel();
});

async function newChannel(slug = "field-notes") {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), topicSources: [{ type: "hacker_news" }] })
    .returning();
  return c!.id;
}
const set = (changes: AutopilotChanges) =>
  db().insert(autopilotChannel).values({ channelId, mode: "show", changes });

const mark = (over: Partial<TopicMark> = {}): TopicMark => ({
  sensitive: "none",
  reason: "",
  subject: "",
  area: "",
  never: [],
  ...over,
});
const topic = (title: string, score: number, its?: TopicMark) => ({
  source: { type: "hacker_news" as const },
  title,
  url: `https://example.org/${encodeURIComponent(title)}`,
  signal: "",
  publishedAt: null,
  score,
  why: "It fits.",
  angle: "An idea.",
  keys: [`title:${title.toLowerCase()}`],
  ...(its && { mark: its }),
});

/** One daily search, answered as the worker would. */
async function search(
  topics: TrendScanOutput["topics"],
  marks?: TrendScanOutput["marks"],
  asked = true,
) {
  const { id } = await trends.scan(channelId);
  const [row] = await db().select().from(trendScan).where(eq(trendScan.id, id));
  const { check, ...before } = row!.input;
  await db()
    .update(trendScan)
    .set({ status: "running", ...(!asked && { input: before }) })
    .where(eq(trendScan.id, id));
  expect(
    await trends.complete(id, {
      topics,
      candidates: 9,
      sources: [],
      ...(marks && { marks }),
    }),
  ).toEqual({ status: "recorded", scanStatus: "done" });
  // Found this morning.
  await db()
    .update(trendTopic)
    .set({ createdAt: NOW })
    .where(eq(trendTopic.scanId, id));
  return check!;
}
const newVideo = async (title: string, at: Date, text = title) =>
  (
    await db()
      .insert(video)
      .values({
        channelId,
        title,
        topic: { type: "text", text },
        createdAt: at,
      })
      .returning()
  )[0]!.id;
const choice = async (
  planned: Parameters<typeof topicFacts>[2]["planned"] = [],
) =>
  chooseTopics(
    await topicFacts(db(), channelId, { hour: HOUR, now: NOW, planned }),
  );

describe("the marks of a search", () => {
  test("are stored with the topic, and the page's answer stays as it was", async () => {
    await search([topic("Kelp forests", 90, mark({ subject: "kelp forest" }))]);
    const [row] = await db().select().from(trendTopic);
    expect(row!.mark).toMatchObject({
      sensitive: "none",
      subject: "kelp forest",
      asked: ["politics", "celebrity gossip", "health advice"],
    });
    const { topics } = await trends.topics(channelId);
    expect(topics[0]).toMatchObject({ title: "Kelp forests", status: "new" });
    expect(topics[0]).not.toHaveProperty("mark");
    expect((await choice()).ranked).toMatchObject([
      { title: "Kelp forests", needsYes: null },
    ]);
  });

  test("an older worker, or an older search: every topic counts as sensitive until it is checked", async () => {
    await search([topic("Kelp forests", 90)], undefined, false);
    expect((await choice()).ranked[0]!.needsYes?.kind).toBe("unsure");
    // The next search asks about it, and then not again.
    const { texts } = await search(
      [],
      [{ text: "Kelp forests", mark: mark({ subject: "kelp forest" }) }],
    );
    expect(texts).toEqual(["Kelp forests"]);
    expect((await choice()).ranked[0]!.needsYes).toBeNull();
    expect((await toMark(db() as never, channelId, NOW)).texts).toEqual([]);
  });

  test("own ideas and videos made by hand are marked in the same search", async () => {
    await set({ ideas: ["Why  geysers pulse", "Salt flats"] });
    await newVideo("Wüsten bei Nacht", ago(5), "Warum es nachts kalt wird");
    await newVideo("Long ago", ago(61));
    const asked = await search(
      [],
      [
        { text: "Salt flats", mark: mark({ subject: "salt flat" }) },
        {
          text: "Wüsten bei Nacht — Warum es nachts kalt wird",
          mark: mark({ subject: "desert night cold", area: "climate" }),
        },
        { text: "Nobody asked", mark: mark() },
      ],
    );
    expect(asked.texts).toEqual([
      "Why geysers pulse",
      "Salt flats",
      "Wüsten bei Nacht — Warum es nachts kalt wird",
    ]);
    expect(await db().select().from(autopilotMark)).toHaveLength(2);
    const { ranked, unnamed } = await choice();
    expect(ranked.map((r) => [r.title, r.needsYes?.kind])).toEqual([
      ["Why  geysers pulse", "unsure"],
      ["Salt flats", undefined],
    ]);
    expect(unnamed).toEqual([]);
    const next = await toMark(db() as never, channelId, NOW);
    expect(next.texts).toEqual(["Why geysers pulse"]);
    expect(next.known).toEqual([
      { subject: "desert night cold", area: "climate" },
      { subject: "salt flat", area: "" },
    ]);
  });

  test("a new entry on the list: asked again, and a second look takes nothing back", async () => {
    await set({ never: ["chess"], ideas: ["Old maps"] });
    await search(
      [topic("Sundials", 90, mark())],
      [{ text: "Old maps", mark: mark({ sensitive: "law", reason: "r" }) }],
    );
    await db()
      .update(autopilotChannel)
      .set({ changes: { never: ["chess", "clocks"], ideas: ["Old maps"] } });
    expect((await choice()).ranked[1]!.needsYes?.kind).toBe("unsure");
    const { texts, never } = await search(
      [],
      [
        { text: "Old maps", mark: mark() },
        { text: "Sundials", mark: mark({ never: ["clocks"] }) },
      ],
    );
    expect(never).toEqual(["chess", "clocks"]);
    expect(texts).toEqual(["Old maps", "Sundials"]);
    const { ranked, leftOut } = await choice();
    expect(ranked.map((r) => [r.title, r.needsYes?.kind])).toEqual([
      ["Old maps", "law"],
    ]);
    expect(leftOut).toMatchObject([
      { title: "Sundials", leftOut: "word", word: "clocks" },
    ]);
  });

  test("a stored mark nobody can read counts as none", async () => {
    await search([topic("Sundials", 90, mark())]);
    await db()
      .update(trendTopic)
      .set({ mark: { sensitive: "none" } as StoredMark });
    expect((await choice()).ranked[0]!.needsYes?.kind).toBe("unsure");
    expect((await toMark(db() as never, channelId, NOW)).texts).toEqual([
      "Sundials",
    ]);
  });
});

test("under a Stop the daily search does not run, and so marks nothing", async () => {
  await set({ ideas: ["Salt flats"] });
  await db()
    .insert(channelPosting)
    .values({ channelId, paused: true, stoppedAt: NOW });
  expect(await trends.daily()).toEqual({ started: 0, skipped: 1 });
  expect(await db().select().from(trendScan)).toEqual([]);
  await db().delete(channelPosting);
  expect(await trends.daily()).toEqual({ started: 1, skipped: 0 });
  const [scan] = await db().select().from(trendScan);
  expect(scan!.input.check?.texts).toEqual(["Salt flats"]);
});

describe("the facts", () => {
  test("only new topics of the last week, and only this channel's", async () => {
    await search([
      topic("Today", 90, mark()),
      topic("Eight days old", 85, mark()),
      topic("Dismissed", 80, mark()),
    ]);
    await db()
      .update(trendTopic)
      .set({ createdAt: ago(8) })
      .where(eq(trendTopic.title, "Eight days old"));
    await db()
      .update(trendTopic)
      .set({ status: "dismissed" })
      .where(eq(trendTopic.title, "Dismissed"));
    const other = await newChannel("another");
    const [scan] = await db()
      .insert(trendScan)
      .values({
        channelId: other,
        date: "2027-03-04",
        input: {} as TrendScanInput,
      })
      .returning();
    await db()
      .insert(trendTopic)
      .values({
        ...topic("Not mine", 99),
        mark: null,
        publishedAt: null,
        scanId: scan!.id,
        channelId: other,
        rank: 1,
      });
    const { ranked, leftOut } = await choice();
    expect(ranked.map((r) => r.title)).toEqual(["Today"]);
    expect(leftOut).toEqual([]);
  });

  test("a video made from a topic keeps the topic's subject; the last hour it is seen counts", async () => {
    await search([
      topic("La marée", 90, mark({ subject: "tides" })),
      topic("High and low water", 80, mark({ subject: "tide" })),
    ]);
    const id = await newVideo("Renamed since", ago(100));
    await db()
      .update(trendTopic)
      .set({ status: "used", videoId: id })
      .where(eq(trendTopic.title, "La marée"));
    expect((await choice()).leftOut).toEqual([]);
    await db()
      .insert(post)
      .values({ videoId: id, platform: "instagram", plannedAt: ago(3) });
    expect((await choice()).leftOut).toMatchObject([
      { title: "High and low water", leftOut: "repeat", like: "Renamed since" },
    ]);
  });

  test("an own idea that became a video is never made again, however long ago", async () => {
    await set({ ideas: ["Salt!", "Pepper"] });
    await newVideo("A video about salt", ago(300), "salt");
    const { ranked, leftOut } = await choice();
    expect(ranked.map((r) => r.title)).toEqual(["Pepper"]);
    expect(leftOut).toMatchObject([
      { title: "Salt!", leftOut: "made", like: "A video about salt" },
    ]);
  });

  test("what is planned already counts like a video", async () => {
    await set({ ideas: ["Pepper"] });
    await search([
      topic("Amber", 90, mark({ subject: "amber" })),
      topic("Fossil resin", 80, mark({ subject: "ambers" })),
      topic("Slate", 75, mark({ subject: "slate" })),
    ]);
    const { ranked } = await choice();
    const at = new Date(HOUR.getTime() + 2 * DAY);
    const planned = ranked
      .slice(0, 2)
      .map(({ topicId, title }) => ({ topicId, title, at }));
    expect(planned.map((p) => p.title)).toEqual(["Pepper", "Amber"]);
    const next = await choice(planned);
    expect(next.ranked.map((r) => r.title)).toEqual(["Slate"]);
    expect(next.leftOut.map((l) => [l.title, l.leftOut])).toEqual([
      ["Pepper", "made"],
      ["Amber", "made"],
      ["Fossil resin", "repeat"],
    ]);
  });

  test("a channel with nothing: empty, and why", async () => {
    expect(await choice()).toEqual({
      ranked: [],
      leftOut: [],
      empty: { why: "nothing_found", best: null },
      unnamed: [],
    });
  });
});
