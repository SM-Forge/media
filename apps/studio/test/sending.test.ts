import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { BrokenFilm, type PostingPlatform } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { ChannelDeletion } from "../src/channels/delete.js";
import {
  account,
  asset,
  channel,
  post,
  postingRun,
  settings,
  step,
  video,
} from "../src/db/schema.js";
import { Connections } from "../src/posting/connections.js";
import { lockHours } from "../src/posting/planning.js";
import { Vault } from "../src/posting/vault.js";
import { AssetService } from "../src/storage/assets.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";
import { fromTopic } from "./helpers/topics.js";
import { connectAccounts } from "./helpers/sign-in.js";

// PRD FR-PO-5 to FR-PO-7, FR-PO-10: the answers of a platform one by one, and
// what the owner is asked and told. The cuts are in sending-*-*.test.ts.

let world: PostingWorld;
let studio: ReturnType<PostingWorld["studio"]>;
beforeAll(async () => {
  world = await postingWorld();
}, 60_000);
afterAll(async () => {
  await world?.drop();
});
beforeEach(() => vi.setSystemTime(AT - HOUR));

const begin = async (
  on: readonly PostingPlatform[],
  rules?: Parameters<PostingWorld["begin"]>[1],
) => {
  await world.begin(on, rules);
  studio = world.studio();
};
/** The Studio runs each minute from now to that minute after the hour. */
async function until(minutes: number, each = MINUTE) {
  for (;;) {
    await studio.sending.run();
    await world.work(studio.sending);
    if (Date.now() >= AT + minutes * MINUTE) return;
    vi.setSystemTime(Math.min(Date.now() + each, AT + minutes * MINUTE));
  }
}
const act = (
  platform: PostingPlatform,
  action: Parameters<typeof studio.calendar.act>[1]["action"],
) => studio.calendar.act(world.videoId, { action, platforms: [platform] });
const said = async (platform: PostingPlatform) =>
  (await world.row(platform))!.story.map((l) => l.what);
const part = (platform: PostingPlatform) => world.platforms.parts[platform];

test("each platform by itself: YouTube early, the others at the hour, one message each", async () => {
  await begin(["instagram", "facebook", "youtube_shorts"]);
  await until(-20);
  expect(await world.row("youtube_shorts")).toMatchObject({
    state: "handed",
    remote: "scheduled",
  });
  expect(part("instagram").calls).toEqual([]);
  // Hidden until then: the first copy had no hour to publish at.
  expect(part("youtube_shorts").items[0]!.publishAt).toBeNull();
  await until(5);
  for (const p of ["instagram", "facebook", "youtube_shorts"] as const) {
    expect(part(p).online).toBe(1);
    expect((await world.row(p))!.link).toMatch(/^https:/);
    expect((await said(p)).at(-1)).toBe("online");
  }
  expect(
    (await world.events()).filter((t) => t === "post_published"),
  ).toHaveLength(3);
  // One message for the three, which grew.
  expect(world.told).toHaveLength(1);
  expect(world.told[0]).toContain("online on Instagram, Facebook, YouTube");
});

test("FR-PO-5: simulated TikTok fetches the film at its hour without a cover", async () => {
  await begin(["tiktok"]);
  await until(-1);
  const tiktok = part("tiktok");
  expect(tiktok.calls).toEqual([]);
  await until(5);
  expect(tiktok.online).toBe(1);
  expect(tiktok.items).toMatchObject([
    {
      coverUrl: null,
      texts: { caption: expect.stringContaining("First text") },
    },
  ]);
  expect((await world.row("tiktok"))!.postedAt).not.toBeNull();
});

test("one platform that fails stops no other, and is not sent a third time", async () => {
  await begin(["instagram", "facebook"]);
  part("instagram").next("start", "film_refused");
  part("instagram").next("start", "film_refused");
  await until(20);
  expect(part("facebook").online).toBe(1);
  expect(part("instagram").online).toBe(0);
  expect(await world.row("instagram")).toMatchObject({
    state: "failed",
    problem: "film_refused",
  });
  const [told, ...more] = world.told.filter((t) => t.includes("is not on"));
  expect(more).toEqual([]);
  expect(told).toContain("is not on Instagram");
  expect(told).toContain(`/posts/${world.videoId}/instagram`);
  // A fresh copy, and only once.
  await act("instagram", "retry");
  await until(30);
  expect(part("instagram").online).toBe(1);
  await expect(act("instagram", "retry")).rejects.toThrow("already posted");
});

test("a film found bad afterwards is sent once more", async () => {
  await begin(["instagram"]);
  part("instagram").next("start", "bad_film");
  await until(10);
  expect(part("instagram").online).toBe(1);
  expect(await said("instagram")).toContain("refused");
});

test("late by less than the limit it goes out by itself; later, the owner is asked", async () => {
  await begin(["instagram"]);
  await studio.sending.run();
  vi.setSystemTime(AT + 2.5 * HOUR);
  await until(155);
  expect(part("instagram").online).toBe(1);
  expect(await said("instagram")).toContain("missed");
  const { away } = await studio.posting.overview();
  expect(Date.parse(away!.to) - Date.parse(away!.from)).toBeGreaterThan(
    2 * HOUR,
  );
  expect((await studio.posting.back()).away).toBeNull();

  await begin(["instagram"]);
  await studio.sending.run();
  vi.setSystemTime(AT + 3 * HOUR + MINUTE);
  await until(200);
  expect(part("instagram").calls).toEqual([]);
  expect(await world.row("instagram")).toMatchObject({
    state: "ask",
    problem: "late",
  });
  expect(world.told).toHaveLength(1);
  expect(world.told[0]).toContain("missed its hour on Instagram");
  await act("instagram", "now");
  await until(205);
  expect(part("instagram").online).toBe(1);
});

