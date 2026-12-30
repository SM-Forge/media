import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  account,
  accountFollowers,
  channel,
  post,
  postNumbers,
  postNumbersDay,
  video,
} from "../src/db/schema.js";
import { place } from "../src/posting/accounts.js";
import { Numbers } from "../src/posting/numbers.js";
import {
  numbersOfChannel,
  numbersOfVideo,
} from "../src/posting/numbers-read.js";
import { videoIdOf } from "../src/posting/real/buffer-numbers.js";
import { realPlatforms } from "../src/posting/real/index.js";
import { channelInput } from "./helpers/fixtures.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";

// PRD FR-ST-1, ADR-M33: the numbers of TikTok, as Buffer lists them. A local
// server stands in for Buffer; every value is invented.

const DAY = 24 * HOUR;
const iso = (at: number) => new Date(at).toISOString();
interface Item {
  id: string;
  channelId: string;
  createdAt: string;
  externalLink: string | null;
  metricsUpdatedAt: string | null;
  metrics: { type: string; value: number }[] | null;
}
interface Asked {
  query: string;
  variables: {
    first: number;
    after: string | null;
    input: {
      organizationId: string;
      filter: { channelIds: string[]; status: string[] };
    };
  };
}

let world: PostingWorld;
let numbers: Numbers;
let items: Item[] = [];
let calls: Asked[] = [];
/** What is left of the 30 days, when the server tells it. */
let left: number | null = null;
let fault: "" | "revoked" | "scope" | "limit" | "away" | "odd" = "";
/** Before an answer goes out. */
let hold: (() => Promise<void>) | null = null;
let base = "";
const server = createServer((req, res) => {
  void (async () => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    const asked = JSON.parse(body) as Asked;
    calls.push(asked);
    await hold?.();
    const bad = req.headers.authorization !== "Bearer good";
    if (left !== null)
      res.setHeader(
        "ratelimit",
        `"15m"; r=99; t=60, "30d"; r=${left}; t=864000`,
      );
    if (fault === "revoked" || bad) return res.writeHead(401).end("{}");
    if (fault === "scope")
      return res.end(
        '{"errors":[{"message":"no","extensions":{"code":"INSUFFICIENT_SCOPE"}}]}',
      );
    if (fault === "limit")
      return res.writeHead(429, { "retry-after": "7200" }).end("{}");
    if (fault === "away") return res.writeHead(503).end("{}");
    if (fault === "odd") return res.end('{"data":{"posts":{}}}');
    const { input, first, after } = asked.variables;
    const its = items
      .filter((p) => input.filter.channelIds.includes(p.channelId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const from = after ? Number(after) : 0;
    const end = from + first;
    res.end(
      JSON.stringify({
        data: {
          posts: {
            edges: its.slice(from, end).map((node) => ({ node })),
            pageInfo: { hasNextPage: end < its.length, endCursor: String(end) },
          },
        },
      }),
    );
  })();
});
const platforms = () =>
  realPlatforms(
    { buffer: true },
    {
      now: Date.now,
      fetchImpl: (url, init) => {
        expect(String(url)).toBe("https://api.buffer.com");
        return fetch(base, init);
      },
    },
  )!;
const secret = (key = "good") => JSON.stringify({ key, organizationId: "org" });

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  world = await postingWorld({
    make: platforms,
    account: () => ({ externalId: "tt", secret: secret() }),
  });
}, 60_000);
afterAll(async () => {
  server.close();
  await world?.drop();
});
beforeEach(async () => {
  items = [];
  calls = [];
  left = null;
  fault = "";
  hold = null;
  await world.begin(["tiktok"]);
  await world.db.delete(post);
  numbers = reader();
  vi.setSystemTime(AT);
});

const reader = () =>
  new Numbers({ db: world.db, vault: world.vault, platforms: world.platforms });
/** That long after the hour of the first post, the Studio reads. */
async function at(after: number) {
  vi.setSystemTime(AT + after);
  await numbers.run();
}
const metrics = (views: number, more: Record<string, number> = {}) =>
  Object.entries({
    reactions: 4,
    comments: 0,
    shares: 2,
    views,
    reach: 0,
    engagementRate: 1.5,
    totalTimeWatched: 9,
    averageTimeWatched: 7.25,
    ...more,
  }).map(([type, value]) => ({ type, value }));
