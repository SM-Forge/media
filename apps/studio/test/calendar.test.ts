import { randomUUID } from "node:crypto";
import {
  Calendar,
  CalendarPost,
  EventPage,
  Notifications as Centre,
  PostUpdate,
  type Platform,
} from "@media/schema";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel, post, video } from "../src/db/schema.js";
import { buildServer, PostReminders, type Sender } from "../src/index.js";
import { REMINDER_CRON } from "../src/calendar/reminders.js";
import { JobQueue } from "../src/jobs/queue.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-10 (PRD FR-CA-1 to FR-CA-3): a finished video is planned, moved, removed
// and marked as posted per platform, and a due post is said once.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const STUDIO = "http://localhost:8080";
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;

beforeEach(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: db() });
  const [c] = await db().insert(channel).values(channelInput()).returning();
  channelId = c!.id;
}, 60_000);
afterEach(async () => {
  await app?.close();
  await fresh?.drop();
});

async function finished(title: string, stored = true): Promise<string> {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title,
      topic: { type: "text", text: title },
      status: "done",
    })
    .returning();
  if (stored)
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
  return v!.id;
}
const call = async (method: "PUT" | "PATCH", url: string, payload: object) => {
  const r = await app.inject({ method, url, payload });
  return { status: r.statusCode, body: r.json() };
};
const plan = (id: string, platforms: Platform[], plannedAt: string | null) =>
  call("PUT", `/api/videos/${id}/posts`, { platforms, plannedAt });
const mark = (id: string, platform: string, change: object) =>
  call("PATCH", `/api/videos/${id}/posts/${platform}`, change);
async function calendar(from = at(-DAY), to = at(DAY), videoId?: string) {
  const query = new URLSearchParams({
    from,
    to,
    ...(videoId ? { videoId } : {}),
  });
  const r = await app.inject({ url: `/api/calendar?${query}` });
  expect(r.statusCode, r.body).toBe(200);
  return Calendar.parse(r.json());
}
const events = async () =>
  EventPage.parse((await app.inject({ url: "/api/events" })).json()).events;
const centre = async () =>
  Centre.parse((await app.inject({ url: "/api/notifications" })).json());

/** A Studio that has just started, with what Telegram got from it. */
function studio(answer: () => boolean | Promise<boolean> = () => true) {
  const sent: string[] = [];
  const warnings: object[] = [];
  const send: Sender = async (text) => {
    const ok = await answer();
    if (ok) sent.push(text);
    return ok;
  };
  const reminders = new PostReminders(db(), send, STUDIO, {
    warn: (fields) => warnings.push(fields),
  });
  return { sent, warnings, run: () => reminders.run() };
}
/** Time passes: what was planned for later is due. */
const comes = (id: string) =>
  db()
    .update(post)
    .set({ plannedAt: sql`${post.plannedAt} - interval '2 hours'` })
    .where(eq(post.videoId, id));