test("asleep without a missed hour is nobody's business", async () => {
  await begin(["instagram"]);
  await studio.sending.run();
  vi.setSystemTime(AT - 10 * MINUTE);
  await studio.sending.run();
  expect((await studio.posting.overview()).away).toBeNull();
  // The clock of the Mac was set back: nothing breaks.
  vi.setSystemTime(AT - 30 * MINUTE);
  await studio.sending.run();
  expect((await studio.posting.overview()).away).toBeNull();
});

test("before a yes nothing is sent, not even hidden", async () => {
  await begin(["instagram", "youtube_shorts"], { before: "yes" });
  await until(-10);
  expect(part("youtube_shorts").calls).toEqual([]);
  await act("youtube_shorts", "approve");
  await until(60);
  expect(part("youtube_shorts").online).toBe(1);
  expect(part("instagram").calls).toEqual([]);
  await until(190, 10 * MINUTE);
  expect((await world.row("instagram"))!.state).toBe("ask");
  await expect(act("instagram", "approve")).rejects.toThrow("has changed");
});

test("no answer: it is said since when, and gone when it answers", async () => {
  await begin(["instagram", "facebook"]);
  vi.setSystemTime(AT - 4 * MINUTE);
  for (let i = 0; i < 3; i += 1) part("instagram").next("start", "no_answer");
  await studio.sending.run();
  const { silent } = await studio.posting.overview();
  expect(silent).toEqual({
    platforms: ["instagram"],
    since: new Date(AT - 4 * MINUTE).toISOString(),
  });
  // Asked again at once, on the owner's word.
  await studio.posting.tryNow();
  await studio.posting.tryNow();
  expect((await studio.posting.tryNow()).silent).toBeNull();
  await until(5);
  expect(part("instagram").online).toBe(1);
  expect(
    (await said("instagram")).filter((w) => w === "no_answer"),
  ).toHaveLength(1);
});

test("nobody waits for an answer any more: no banner stays", async () => {
  await begin(["instagram"]);
  vi.setSystemTime(AT - 4 * MINUTE);
  part("instagram").next("start", "no_answer");
  await studio.sending.run();
  await world.db.delete(post);
  await studio.sending.run();
  expect((await studio.posting.overview()).silent).toBeNull();
});

test("a limit is waited for; a sign-in is asked for, and then it goes on", async () => {
  await begin(["instagram", "facebook"]);
  part("instagram").next("start", "limit");
  part("facebook").next("start", "sign_in");
  await until(30);
  expect(part("instagram").online).toBe(0);
  expect((await world.row("instagram"))!.retryAt!.getTime()).toBeGreaterThan(
    Date.now(),
  );
  const [fb] = await world.db
    .select()
    .from(account)
    .where(eq(account.platform, "facebook"));
  expect(fb!.state).toBe("sign_in");
  expect(part("facebook").items).toEqual([]);
  await world.db.update(account).set({ state: "connected" });
  await until(70);
  expect(part("instagram").online).toBe(1);
  expect(part("facebook").online).toBe(1);
});

test("a sign-in that cannot be opened is a new sign-in, not a call", async () => {
  await begin(["instagram"]);
  await world.db.update(account).set({ sealed: "1.a.b" });
  await until(1);
  expect(part("instagram").calls).toEqual([]);
  expect((await world.db.select().from(account))[0]!.state).toBe("sign_in");
});

test("nobody can tell whether it is online: the owner is asked, and nothing is sent", async () => {
  await begin(["instagram"]);
  await until(-1);
  part("instagram").next("publish", "answer_lost");
  for (let i = 0; i < 20; i += 1) part("instagram").next("look", "unknown");
  await until(6);
  expect(await world.row("instagram")).toMatchObject({
    state: "ask",
    problem: "unsure",
  });
  expect(world.told[0]).toContain("online on Instagram?");
  const calls = () =>
    part("instagram").calls.filter((c) => c === "publish").length;
  expect(calls()).toBe(1);
  for (const action of ["now", "next", "retry", "resume"] as const)
    await expect(act("instagram", action)).rejects.toThrow();
  // It is seen after all, later and by itself.
  await until(420, 15 * MINUTE);
  expect(calls()).toBe(1);
  expect(part("instagram").online).toBe(1);
  expect((await world.row("instagram"))!.postedAt).not.toBeNull();
});

test("the owner looked, and it is not there: the same video goes out, once", async () => {
  await begin(["instagram"]);
  await until(-1);
  part("instagram").next("publish", "no_answer");
  for (let i = 0; i < 3; i += 1) part("instagram").next("look", "unknown");
  await until(2);
  await expect(act("instagram", "taken_back")).rejects.toThrow("has changed");
  await act("instagram", "not_there");
  await until(10);
  expect(part("instagram").items).toHaveLength(1);
  expect(part("instagram").online).toBe(1);
  await begin(["instagram"]);
  await expect(act("instagram", "not_there")).rejects.toThrow("has changed");
});

test("look again, on the owner's word", async () => {
  await begin(["instagram"]);
  await until(-1);
  part("instagram").next("publish", "answer_lost");
  part("instagram").next("look", "unknown");
  await until(1);
  expect((await world.row("instagram"))!.problem).toBe("unsure");
  await act("instagram", "look");
  expect((await world.row("instagram"))!.postedAt).not.toBeNull();
  expect(part("instagram").online).toBe(1);
});

test("somebody deleted it there before its hour: asked, never sent again alone", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").lose((await world.row("youtube_shorts"))!.remoteRef!);
  await until(15);
  expect(await world.row("youtube_shorts")).toMatchObject({
    state: "ask",
    problem: "unsure",
    remote: null,
  });
  expect(part("youtube_shorts").items).toHaveLength(1);
});

