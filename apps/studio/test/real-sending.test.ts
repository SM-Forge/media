import { PostingPlatform } from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { account, post } from "../src/db/schema.js";
import { realPlatforms } from "../src/posting/real/index.js";
import {
  APP,
  CLIENT,
  FakeServer,
  type FakePlatforms,
} from "./helpers/fake-platforms.js";
import { AT, MINUTE, postingWorld } from "./helpers/posting-world.js";

// V13-9 (#373, FR-PO-5 to FR-PO-7): the whole way of a post with the real
// parts, on the local server. Whichever answer gets lost, the public sees one
// post, or the owner is asked.

const server = new FakeServer();
let platforms: FakePlatforms;
let world: Awaited<ReturnType<typeof postingWorld>>;
const RealPlatform = PostingPlatform.exclude(["tiktok"]);
const real = RealPlatform.options;
const ACCOUNTS = {
  instagram: { externalId: "801", secret: "page-access-1" },
  facebook: { externalId: "901", secret: "page-access-1" },
  youtube_shorts: { externalId: "UC-one", secret: "refresh-1" },
};
beforeAll(async () => {
  await server.start();
  world = await postingWorld({
    make: () => {
      platforms = server.world();
      Object.defineProperty(platforms, "now", { get: Date.now });
      return realPlatforms(
        { meta: APP, google: CLIENT },
        { fetchImpl: server.fetch(platforms) },
      )!;
    },
    account: (p) => ACCOUNTS[RealPlatform.parse(p)],
  });
});
afterAll(async () => {
  await world.drop();
  await server.stop();
});

const online = {
  instagram: () => platforms.igPosts.length,
  facebook: () => platforms.reels.filter((r) => r.publishedAt !== null).length,
  youtube_shorts: () => platforms.publicTubes.length,
};

/** What the worker does each time: only an address and a file, no access. */
async function work(sending: ReturnType<typeof world.studio>["sending"]) {
  for (;;) {
    const claim = await sending.upload();
    if (!claim) return;
    const response = await server
      .fetch(platforms)(claim.to, {
        method: "PUT",
        headers: { "content-range": `bytes 0-999/${claim.bytes}` },
        body: "a".repeat(claim.bytes),
      })
      .catch(() => undefined);
    await response?.body?.cancel();
    await sending.uploadNews(claim.id, {
      state: response?.ok ? "sent" : "failed",
    });
  }
}
/** The Studio from 40 minutes before the hour until 20 after it. */
async function story(more: number[] = []) {
  const { sending } = world.studio();
  for (const at of [
    ...[-40, -39, -5, -4, -3, -2, -1, 0, 1, 2, 3, 5, 8, 12, 20],
    ...more,
  ]) {
    vi.setSystemTime(AT + at * MINUTE);
    await sending.run();
    await work(sending);
    await sending.drain();
  }
}

test("one post on each platform, at its hour, with its words, its cover and its link", async () => {
  await world.begin(real);
  await world.draw();
  await story();
  for (const p of real) {
    expect(online[p](), p).toBe(1);
    const row = await world.row(p);
    expect(row!.postedAt!.getTime() - AT, p).toBeLessThan(2 * MINUTE);
    expect(row!.link).toMatch(/^https:\/\/www\./);
    expect(row!.link).not.toContain("films1/");
  }
  expect(platforms.reels[0]!.description).toContain("First text");
  expect(platforms.containers[0]!.params.cover_url).toMatch(/^https:/);
  // Facebook takes no cover from a link: the story says so.
  const said = async (p: PostingPlatform) =>
    (await world.row(p))!.story.map((s) => s.what);
  expect(await said("facebook")).toContain("cover_failed");
  expect(await said("instagram")).not.toContain("cover_failed");
  expect(await said("youtube_shorts")).toContain("cover_sent");
  expect(platforms.tubes[0]!.cover).toBe(1);
});