describe("the plan (FR-CA-1)", () => {
  test("a finished video is planned per platform, moved and taken off", async () => {
    const id = await finished("Git stash");
    expect((await calendar()).ready.map((v) => v.title)).toEqual(["Git stash"]);

    const evening = at(3 * 60 * MINUTE);
    const both = await plan(id, ["tiktok", "instagram", "tiktok"], evening);
    expect(both.status).toBe(200);
    expect(CalendarPost.array().parse(both.body)).toEqual(
      (["instagram", "tiktok"] as const).map((platform) => ({
        videoId: id,
        channelId,
        title: "Git stash",
        thumbnailAssetId: null,
        platform,
        plannedAt: evening,
        postedAt: null,
        link: null,
        state: "hand",
        approvedAt: null,
        obstacle: null,
        problem: null,
        stuck: false,
        left: null,
      })),
    );
    expect((await calendar()).ready).toEqual([]);

    // One platform at its own time, in another week.
    const later = at(20 * DAY);
    await plan(id, ["tiktok"], later);
    const { posts } = await calendar();
    expect(posts.map((p) => [p.platform, p.plannedAt])).toEqual([
      ["instagram", evening],
      ["tiktok", later],
    ]);
    // The same time again changes nothing, and is no event.
    await plan(id, ["tiktok"], later);

    await plan(id, ["instagram"], null);
    expect((await calendar()).posts).toEqual([]);
    expect((await calendar(undefined, undefined, id)).posts).toHaveLength(1);
    await plan(id, ["tiktok"], null);
    // Taking off what is not there is no error, and no event.
    expect((await plan(id, ["tiktok"], null)).body).toEqual([]);
    expect((await calendar()).ready.map((v) => v.videoId)).toEqual([id]);
    expect((await events()).map((e) => [e.type, e.data])).toEqual([
      ["post_removed", { platforms: ["tiktok"] }],
      ["post_removed", { platforms: ["instagram"] }],
      ["post_moved", { platforms: ["tiktok"], plannedAt: later }],
      [
        "post_planned",
        { platforms: ["tiktok", "instagram"], plannedAt: evening },
      ],
    ]);
  });

  test("only a finished video, on its channel's platforms", async () => {
    const id = await finished("Git stash");
    expect(await plan(id, ["youtube_shorts"], at(DAY))).toMatchObject({
      status: 422,
      body: { error: "the channel does not post on YouTube Shorts" },
    });
    expect((await plan(randomUUID(), ["tiktok"], at(DAY))).status).toBe(404);
    await db().update(video).set({ status: "in_progress" });
    expect(await plan(id, ["tiktok"], at(DAY))).toMatchObject({
      status: 409,
      body: { error: "only a finished video can be planned" },
    });
    for (const body of [{}, { platforms: [], plannedAt: null }])
      expect((await call("PUT", `/api/videos/${id}/posts`, body)).status).toBe(
        422,
      );
    expect(
      (await app.inject({ url: "/api/calendar?from=now" })).statusCode,
    ).toBe(422);
  });

  test("a video with no file left, or of an archived channel, is not offered", async () => {
    await finished("Expired", false);
    await finished("Here");
    expect((await calendar()).ready.map((v) => v.title)).toEqual(["Here"]);
    await db().update(channel).set({ archivedAt: new Date() });
    expect((await calendar()).ready).toEqual([]);
  });

  test("a post still to do from an earlier week stays in the answer", async () => {
    const id = await finished("Late");
    await plan(id, ["instagram"], at(-30 * DAY));
    expect((await calendar()).posts.map((p) => p.title)).toEqual(["Late"]);
    await mark(id, "instagram", { posted: true });
    expect((await calendar()).posts).toEqual([]);
  });
});

describe("an archived channel", () => {
  test("shows only what is out, plans nothing new, and gets its plan back when restored", async () => {
    const id = await finished("Git stash");
    const evening = at(3 * 60 * MINUTE);
    await plan(id, ["instagram", "tiktok"], evening);
    await mark(id, "tiktok", { posted: true });
    const shown = async (videoId?: string) =>
      (await calendar(undefined, undefined, videoId)).posts.map(
        (p) => p.platform,
      );
    const archive = (archivedAt: Date | null) =>
      db().update(channel).set({ archivedAt }).where(eq(channel.id, channelId));
    await archive(new Date());
    expect(await shown()).toEqual(["tiktok"]);
    // Asked for by its own link, a video shows all of it.
    expect(await shown(id)).toEqual(["instagram", "tiktok"]);
    expect(await plan(id, ["instagram"], at(DAY))).toMatchObject({
      status: 409,
      body: { error: "the channel is archived: restore it first" },
    });
    await archive(null);
    expect(await shown()).toEqual(["instagram", "tiktok"]);
    // What is planned can be taken off all the same.
    await archive(new Date());
    expect((await plan(id, ["instagram"], null)).status).toBe(200);
  });
});

