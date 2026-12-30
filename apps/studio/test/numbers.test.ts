import { randomUUID } from "node:crypto";
import {
  ChannelNumbers,
  VideoNumbers,
  PostingPlatform,
  type PostNumbers,
} from "@media/schema";
import { and, eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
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
  asset,
  channel,
  post,
  postNumbers,
  postNumbersDay,
  video,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { place } from "../src/posting/accounts.js";
import { Numbers } from "../src/posting/numbers.js";
import {
  numbersOfChannel,
  numbersOfVideo,
} from "../src/posting/numbers-read.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";

// PRD FR-ST-1, ADR-M22: the numbers of the posts and the followers.

const DAY = 24 * HOUR;
const ALL = ["instagram", "facebook", "youtube_shorts"] as const;

let world: PostingWorld;
let numbers: Numbers;
beforeAll(async () => {
  world = await postingWorld();
}, 60_000);
afterAll(async () => {
  await world?.drop();
});
beforeEach(() => vi.setSystemTime(AT - HOUR));
afterEach(() => vi.restoreAllMocks());

const part = (p: PostingPlatform) => world.platforms.parts[p];
const reader = () =>
  new Numbers({ db: world.db, vault: world.vault, platforms: world.platforms });
/** How often its numbers were asked for. */
const asked = (p: PostingPlatform) =>
  part(p).calls.filter((c) => c === "numbers").length;
const row = async (platform: PostingPlatform, videoId = world.videoId) =>
  (
    await world.db
      .select()
      .from(postNumbers)
      .where(
        and(
          eq(postNumbers.videoId, videoId),
          eq(postNumbers.platform, platform),
        ),
      )
  )[0];
const days = (platform: PostingPlatform) =>
  world.db
    .select()
    .from(postNumbersDay)
    .where(eq(postNumbersDay.platform, platform))
    .orderBy(postNumbersDay.day);
const read = async (platform: PostingPlatform) =>
  (await numbersOfVideo(world.db, world.videoId)).find(
    (p) => p.platform === platform,
  )!;
/** That long after the hour of the post, the Studio reads. */
async function at(after: number) {
  vi.setSystemTime(AT + after);
  await numbers.run();
}
/** One video, sent by the Studio and online on these platforms. */
async function online(on: readonly PostingPlatform[]) {
  await world.begin(on);
  numbers = reader();
  const { sending } = world.studio();
  for (const minute of [-20, -4, 0, 1, 2]) {
    vi.setSystemTime(AT + minute * MINUTE);
    await sending.run();
    await world.work(sending);
  }
  for (const p of on) expect(part(p).online).toBe(1);
}
/** A post by the owner, with what they know of where it is. */
async function byHand(platform: PostingPlatform, link: string | null) {
  const videoId = await world.finished("By hand");
  await world.db.insert(post).values({
    videoId,
    platform,
    plannedAt: new Date(AT),
    postedAt: new Date(AT),
    link,
  });
  return videoId;
}
const answers = (platform: PostingPlatform, answer: Partial<PostNumbers>) =>
  vi.spyOn(part(platform), "numbers").mockResolvedValue({
    views: 10,
    likes: 1,
    comments: null,
    shares: null,
    saves: null,
    averageWatchMs: null,
    after3s: null,
    watching: null,
    final: false,
    ...answer,
  });

describe("what is stored", () => {
  test("each platform by itself, with null for what it does not tell", async () => {
    await online(ALL);
    await at(3 * HOUR);
    // Late there: not known yet, and it can still change.
    expect(await read("instagram")).toMatchObject({
      readAt: new Date(AT + 3 * HOUR).toISOString(),
      problem: null,
      numbers: { views: null, final: false },
    });
    await at(3 * DAY);
    expect((await read("instagram")).numbers).toMatchObject({
      saves: 10,
      after3s: 0.55,
      watching: null,
      final: true,
    });
    for (const p of ["facebook", "youtube_shorts"] as const)
      expect(await read(p)).toMatchObject({
        numbers: {
          views: 750,
          saves: null,
          after3s: null,
          watching: [1, 0.75, 0.6, 0.5, 0.45],
        },
        days: [{ views: 111 }, { views: 750, final: true }],
      });
  });

  test("the last reading of a day counts for it, and nothing given there gets lost", async () => {
    await online(["facebook"]);
    answers("facebook", { views: 5, likes: 2 });
    await at(HOUR);
    answers("facebook", { views: 7, likes: null });
    await at(3 * HOUR);
    expect(await days("facebook")).toMatchObject([
      { day: "2027-01-06", views: 7, likes: 2, at: new Date(AT + 3 * HOUR) },
    ]);
  });

  test("a number that stops coming stays, and says from when it is", async () => {
    await online(["facebook"]);
    answers("facebook", { views: 5, shares: 3 });
    await at(3 * HOUR);
    answers("facebook", { views: 6 });
    await at(30 * HOUR);
    expect(await read("facebook")).toMatchObject({
      readAt: new Date(AT + 30 * HOUR).toISOString(),
      numbers: { views: 6, shares: 3 },
      older: { shares: new Date(AT + 3 * HOUR).toISOString() },
      days: [{ shares: 3 }, { shares: null }],
    });
  });
});

test("the simulated TikTok is read as Buffer is: once a day, and for the last time after 30 days", async () => {
  await online(["tiktok"]);
  await at(HOUR + 5 * MINUTE);
  await at(5 * HOUR);
  expect(await read("tiktok")).toMatchObject({ problem: null, numbers: null });
  expect(asked("tiktok")).toBe(1);
  await at(DAY + 2 * HOUR);
  expect(await read("tiktok")).toMatchObject({
    numbers: { views: 500, saves: null, watching: null, final: false },
  });
  await at(31 * DAY);
  expect((await read("tiktok")).numbers).toMatchObject({ final: true });
  expect((await row("tiktok"))!.nextAt).toBeNull();
  part("tiktok").lose((await row("tiktok"))!.ref!);
  await world.db.update(postNumbers).set({ nextAt: new Date() });
  await at(32 * DAY);
  // Off the list by now: what was counted last stays, and nothing is wrong.
  expect(await read("tiktok")).toMatchObject({
    problem: null,
    numbers: { final: true },
  });
  expect(part("tiktok").calls).not.toContain("account");
  expect(await world.db.$count(accountFollowers)).toBe(0);
});

describe("a platform that does not answer as it should", () => {
  test.each([
    [
      "is away",
      () => part("facebook").next("numbers", "no_answer"),
      "no_answer",
    ],
    [
      "answers something else",
      () => void answers("facebook", { views: -1 }),
      "odd_answer",
    ],
    [
      "does not tell",
      () => part("facebook").next("numbers", "refused"),
      "refused",
    ],
    [
      "does not let the account read",
      () => part("facebook").next("numbers", "account_refused"),
      "account_refused",
    ],
  ])(
    "one that %s: the old numbers stay, with their time",
    async (_, breaks, problem) => {
      await online(["facebook"]);
      await at(3 * HOUR);
      const before = await read("facebook");
      breaks();
      await at(6 * HOUR);
      expect(await read("facebook")).toEqual({ ...before, problem });
      // The account can still post.
      expect(await world.db.select().from(account)).toMatchObject([
        { state: "connected" },
      ]);
      // Not at once again; and once it answers, all is as before.
      const calls = asked("facebook");
      await at(6 * HOUR + 10 * MINUTE);
      expect(asked("facebook")).toBe(calls);
      vi.restoreAllMocks();
      await at(31 * HOUR);
      expect(await read("facebook")).toMatchObject({
        problem: null,
        readAt: new Date(AT + 31 * HOUR).toISOString(),
      });
    },
  );

  test("silent, it is asked once in a run, and the others go on", async () => {
    await online(["facebook", "youtube_shorts"]);
    await byHand("facebook", "https://simulated.invalid/facebook/other");
    part("facebook").next("numbers", "no_answer");
    part("facebook").next("find", "no_answer");
    const calls = part("facebook").calls.length;
    await at(3 * HOUR);
    // The followers, and then the one that got lost.
    expect(part("facebook").calls.length).toBe(calls + 1);
    expect(asked("youtube_shorts")).toBe(1);
  });

  test("a limit is waited for, by everything that is read there", async () => {
    await online(["instagram", "facebook"]);
    await byHand("facebook", "https://simulated.invalid/facebook/other");
    part("facebook").next("numbers", "limit");
    part("facebook").next("find", "limit");
    await at(3 * HOUR);
    const calls = part("facebook").calls.length;
    await at(3 * HOUR + 50 * MINUTE);
    expect(part("facebook").calls.length).toBe(calls);
    expect(asked("instagram")).toBe(1);
    vi.restoreAllMocks();
    // The second one runs into the other limit, an hour later.
    await at(4 * HOUR + 10 * MINUTE);
    await at(5 * HOUR + 20 * MINUTE);
    expect((await read("facebook")).problem).toBeNull();
    expect(asked("facebook")).toBe(1);
  });

  test("a post that was deleted there keeps its numbers and is asked for less often", async () => {
    await online(["facebook"]);
    await at(3 * HOUR);
    const before = await read("facebook");
    part("facebook").lose((await row("facebook"))!.ref!);
    await at(6 * HOUR);
    expect(await read("facebook")).toEqual({ ...before, problem: "gone" });
    const calls = part("facebook").calls.length;
    await at(29 * HOUR);
    // Only the followers of the new day.
    expect(part("facebook").calls.length).toBe(calls + 1);
  });
});

describe("the account", () => {
  test("wants a new sign-in: nothing more is asked, then it catches up once", async () => {
    await online(["facebook"]);
    await at(3 * HOUR);
    const before = await read("facebook");
    part("facebook").signOut();
    await at(6 * HOUR);
    expect(await read("facebook")).toEqual({ ...before, problem: "sign_in" });
    const calls = part("facebook").calls.length;
    await at(9 * DAY);
    expect(part("facebook").calls.length).toBe(calls);
    const [a] = await world.db.select().from(account);
    await world.db.update(account).set({
      state: "connected",
      sealed: world.vault.seal(
        part("facebook").newAccount().secret,
        place(a!.id),
      ),
    });
    await at(9 * DAY + 10 * MINUTE);
    await at(9 * DAY + 20 * MINUTE);
    expect(asked("facebook")).toBe(2);
    expect(await days("facebook")).toHaveLength(2);
  });

  test("disconnected, all stays; back again it goes on; another one reads nothing of it", async () => {
    await online(["facebook"]);
    await at(3 * HOUR);
    const before = await read("facebook");
    await world.db.delete(account);
    await at(DAY);
    expect(await read("facebook")).toEqual({ ...before, problem: "off" });
    expect(await world.db.$count(accountFollowers)).toBe(1);

    await world.connect("facebook");
    await world.db.update(account).set({ externalId: "another" });
    await at(2 * DAY);
    expect(await read("facebook")).toEqual({
      ...before,
      problem: "other_account",
    });
    expect(asked("facebook")).toBe(1);
    // Its followers are its own.
    expect(
      (await numbersOfChannel(world.db, world.channelId)).accounts,
    ).toMatchObject([{ followers: [{ followers: 101 }] }]);
    expect(await world.db.$count(accountFollowers)).toBe(2);

    await world.db
      .update(account)
      .set({ externalId: part("facebook").newAccount().externalId });
    await at(3 * DAY);
    expect((await read("facebook")).problem).toBeNull();
    expect(await days("facebook")).toHaveLength(2);
  });

  test("sealed with a key that is gone, it is the owner's to sign in", async () => {
    await online(["facebook"]);
    await world.db.update(account).set({ sealed: "1:nothing" });
    await at(3 * HOUR);
    expect(asked("facebook")).toBe(0);
    expect(await world.db.select().from(account)).toMatchObject([
      { state: "sign_in" },
    ]);
  });

  test("its followers, once a day; not told is not zero; an odd answer is not stored", async () => {
    await online(["facebook"]);
    const account = vi.spyOn(part("facebook"), "account");
    const tells = (followers: number | null) =>
      account.mockResolvedValue({ name: "One", pictureUrl: null, followers });
    tells(7);
    await at(HOUR);
    await at(2 * HOUR);
    expect(account).toHaveBeenCalledTimes(1);
    tells(null);
    await at(DAY);
    tells(-1);
    await at(2 * DAY);
    tells(0);
    await at(4 * DAY);
    expect(
      (await numbersOfChannel(world.db, world.channelId)).accounts[0]!
        .followers,
    ).toEqual([
      { at: new Date(AT + HOUR).toISOString(), followers: 7 },
      { at: new Date(AT + DAY).toISOString(), followers: null },
      { at: new Date(AT + 4 * DAY).toISOString(), followers: 0 },
    ]);
  });

  test("an account that cannot be asked for its followers is asked the next day", async () => {
    await online(["facebook"]);
    part("facebook").next("account", "account_refused");
    await at(HOUR);
    await at(5 * HOUR);
    expect(await world.db.$count(accountFollowers)).toBe(0);
    await at(26 * HOUR);
    expect(await world.db.$count(accountFollowers)).toBe(1);
  });

  test("archived channels and accounts that are being disconnected are left alone", async () => {
    await online(["facebook"]);
    const calls = part("facebook").calls.length;
    await world.db.update(channel).set({ archivedAt: new Date() });
    await at(3 * HOUR);
    await world.db.update(channel).set({ archivedAt: null });
    await world.db.update(account).set({ closingAt: new Date() });
    await at(3 * HOUR + MINUTE);
    expect(part("facebook").calls.length).toBe(calls);
  });
});

describe("posting comes first", () => {
  test("around the hour of a post its platform is not asked, the others are", async () => {
    await online(["facebook", "youtube_shorts"]);
    const next = await world.finished("Next");
    await world.plan(["facebook"], AT + 3 * HOUR + 5 * MINUTE, next);
    const calls = part("facebook").calls.length;
    await at(3 * HOUR);
    expect(part("facebook").calls.length).toBe(calls);
    expect(asked("youtube_shorts")).toBe(1);
    // It waits for a limit of the platform.
    vi.setSystemTime(AT + 3 * HOUR + 30 * MINUTE);
    const which = eq(post.videoId, next);
    await world.db
      .update(post)
      .set({ retryAt: new Date(Date.now() + HOUR) })
      .where(which);
    await numbers.run();
    expect(part("facebook").calls.length).toBe(calls);
    await world.db
      .update(post)
      .set({ retryAt: null, doing: "publish" })
      .where(which);
    await numbers.run();
    expect(part("facebook").calls.length).toBe(calls);
    // One that nobody can send any more does not hold the numbers for ever.
    await at(28 * HOUR);
    expect(asked("facebook")).toBe(1);
  });
});

describe("a post by hand", () => {
  test("counts once its link is known and the account is connected", async () => {
    await online(["facebook"]);
    const link = (await world.row("facebook"))!.link!;
    await world.db.delete(post);
    const id = await byHand("facebook", null);
    await at(3 * HOUR);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { problem: "no_link", readAt: null, numbers: null, days: [] },
    ]);
    await world.db.update(post).set({ link });
    await at(4 * HOUR);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { problem: null, numbers: { views: 142 } },
    ]);
    // Found once, it is not looked for again.
    await at(7 * HOUR);
    expect(part("facebook").calls.filter((c) => c === "find")).toHaveLength(1);
    // Posting is not told of it.
    expect((await world.row("facebook", id))!.remoteRef).toBeNull();
  });

  test("a link that is not of this account; the right one starts anew", async () => {
    await online(["facebook"]);
    const link = (await world.row("facebook"))!.link!;
    const id = await byHand("facebook", "https://example.org/else");
    await at(3 * HOUR);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { problem: "not_found", numbers: null },
    ]);
    const which = eq(post.videoId, id);
    await world.db.update(post).set({ link }).where(which);
    await at(3 * HOUR + 10 * MINUTE);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { problem: null, days: [{}] },
    ]);
    // Another post from now on: what was read is not of this one.
    await world.db
      .update(post)
      .set({ link: "https://example.org/other" })
      .where(which);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { numbers: null, days: [] },
    ]);
    await at(3 * HOUR + 20 * MINUTE);
    expect(await numbersOfVideo(world.db, id)).toMatchObject([
      { problem: "not_found", numbers: null, days: [] },
    ]);
  });

  test("on TikTok, or not out after all, it has no numbers", async () => {
    await online(["facebook"]);
    await at(3 * HOUR);
    await world.db.update(post).set({ postedAt: null, link: null });
    await world.db.insert(post).values({
      videoId: world.videoId,
      platform: "tiktok",
      plannedAt: new Date(AT),
      postedAt: new Date(AT),
    });
    await at(6 * HOUR);
    expect(await numbersOfVideo(world.db, world.videoId)).toEqual([]);
    expect(asked("facebook")).toBe(1);
  });
});

