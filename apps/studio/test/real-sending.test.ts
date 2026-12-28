import { PostingPlatform } from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { account } from "../src/db/schema.js";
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
    account: (p) => ACCOUNTS[p],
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
async function story() {
  const { sending } = world.studio();
  for (const at of [-40, -39, -5, -4, -3, -2, -1, 0, 1, 2, 3, 5, 8, 12, 20]) {
    vi.setSystemTime(AT + at * MINUTE);
    await sending.run();
    await work(sending);
    await sending.drain();
  }
}

test("one post on each platform, at its hour, with its words, its cover and its link", async () => {
  await world.begin(PostingPlatform.options);
  await world.draw();
  await story();
  for (const p of PostingPlatform.options) {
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

test.each(PostingPlatform.options)(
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
  await world.begin(PostingPlatform.options);
  platforms.graphTokens.clear();
  platforms.refreshTokens.clear();
  await story();
  for (const p of PostingPlatform.options) expect(online[p]()).toBe(0);
  const rows = await world.db
    .select()
    .from(account)
    .where(eq(account.channelId, world.channelId));
  expect(rows.map((a) => a.state)).toEqual(["sign_in", "sign_in", "sign_in"]);
});