describe("what was posted (FR-CA-3)", () => {
  test("a post is marked as published, with an optional link, and back", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram", "tiktok"], at(DAY));
    expect((await mark(id, "instagram", { link: "a.com/b" })).status).toBe(409);
    const out = await mark(id, "instagram", { posted: true });
    expect(out.body[0].postedAt).not.toBeNull();
    expect(out.body[1].postedAt).toBeNull();
    const linked = await mark(id, "instagram", {
      link: " instagram.com/reel/abc ",
    });
    expect(linked.body[0]).toMatchObject({
      postedAt: out.body[0].postedAt,
      link: "https://instagram.com/reel/abc",
    });

    // What is out does not move, until the owner says it is not out.
    expect(await plan(id, ["instagram"], at(2 * DAY))).toMatchObject({
      status: 409,
      body: { error: "the video is already posted on Instagram" },
    });
    expect((await plan(id, ["instagram"], null)).status).toBe(409);
    const back = await mark(id, "instagram", { posted: false });
    expect(back.body[0]).toMatchObject({ postedAt: null, link: null });
    expect((await plan(id, ["instagram"], null)).status).toBe(200);

    expect((await mark(id, "youtube_shorts", { posted: true })).status).toBe(
      404,
    );
    expect((await mark(id, "myspace", { posted: true })).status).toBe(422);
    expect((await mark(id, "tiktok", {})).status).toBe(422);
    expect(
      (await events())
        .filter((e) => e.type === "post_published")
        .map((e) => e.data),
    ).toEqual([
      { platforms: ["instagram"], on: false },
      { platforms: ["instagram"], on: true },
    ]);
  });

  test("marking a post waits for the video before it takes the post, as planning does", async () => {
    const id = await finished("Git bisect");
    await plan(id, ["tiktok"], at(DAY));
    let marked: ReturnType<typeof mark> | undefined;
    await db().transaction(async (tx) => {
      await tx.select().from(video).where(eq(video.id, id)).for("update");
      marked = mark(id, "tiktok", { posted: true });
      await vi.waitUntil(
        async () =>
          (
            await db().execute(
              sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            )
          ).rows.length > 0,
        { timeout: 5_000, interval: 20 },
      );
      await tx
        .select()
        .from(post)
        .where(eq(post.videoId, id))
        .for("update", { noWait: true });
    });
    expect((await marked!).status).toBe(200);
  });

  test("a link is a web address", () => {
    const link = (value: string) =>
      PostUpdate.safeParse({ link: value }).data?.link;
    expect(link("https://www.tiktok.com/@me/video/1")).toBe(
      "https://www.tiktok.com/@me/video/1",
    );
    for (const bad of [
      "javascript:alert(1)",
      "not a link",
      "",
      "mailto:a@b.co",
    ])
      expect(link(bad), bad).toBeUndefined();
  });
});