/** A post in Buffer's list. */
function listed(n: number, more: Partial<Item> = {}): Item {
  const item: Item = {
    id: `buffer-${n}`,
    channelId: "tt",
    createdAt: iso(AT),
    externalLink: `https://www.tiktok.com/@films/video/${7000 + n}?utm_campaign=x&utm_source=y`,
    metricsUpdatedAt: null,
    metrics: null,
    ...more,
  };
  items.push(item);
  return item;
}
/** A post that is out: by hand with its link, or sent by the Studio with Buffer's id. */
async function out(
  where: { link: string } | { ref: string },
  postedAt = AT,
  channelId = world.channelId,
) {
  const videoId = await world.finished("Out");
  await world.db.update(video).set({ channelId }).where(eq(video.id, videoId));
  await world.db.insert(post).values({
    videoId,
    platform: "tiktok",
    plannedAt: new Date(postedAt),
    postedAt: new Date(postedAt),
    ...("link" in where
      ? { link: where.link }
      : { remote: "online" as const, remoteRef: where.ref }),
  });
  return videoId;
}
const read = async (videoId: string) =>
  (await numbersOfVideo(world.db, videoId))[0]!;
const row = async (videoId: string) =>
  (
    await world.db
      .select()
      .from(postNumbers)
      .where(eq(postNumbers.videoId, videoId))
  )[0]!;
const link = (n: number) => `https://www.tiktok.com/@films/video/${7000 + n}`;
/** The same TikTok account in another channel. */
async function secondChannel(externalId = "tt", key = "good") {
  const [c] = await world.db
    .insert(channel)
    .values({
      ...channelInput(`second-${crypto.randomUUID()}`),
      platforms: ["tiktok"],
    })
    .returning();
  const id = crypto.randomUUID();
  await world.db.insert(account).values({
    id,
    channelId: c!.id,
    platform: "tiktok",
    externalId,
    name: "Films",
    sealed: world.vault.seal(secret(key), place(id)),
    connectedAt: new Date(),
    checkedAt: new Date(),
  });
  return c!.id;
}