describe("runs", () => {
  test("two at once ask once and store once", async () => {
    await online(ALL);
    vi.setSystemTime(AT + 3 * HOUR);
    await Promise.all([reader().run(), reader().run(), reader().run()]);
    for (const p of ALL) {
      expect(asked(p)).toBe(1);
      expect(await days(p)).toHaveLength(1);
    }
    expect(await world.db.$count(accountFollowers)).toBe(3);
  });

  test("no lock is held while a platform is asked", async () => {
    await online(["facebook"]);
    const free: string[] = [];
    part("facebook").on = async (call, when) => {
      if (when === "after") return;
      await world.db.transaction(async (tx) => {
        for (const table of [
          "video",
          "channel",
          "account",
          "post",
          "post_numbers",
        ])
          await tx.execute(
            sql`select 1 from ${sql.identifier(table)} for update nowait`,
          );
      });
      free.push(call);
    };
    await at(3 * HOUR);
    expect(free).toEqual(["account", "numbers"]);
  });

  test("an answer that comes after the sleep counts for nothing: another run has asked", async () => {
    await online(["facebook"]);
    let slept = false;
    part("facebook").on = async (call, when) => {
      if (call !== "numbers" || when !== "after" || slept) return;
      slept = true;
      await at(9 * HOUR);
      vi.setSystemTime(AT + 10 * HOUR);
    };
    await at(3 * HOUR);
    expect(asked("facebook")).toBe(2);
    expect((await row("facebook"))!.readAt).toEqual(new Date(AT + 9 * HOUR));
  });

  test("cut in the middle, it is asked again after some minutes", async () => {
    await online(["facebook"]);
    const cut = vi
      .spyOn(part("facebook"), "numbers")
      .mockReturnValue(new Promise(() => {}));
    vi.setSystemTime(AT + 3 * HOUR);
    void numbers.run();
    await vi.waitFor(() => expect(cut).toHaveBeenCalled());
    cut.mockRestore();
    numbers = reader();
    await at(3 * HOUR + MINUTE);
    expect(asked("facebook")).toBe(0);
    await at(3 * HOUR + 10 * MINUTE);
    expect(asked("facebook")).toBe(1);
  });

  test("after a week of sleep each post is read once, ten in a run", async () => {
    await online(["facebook"]);
    const link = (await world.row("facebook"))!.link!;
    for (let i = 0; i < 14; i += 1) await byHand("facebook", link);
    await at(7 * DAY);
    // The followers count too.
    expect(asked("facebook")).toBe(9);
    await at(7 * DAY + 10 * MINUTE);
    await at(7 * DAY + 20 * MINUTE);
    expect(asked("facebook")).toBe(15);
    expect(await days("facebook")).toHaveLength(15);
  });

  test("a database that fails says so in the log and does not stop the Studio", async () => {
    await online(["facebook"]);
    const warn = vi.fn();
    const broken = new Numbers({
      db: {
        delete: () => {
          throw new Error("away");
        },
      } as never,
      vault: world.vault,
      platforms: world.platforms,
      log: { warn },
    });
    await broken.run();
    expect(warn).toHaveBeenCalledTimes(PostingPlatform.options.length);
  });
});