test("a Stop that YouTube does not take is said, with the way there", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const { remoteRef } = (await world.row("youtube_shorts"))!;
  for (let i = 0; i < 40; i += 1)
    part("youtube_shorts").next("takeBack", "no_answer");
  const stopped = await studio.posting.stop(true);
  expect(stopped.stuck).toMatchObject([
    {
      videoId: world.videoId,
      platform: "youtube_shorts",
      link: expect.stringContaining(remoteRef!),
    },
  ]);
  await until(-15);
  expect(world.told).toHaveLength(1);
  expect(world.told[0]).toContain("could not stop or change");
  // It publishes by itself, and the owner hears that too.
  await until(3);
  expect(part("youtube_shorts").online).toBe(1);
  expect((await world.row("youtube_shorts"))!.postedAt).not.toBeNull();
  expect(await world.events()).toContain("post_published");
});

test("one answer to a Stop that gets lost is no news: it is tried again", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").next("takeBack", "no_answer");
  part("youtube_shorts").next("takeBack", "not_yet");
  expect((await studio.posting.stop(true)).stuck).toHaveLength(1);
  await until(-17);
  expect(await said("youtube_shorts")).toContain("taken_back");
  expect(await said("youtube_shorts")).not.toContain("stuck");
  expect(world.told).toEqual([]);
});

test("the owner took it back there themselves", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  for (let i = 0; i < 9; i += 1)
    part("youtube_shorts").next("takeBack", "no_answer");
  const [shown] = await act("youtube_shorts", "stop");
  expect(shown).toMatchObject({ state: "stopped", stuck: true });
  expect((await act("youtube_shorts", "taken_back"))[0]).toMatchObject({
    stuck: false,
  });
  expect((await studio.posting.overview()).stuck).toEqual([]);
});

test("a move and a new text arrive there; another label needs another copy", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  await world.rewrite("Second text");
  await until(-19);
  expect(await said("youtube_shorts")).toContain("changed");
  expect(part("youtube_shorts").items).toHaveLength(1);
  await studio.posting.change(world.channelId, { paused: true });
  expect(await said("youtube_shorts")).toContain("taken_back");
  await studio.posting.change(world.channelId, { paused: false });
  await until(5);
  expect(part("youtube_shorts").posts).toHaveLength(1);
  expect(JSON.stringify(part("youtube_shorts").posts)).toContain("Second text");
});

test("YouTube gets the cover on its own, also a later one; without it the post still goes out", async () => {
  await begin(["youtube_shorts"]);
  await world.draw();
  await until(-20);
  expect(part("youtube_shorts").covers).toBe(1);
  expect(await said("youtube_shorts")).toContain("cover_sent");
  part("youtube_shorts").next("cover", "refused");
  await world.draw();
  await until(5);
  expect(await said("youtube_shorts")).toContain("cover_failed");
  expect(part("youtube_shorts").online).toBe(1);
  // The others take a link, with the film.
  await begin(["instagram"]);
  await world.draw();
  await until(3);
  expect(part("instagram").items[0]!.coverUrl).toMatch(/^https:/);
});

test("uploads: one worker at a time, handed out again after a silence, ended when unwanted", async () => {
  await begin(["youtube_shorts"]);
  await studio.sending.run();
  const claim = (await studio.sending.upload())!;
  expect(claim).toMatchObject({ bytes: 1000, mime: "video/mp4" });
  expect(await studio.sending.upload()).toBeUndefined();
  vi.setSystemTime(Date.now() + 90_000);
  expect(await studio.sending.uploadNews(claim.id, { state: "sending" })).toBe(
    true,
  );
  vi.setSystemTime(Date.now() + 90_000);
  expect(await studio.sending.upload()).toBeUndefined();
  vi.setSystemTime(Date.now() + 3 * MINUTE);
  const again = (await studio.sending.upload())!;
  expect(again.to).toBe(claim.to);
  // The first one is told to stop.
  expect(await studio.sending.uploadNews(claim.id, { state: "sending" })).toBe(
    false,
  );
  expect(await studio.sending.uploadNews(again.id, { state: "failed" })).toBe(
    true,
  );
  expect(await studio.sending.upload()).toBeUndefined();
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  const third = (await studio.sending.upload())!;
  await studio.posting.stop(true);
  expect(await studio.sending.uploadNews(third.id, { state: "sent" })).toBe(
    false,
  );
  expect(await studio.sending.uploadNews(randomUUID(), { state: "sent" })).toBe(
    false,
  );
  // The address is a secret: no row shows it.
  expect(JSON.stringify(await world.db.select().from(post))).not.toContain(
    claim.to,
  );
});

test("a cover that cannot be sent is given up, and the post is not", async () => {
  await begin(["youtube_shorts"]);
  await studio.sending.run();
  await world.work(studio.sending);
  await world.draw();
  await studio.sending.run();
  for (let i = 0; i < 3; i += 1) {
    vi.setSystemTime(Date.now() + 4 * MINUTE);
    const cover = (await studio.sending.upload())!;
    expect(cover.mime).toBe("image/jpeg");
    await studio.sending.uploadNews(cover.id, { state: "failed" });
  }
  expect(await said("youtube_shorts")).toContain("cover_failed");
  await until(3);
  expect(part("youtube_shorts").online).toBe(1);
});

test("a film that is gone is a failure that says so", async () => {
  await begin(["instagram"]);
  await world.db.delete(asset);
  await until(0);
  expect(await world.row("instagram")).toMatchObject({
    state: "failed",
    problem: "no_film",
  });
  expect(part("instagram").calls).toEqual([]);
});