describe("what a number is", () => {
  test("Buffer's words, its time, and null for what TikTok does not give", async () => {
    const id = await out({ link: link(1) });
    const time = AT + 20 * HOUR;
    listed(1, { metricsUpdatedAt: iso(time), metrics: metrics(300) });
    await at(DAY);
    const its = await read(id);
    expect(its).toMatchObject({
      readAt: iso(time),
      problem: null,
      numbers: {
        views: 300,
        likes: 4,
        comments: 0,
        shares: 2,
        saves: null,
        averageWatchMs: 7250,
        after3s: null,
        watching: null,
        final: false,
      },
      days: [{ at: iso(time), views: 300 }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.query).toMatch(/^query/);
    expect(calls[0]!.variables).toMatchObject({
      input: {
        organizationId: "org",
        filter: { channelIds: ["tt"], status: ["sent"] },
      },
    });
    // No followers: not asked for, and no empty days.
    expect(await world.db.$count(accountFollowers)).toBe(0);
  });

  test("0 views, no views or no metrics: nothing is given yet, and nothing is wrong", async () => {
    const id = await out({ link: link(1) });
    const item = listed(1);
    for (const [day, given] of [
      null,
      metrics(0),
      metrics(5).filter((m) => m.type !== "views"),
    ].entries()) {
      item.metrics = given;
      item.metricsUpdatedAt = given && iso(AT + day * DAY + HOUR);
      await at((day + 1) * DAY);
      expect(await read(id)).toMatchObject({
        problem: null,
        numbers: null,
        days: [],
      });
    }
    // A zero after real views takes nothing away; no time watched is none given.
    item.metrics = metrics(9, { averageTimeWatched: 0 });
    item.metricsUpdatedAt = iso(AT + 4 * DAY);
    await at(4 * DAY + HOUR);
    item.metrics = metrics(0);
    item.metricsUpdatedAt = iso(AT + 5 * DAY);
    await at(5 * DAY + HOUR);
    expect(await read(id)).toMatchObject({
      readAt: iso(AT + 4 * DAY),
      numbers: { views: 9, averageWatchMs: null },
      days: [{ views: 9 }],
    });
  });

  test("an unchanged time stores nothing, also when the values differ", async () => {
    const id = await out({ link: link(1) });
    const item = listed(1, {
      metricsUpdatedAt: iso(AT + 20 * HOUR),
      metrics: metrics(300),
    });
    await at(21 * HOUR);
    const before = await read(id);
    item.metrics = metrics(999);
    await at(2 * DAY + 2 * HOUR);
    await at(3 * DAY + 2 * HOUR);
    expect(calls).toHaveLength(3);
    expect(await read(id)).toEqual(before);
  });
});

describe("the 30 days", () => {
  test("one last reading after them; then it is final and never asked for again", async () => {
    const id = await out({ link: link(1) });
    const item = listed(1);
    for (let day = 1; day <= 29; day += 1) {
      item.metricsUpdatedAt = iso(AT + day * DAY - HOUR);
      item.metrics = metrics(day * 10);
      await at(day * DAY + 2 * HOUR);
    }
    expect((await read(id)).numbers).toMatchObject({
      views: 290,
      final: false,
    });
    // Unchanged since: no new day, and still the last word.
    await at(30 * DAY + 2 * HOUR);
    const last = await read(id);
    expect(last).toMatchObject({
      problem: null,
      readAt: iso(AT + 29 * DAY - HOUR),
      numbers: { views: 290, final: true },
    });
    expect(last.days).toHaveLength(29);
    expect((await row(id)).nextAt).toBeNull();
    const asked = calls.length;
    await at(31 * DAY + 3 * HOUR);
    await at(90 * DAY);
    expect(calls).toHaveLength(asked);
  });

  test("off Buffer's list of 30 days at the end, its last count is final; one gone before stays gone", async () => {
    const id = await out({ link: link(1) });
    const gone = await out({ link: link(2) });
    const more = { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(5) };
    const item = listed(1, more);
    listed(2, more);
    await at(2 * HOUR);
    items = [item];
    await at(DAY + 2 * HOUR);
    items = [];
    await at(30 * DAY + 2 * HOUR);
    const end = { numbers: { views: 5, final: true } };
    expect(await read(id)).toMatchObject({ ...end, problem: null });
    expect(await read(gone)).toMatchObject({ ...end, problem: "gone" });
    expect((await row(id)).nextAt).toBeNull();
  });

  test("a new count at the end is stored as final; none ever given says so", async () => {
    const id = await out({ link: link(1) });
    const silent = await out({ link: link(2) });
    listed(1, { metricsUpdatedAt: iso(AT + 30 * DAY), metrics: metrics(77) });
    listed(2);
    await at(30 * DAY + HOUR);
    expect(await read(id)).toMatchObject({
      numbers: { views: 77, final: true },
      days: [{ views: 77, final: true }],
    });
    expect(await read(silent)).toMatchObject({
      problem: "refused",
      numbers: null,
    });
  });
});

describe("which post", () => {
  test.each([
    ["https://www.tiktok.com/@films/video/7001?is_from_webapp=1&q=2", "7001"],
    ["www.tiktok.com/@films/video/7001", "7001"],
    ["  tiktok.com/@a.b_c/video/7001/#x ", "7001"],
    ["HTTP://m.tiktok.com/v/7001.html?u=1", "7001"],
    ["https://m.tiktok.com/@films/video/7001", "7001"],
    ["https://vm.tiktok.com/ZMabc123/", null],
    ["https://vt.tiktok.com/7001/", null],
    ["https://www.tiktok.com/t/ZTabc123/", null],
    ["https://www.tiktok.com/@films", null],
    ["https://tiktok.com.example.org/@films/video/7001", null],
    ["https://example.org/@films/video/7001", null],
    ["not a link", null],
  ])("the video in %s", (given, id) => {
    expect(videoIdOf(given)).toBe(id);
  });

  test("by hand through its link with tracking in it; a short link and another post are not found", async () => {
    listed(1, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(5) });
    listed(4, { externalLink: null });
    const right = await out({ link: `${link(1)}?utm_source=mine&_r=1` });
    const short = await out({ link: "https://vm.tiktok.com/ZMabc123/" });
    const none = await out({ link: link(3) });
    await at(2 * HOUR);
    expect(calls).toHaveLength(1);
    expect(await read(right)).toMatchObject({ numbers: { views: 5 } });
    expect((await row(right)).ref).toBe("buffer-1");
    for (const id of [short, none])
      expect(await read(id)).toMatchObject({
        problem: "not_found",
        numbers: null,
      });
  });

  test("one the Studio sent, by Buffer's id in both forms", async () => {
    for (const n of [1, 2])
      listed(n, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(n) });
    const plain = await out({ ref: "buffer-1" });
    const named = await out({ ref: "post:buffer-2" });
    // Just sent, and not in the list yet: nothing is wrong.
    const fresh = await out({ ref: "post:buffer-3" });
    await at(2 * HOUR);
    expect((await read(plain)).numbers!.views).toBe(1);
    expect((await read(named)).numbers!.views).toBe(2);
    expect((await read(fresh)).problem).toBeNull();
    await at(2 * DAY);
    expect((await read(fresh)).problem).toBe("gone");
  });

  test("gone from the list, it keeps its numbers and says so; back again it goes on", async () => {
    const id = await out({ link: link(1) });
    const item = listed(1, {
      metricsUpdatedAt: iso(AT + HOUR),
      metrics: metrics(5),
    });
    await at(2 * HOUR);
    const before = await read(id);
    items = [];
    await at(DAY + 2 * HOUR);
    expect(await read(id)).toEqual({ ...before, problem: "gone" });
    items = [
      { ...item, metricsUpdatedAt: iso(AT + 2 * DAY), metrics: metrics(8) },
    ];
    await at(3 * DAY);
    expect(await read(id)).toMatchObject({
      problem: null,
      numbers: { views: 8 },
    });
  });

  test("it turns pages only until all are found, and never back through years", async () => {
    for (let n = 0; n < 400; n += 1)
      listed(n, { createdAt: iso(AT - n * DAY) });
    await out({ link: link(0) });
    await at(HOUR);
    expect(calls).toHaveLength(1);
    const lost = await out({ link: link(9999) });
    const second = await out({ link: link(60) }, AT - 25 * DAY);
    await at(DAY + 2 * HOUR);
    expect(calls).toHaveLength(3);
    expect((await read(lost)).problem).toBe("not_found");
    expect((await read(second)).problem).toBeNull();
  });

  test("a list that is too long to read through says nothing about what is not in it", async () => {
    for (let n = 0; n < 400; n += 1) listed(n);
    const id = await out({ link: link(9999) });
    await at(HOUR);
    expect(calls).toHaveLength(5);
    expect((await read(id)).problem).toBe("limit");
    // The part by itself, as the contract of all platforms asks it.
    const { tiktok } = world.platforms.parts;
    const who = { externalId: "tt", secret: secret() };
    await expect(tiktok.find(who, link(9999))).rejects.toMatchObject({
      problem: "no_answer",
    });
    items = items.slice(0, 3);
    items[1]!.metrics = metrics(6);
    items[1]!.metricsUpdatedAt = iso(AT);
    expect(await tiktok.find(who, link(1))).toBe("post:buffer-1");
    expect(await tiktok.find(who, link(8))).toBeNull();
    expect(await tiktok.numbers(who, "post:buffer-1")).toMatchObject({
      views: 6,
    });
    expect(await tiktok.numbers(who, "buffer-0")).toMatchObject({
      views: null,
      final: false,
    });
    await expect(tiktok.numbers(who, "buffer-8")).rejects.toMatchObject({
      problem: "refused",
    });
  });
});