describe("how long they stay", () => {
  test("the numbers outlive the film, and go with the video and the channel", async () => {
    await online(["facebook"]);
    await at(3 * HOUR);
    await world.db.delete(asset);
    await at(6 * HOUR);
    expect((await read("facebook")).numbers!.views).toBe(200);

    await world.db.delete(video);
    expect(await world.db.$count(postNumbers)).toBe(0);
    expect(await world.db.$count(postNumbersDay)).toBe(0);
    expect(await world.db.$count(accountFollowers)).toBe(1);
    await world.db.delete(channel);
    expect(await world.db.$count(accountFollowers)).toBe(0);
  });

  test("a video that is deleted during the call leaves nothing", async () => {
    await online(["facebook"]);
    part("facebook").on = async (call, when) => {
      if (call === "numbers" && when === "after") await world.db.delete(video);
    };
    await at(3 * HOUR);
    expect(await world.db.$count(postNumbersDay)).toBe(0);
  });

  test("a year of daily posts on three platforms stays small and quick to read", async () => {
    await online(ALL);
    // One video for a year, read whenever something is due.
    await numbers.run();
    let runs = 1;
    for (;;) {
      const { rows } = await world.db.execute<{ next: Date | string | null }>(
        sql`select min(next_at) as next from post_numbers`,
      );
      if (!rows[0]!.next) break;
      const next = new Date(rows[0]!.next).getTime();
      vi.setSystemTime(Math.max(next, Date.now() + MINUTE));
      await numbers.run();
      runs += 1;
    }
    expect(runs).toBeLessThan(70);
    const perVideo = await world.db.$count(postNumbersDay);
    expect(perVideo).toBeGreaterThan(130);
    expect(perVideo).toBeLessThanOrEqual(150);

    // The same for every day of a year, each at its age.
    await world.db.execute(sql`
      insert into video (id, channel_id, title, topic, status)
      select gen_random_uuid(), ${world.channelId}, 'Year ' || n, '{"type":"text","text":"One"}', 'done'
      from generate_series(1, 364) n`);
    await world.db.execute(sql`
      insert into post (video_id, platform, planned_at, posted_at, link)
      select v.id, p, now() - make_interval(days => split_part(v.title, ' ', 2)::int),
        now() - make_interval(days => split_part(v.title, ' ', 2)::int), 'https://simulated.invalid/' || v.id
      from video v, unnest(array['instagram', 'facebook', 'youtube_shorts']) p
      where v.title like 'Year %'`);
    await world.db.execute(sql`
      insert into post_numbers (video_id, platform, source, external_id, ref, read_at, views, likes, comments, shares, saves, average_watch_ms, after_3s, final, watching)
      select video_id, platform, 'link:' || link, 'simulated-' || platform || '-1', link, now(), 123456, 4567, 89, 123, 45, 21000, 0.55, true,
        (select array_agg(random()::real) from generate_series(1, 100))
      from post where link like 'https://simulated.invalid/' || video_id`);
    await world.db.execute(sql`
      insert into post_numbers_day
      select n.video_id, n.platform, d.day + (p.posted_at::date - ${new Date(AT).toISOString().slice(0, 10)}::date), d.at, 123456, 4567, 89, 123, 45, 21000, 0.55, true
      from post_numbers n join post p using (video_id, platform)
      join post_numbers_day d on d.video_id = ${world.videoId} and d.platform = n.platform
      where n.video_id <> ${world.videoId}`);
    await world.db.execute(sql`vacuum analyze post_numbers`);
    await world.db.execute(sql`vacuum analyze post_numbers_day`);
    const { rows } = await world.db.execute<{ bytes: string }>(
      sql`select pg_total_relation_size('post_numbers') + pg_total_relation_size('post_numbers_day') as bytes`,
    );
    const mb = Number(rows[0]!.bytes) / 1024 / 1024;
    // The quickest of three: what else the machine does can slow one of them, a slow query all.
    const time = async (work: () => Promise<unknown>) => {
      const all = [];
      for (let i = 0; i < 3; i += 1) {
        const from = performance.now();
        await work();
        all.push(performance.now() - from);
      }
      return Math.round(Math.min(...all));
    };
    const ms = {
      channel: await time(() => numbersOfChannel(world.db, world.channelId)),
      video: await time(() => numbersOfVideo(world.db, world.videoId)),
      // What the views per day of the last 28 days need, on the busiest days.
      month: await time(async () => {
        const month = await world.db.execute(
          sql`select d.video_id, d.platform, d.at, d.views from post_numbers_day d join video v on v.id = d.video_id
            where v.channel_id = ${world.channelId} and d.day between current_date - 59 and current_date`,
        );
        expect(month.rows.length).toBeGreaterThan(3000);
      }),
    };
    const total = await world.db.$count(postNumbersDay);
    console.info(
      `a year: ${perVideo} rows a video in ${runs} runs, ${total} rows, ${mb.toFixed(1)} MB, ${JSON.stringify(ms)} ms`,
    );
    expect(total).toBe(perVideo * 365);
    expect(mb).toBeLessThan(20);
    expect(Math.max(...Object.values(ms))).toBeLessThan(1000);
  }, 60_000);
});

test("the two endpoints: what is stored, without a platform", async () => {
  await online(["facebook"]);
  await at(3 * HOUR);
  const app = buildServer({ db: world.db });
  const get = (url: string) => app.inject({ url });
  const calls = part("facebook").calls.length;
  const its = await get(`/api/videos/${world.videoId}/numbers`);
  expect(VideoNumbers.parse(its.json())).toMatchObject([
    { platform: "facebook", numbers: { views: 111 }, days: [{ views: 111 }] },
  ]);
  const all = await get(`/api/channels/${world.channelId}/numbers`);
  expect(ChannelNumbers.parse(all.json())).toMatchObject({
    accounts: [{ platform: "facebook", followers: [{ followers: 101 }] }],
    posts: [{ videoId: world.videoId, numbers: { views: 111 } }],
  });
  expect(all.body + its.body).not.toContain("simulated-access");
  expect(part("facebook").calls.length).toBe(calls);
  for (const of of ["videos", "channels"])
    expect((await get(`/api/${of}/${randomUUID()}/numbers`)).statusCode).toBe(
      404,
    );
  await app.close();
});