describe("a broken film goes nowhere (V14-7, FR-AP-3)", () => {
  const isBroken = async (what: BrokenFilm) =>
    world.db
      .update(step)
      .set({
        output: sql`${step.output} || ${JSON.stringify({ broken: [{ what, atMs: 0 }] })}::jsonb`,
      })
      .where(eq(step.kind, "final"));

  test.each(BrokenFilm.options)(
    "%s: whatever was planned and said yes to, nothing is sent",
    async (what) => {
      await begin(["instagram", "youtube_shorts"]);
      await isBroken(what);
      await until(3);
      for (const platform of ["instagram", "youtube_shorts"] as const) {
        expect(await world.row(platform)).toMatchObject({
          state: "failed",
          problem: "broken_film",
          remote: null,
        });
        expect(part(platform).calls).toEqual([]);
        expect(part(platform).online).toBe(0);
        // Neither the owner's "again" nor "now" gets past it.
        await act(platform, "retry").catch(() => undefined);
        await act(platform, "now").catch(() => undefined);
        await studio.sending.run();
        expect(part(platform).calls).toEqual([]);
      }
    },
  );
  test("one that a platform would show by itself is taken back", async () => {
    await begin(["youtube_shorts"]);
    await studio.sending.run();
    await world.work(studio.sending);
    await until(-10);
    expect((await world.row("youtube_shorts"))!.remote).toBe("scheduled");
    await isBroken("black");
    await until(3);
    expect(part("youtube_shorts").online).toBe(0);
    expect((await world.row("youtube_shorts"))!.problem).toBe("broken_film");
  });
  test("a film from before was not measured, and goes out", async () => {
    await begin(["instagram"]);
    const [final] = await world.db
      .select({ output: step.output })
      .from(step)
      .where(eq(step.kind, "final"));
    expect(final!.output).not.toHaveProperty("broken");
    await until(3);
    expect(part("instagram").online).toBe(1);
  });
});

test("post it now: only when it may go, and not over an open question", async () => {
  await begin(["instagram"]);
  await studio.posting.stop(true);
  await expect(act("instagram", "now")).rejects.toThrow("stopped");
  await studio.posting.stop(false);
  await studio.posting.change(world.channelId, { paused: true });
  await expect(act("instagram", "now")).rejects.toThrow("paused");
  await studio.posting.change(world.channelId, { paused: false });
  await world.db.update(account).set({ state: "sign_in" });
  await expect(act("instagram", "now")).rejects.toThrow("cannot take");
  await world.db.update(account).set({ state: "connected" });
  await world.db.update(channel).set({ archivedAt: new Date() });
  await expect(act("instagram", "now")).rejects.toThrow("archived");
  await world.db.update(channel).set({ archivedAt: null });
  await act("instagram", "now");
  expect(part("instagram").online).toBe(1);
});

test("messages can be off; the bell still has it", async () => {
  await begin(["instagram"]);
  await world.db
    .insert(settings)
    .values({ id: 1, postReminders: false })
    .onConflictDoUpdate({ target: settings.id, set: { postReminders: false } });
  vi.setSystemTime(AT + 4 * HOUR);
  await until(245);
  expect(world.told).toEqual([]);
  expect(await world.events()).toContain("post_asked");
});

test("the story and the way there, for the page of one post", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const story = await studio.calendar.story(world.videoId, "youtube_shorts");
  expect(story.manage).toMatch(/^https:/);
  expect(story.story.map((l) => l.what)).toEqual(["sent", "handed"]);
  await expect(
    studio.calendar.story(world.videoId, "instagram"),
  ).rejects.toThrow("not on the calendar");
});

test("not after all: what the owner said is out is asked about, not sent", async () => {
  await begin(["instagram"]);
  await until(3);
  await studio.calendar.update(world.videoId, "instagram", { posted: false });
  // It looks, and it is there: the tick comes back.
  await until(20);
  expect(part("instagram").online).toBe(1);
  expect(part("instagram").items).toHaveLength(1);
  expect((await world.row("instagram"))!.postedAt).not.toBeNull();
});

test("disconnecting takes back first, and keeps the account when that fails", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const connections = new Connections(
    world.db,
    world.vault,
    world.platforms,
    undefined,
    studio.sending,
  );
  const remove = () =>
    connections.change(world.channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned: 1,
      keep: true,
    });
  const history = await fromTopic(
    world.db,
    world.channelId,
    (await world.row("youtube_shorts"))!.videoId,
  );
  part("youtube_shorts").next("takeBack", "refused");
  await expect(remove()).rejects.toThrow("take the video back");
  expect(await world.db.select().from(account)).toHaveLength(1);
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  await remove();
  expect(await world.db.select().from(account)).toEqual([]);
  expect((await world.row("youtube_shorts"))!.state).toBe("hand");
  await until(30);
  expect(part("youtube_shorts").online).toBe(0);
  expect(await history()).toContain("owner post_by_hand");
});

test("an archived channel posts nothing, and gets back what is there", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  await world.db.update(channel).set({ archivedAt: new Date() });
  await studio.sending.settle({ channelId: world.channelId });
  await until(30);
  expect(part("youtube_shorts").online).toBe(0);
  expect((await world.row("youtube_shorts"))!.remote).toBeNull();
});

test("a deleted channel leaves nothing that goes out, or says what does", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const [c] = await world.db.select().from(channel);
  const deletion = new ChannelDeletion(
    world.db,
    { stopVideos: () => Promise.resolve() } as never,
    {} as never,
    {} as never,
    studio.sending,
  );
  for (let i = 0; i < 9; i += 1)
    part("youtube_shorts").next("takeBack", "no_answer");
  await expect(
    deletion.remove(world.channelId, { name: c!.name } as never),
  ).rejects.toThrow(/First text/);
  expect(await world.db.select().from(video)).toHaveLength(1);
  // Told once, it is their decision: the deletion goes on, here to its next step.
  await expect(
    deletion.remove(world.channelId, { name: c!.name } as never),
  ).rejects.toThrow("deleteMany");
});