test.each(real)(
  "%s: whichever answer gets lost, never two posts",
  async (p) => {
    await world.begin([p]);
    await story();
    const calls = platforms.calls.length;
    expect(calls).toBeGreaterThan(5);
    for (let n = 0; n < calls; n += 1) {
      await world.begin([p]);
      let i = 0;
      const { handle } = platforms;
      platforms.handle = function (call) {
        const reply = handle.call(this, call);
        i += 1;
        return i === n + 1 ? "lose" : reply;
      };
      await story();
      expect(online[p](), `${p}, request ${n}`).toBe(1);
      expect((await world.row(p))!.postedAt, `${p}, ${n}`).not.toBeNull();
    }
    expect(platforms.deletedPublic).toBe(0);
  },
  60_000,
);

test("an access that ended: nothing goes out, and the account asks for a new sign-in", async () => {
  await world.begin(real);
  platforms.graphTokens.clear();
  platforms.refreshTokens.clear();
  await story();
  for (const p of real) expect(online[p]()).toBe(0);
  const rows = await world.db
    .select()
    .from(account)
    .where(eq(account.channelId, world.channelId));
  expect(rows.map((a) => a.state)).toEqual(["sign_in", "sign_in", "sign_in"]);
});

test("a role from Business Manager: Instagram's account says so, and its post waits for that", async () => {
  await world.begin(["instagram"]);
  platforms.pages[0]!.viaBusiness = true;
  await story();
  expect(online.instagram()).toBe(0);
  const [its] = await world.db
    .select()
    .from(account)
    .where(eq(account.channelId, world.channelId));
  expect(its!.state).toBe("refused");
  expect((await world.row("instagram"))!.state).toBe("planned");
});

test("Facebook accepts a reel and then says that it could not publish it: once more, and then the owner is told", async () => {
  await world.begin(["facebook"]);
  const { handle } = platforms;
  platforms.handle = function (call) {
    const reply = handle.call(this, call);
    for (const reel of this.reels)
      if (reel.publishedAt !== null) {
        reel.publishedAt = null;
        reel.failed = true;
      }
    return reply;
  };
  await story();
  expect(platforms.reels).toHaveLength(2);
  expect(await world.row("facebook")).toMatchObject({
    state: "failed",
    problem: "refused",
  });
});

/** Stopped 20 minutes before its hour; then a run every 5 seconds, as `later` does. */
async function stopped(oldHourLooks: number, seconds: number) {
  await world.begin(["youtube_shorts"]);
  const { sending, posting, calendar } = world.studio();
  for (const at of [-40, -39, -20]) {
    vi.setSystemTime(AT + at * MINUTE);
    await sending.run();
    await work(sending);
  }
  expect((await world.row("youtube_shorts"))!.remote).toBe("scheduled");
  platforms.oldHourLooks = oldHourLooks;
  const now = await posting.stop(true);
  for (let s = 5; s <= seconds; s += 5) {
    vi.setSystemTime(AT - 20 * MINUTE + s * 1000);
    await sending.run();
  }
  return { now, sending, posting, calendar };
}
const said = async () =>
  (await world.row("youtube_shorts"))!.story.map((s) => s.what);

test.each([
  ["once", 1, 5],
  ["several times", 9, 45],
])(
  "a Stop, and YouTube shows the old hour %s: taken back, and nobody is told that it is stuck",
  async (_, looks, seconds) => {
    const { now, posting } = await stopped(looks, seconds - 5);
    // Until it is seen, no page says that all is back.
    for (const its of [now, await posting.overview()])
      expect(its.stuck).toMatchObject([{ platform: "youtube_shorts" }]);
    expect(await said()).not.toContain("taken_back");
    expect(platforms.tubes).toHaveLength(1);
    await story();
    expect(await said()).toContain("taken_back");
    expect(await said()).not.toContain("stuck");
    expect(await said()).not.toContain("refused");
    expect((await posting.overview()).stuck).toEqual([]);
    expect(world.told).toEqual([]);
    expect(platforms.tubes).toEqual([]);
    expect(platforms.deletedPublic).toBe(0);
  },
);

