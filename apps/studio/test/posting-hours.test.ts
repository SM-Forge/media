import { randomUUID } from "node:crypto";
import {
  Calendar,
  CalendarPost,
  PostingOverview,
  STEP_KINDS,
  type Platform,
  type PostingHours,
  type PostingPlatform,
} from "@media/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import {
  account,
  asset,
  channel,
  channelPosting,
  event,
  post,
  settings,
  step,
  video,
} from "../src/db/schema.js";
import { hoursBetween } from "../src/domain/posting.js";
import { buildServer, PostReminders } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import { Connections } from "../src/posting/connections.js";
import { goingOf } from "../src/posting/planning.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V13-4 (PRD FR-PO-3 to FR-PO-5): a finished video takes the next free hour
// of its channel, and the owner moves, stops, holds and frees them.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEK = [1, 2, 3, 4, 5, 6, 7];

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let pipeline: PipelineService;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(db(), queue);
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  app = buildServer({ db: db(), jobs });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});
beforeEach(async () => {
  await db().delete(event);
  await db().delete(video);
  await db().delete(channel);
  await db().delete(settings);
  channelId = await newChannel();
});

async function newChannel(slug = "dev-shorts") {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), platforms: ["instagram", "tiktok"] })
    .returning();
  return c!.id;
}
/** With an account there, and each of them on the channel's list (FR-PO-12). */
async function connect(
  platforms: PostingPlatform[],
  id = channelId,
  state: "connected" | "sign_in" = "connected",
) {
  await db()
    .update(channel)
    .set({
      platforms: [...new Set<Platform>(["instagram", "tiktok", ...platforms])],
    })
    .where(eq(channel.id, id));
  await db()
    .insert(account)
    .values(
      platforms.map((platform) => ({
        channelId: id,
        platform,
        externalId: "1",
        name: "Dev",
        sealed: "x",
        state,
        connectedAt: new Date(),
        checkedAt: new Date(),
      })),
    );
}
const HOURS: PostingHours = {
  hours: [{ time: "18:00", days: WEEK }],
  timeZone: "Europe/Paris",
  before: "yes",
  noticeHours: 4,
  lateHours: 3,
};
const http = async (
  method: "GET" | "PUT" | "POST" | "PATCH",
  url: string,
  payload?: object,
) => {
  const r = await app.inject({ method, url, ...(payload && { payload }) });
  return { status: r.statusCode, body: r.json() };
};
async function setHours(change: object = {}, id = channelId) {
  const r = await http("PUT", `/api/channels/${id}/posting`, {
    ...HOURS,
    ...change,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return PostingOverview.parse(r.body);
}
/** The next hours of the channel, as the rule says, whoever has them. */
const nextHours = (n: number) =>
  hoursBetween(HOURS, Date.now() + 20 * MINUTE, Date.now() + 40 * DAY)
    .slice(0, n)
    .map((ms) => new Date(ms).toISOString());

/** A video whose last step has just been approved. `finish` makes it done. */
async function almost(
  title: string,
  { id = channelId, durationMs = 40_000, title_ = title } = {},
) {
  const [v] = await db()
    .insert(video)
    .values({ channelId: id, title, topic: { type: "text", text: title } })
    .returning();
  await db()
    .insert(asset)
    .values({
      kind: "final",
      objectKey: `60d/${randomUUID()}`,
      ttlClass: "60d",
      bytes: 1,
      sha256: "a".repeat(64),
      mime: "video/mp4",
      videoId: v!.id,
    });
  await db()
    .insert(step)
    .values(
      STEP_KINDS.map((kind) => ({
        videoId: v!.id,
        kind,
        version: 1,
        status: "approved" as const,
        output:
          kind === "final"
            ? { durationMs }
            : kind === "publish_pack"
              ? pack(title_)
              : null,
      })),
    );
  return v!.id;
}
const pack = (title: string) => ({
  coverTitle: "One",
  posts: {
    instagram: { caption: "Park it." },
    facebook: { text: "Park it." },
    tiktok: { caption: "Park it" },
    youtube_shorts: { title, description: "Park it." },
  },
  hashtags: ["#git", "#devtips", "#terminal"],
  ctaKeyword: null,
  coverAssetId: randomUUID(),
  zipAssetId: randomUUID(),
});
const finish = (id: string) =>
  db().transaction((tx) => pipeline.advance(tx, id));
async function finished(title: string, more?: Parameters<typeof almost>[1]) {
  const id = await almost(title, more);
  expect((await finish(id)).done).toBe(true);
  return id;
}
const postsOf = async (id: string) =>
  (await db().select().from(post).where(eq(post.videoId, id)))
    .map((p) => ({ ...p, at: p.plannedAt.toISOString() }))
    .sort((a, b) => a.platform.localeCompare(b.platform));
const brief = async (id: string) =>
  (await postsOf(id)).map((p) => [p.platform, p.state, p.at]);
const calendar = async () =>
  Calendar.parse(
    (
      await http(
        "GET",
        `/api/calendar?${new URLSearchParams({
          from: new Date(Date.now() - DAY).toISOString(),
          to: new Date(Date.now() + 9 * DAY).toISOString(),
        })}`,
      )
    ).body,
  );
const plan = (id: string, platforms: Platform[], plannedAt: string | null) =>
  http("PUT", `/api/videos/${id}/posts`, { platforms, plannedAt });
const act = (id: string, action: string, platforms: Platform[]) =>
  http("POST", `/api/videos/${id}/posts`, { action, platforms });
const reasonOf = async (id: string) => {
  const r = (await calendar()).ready.find((v) => v.videoId === id);
  return r && [r.reason, r.obstacle?.platform ?? null, r.platforms];
};

describe("a finished video", () => {
  test("takes the next free hour: by the Studio where there is an account, else by hand", async () => {
    await connect(["instagram", "youtube_shorts"]);
    await setHours();
    const [first, second] = nextHours(2);
    const one = await finished("One");
    const two = await finished("Two");
    expect(await brief(one)).toEqual([
      ["instagram", "planned", first],
      ["tiktok", "hand", first],
      ["youtube_shorts", "planned", first],
    ]);
    expect((await brief(two)).map((p) => p[2])).toEqual([
      second,
      second,
      second,
    ]);
    expect((await postsOf(one))[0]!.story).toMatchObject([
      { what: "planned", hour: first },
    ]);
    const events = await db()
      .select()
      .from(event)
      .where(eq(event.videoId, one));
    expect(events.map((e) => [e.type, e.actor])).toEqual([
      ["video_done", "system"],
      ["post_planned", "system"],
    ]);
    const { free, ready } = await calendar();
    expect(ready).toEqual([]);
    expect(free.map((f) => f.at)).not.toContain(first);
    expect(free[0]!.at).toBe(nextHours(3)[2]);
  });

  test("two at the same moment never take the same hour", async () => {
    await connect(["instagram"]);
    await setHours();
    const ids = [];
    for (let i = 0; i < 8; i += 1) ids.push(await almost(`Video ${i}`));
    const done = await Promise.all(ids.map(finish));
    expect(done.every((d) => d.done)).toBe(true);
    const hours = await Promise.all(
      ids.map(async (id) => (await postsOf(id))[0]!.at),
    );
    expect([...hours].sort()).toEqual(nextHours(8));
  });

  test("a video that ends while another holds the hours waits for it", async () => {
    await connect(["instagram"]);
    await setHours();
    const [a, b] = [await almost("A"), await almost("B")];
    let second: Promise<unknown> | undefined;
    let over = false;
    await db().transaction(async (tx) => {
      await pipeline.advance(tx, a);
      second = finish(b).then(() => (over = true));
      await new Promise((r) => setTimeout(r, 300));
      // Neither done nor on an hour it would have to give back.
      expect(over).toBe(false);
    });
    await second;
    expect((await postsOf(a))[0]!.at).toBe(nextHours(2)[0]);
    expect((await postsOf(b))[0]!.at).toBe(nextHours(2)[1]);
  });

  test("the database refuses two on one hour, whoever writes them", async () => {
    const [a, b] = [await almost("A"), await almost("B")];
    const row = (videoId: string, state: "planned" | "hand" | "stopped") => ({
      videoId,
      channelId,
      platform: "instagram" as const,
      plannedAt: new Date(Date.UTC(2027, 0, 6, 17)),
      state,
    });
    await db().insert(post).values(row(a, "planned"));
    await expect(db().insert(post).values(row(b, "planned"))).rejects.toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({ constraint: "post_hour_once" }),
      }),
    );
    await db().insert(post).values(row(b, "stopped"));
  });

  test("FR-PO-3: connecting TikTok affects new videos only, even after moving the old one", async () => {
    await setHours();
    await connect(["instagram"]);
    const one = await finished("One");
    await connect(["tiktok"]);
    expect((await goingOf(db(), [one])).get(one)).toMatchObject({
      studio: ["instagram"],
      hand: ["tiktok"],
    });
    const [first, second] = nextHours(2);
    await plan(one, ["tiktok"], second!);
    expect(await brief(one)).toEqual([
      ["instagram", "planned", first],
      ["tiktok", "hand", second],
    ]);
    const two = await finished("Two");
    expect(await postsOf(two)).toContainEqual(
      expect.objectContaining({ platform: "tiktok", state: "planned" }),
    );
  });
  test("without an account nothing is planned, until the owner asks", async () => {
    await setHours();
    const id = await finished("One");
    expect(await brief(id)).toEqual([]);
    expect(await reasonOf(id)).toEqual([
      "no_account",
      null,
      ["instagram", "tiktok"],
    ]);
    const r = await act(id, "next", ["instagram", "tiktok"]);
    expect(CalendarPost.array().parse(r.body)).toMatchObject([
      { platform: "instagram", state: "hand", plannedAt: nextHours(1)[0] },
      { platform: "tiktok", state: "hand" },
    ]);
    // Planned by hand, it has the hour too.
    expect((await calendar()).free[0]!.at).toBe(nextHours(2)[1]);
  });

  test("without hours, or with none free in four weeks, it waits and says why", async () => {
    await connect(["instagram"]);
    const none = await finished("None");
    expect(await reasonOf(none)).toEqual([
      "no_hours",
      null,
      ["instagram", "tiktok"],
    ]);
    expect((await act(none, "next", ["instagram"])).body.error).toContain(
      "no posting hours",
    );
    const day = new Date(Date.now() + 2 * DAY).getUTCDay() || 7;
    await setHours({
      hours: [{ time: "12:00", days: [day] }],
      timeZone: "UTC",
    });
    // Setting hours plans nothing that waits: the owner does.
    expect(await reasonOf(none)).toMatchObject([
      "free",
      null,
      expect.anything(),
    ]);
    for (let i = 0; i < 4; i += 1)
      expect(await brief(await finished(`Week ${i}`))).toHaveLength(2);
    expect(await brief(await finished("Fifth"))).toEqual([]);
    expect((await reasonOf(none))![0]).toBe("full");
    expect((await act(none, "next", ["instagram"])).body.error).toContain(
      "no free hour in the next 4 weeks",
    );
  });

  test("one platform that cannot take it is left out; when none can, it waits", async () => {
    await connect(["facebook", "youtube_shorts"]);
    await setHours();
    const long = await finished("Long", { durationMs: 94_000 });
    expect((await brief(long)).map((p) => p.slice(0, 2))).toEqual([
      ["instagram", "hand"],
      ["tiktok", "hand"],
      ["youtube_shorts", "planned"],
    ]);
    expect(
      (await plan(long, ["facebook"], nextHours(3)[2]!)).body.error,
    ).toMatch(/^Facebook.* cannot take this video yet/);
    const both = await finished("Both", {
      durationMs: 94_000,
      title_: "x".repeat(101),
    });
    expect(await brief(both)).toEqual([]);
    expect(await reasonOf(both)).toEqual([
      "blocked",
      "facebook",
      ["instagram", "tiktok"],
    ]);
  });

  test("a sign-in that is needed keeps the video waiting", async () => {
    await connect(["instagram"], channelId, "sign_in");
    await setHours();
    const id = await finished("One");
    const [ready] = (await calendar()).ready;
    expect(ready).toMatchObject({
      videoId: id,
      reason: "blocked",
      obstacle: {
        platform: "instagram",
        what: { type: "account", state: "sign_in" },
      },
    });
  });

  test("not of an archived channel, nor a rejected video", async () => {
    await connect(["instagram"]);
    await setHours();
    const rejected = await almost("Rejected");
    await db()
      .update(video)
      .set({ status: "rejected" })
      .where(eq(video.id, rejected));
    expect((await finish(rejected)).done).toBe(false);
    expect(await brief(rejected)).toEqual([]);
    await db().update(channel).set({ archivedAt: new Date() });
    const id = await finished("One");
    expect(await brief(id)).toEqual([]);
    expect((await calendar()).free).toEqual([]);
  });

  test("a pack made again after the planning keeps the hour, and shows what is wrong now", async () => {
    await connect(["youtube_shorts"]);
    await setHours();
    const id = await finished("One");
    const before = await brief(id);
    await db()
      .insert(step)
      .values({
        videoId: id,
        kind: "publish_pack",
        version: 2,
        status: "approved",
        output: pack("x".repeat(103)),
      });
    expect((await finish(id)).done).toBe(false);
    expect(await brief(id)).toEqual(before);
    const youtube = (await calendar()).posts.find(
      (p) => p.platform === "youtube_shorts",
    );
    expect(youtube!.obstacle).toEqual({
      type: "too_long",
      field: "title",
      over: 3,
    });
    // It can still move, with what is in its way.
    expect((await plan(id, ["youtube_shorts"], nextHours(4)[3]!)).status).toBe(
      200,
    );
  });
});