test("the film of a planned video outlives its days, and one that is out does not", async () => {
  await begin(["instagram"]);
  // Without a store: MinIO refuses a clock that is not its own.
  const done = () => Promise.resolve();
  const assets = new AssetService(world.db, {
    size: () => Promise.resolve(1000),
    copy: done,
    delete: done,
    remove: done,
  } as never);
  const film = async () =>
    (
      await world.db
        .select({ ttl: asset.ttlClass, kept: asset.keptForPost })
        .from(asset)
        .where(eq(asset.videoId, world.videoId))
    )[0];
  // A plan far ahead: its film would expire first.
  await world.db.update(asset).set({
    expiresAt: new Date(AT + HOUR),
    createdAt: new Date(AT - 59 * 24 * HOUR),
  });
  await assets.keepPlanned();
  expect(await film()).toEqual({ ttl: "keep", kept: true });
  await until(3);
  await assets.keepPlanned();
  expect(await film()).toEqual({ ttl: "60d", kept: false });
});

test("without a run before, nothing was missed", async () => {
  await begin(["instagram"]);
  await studio.sending.run();
  expect(await world.db.select().from(postingRun)).toHaveLength(1);
});

test("a move whose answer got lost needs no second copy", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").next("change", "answer_lost");
  await studio.calendar.plan(world.videoId, {
    platforms: ["youtube_shorts"],
    plannedAt: new Date(AT + HOUR).toISOString(),
  });
  await until(65);
  expect(part("youtube_shorts").items).toHaveLength(1);
  expect(part("youtube_shorts").posts).toMatchObject([{ since: AT + HOUR }]);
});

test("YouTube refuses a move again and again: it does not go out at the old hour", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  for (let i = 0; i < 9; i += 1)
    part("youtube_shorts").next("change", "refused");
  await studio.calendar.plan(world.videoId, {
    platforms: ["youtube_shorts"],
    plannedAt: new Date(AT + 2 * HOUR).toISOString(),
  });
  await until(125);
  expect(part("youtube_shorts").online).toBe(0);
  expect((await world.row("youtube_shorts"))!.state).toBe("failed");
  expect(world.told).toHaveLength(1);
});

test("stopped while YouTube cannot tell: said, then taken back or seen gone", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").next("takeBack", "answer_lost");
  part("youtube_shorts").next("look", "unknown");
  part("youtube_shorts").next("look", "unknown");
  await studio.posting.stop(true);
  await until(10);
  expect(part("youtube_shorts").online).toBe(0);
  expect((await world.row("youtube_shorts"))!.remote).toBeNull();
  expect((await studio.posting.overview()).stuck).toEqual([]);
});

test("another account cannot take the place of the one that has a video", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const other = part("youtube_shorts").newAccount(2);
  const { connections } = studio;
  const signIn = (choice: 0 | 1) =>
    connectAccounts(
      {
        signIn: (platform, instagramOnly) =>
          connections.signIn({ platform, instagramOnly }),
        changeAccounts: (id, input) => connections.change(id, input),
      },
      world.channelId,
      { platform: "youtube_shorts", choice },
    );
  await expect(signIn(1)).rejects.toThrow(
    /“First text” is with the YouTube.* account you have now.*disconnect/,
  );
  // The same one, any time.
  await signIn(0);
  // Without a place for the answer it is no better: something may be there.
  await world.db.update(post).set({ remote: null, doing: "publish" });
  await expect(signIn(1)).rejects.toThrow("only that account");
  await world.db.update(post).set({ remote: "scheduled", doing: null });
  await act("youtube_shorts", "stop");
  await signIn(1);
  expect((await world.db.select().from(account))[0]!.externalId).toBe(
    other.externalId,
  );
  await until(30);
  expect(part("youtube_shorts").online).toBe(0);
});

test("another account waits for a post that is being claimed", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  await world.db.update(post).set({ remote: null });
  let connected!: Promise<unknown>;
  await world.db.transaction(async (tx) => {
    await lockHours(tx, world.channelId);
    connected = studio.accounts
      .connect(
        world.channelId,
        "youtube_shorts",
        part("youtube_shorts").newAccount(2),
      )
      .catch((error: Error) => error.message);
    await sleep(200);
    await tx.update(post).set({ doing: "start" });
  });
  expect(await connected).toContain("only that account");
});

test.each(["stop", "off"] as const)(
  "%s after a lost publish, and it is gone there: asked, and no new hour sends a second one",
  async (how) => {
    await begin(["instagram"]);
    await until(-1);
    const its = part("instagram");
    its.next("publish", "answer_lost");
    for (let i = 0; i < 2; i += 1) its.next("look", "no_answer");
    vi.setSystemTime(AT);
    await studio.sending.run();
    expect(await world.row("instagram")).toMatchObject({ doing: "publish" });
    its.lose((await world.row("instagram"))!.remoteRef!);
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    if (how === "stop") await act("instagram", "stop");
    else
      await expect(
        studio.calendar.plan(world.videoId, {
          platforms: ["instagram"],
          plannedAt: null,
        }),
      ).rejects.toThrow("has not given it back");
    await until(5);
    expect(await world.row("instagram")).toMatchObject({
      state: "ask",
      problem: "unsure",
      remote: null,
      doing: null,
    });
    expect(world.told.at(-1)).toContain("online on Instagram?");
    const plannedAt = new Date(AT + HOUR).toISOString();
    const move = () =>
      studio.calendar.plan(world.videoId, {
        platforms: ["instagram"],
        plannedAt,
      });
    await expect(move()).rejects.toThrow("Look first");
    // Left out, and then after all: the question is still open.
    await act("instagram", "stop");
    expect((await act("instagram", "resume"))[0]).toMatchObject({
      state: "ask",
      problem: "unsure",
    });
    await until(70);
    expect(its.items).toHaveLength(1);
    // Only their word sends another one.
    await act("instagram", "not_there");
    await until(75);
    expect(its.items).toHaveLength(2);
    expect(its.online).toBe(1);
  },
);