test("a Stop, and YouTube shows the old hour for ever: told once, after two minutes, and never deleted", async () => {
  const { sending } = await stopped(Infinity, 115);
  expect(world.told).toEqual([]);
  vi.setSystemTime(AT - 18 * MINUTE);
  await sending.run();
  await story();
  expect(world.told.filter((t) => t.includes("could not stop"))).toHaveLength(
    1,
  );
  expect(platforms.made(/^DELETE/)).toEqual([]);
  expect(platforms.deletedPublic).toBe(0);
});

test("let go on while YouTube still shows the old hour: it gets its hour again", async () => {
  const { sending, posting } = await stopped(3, 5);
  expect(platforms.tubes[0]!.status.publishAt).toBeUndefined();
  await posting.stop(false);
  await sending.run();
  expect(platforms.tubes[0]!.status.publishAt).toBe(new Date(AT).toISOString());
  await world.db.update(post).set({ lookedAt: null });
  await story();
  expect(online.youtube_shorts()).toBe(1);
  expect(world.told.filter((t) => t.includes("could not"))).toEqual([]);
});

test("the lists of YouTube are behind: one upload all the same", async () => {
  await world.begin(["youtube_shorts"]);
  platforms.listedAfterMs = 4 * MINUTE;
  await story();
  expect(platforms.tubes).toHaveLength(1);
  expect(online.youtube_shorts()).toBe(1);
});

test("should YouTube want an access with the bytes: nothing goes out, no access leaves the Studio, and the owner is asked", async () => {
  await world.begin(["youtube_shorts"]);
  platforms.bytesNeedAccess = true;
  await story([45, 90, 150, 182, 200]);
  expect(platforms.tubes).toEqual([]);
  // The Studio's own question has one, the bytes of the worker never do.
  const bytes = platforms.calls.filter((c) => c.bytes === 1000);
  expect(bytes.length).toBeGreaterThan(3);
  expect(bytes.every((c) => c.headers.authorization === undefined)).toBe(true);
  const row = (await world.row("youtube_shorts"))!;
  expect(row).toMatchObject({ state: "ask", problem: "late" });
  expect(row.story.filter((l) => l.what === "not_arrived")).toHaveLength(1);
});

test.each([true, false])(
  "YouTube has the hour and the access is lost (stopped first: %s): disconnected anyway, signed in again, and never two",
  async (stops) => {
    await world.begin(["youtube_shorts"]);
    const { sending, calendar, connections } = world.studio();
    const its = { platforms: ["youtube_shorts" as const] };
    const act = (action: "stop" | "resume" | "not_there") =>
      calendar.act(world.videoId, { action, ...its });
    for (const at of [-40, -39, -38, -37]) {
      vi.setSystemTime(AT + at * MINUTE);
      await sending.run();
      await work(sending);
      await sending.drain();
    }
    expect((await world.row("youtube_shorts"))!.remote).toBe("scheduled");
    const { refreshTokens } = platforms;
    const kept = new Map(refreshTokens);
    refreshTokens.clear();
    platforms.endAccessTokens();
    if (stops) await act("stop");
    await connections.change(world.channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned: stops ? 0 : 1,
      keep: true,
      anyway: [world.videoId],
    });
    for (const [secret, whose] of kept) refreshTokens.set(secret, whose);
    await world.connect("youtube_shorts");
    if (stops) await act("resume");
    await expect(act("not_there")).rejects.toThrow("may still put it online");
    const story = await calendar.story(world.videoId, "youtube_shorts");
    expect(story.manage).toMatch(/^https:\/\/studio\.youtube\.com\/video\//);
    for (let at = -30; at <= 40; at += 2) {
      vi.setSystemTime(AT + at * MINUTE);
      await sending.run();
      await work(sending);
      await sending.drain();
    }
    expect(online.youtube_shorts()).toBe(1);
    expect(platforms.tubes).toHaveLength(1);
  },
);