describe("one question for all", () => {
  test("two channels with one account: one request, and the same next time", async () => {
    const other = await secondChannel();
    const apart = await secondChannel("another");
    for (const n of [1, 2])
      listed(n, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(n) });
    listed(3, {
      channelId: "another",
      metricsUpdatedAt: iso(AT + HOUR),
      metrics: metrics(3),
    });
    const here = await out({ link: link(1) });
    const there = await out({ link: link(2) }, AT + 30 * MINUTE, other);
    const alone = await out({ link: link(3) }, AT, apart);
    await at(HOUR + 5 * MINUTE);
    // In no fixed order: both are as old.
    expect(
      calls.map((c) => c.variables.input.filter.channelIds.join()).sort(),
    ).toEqual(["another", "tt"]);
    expect((await read(here)).numbers!.views).toBe(1);
    expect((await read(there)).numbers!.views).toBe(2);
    expect((await read(alone)).numbers!.views).toBe(3);
    expect((await row(here)).nextAt).toEqual((await row(there)).nextAt);
    // A post that comes later waits for the others.
    const later = await out({ link: link(4) }, AT + 2 * HOUR);
    await at(5 * HOUR);
    expect(calls).toHaveLength(2);
    expect((await row(later)).nextAt).toEqual((await row(here)).nextAt);
  });

  test("three runs at once ask once; a late answer after the lease counts for nothing", async () => {
    const id = await out({ link: link(1) });
    await out({ link: link(2) });
    const item = listed(1, {
      metricsUpdatedAt: iso(AT + HOUR),
      metrics: metrics(5),
    });
    vi.setSystemTime(AT + 2 * HOUR);
    await Promise.all([reader().run(), reader().run(), reader().run()]);
    expect(calls).toHaveLength(1);

    let slept = false;
    hold = async () => {
      if (slept) return;
      slept = true;
      // The rows are free while Buffer is asked, and the lease runs out.
      await world.db.transaction((tx) =>
        tx.select().from(postNumbers).for("update", { noWait: true }),
      );
      await at(DAY + 3 * HOUR);
      item.metrics = metrics(1);
      item.metricsUpdatedAt = iso(AT + DAY + 4 * HOUR);
    };
    item.metrics = metrics(6);
    item.metricsUpdatedAt = iso(AT + DAY);
    await at(DAY + 2 * HOUR);
    expect(calls).toHaveLength(3);
    expect((await read(id)).numbers!.views).toBe(6);
  });

  test("a cut run is made up for after some minutes", async () => {
    const id = await out({ link: link(1) });
    listed(1, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(5) });
    let arrived = false;
    let go = () => {};
    hold = () => {
      arrived = true;
      return new Promise<void>((done) => (go = done));
    };
    vi.setSystemTime(AT + 2 * HOUR);
    const cut = numbers.run();
    await vi.waitFor(() => expect(arrived).toBe(true));
    hold = null;
    numbers = reader();
    await at(2 * HOUR + 4 * MINUTE);
    expect(calls).toHaveLength(1);
    await at(2 * HOUR + 10 * MINUTE);
    expect(calls).toHaveLength(2);
    expect((await read(id)).numbers!.views).toBe(5);
    go();
    await cut;
  });

  test("a key that may not read the numbers: the owner hears of it, and the account still posts", async () => {
    const id = await out({ link: link(1) });
    listed(1, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(5) });
    fault = "scope";
    await at(2 * HOUR);
    await at(8 * HOUR);
    expect((await read(id)).problem).toBe("account_refused");
    expect(calls).toHaveLength(1);
    expect(await world.db.select().from(account)).toMatchObject([
      { state: "connected" },
    ]);
    fault = "";
    await at(DAY + 2 * HOUR);
    expect(await read(id)).toMatchObject({
      problem: null,
      numbers: { views: 5 },
    });
  });

  test("a revoked key asks its own channel for a new one; the other channel's still reads", async () => {
    const other = await secondChannel("tt", "old");
    const here = await out({ link: link(1) });
    const there = await out({ link: link(2) }, AT + MINUTE, other);
    for (const n of [1, 2])
      listed(n, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(n) });
    await at(2 * HOUR);
    expect(calls).toHaveLength(2);
    expect(await read(here)).toMatchObject({
      problem: null,
      numbers: { views: 1 },
    });
    expect((await read(there)).problem).toBe("sign_in");
    // Signed in again, it is read with the others, and all go on together.
    const [a] = await world.db
      .select()
      .from(account)
      .where(eq(account.channelId, other));
    await world.db
      .update(account)
      .set({
        state: "connected",
        sealed: world.vault.seal(secret(), place(a!.id)),
      })
      .where(eq(account.id, a!.id));
    await at(3 * HOUR);
    expect(calls).toHaveLength(3);
    expect((await read(there)).numbers!.views).toBe(2);
    expect((await row(there)).nextAt).toEqual((await row(here)).nextAt);
  });
});