describe("the owner", () => {
  let one: string;
  let two: string;
  beforeEach(async () => {
    await connect(["instagram"]);
    await setHours();
    one = await finished("One");
    two = await finished("Two");
  });
  const studio: Platform[] = ["instagram"];
  const at = async (id: string) =>
    (await postsOf(id)).find((p) => p.platform === "instagram")!;

  test("moves a video to a free hour or a time of its own, never onto another", async () => {
    const [first, second, third] = nextHours(3);
    expect(await plan(two, studio, first!)).toMatchObject({
      status: 409,
      body: { error: "“One” has this hour already. Choose another one." },
    });
    expect((await at(two)).at).toBe(second);
    expect((await plan(two, studio, third!)).status).toBe(200);
    expect((await at(two)).story.map((l) => l.what)).toEqual([
      "planned",
      "moved",
    ]);
    // The post by hand stays where it was; the Studio's hour is not free yet.
    expect((await postsOf(two))[1]).toMatchObject({
      platform: "tiktok",
      at: second,
    });
    await plan(two, ["tiktok"], null);
    expect((await calendar()).free[0]!.at).toBe(second);
    const past = await plan(
      two,
      studio,
      new Date(Date.now() - MINUTE).toISOString(),
    );
    expect(past.body.error).toContain("This hour has passed");
  });

  test("two moves onto one hour at the same moment: one gets it", async () => {
    const third = nextHours(3)[2]!;
    const both = await Promise.all(
      [one, two].map((id) => plan(id, studio, third)),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  test("says yes, stops it, and lets it go out after all", async () => {
    const [first] = nextHours(1);
    expect((await act(one, "approve", studio)).status).toBe(200);
    expect((await at(one)).approvedAt).not.toBeNull();
    await act(one, "stop", studio);
    expect(await at(one)).toMatchObject({ state: "stopped", approvedAt: null });
    expect((await act(one, "approve", studio)).status).toBe(409);
    await act(one, "resume", studio);
    expect(await at(one)).toMatchObject({ state: "planned", at: first });
    expect((await at(one)).story.map((l) => l.what)).toEqual([
      "planned",
      "approved",
      "stopped",
      "resumed",
    ]);
  });

  test("a stopped video gives its hour back, and takes the next one if that is gone", async () => {
    const [first, , third] = nextHours(3);
    await act(one, "stop", studio);
    await plan(one, ["tiktok"], null);
    expect((await calendar()).free[0]!.at).toBe(first);
    expect((await plan(two, studio, first!)).status).toBe(200);
    // Two's own post by hand still has the second hour.
    expect((await act(one, "resume", studio)).status).toBe(200);
    expect((await at(one)).at).toBe(third);
  });

  test("a video whose hour is long gone wants another one", async () => {
    const [, , third] = nextHours(3);
    await db()
      .update(post)
      .set({ plannedAt: new Date(Date.now() - 4 * 60 * MINUTE) })
      .where(and(eq(post.videoId, one), eq(post.platform, "instagram")));
    expect((await act(one, "approve", studio)).body.error).toContain(
      "Its hour has passed",
    );
    expect((await act(one, "next", studio)).status).toBe(200);
    // The first hour is still that of its post by hand.
    expect((await at(one)).at).toBe(third);
  });

  test("changed hours leave planned videos where they are", async () => {
    const before = [await brief(one), await brief(two)];
    const now = await setHours({ hours: [{ time: "07:15", days: WEEK }] });
    expect([await brief(one), await brief(two)]).toEqual(before);
    expect(now.channels[0]).toMatchObject({
      planned: 2,
      accounts: ["instagram"],
    });
    expect(now.channels[0]!.next).toHaveLength(3);
  });

  test("pauses a channel and stops everything at once; nothing loses its hour", async () => {
    const other = await newChannel("other");
    const paused = await http("PUT", `/api/channels/${channelId}/posting`, {
      paused: true,
    });
    const of = (body: unknown, id: string) =>
      PostingOverview.parse(body).channels.find((c) => c.channelId === id)!;
    expect(of(paused.body, channelId)).toMatchObject({
      paused: true,
      hours: HOURS.hours,
      before: "yes",
    });
    expect(of(paused.body, other).paused).toBe(false);
    const before = await brief(one);
    const stopped = await http("PUT", "/api/posting", { stopped: true });
    expect(PostingOverview.parse(stopped.body).stopped).toBe(true);
    expect(await brief(one)).toEqual(before);
    // A finished video still gets its hour.
    expect(await brief(await finished("Three"))).toHaveLength(2);
    // Its end names the Stop the owner saw, and this route cannot.
    const old = await http("PUT", "/api/posting", { stopped: false });
    expect([old.status, old.body.error]).toEqual([
      409,
      expect.stringContaining("Load the page again"),
    ]);
    expect((await http("GET", "/api/posting")).body.stopped).toBe(true);
    await http("PUT", "/api/autopilot/stop", { stopped: false, shown: null });
    expect((await http("GET", "/api/posting")).body.stopped).toBe(false);
  });

  test("what is being published right now does not move", async () => {
    await db()
      .update(post)
      .set({ state: "sending", remote: "ready", doing: "publish" })
      .where(and(eq(post.videoId, one), eq(post.platform, "instagram")));
    expect(await plan(one, studio, nextHours(4)[3]!)).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("Look first") },
    });
    // Nobody can tell whether this one is online: moving it could post it twice.
    await db()
      .update(post)
      .set({ state: "ask", problem: "unsure", remote: null, doing: null })
      .where(and(eq(post.videoId, one), eq(post.platform, "instagram")));
    expect((await act(one, "next", studio)).body.error).toContain(
      "Look first whether it is online on Instagram",
    );
  });

  test("ticks it as posted by hand, which its story keeps", async () => {
    await http("PATCH", `/api/videos/${one}/posts/instagram`, { posted: true });
    expect((await at(one)).story.at(-1)).toMatchObject({
      what: "posted_by_hand",
    });
    await http("PATCH", `/api/videos/${one}/posts/tiktok`, { posted: true });
    expect((await postsOf(one))[1]!.story.at(-1)).toMatchObject({
      what: "planned",
    });
  });

  test("takes it off, and it says so; the reminder is for posts by hand only", async () => {
    await db()
      .update(post)
      .set({ plannedAt: sql`${post.plannedAt} - interval '30 days'` });
    const sent: string[] = [];
    await new PostReminders(db(), async (t) => !!sent.push(t), "http://x", {
      warn: () => undefined,
    }).run();
    expect(sent).toHaveLength(2);
    expect(sent.join()).toContain("TikTok");
    expect(sent.join()).not.toContain("Instagram");
    await plan(one, ["instagram", "tiktok"], null);
    expect((await reasonOf(one))![0]).toBe("taken_off");
  });

  test("an account that goes takes no hour with it: a disconnection and a new video at once", async () => {
    const three = await almost("Three");
    const connections = new Connections(db());
    const [gone] = await Promise.allSettled([
      connections.change(channelId, {
        action: "disconnect",
        platform: "instagram",
        planned: 2,
        keep: true,
      }),
      finish(three),
    ]);
    // Either order is right; a post of the Studio without an account is not.
    const left = await db().select().from(account);
    const planned = await db()
      .select()
      .from(post)
      .where(inArray(post.state, ["planned"]));
    expect(left.length === 0).toBe(gone!.status === "fulfilled");
    if (left.length === 0) expect(planned).toEqual([]);
    else expect(planned).toHaveLength(3);
  });
});

test("the settings are refused when they make no sense, or the channel is archived", async () => {
  const put = (change: object) =>
    http("PUT", `/api/channels/${channelId}/posting`, change);
  for (const wrong of [
    { ...HOURS, timeZone: "Mars/Base" },
    { ...HOURS, hours: [{ time: "25:00", days: [1] }] },
    { ...HOURS, hours: [{ time: "18:00", days: [] }] },
    { ...HOURS, before: "maybe" },
    { paused: true, hours: [] },
  ])
    expect((await put(wrong)).status).toBe(422);
  expect(
    (
      await http("PUT", `/api/channels/${randomUUID()}/posting`, {
        paused: true,
      })
    ).status,
  ).toBe(404);
  await db().update(channel).set({ archivedAt: new Date() });
  expect((await put({ paused: true })).status).toBe(409);
  expect(await db().select().from(channelPosting)).toEqual([]);
  expect((await http("GET", "/api/posting")).body.channels[0].next).toEqual([]);
});