test("asked and left out, a video that is gone there asks no second time", async () => {
  await begin(["instagram"]);
  await until(-1);
  const its = part("instagram");
  its.next("publish", "answer_lost");
  its.next("look", "unknown");
  await until(1);
  its.lose((await world.row("instagram"))!.remoteRef!);
  await act("instagram", "stop");
  await until(20);
  expect(await world.row("instagram")).toMatchObject({
    state: "stopped",
    problem: "unsure",
    remote: null,
    doing: null,
  });
  expect(world.told).toHaveLength(1);
});

test("stopped after its hour there, and gone: it may have been online", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").lose((await world.row("youtube_shorts"))!.remoteRef!);
  vi.setSystemTime(AT + MINUTE);
  await act("youtube_shorts", "stop");
  expect(await world.row("youtube_shorts")).toMatchObject({
    state: "ask",
    problem: "unsure",
  });
});

test.each(["posted", "stop"] as const)(
  "%s after its hour there: looked at, and what is online stays",
  async (how) => {
    await begin(["youtube_shorts"]);
    await until(-20);
    vi.setSystemTime(AT + MINUTE);
    if (how === "stop") await act("youtube_shorts", "stop");
    else
      await studio.calendar.update(world.videoId, "youtube_shorts", {
        posted: true,
      });
    expect(part("youtube_shorts").calls).not.toContain("takeBack");
    expect(part("youtube_shorts").online).toBe(1);
    expect(await world.row("youtube_shorts")).toMatchObject({
      remote: "online",
      doing: null,
      link: expect.stringMatching(/^https:/),
    });
  },
);

test("a platform that is never done with a post: the owner is asked after the limit", async () => {
  await begin(["instagram"]);
  await until(-1);
  const its = part("instagram");
  const look = vi
    .spyOn(its, "look")
    .mockImplementation(() => Promise.resolve({ state: "waiting" }));
  await world.db.update(post).set({ remote: "ready" });
  await until(175);
  expect(await world.row("instagram")).toMatchObject({
    state: "sending",
    doing: "publish",
  });
  expect(world.told).toEqual([]);
  await until(185);
  expect(await world.row("instagram")).toMatchObject({
    state: "ask",
    problem: "unsure",
    doing: "publish",
  });
  expect(world.told).toHaveLength(1);
  // It looks on, and sees it.
  look.mockRestore();
  await until(190);
  expect(await world.row("instagram")).toMatchObject({ remote: "online" });
  expect(its.online).toBe(1);
});

test("stopped, and YouTube is not done with it: that is said, once", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  const its = part("youtube_shorts");
  its.next("takeBack", "answer_lost");
  vi.spyOn(its, "look").mockImplementation(() =>
    Promise.resolve({ state: "waiting" }),
  );
  await act("youtube_shorts", "stop");
  await until(-5);
  expect(world.told).toHaveLength(1);
  expect(world.told[0]).toContain("could not stop or change");
});

test.each(["film", "ready"] as const)(
  "the label switched on while YouTube has it as %s goes out with it",
  async (when) => {
    await begin(["youtube_shorts"], { aiLabel: false });
    const its = part("youtube_shorts");
    await studio.sending.run();
    if (when === "ready") {
      its.next("change", "limit");
      await world.work(studio.sending);
    }
    expect((await world.row("youtube_shorts"))!.remote).toBe(when);
    await studio.connections.change(world.channelId, {
      action: "ai_label",
      on: true,
    });
    await until(3);
    expect(its.posts).toMatchObject([{ aiLabel: true, since: AT }]);
  },
);

test("another label a minute before the hour arrives there at once", async () => {
  await begin(["youtube_shorts"]);
  await until(-1);
  await studio.connections.change(world.channelId, {
    action: "ai_label",
    on: false,
  });
  vi.setSystemTime(AT);
  await until(10);
  expect(part("youtube_shorts").posts).toMatchObject([{ aiLabel: false }]);
});

test("another key while a film is on its way: a new upload, and no account is locked", async () => {
  await begin(["youtube_shorts"]);
  await studio.sending.run();
  const before = (await world.row("youtube_shorts"))!;
  expect(before.sealedUpload).not.toBeNull();
  world.rekey();
  studio = world.studio();
  await studio.accounts.connect(
    world.channelId,
    "youtube_shorts",
    part("youtube_shorts").newAccount(),
  );
  vi.setSystemTime(Date.now() + MINUTE);
  await studio.sending.run();
  expect((await world.db.select().from(account))[0]!.state).toBe("connected");
  await until(3);
  expect(part("youtube_shorts").online).toBe(1);
});

test("an upload that cannot be opened stops no other one, and its cover comes again", async () => {
  await begin(["youtube_shorts"]);
  await world.draw();
  await studio.sending.run();
  await world.work(studio.sending);
  // The cover waits for a worker, sealed with the key of before.
  await world.db.update(post).set({ uploadUntil: null });
  const row = (await world.row("youtube_shorts"))!;
  expect(row.remoteRef).not.toBeNull();
  const old = new Vault(`1:${randomBytes(32).toString("base64")}`);
  await world.db.update(post).set({ sealedUpload: old.seal("x", "y") });
  const second = await world.finished("Another one");
  await world.plan(["youtube_shorts"], AT + HOUR, second);
  await studio.sending.settle({ videoId: second });
  expect(await studio.sending.upload()).toMatchObject({ mime: "video/mp4" });
  expect(await world.row("youtube_shorts")).toMatchObject({
    sealedUpload: null,
    coverAssetId: null,
  });
  await studio.sending.run();
  expect(await studio.sending.upload()).toMatchObject({ mime: "image/jpeg" });
});