describe("the reminder (FR-CA-2)", () => {
  test("is sent once when the post is due, also after a restart", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram", "tiktok"], at(MINUTE));
    const first = studio();
    expect(await first.run()).toBe(0);
    expect((await centre()).unread).toBe(0);

    // The time comes while the Studio is off: the next one says it, once.
    await comes(id);
    const second = studio();
    expect(await second.run()).toBe(1);
    expect(second.sent).toEqual([
      `📅 Time to post: “Git stash” on Instagram, TikTok\n${STUDIO}/calendar?video=${id}`,
    ]);
    expect(await second.run()).toBe(0);
    const third = studio();
    expect(await third.run()).toBe(0);
    const { unread, events: news } = await centre();
    expect(unread).toBe(1);
    expect(news.map((e) => [e.type, e.data.platforms?.length])).toEqual([
      ["post_due", 2],
    ]);
  });

  test("two Studios at the same moment send it once", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram", "tiktok"], at(MINUTE));
    await comes(id);
    const slow = () =>
      new Promise<boolean>((done) => setTimeout(() => done(true), 100));
    const all = [studio(slow), studio(slow), studio(slow)];
    await Promise.all(all.map((s) => s.run()));
    expect(all.flatMap((s) => s.sent)).toHaveLength(1);
    expect((await centre()).unread).toBe(1);
  });

  // #245: the second Studio took TikTok, then each waited for the other's row.
  test("a Studio leaves the message another one is sending alone", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram", "tiktok"], at(MINUTE));
    await comes(id);
    expect(await studio(() => false).run()).toBe(0);
    const second = studio();
    await db().transaction(async (first) => {
      const take = (platform: Platform) =>
        first
          .select()
          .from(post)
          .where(and(eq(post.videoId, id), eq(post.platform, platform)))
          .for("update");
      await take("instagram");
      let over = false;
      const run = second.run().finally(() => (over = true));
      run.catch(() => {});
      // Until the second one is through, or waits for the first.
      await vi.waitUntil(
        async () => {
          const { rows } = await db().execute(
            sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          return over || rows.length > 0;
        },
        { timeout: 5_000, interval: 20 },
      );
      await take("tiktok");
      expect(await run).toBe(0);
    });
    expect(second.sent).toEqual([]);
    // The first one stopped before it sent: the next run says it, whole.
    expect(await second.run()).toBe(1);
    expect(second.sent).toEqual([
      `📅 Time to post: “Git stash” on Instagram, TikTok\n${STUDIO}/calendar?video=${id}`,
    ]);
  });

  // Who plans holds the video and wants its posts; the news held the posts and
  // wanted the video, so each waited for the other.
  test("a post is due while the owner changes the plan of its video", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram"], at(MINUTE));
    await comes(id);
    const { run, sent } = studio();
    let news: Promise<number> | undefined;
    await db().transaction(async (owner) => {
      await owner.select().from(video).where(eq(video.id, id)).for("update");
      news = run();
      news.catch(() => {});
      await vi.waitUntil(
        async () => {
          const { rows } = await db().execute(
            sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          return rows.length > 0;
        },
        { timeout: 5_000, interval: 20 },
      );
      await owner
        .update(post)
        .set({ plannedAt: new Date(Date.now() + DAY) })
        .where(eq(post.videoId, id));
    });
    // It was moved to tomorrow meanwhile: nothing is due.
    expect(await news).toBe(0);
    expect(sent).toEqual([]);
    expect((await centre()).unread).toBe(0);
  });

  test("an archived channel reminds of nothing; restored, its due post is said", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram"], at(MINUTE));
    await comes(id);
    const archive = (archivedAt: Date | null) =>
      db().update(channel).set({ archivedAt }).where(eq(channel.id, channelId));
    await archive(new Date());
    expect(await studio().run()).toBe(0);
    expect((await centre()).unread).toBe(0);
    await archive(null);
    expect(await studio().run()).toBe(1);
    expect((await centre()).unread).toBe(1);
  });

  test("a message Telegram did not take is tried again, for a day", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram"], at(MINUTE));
    await comes(id);
    const down = studio(() => false);
    expect(await down.run()).toBe(0);
    expect(down.warnings).toEqual([{ event: "post_due", videoId: id }]);
    expect(await studio().run()).toBe(1);

    await db()
      .update(post)
      .set({ remindedAt: null, noticedAt: new Date(Date.now() - 2 * DAY) });
    expect(await studio().run()).toBe(0);
    expect((await centre()).unread).toBe(1);
  });

  test("a post that moves is said again; one chosen in the past, posted or removed is not", async () => {
    const id = await finished("Git stash");
    await plan(id, ["instagram"], at(MINUTE));
    await comes(id);
    expect(await studio().run()).toBe(1);
    await plan(id, ["instagram"], at(MINUTE));
    expect((await centre()).unread).toBe(0);
    await comes(id);
    expect(await studio().run()).toBe(1);
    expect((await centre()).unread).toBe(1);
    await mark(id, "instagram", { posted: true });
    expect((await centre()).unread).toBe(0);

    await plan(id, ["tiktok"], at(-MINUTE));
    expect(await studio().run()).toBe(0);
    await plan(id, ["tiktok"], at(MINUTE));
    await comes(id);
    await plan(id, ["tiktok"], null);
    expect(await studio().run()).toBe(0);
  });

  test("the switch turns Telegram off, not the notification centre", async () => {
    const set = (postReminders: boolean) =>
      call("PUT", "/api/settings", { postReminders });
    expect((await set(false)).body).toMatchObject({
      postReminders: false,
      globalAuto: false,
    });
    const id = await finished("Git stash");
    await plan(id, ["instagram"], at(MINUTE));
    await comes(id);
    expect(await studio().run()).toBe(0);
    expect((await centre()).unread).toBe(1);
    // Turned on again, it does not send the old one.
    await set(true);
    await set(true);
    expect(await studio().run()).toBe(0);
    expect(
      (await events())
        .filter((e) => e.type === "post_reminders_changed")
        .map((e) => e.data.on),
    ).toEqual([true, false]);
  });

  test("runs every minute", async () => {
    const queue = new JobQueue(fresh.url);
    await queue.start();
    try {
      await queue.schedule("post-reminders", REMINDER_CRON, async () => {});
      expect(
        (await queue.boss.getSchedules()).map((s) => [s.name, s.cron]),
      ).toContainEqual(["post-reminders", "* * * * *"]);
    } finally {
      await queue.stop();
    }
  });
});