describe("the requests of a month", () => {
  test("under 200 left the numbers wait for the new month, and say why", async () => {
    const id = await out({ link: link(1) });
    const item = listed(1, {
      metricsUpdatedAt: iso(AT + HOUR),
      metrics: metrics(5),
    });
    left = 200;
    await at(2 * HOUR);
    expect((await read(id)).problem).toBeNull();
    left = 199;
    item.metricsUpdatedAt = iso(AT + DAY);
    item.metrics = metrics(6);
    await at(DAY + 2 * HOUR);
    // What it told is kept.
    expect(await read(id)).toMatchObject({
      problem: "limit",
      numbers: { views: 6 },
    });
    await at(5 * DAY);
    await at(10 * DAY);
    expect(calls).toHaveLength(2);
    left = 990;
    await at(11 * DAY + 3 * HOUR);
    expect(calls).toHaveLength(3);
    expect((await read(id)).problem).toBeNull();
  });

  test("no second page is taken from posting", async () => {
    for (let n = 0; n < 60; n += 1) listed(n);
    left = 10;
    const id = await out({ link: link(9999) }, AT - 40 * DAY);
    await at(HOUR);
    expect(calls).toHaveLength(1);
    // Not known: it is looked for again, also after its 30 days.
    expect((await read(id)).problem).toBe("limit");
    expect((await row(id)).nextAt).not.toBeNull();
  });

  test.each([
    ["limit", "limit", 13],
    ["away", "no_answer", 7],
    ["odd", "no_answer", 7],
  ] as const)(
    "%s: the old numbers stay, and it does not ask again and again",
    async (what, problem, most) => {
      const other = await secondChannel();
      const id = await out({ link: link(1) });
      const there = await out({ link: link(2) }, AT, other);
      listed(1, { metricsUpdatedAt: iso(AT + HOUR), metrics: metrics(5) });
      await at(2 * HOUR);
      const before = await read(id);
      calls = [];
      fault = what;
      for (let h = 0; h < 24; h += 1) await at(DAY + (2 + h) * HOUR);
      expect(await read(id)).toEqual({ ...before, problem });
      expect((await read(there)).problem).toBe(problem);
      expect(calls.length).toBeLessThanOrEqual(most);
      fault = "";
      await at(3 * DAY);
      expect((await read(id)).problem).toBeNull();
    },
  );

  /** A video each day in these channels, for so many days, with a run every few hours. */
  async function daily(channels: string[], until: number, step: number) {
    const born = new Map<string, number>();
    for (let hour = 0; hour <= until * 24; hour += step) {
      const now = AT + hour * HOUR;
      vi.setSystemTime(now);
      if (hour % 24 === 0)
        for (const [i, where] of channels.entries()) {
          const item = listed((hour / 24) * channels.length + i, {
            createdAt: iso(now),
          });
          born.set(item.id, now);
          const how =
            i === 0 ? { ref: `post:${item.id}` } : { link: item.externalLink! };
          await out(how, now, where);
        }
      // Buffer counts once a day, until a post is 30 days old: 100 views a day.
      if (hour % 24 === 12)
        for (const item of items) {
          const age = now - born.get(item.id)!;
          if (age > 30 * DAY) continue;
          item.metricsUpdatedAt = iso(now);
          item.metrics = metrics(Math.round((100 * age) / DAY));
        }
      vi.setSystemTime(now + 7 * MINUTE);
      await numbers.run();
    }
  }

  test("30 days with a video each day in two channels: about one request a day", async () => {
    await daily([world.channelId, await secondChannel()], 30, 4);
    // One a day, and a second page once there are more than 50 posts.
    expect(calls.length).toBeGreaterThanOrEqual(30);
    expect(calls.length).toBeLessThanOrEqual(37);
  }, 60_000);

  test("with one reading a day the comparisons at every age and the views per day are right", async () => {
    await daily([world.channelId], 42, 12);
    // Also with 30 posts to read: still one a day.
    expect(calls.length).toBeLessThanOrEqual(43);
    const its = await numbersOfChannel(world.db, world.channelId);
    const ages = new Set<number>();
    for (const { compared } of its.posts) {
      if (!compared) continue;
      ages.add(compared.days);
      expect(Math.abs(compared.views - compared.days * 100)).toBeLessThan(2);
    }
    expect([...ages].sort((a, b) => a - b)).toEqual([2, 3, 7, 14, 28]);
    // 30 posts with 100 views a day each, once there are so many.
    const last = its.views.tiktok!.filter((v) => v !== null).slice(-8);
    expect(last).toHaveLength(8);
    for (const views of last) {
      expect(views).toBeGreaterThan(2900);
      expect(views).toBeLessThanOrEqual(3001);
    }
    const done = its.posts.filter((p) => p.numbers?.final);
    expect(done.length).toBeGreaterThanOrEqual(12);
    const days = await world.db.$count(
      postNumbersDay,
      eq(postNumbersDay.videoId, done.at(-1)!.videoId),
    );
    expect(days).toBe(30);
  }, 60_000);
});