test.each(["start", "cover"] as const)(
  "a cut %s of a stopped post leaves nothing that keeps it there",
  async (doing) => {
    await begin(["youtube_shorts"]);
    if (doing === "cover") {
      await until(3);
      await world.db.update(post).set({ doing });
    } else {
      await world.db.update(post).set({ doing, state: "sending" });
      await studio.posting.change(world.channelId, { paused: true });
    }
    await until(5);
    expect(await world.row("youtube_shorts")).toMatchObject({
      doing: null,
      state: doing === "cover" ? "handed" : "planned",
    });
    if (doing === "cover") return;
    await act("youtube_shorts", "stop");
    await studio.calendar.plan(world.videoId, {
      platforms: ["youtube_shorts"],
      plannedAt: null,
    });
    expect(await world.row("youtube_shorts")).toBeUndefined();
  },
);

test("a deletion waits for a post that is just being handed over", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  await world.db.update(post).set({ remote: "ready", remoteAt: null });
  const [c] = await world.db.select().from(channel);
  const deletion = new ChannelDeletion(
    world.db,
    { stopVideos: () => Promise.resolve() } as never,
    {} as never,
    {} as never,
    studio.sending,
  );
  let removed!: Promise<unknown>;
  // A claim that has read the channel before the mark.
  await world.db.transaction(async (tx) => {
    await tx
      .select({ id: video.id })
      .from(video)
      .where(eq(video.id, world.videoId))
      .for("update");
    removed = deletion
      .remove(world.channelId, { name: c!.name } as never)
      .catch((error: Error) => error.message);
    await sleep(200);
    await tx.update(post).set({
      doing: "schedule",
      busyKey: randomUUID(),
      busyUntil: new Date(Date.now() + 2 * MINUTE),
    });
  });
  expect(await removed).toContain("may still go online by itself");
  expect(await world.db.select().from(video)).toHaveLength(1);
});

test("an account that is lost can be disconnected anyway: the videos it leaves are named, and none goes out twice", async () => {
  await begin(["youtube_shorts", "instagram"]);
  await until(-20);
  const yt = part("youtube_shorts");
  yt.signOut();
  const { connections } = studio;
  const { channelId } = world;
  const lost = async () =>
    (await connections.list(channelId)).accounts.find(
      (a) => a.platform === "youtube_shorts",
    );
  const leave = (anyway?: string[], keep = true) =>
    connections.change(channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned: 1,
      keep,
      ...(anyway && { anyway }),
    });
  await expect(leave()).rejects.toThrow("Could not take the video back");
  const its = (await lost())!;
  expect(its).toMatchObject({
    state: "sign_in",
    left: [
      {
        videoId: world.videoId,
        title: "First text",
        plannedAt: new Date(AT).toISOString(),
        what: "goes_out",
        link: expect.stringContaining("/manage/"),
      },
    ],
  });
  // Only what the owner has seen.
  await expect(leave([])).rejects.toThrow("The plans changed");
  expect(await lost()).toBeDefined();
  await leave([world.videoId]);
  expect(await lost()).toBeUndefined();
  const row = (await world.row("youtube_shorts"))!;
  expect(row).toMatchObject({
    state: "ask",
    problem: "unsure",
    remote: null,
    remoteRef: null,
    stuckAt: null,
  });
  expect(row.story.at(-1)).toMatchObject({
    what: "left_there",
    hour: new Date(AT).toISOString(),
  });
  // Another account comes: the old video goes out by itself, and no new one.
  await world.db.delete(account).where(eq(account.platform, "youtube_shorts"));
  const { id: signIn } = await connections.signIn({
    platform: "youtube_shorts",
    instagramOnly: false,
  });
  await connections.change(channelId, {
    action: "connect",
    signIn,
    choice: 1,
    pictures: {},
  });
  await until(60);
  expect(yt.online).toBe(1);
  expect(yt.items).toHaveLength(1);
  // The other platform never noticed.
  expect(part("instagram").online).toBe(1);
});

test.each([
  [true, "hand"],
  [false, "stopped"],
] as const)(
  "what nobody can see there and stays behind: kept by hand %s",
  async (keep, state) => {
    await begin(["youtube_shorts"]);
    await until(-39);
    await world.db
      .update(post)
      .set({ remote: "ready", doing: null, remoteAt: null });
    part("youtube_shorts").signOut();
    const [its] = (await studio.connections.list(world.channelId)).accounts;
    expect(its!.left).toMatchObject([{ what: "hidden" }]);
    const leave = () =>
      studio.connections.change(world.channelId, {
        action: "disconnect",
        platform: "youtube_shorts",
        planned: 1,
        keep,
        anyway: [world.videoId],
      });
    // A call is on its way: what comes of it is waited for.
    await world.db
      .update(post)
      .set({ busyKey: randomUUID(), busyUntil: new Date(Date.now() + MINUTE) });
    await expect(leave()).rejects.toThrow("Try again in two minutes");
    await world.db.update(post).set({ busyKey: null, busyUntil: null });
    await leave();
    const row = (await world.row("youtube_shorts"))!;
    expect(row).toMatchObject({ state, remote: null, problem: null });
    expect(row.story.at(-1)).not.toHaveProperty("hour");
  },
);

test("a post that may be online, or was stopped, keeps what the owner said of it", async () => {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").signOut();
  await act("youtube_shorts", "stop");
  const leave = (planned: number) =>
    studio.connections.change(world.channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned,
      keep: true,
      anyway: [world.videoId],
    });
  await leave(0);
  expect(await world.row("youtube_shorts")).toMatchObject({
    state: "stopped",
    remote: null,
  });
  await begin(["instagram"]);
  await until(-1);
  await world.db
    .update(post)
    .set({ doing: "publish", state: "sending", retryAt: new Date(AT * 2) });
  part("instagram").signOut();
  const [its] = (await studio.connections.list(world.channelId)).accounts;
  expect(its!.left).toMatchObject([{ what: "unsure", link: null }]);
  await studio.connections.change(world.channelId, {
    action: "disconnect",
    platform: "instagram",
    planned: 1,
    keep: false,
    anyway: [world.videoId],
  });
  expect(await world.row("instagram")).toMatchObject({
    state: "ask",
    problem: "unsure",
    doing: null,
  });
});

/** Its account is lost with the video at YouTube, and it is disconnected anyway. */
async function leftThere(
  stops: boolean,
  more: Partial<typeof post.$inferInsert> = {},
) {
  await begin(["youtube_shorts"]);
  await until(-20);
  part("youtube_shorts").signOut();
  if (Object.keys(more).length > 0) await world.db.update(post).set(more);
  if (stops) await act("youtube_shorts", "stop");
  const [its] = (await studio.connections.list(world.channelId)).accounts;
  await studio.connections.change(world.channelId, {
    action: "disconnect",
    platform: "youtube_shorts",
    planned: its!.planned,
    keep: false,
    anyway: [world.videoId],
  });
  await world.connect("youtube_shorts");
  return its!.left[0]!;
}
const shown = async () =>
  (await studio.calendar.story(world.videoId, "youtube_shorts")).post;

test.each([
  ["stopped before", true],
  ["not stopped", false],
])(
  "left at YouTube with its hour, %s: no other way around the question, and no answer that proves nothing",
  async (_, stops) => {
    await leftThere(stops);
    const link = expect.stringContaining("/manage/") as string;
    expect(await shown()).toMatchObject({
      state: stops ? "stopped" : "ask",
      problem: "unsure",
      stuck: false,
      left: { at: new Date(AT).toISOString(), link },
    });
    const story = await studio.calendar.story(world.videoId, "youtube_shorts");
    expect(story.manage).toEqual(link);
    expect(story.story.at(-1)).toMatchObject({ what: "left_there", link });
    if (stops) await act("youtube_shorts", "resume");
    expect(await shown()).toMatchObject({ state: "ask" });
    // Before its hour, and until YouTube cannot be behind it any more.
    for (const minutes of [-19, -1, 1, 9]) {
      vi.setSystemTime(AT + minutes * MINUTE);
      await expect(act("youtube_shorts", "not_there")).rejects.toThrow(
        "may still put it online by itself",
      );
      for (const action of ["now", "next"] as const)
        await expect(act("youtube_shorts", action)).rejects.toThrow();
      const plan = (plannedAt: string | null) =>
        studio.calendar.plan(world.videoId, {
          platforms: ["youtube_shorts"],
          plannedAt,
        });
      await expect(plan(null)).rejects.toThrow("say so first");
      await expect(plan(new Date(AT + 2 * HOUR).toISOString())).rejects.toThrow(
        "say so first",
      );
    }
    // It never came: only now "it is not there" is an answer.
    part("youtube_shorts").lose("simulated-post-1");
    vi.setSystemTime(AT + 10 * MINUTE);
    await act("youtube_shorts", "not_there");
    await until(20);
    expect(part("youtube_shorts").online).toBe(1);
    expect(await shown()).toMatchObject({ left: null });
  },
);

test("removed there by the owner: that is an answer at any time, and it goes out again only when they say so", async () => {
  await leftThere(false);
  part("youtube_shorts").lose("simulated-post-1");
  await act("youtube_shorts", "taken_back");
  expect(await shown()).toMatchObject({
    state: "stopped",
    problem: null,
    left: null,
  });
  await until(-10);
  expect(part("youtube_shorts").items).toHaveLength(1);
  await act("youtube_shorts", "resume");
  await until(5);
  expect(part("youtube_shorts").posts).toMatchObject([{ since: AT }]);
  // An answer to a question that nobody asks.
  await expect(act("youtube_shorts", "taken_back")).rejects.toThrow();
});

test("its account goes a second time: the open question stays, and is not left to the owner's hand", async () => {
  for (const keep of [true, false]) {
    await leftThere(false);
    await world.db
      .update(channel)
      .set({ platforms: ["instagram", "youtube_shorts"] });
    const before = await world.row("youtube_shorts");
    await studio.connections.change(world.channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned: 1,
      keep,
      anyway: [],
    });
    expect(await world.row("youtube_shorts")).toEqual(before);
    // Nobody can post it by hand either, before it is known.
    await expect(
      studio.calendar.plan(world.videoId, {
        platforms: ["youtube_shorts"],
        plannedAt: new Date(AT + HOUR).toISOString(),
      }),
    ).rejects.toThrow("say so first");
  }
});

test("said to be online, and then not after all: it is asked again, as it still has its hour there", async () => {
  await leftThere(false);
  const tick = (posted: boolean) =>
    studio.calendar.update(world.videoId, "youtube_shorts", { posted });
  await tick(true);
  expect(await shown()).toMatchObject({ left: null });
  await tick(false);
  expect(await shown()).toMatchObject({
    state: "ask",
    problem: "unsure",
    left: { at: new Date(AT).toISOString() },
  });
  await until(30);
  expect(part("youtube_shorts").items).toHaveLength(1);
});

test("a change of its hour had no answer: the latest one it can have is the one that counts", async () => {
  const later = new Date(AT + 3 * HOUR);
  const its = await leftThere(false, {
    doing: "schedule",
    remoteAt: null,
    story: [
      { at: later.toISOString(), what: "moved", hour: later.toISOString() },
      { at: later.toISOString(), what: "asked" },
    ],
  });
  expect(its).toMatchObject({
    what: "goes_out",
    plannedAt: later.toISOString(),
  });
  expect(await shown()).toMatchObject({ left: { at: later.toISOString() } });
});

test("the Studio had stopped trying: it asks, as the video can still come", async () => {
  await leftThere(false, { state: "failed", problem: "refused" });
  expect(await shown()).toMatchObject({ state: "ask", problem: "unsure" });
  // Its hour there has passed: it may be out.
  await begin(["youtube_shorts"]);
  await until(-20);
  vi.setSystemTime(AT + MINUTE);
  part("youtube_shorts").signOut();
  const [its] = (await studio.connections.list(world.channelId)).accounts;
  expect(its!.left).toMatchObject([{ what: "unsure" }]);
});
