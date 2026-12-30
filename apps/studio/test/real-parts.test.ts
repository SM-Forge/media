import { PLATFORM_CAN } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  CALL_MS,
  type PlatformPart,
  type PostItem,
  type Who,
} from "../src/posting/platform.js";
import { Facebook } from "../src/posting/real/facebook.js";
import { realPlatforms } from "../src/posting/real/index.js";
import { Meta } from "../src/posting/real/meta.js";
import { nextQuotaDay } from "../src/posting/real/youtube.js";
import { APP, CLIENT, FakeServer } from "./helpers/fake-platforms.js";

// V13-9 (#373): what is special about each real platform, against the local
// server. The shared behaviour is in real-platforms.test.ts.

const HOUR = 3_600_000;
const server = new FakeServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

function lab() {
  const world = server.world();
  const make = () =>
    realPlatforms(
      { meta: APP, google: CLIENT },
      { fetchImpl: server.fetch(world), now: () => world.now },
    )!;
  const { parts, signIns } = make();
  return {
    world,
    make,
    parts,
    signIns,
    ig: parts.instagram,
    fb: parts.facebook,
    yt: parts.youtube_shorts,
  };
}
const IG: Who = { externalId: "801", secret: "page-access-1" };
const FB: Who = { externalId: "901", secret: "page-access-1" };
const YT: Who = { externalId: "UC-one", secret: "refresh-1" };
const LINK = "https://films.example/1.mp4?signature=made-up";
const item: PostItem = {
  film: { url: LINK, bytes: 1000 },
  coverUrl: null,
  texts: {
    caption: "One @two #three",
    text: "One",
    title: "One",
    description: "Two",
  },
  aiLabel: true,
  publishAt: null,
};
const fail = (body: object, status = 400) => ({ status, body });
const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => "none",
    (e: { problem?: string }) => e.problem,
  );
const upload = async (
  { world }: ReturnType<typeof lab>,
  to: string,
  bytes = 1000,
) => {
  await (
    await server.fetch(world)(to, {
      method: "PUT",
      headers: { "content-range": `bytes 0-${bytes - 1}/1000` },
      body: "a".repeat(bytes),
    })
  ).body?.cancel();
};

describe("Instagram", () => {
  test("gives the film and the cover as links, with the label, in the feed", async () => {
    const { ig, world } = lab();
    await ig.start(IG, { ...item, coverUrl: "https://films.example/1.jpg" });
    expect(world.containers[0]!.params).toMatchObject({
      media_type: "REELS",
      video_url: LINK,
      cover_url: "https://films.example/1.jpg",
      caption: "One @two #three",
      share_to_feed: "true",
      is_ai_generated: "true",
    });
    await ig.start(IG, { ...item, aiLabel: false });
    expect(world.containers[1]!.params).not.toHaveProperty("is_ai_generated");
    expect(world.containers[1]!.params).not.toHaveProperty("cover_url");
  });

  test("a slow film waits, and one that was not published in a day is gone", async () => {
    const { ig, world } = lab();
    world.slowMs = HOUR;
    const started = await ig.start(IG, item);
    expect(await ig.look(IG, started)).toEqual({ state: "waiting" });
    expect(await problemOf(ig.publish(IG, started.ref!, item))).toBe("refused");
    world.wait(2 * HOUR);
    expect(await ig.look(IG, started)).toMatchObject({ state: "ready" });
    world.wait(24 * HOUR);
    expect(await ig.look(IG, started)).toEqual({ state: "gone" });
  });

  test("after a restart a post is found by its account, its time and its words", async () => {
    const { ig, world, make } = lab();
    for (let i = 0; i < 5; i += 1) {
      const other = await ig.start(IG, {
        ...item,
        texts: { caption: `Other ${i}` },
      });
      await ig.publish(IG, other.ref!, item);
    }
    const started = await ig.start(IG, item);
    await ig.publish(IG, started.ref!, item);
    const later = await ig.start(IG, { ...item, texts: { caption: "Later" } });
    await ig.publish(IG, later.ref!, item);
    const again = make().parts.instagram;
    const look = await again.look(IG, started);
    expect(look).toMatchObject({ state: "online", ref: world.igPosts[5]!.id });
    // Published again by a process that knows nothing: still one.
    await again.publish(IG, started.ref!, item);
    expect(world.igPosts).toHaveLength(7);
    // The same words once more, later: the first one is still the first one.
    const twin = await ig.start(IG, item);
    await ig.publish(IG, twin.ref!, item);
    expect(await make().parts.instagram.look(IG, started)).toEqual(look);
    world.wait(2 * HOUR);
    expect((await again.numbers(IG, started.ref!)).views).toBe(5000);
  });

  test("it is out, and its caption was changed there: online all the same, never gone", async () => {
    const { ig, world, make } = lab();
    const started = await ig.start(IG, item);
    await ig.publish(IG, started.ref!, item);
    world.igPosts[0]!.caption = "Something else";
    const again = make().parts.instagram;
    expect(await again.look(IG, started)).toEqual({
      state: "online",
      ref: started.ref,
      link: "https://www.instagram.com/films1/",
    });
    expect(await problemOf(again.numbers(IG, started.ref!))).toBe("refused");
  });

  test("what cannot be read is unknown, not gone", async () => {
    const { ig, world } = lab();
    const started = await ig.start(IG, item);
    world.next(
      /status_code/,
      fail({ error: { code: 100, error_subcode: 33 } }),
    );
    expect(await ig.look(IG, started)).toEqual({ state: "unknown" });
    world.next(/status_code/, { body: { status_code: "SOMETHING_NEW" } });
    expect(await ig.look(IG, started)).toEqual({ state: "unknown" });
    world.next(/status_code/, { body: "<html>" });
    expect(await problemOf(ig.look(IG, started))).toBe("no_answer");
    await ig.publish(IG, started.ref!, item);
    const { id } = world.igPosts[0]!;
    // One look fails, the list still has it.
    world.next(new RegExp(`/${id}\\?`), fail({ error: { code: 100 } }));
    expect(await ig.look(IG, { ref: id, upload: null })).toMatchObject({
      state: "online",
    });
    world.next(new RegExp(`/${id}\\?`), { body: { id } });
    expect(await ig.look(IG, { ref: id, upload: null })).toEqual({
      state: "unknown",
    });
  });

  test("a role that came through Business Manager is refused as the account's, not the film's", async () => {
    const { ig, world } = lab();
    world.pages[0]!.viaBusiness = true;
    expect(await problemOf(ig.start(IG, item))).toBe("account_refused");
    world.granted.add("ads_read");
    expect(await problemOf(ig.start(IG, item))).toBe("none");
  });

  test("an error of the container has its reason", async () => {
    const { ig, world } = lab();
    const started = await ig.start(IG, item);
    for (const [status, problem] of [
      ["Error: 2207051", "account_refused"],
      ["Error: 2207001", "refused"],
      ["Error", "refused"],
    ] as const) {
      world.next(/status_code/, { body: { status_code: "ERROR", status } });
      expect(await ig.look(IG, started)).toEqual({ state: "refused", problem });
    }
  });

  test("the skip rate can be missing without costing the other numbers", async () => {
    const { ig, world } = lab();
    const { ref } = await ig.start(IG, item);
    await ig.publish(IG, ref!, item);
    expect(await ig.numbers(IG, ref!)).toMatchObject({
      views: null,
      final: false,
    });
    world.wait(72 * HOUR);
    expect(await ig.numbers(IG, ref!)).toEqual({
      views: 5000,
      likes: 200,
      comments: 12,
      shares: 30,
      saves: 40,
      averageWatchMs: 21_500,
      after3s: 0.55,
      watching: null,
      final: true,
    });
    world.skipRate = 0.25;
    expect((await ig.numbers(IG, ref!)).after3s).toBe(0.75);
    world.skipRate = 120;
    expect((await ig.numbers(IG, ref!)).after3s).toBeNull();
    world.skipRate = null;
    expect(await ig.numbers(IG, ref!)).toMatchObject({
      views: 5000,
      after3s: null,
    });
    // Without the permission for numbers the account still posts.
    world.granted.delete("instagram_manage_insights");
    expect(await problemOf(ig.numbers(IG, ref!))).toBe("account_refused");
  });

  test("finds a post at the links Instagram gives, and at no other", async () => {
    const { ig, world } = lab();
    const { ref } = await ig.start(IG, item);
    await ig.publish(IG, ref!, item);
    const { id, code } = world.igPosts[0]!;
    for (const path of [
      `reel/${code}/`,
      `films1/reel/${code}/?x=1`,
      `p/${code}`,
    ])
      expect(await ig.find(IG, `https://www.instagram.com/${path}`)).toBe(id);
    for (const link of [
      `https://instagram.example/reel/${code}/`,
      "https://www.instagram.com/films1/",
      "nothing",
    ])
      expect(await ig.find(IG, link)).toBeNull();
  });
});

describe("Facebook", () => {
  test("fetches the film itself, and gets its text and its label with the end", async () => {
    const { fb, world } = lab();
    const { ref } = await fb.start(FB, item);
    expect(world.reels[0]).toMatchObject({ file: LINK, publishedAt: null });
    await fb.publish(FB, ref!, { texts: { text: "The text" }, aiLabel: true });
    expect(world.reels[0]).toMatchObject({ description: "The text", ai: true });
    const second = await fb.start(FB, item);
    await fb.publish(FB, second.ref!, { ...item, aiLabel: false });
    expect(world.reels[1]!.ai).toBe(false);
    expect(world.reels).toHaveLength(2);
  });

  test("a slow fetch does not hold the call: its id is there, and `look` waits", async () => {
    const { world } = lab();
    const real = server.fetch(world);
    let let_go = () => {};
    const slow: typeof fetch = async (input, init) => {
      if (String(input).includes("rupload"))
        await new Promise<void>((done) => (let_go = done));
      return real(input, init);
    };
    const fb = new Facebook(new Meta(APP, slow, () => world.now), 20);
    const started = await fb.start(FB, item);
    expect(started.ref).toMatch(/^901\.\d+$/);
    expect(await fb.look(FB, started)).toEqual({ state: "waiting" });
    let_go();
    await expect
      .poll(() => fb.look(FB, started))
      .toMatchObject({ state: "ready" });
  });

  test("a film it cannot fetch is refused, a cut fetch is looked at", async () => {
    const { fb, world } = lab();
    world.next(/rupload/, fail({ debug_info: {} }));
    expect(await problemOf(fb.start(FB, item))).toBe("film_refused");
    world.next(/rupload/, fail({}, 401));
    expect(await problemOf(fb.start(FB, item))).toBe("sign_in");
    world.next(/rupload/, { body: { success: false } });
    expect(await problemOf(fb.start(FB, item))).toBe("film_refused");
    for (const fault of ["lose" as const, fail({}, 503)]) {
      world.next(/rupload/, fault);
      expect((await fb.start(FB, item)).ref).toBeTruthy();
    }
  });

  test("sends the access of the Page to nobody but Facebook", async () => {
    const { fb, world } = lab();
    for (const upload_url of [
      "https://elsewhere.example/1",
      "http://rupload.facebook.com/1",
      "nothing",
    ]) {
      world.next(/upload_phase=start/, { body: { video_id: "1", upload_url } });
      expect(await problemOf(fb.start(FB, item))).toBe("no_answer");
    }
    expect(world.made(/rupload/)).toEqual([]);
  });

  test("accepted and not shown yet: it waits, and is never finished twice", async () => {
    const { fb, world } = lab();
    const started = await fb.start(FB, item);
    const { id } = world.reels[0]!;
    await fb.publish(FB, started.ref!, item);
    const status = (publishing_phase: object, more: object = {}) =>
      world.next(new RegExp(`/${id}\\?`), {
        body: {
          status: {
            video_status: "ready",
            uploading_phase: { status: "completed" },
            processing_phase: { status: "completed" },
            publishing_phase,
            ...more,
          },
        },
      });
    status({ status: "not_started" });
    expect(await fb.look(FB, started)).toEqual({ state: "waiting" });
    status({ status: "in_progress" });
    await fb.publish(FB, started.ref!, item);
    expect(world.made(/video_reels/)).toHaveLength(2);
    world.wait(2 * HOUR);
    status({ status: "not_started" });
    expect(await fb.look(FB, started)).toMatchObject({ state: "ready" });
    status({ status: "error" });
    expect(await fb.look(FB, started)).toEqual({
      state: "refused",
      problem: "refused",
    });
    status({ status: "completed", publish_status: "scheduled" });
    expect(await fb.look(FB, started)).toEqual({ state: "unknown" });
    status({ status: "complete" });
    expect(await fb.look(FB, started)).toMatchObject({ state: "online" });
    status({ status: "not_started" }, { video_status: "expired" });
    expect(await fb.look(FB, started)).toEqual({ state: "gone" });
  });

  test("`publish_status`: an error is a refusal, and two answers at once are none", async () => {
    const { fb, world } = lab();
    const started = await fb.start(FB, item);
    const reel = world.reels[0]!;
    reel.failed = true;
    expect(await fb.look(FB, started)).toEqual({
      state: "refused",
      problem: "refused",
    });
    expect(await problemOf(fb.publish(FB, started.ref!, item))).toBe("refused");
    for (const status of ["in_progress", "not_started", "error"]) {
      const both = () =>
        world.next(new RegExp(`/${reel.id}\\?`), {
          body: {
            status: {
              video_status: "ready",
              uploading_phase: { status: "completed" },
              processing_phase: { status: "completed" },
              publishing_phase: { status, publish_status: "published" },
            },
          },
        });
      both();
      expect(await fb.look(FB, started)).toEqual({ state: "waiting" });
      both();
      await fb.publish(FB, started.ref!, item);
    }
    expect(world.made(/video_reels/)).toHaveLength(1);
  });

  test("a reel that cannot be read is only gone when the whole list says so", async () => {
    const { fb, world } = lab();
    const started = await fb.start(FB, item);
    await fb.publish(FB, started.ref!, item);
    const { id } = world.reels[0]!;
    world.next(new RegExp(`/${id}\\?`), fail({ error: { code: 100 } }));
    expect(await fb.look(FB, started)).toEqual({ state: "unknown" });
    world.reels = [];
    world.reelsListed = false;
    expect(await fb.look(FB, started)).toEqual({ state: "unknown" });
    world.reelsListed = true;
    expect(await fb.look(FB, started)).toEqual({ state: "gone" });
  });

  test("`finish` that says no is a refusal", async () => {
    const { fb, world } = lab();
    const { ref } = await fb.start(FB, item);
    world.next(/upload_phase=finish/, { body: { success: false } });
    expect(await problemOf(fb.publish(FB, ref!, item))).toBe("refused");
  });

  test("numbers, with reactions and actions added up", async () => {
    const { fb, world } = lab();
    const { ref } = await fb.start(FB, item);
    await fb.publish(FB, ref!, item);
    expect(await fb.numbers(FB, ref!)).toEqual({
      views: 900,
      likes: 25,
      comments: 3,
      shares: 4,
      saves: null,
      averageWatchMs: 18_250,
      after3s: null,
      watching: [1, 0.6, 0.5, 0.4],
      final: false,
    });
    const say = (name: string, value: unknown) =>
      world.next(/video_insights/, {
        body: { data: [{ name, values: [{ value }] }] },
      });
    say("post_video_retention_graph", { "0": 100, "1": 50 });
    expect((await fb.numbers(FB, ref!)).watching).toEqual([1, 0.5]);
    say("post_video_retention_graph", { "0": 1 });
    expect((await fb.numbers(FB, ref!)).watching).toBeNull();
    say("post_video_likes_by_reaction_type", 7);
    expect(await fb.numbers(FB, ref!)).toMatchObject({
      likes: 7,
      comments: null,
    });
  });

  test("finds a reel of its own Page by the id in the link", async () => {
    const { fb, world } = lab();
    const { ref } = await fb.start(FB, item);
    const { id } = world.reels[0]!;
    for (const path of [
      `reel/${id}`,
      `reel/${id}/`,
      `films/videos/${id}/`,
      `films/videos/a-title/${id}`,
      `watch/?v=${id}`,
    ])
      expect(await fb.find(FB, `https://www.facebook.com/${path}`)).toBe(ref);
    expect(
      await fb.find(FB, "https://www.facebook.com/share/r/abc/"),
    ).toBeNull();
    expect(await fb.find(FB, "https://www.facebook.com/reel/5")).toBeNull();
    world.next(/fields=from/, { body: { from: { id: "902" } } });
    expect(await fb.find(FB, `https://www.facebook.com/reel/${id}`)).toBeNull();
    world.next(/fields=from/, "lose");
    expect(
      await problemOf(fb.find(FB, `https://www.facebook.com/reel/${id}`)),
    ).toBe("no_answer");
  });
});

describe("the errors of Meta", () => {
  test.each([
    [190, 463, "sign_in"],
    [10, undefined, "account_refused"],
    [200, undefined, "account_refused"],
    [368, undefined, "account_refused"],
    [25, 2207050, "account_refused"],
    [4, 2207051, "account_refused"],
    [4, undefined, "limit"],
    [80001, undefined, "limit"],
    [352, 2207026, "film_refused"],
    [9004, 2207052, "film_refused"],
    [36004, 2207010, "text_refused"],
    [-2, 2207003, "no_answer"],
    [2, undefined, "no_answer"],
    [100, undefined, "refused"],
  ])("%i/%s is %s", async (code, error_subcode, problem) => {
    const { ig, world } = lab();
    world.next(/media\?/, fail({ error: { code, error_subcode } }));
    expect(await problemOf(ig.start(IG, item))).toBe(problem);
  });

  test("a limit says when, by its header or in an hour; an odd refusal is one all the same", async () => {
    const { ig, world } = lab();
    const limited = async (headers: Record<string, string>) => {
      world.next(/media\?/, { ...fail({ error: { code: 4 } }), headers });
      const error = await ig.start(IG, item).catch((e) => e);
      return error.retryAt.getTime() - world.now;
    };
    expect(await limited({ "retry-after": "120" })).toBe(120_000);
    expect(await limited({})).toBe(HOUR);
    world.next(/media\?/, { status: 404, body: "<html>" });
    expect(await problemOf(ig.start(IG, item))).toBe("refused");
    world.next(/media\?/, { status: 502, body: "<html>" });
    expect(await problemOf(ig.start(IG, item))).toBe("no_answer");
    world.next(/media\?/, {
      status: 302,
      headers: { location: "https://elsewhere.example" },
    });
    expect(await problemOf(ig.start(IG, item))).toBe("no_answer");
    world.next(
      /media\?/,
      fail({ error: { code: 1, is_transient: true } }, 500),
    );
    expect(await problemOf(ig.start(IG, item))).toBe("no_answer");
  });
});

describe("YouTube", () => {
  const sent = async (l = lab(), more: Partial<PostItem> = {}) => {
    const started = await l.yt.start(YT, { ...item, ...more });
    await upload(l, started.upload!);
    const look = await l.yt.look(YT, started);
    if (look.state !== "ready") throw new Error(look.state);
    return { ...l, started, ref: look.ref, video: l.world.tubes[0]! };
  };

  test("a video is private from the first byte, with the label only when it is wanted", async () => {
    const { video, world } = await sent();
    expect(video.status).toMatchObject({
      privacyStatus: "private",
      containsSyntheticMedia: true,
    });
    expect(world.publicTubes).toEqual([]);
    const plain = await sent(undefined, { aiLabel: false });
    expect(plain.video.status).not.toHaveProperty("containsSyntheticMedia");
  });

  test("a film on its way waits; a session that ended is gone", async () => {
    const l = lab();
    const started = await l.yt.start(YT, item);
    expect(await l.yt.look(YT, started)).toEqual({ state: "waiting" });
    await upload(l, started.upload!, 400);
    expect(await l.yt.look(YT, started)).toEqual({ state: "waiting" });
    l.world.sessions.clear();
    expect(await l.yt.look(YT, started)).toEqual({ state: "gone" });
    // An address that is none of Google's is not called.
    const calls = l.world.calls.length;
    expect(
      await l.yt.look(YT, {
        ref: null,
        upload: "https://elsewhere.example/1#bytes=5",
      }),
    ).toEqual({ state: "gone" });
    expect(l.world.calls.length).toBe(calls);
  });

  test("it waits until the film is processed: a cover would be refused before", async () => {
    const l = lab();
    l.world.slowMs = HOUR;
    const started = await l.yt.start(YT, item);
    await upload(l, started.upload!);
    expect(await l.yt.look(YT, started)).toEqual({ state: "waiting" });
    l.world.next(/processingDetails/, {
      body: {
        items: [{ processingDetails: { processingStatus: "terminated" } }],
      },
    });
    expect(await l.yt.look(YT, started)).toEqual({
      state: "refused",
      problem: "film_refused",
    });
    l.world.wait(HOUR);
    expect(await l.yt.look(YT, started)).toMatchObject({ state: "ready" });
  });

  test("an upload address that leads elsewhere is not given to the worker", async () => {
    const { yt, world } = lab();
    for (const location of [
      "https://googleapis.com.example/1",
      "http://www.googleapis.com/1",
      "",
    ]) {
      world.next(/^POST .*\/upload\//, { headers: { location } });
      expect(await problemOf(yt.start(YT, item))).toBe("no_answer");
    }
  });

  test("a change keeps all that it does not change", async () => {
    const { yt, ref, world } = await sent();
    const v = world.tubes[0]!;
    v.snippet = {
      ...v.snippet,
      categoryId: "28",
      tags: ["one"],
      defaultAudioLanguage: "fr",
    } as never;
    v.status.license = "creativeCommon";
    await yt.early!.change(YT, ref, {
      publishAt: new Date(world.now + HOUR),
      texts: { title: "New", description: "Words" },
    });
    expect(v.snippet).toEqual({
      title: "New",
      description: "Words",
      categoryId: "28",
      tags: ["one"],
      defaultAudioLanguage: "fr",
    });
    expect(v.status).toEqual({
      privacyStatus: "private",
      publishAt: new Date(world.now + HOUR).toISOString(),
      license: "creativeCommon",
      embeddable: true,
      publicStatsViewable: true,
      containsSyntheticMedia: true,
    });
  });

  test("no hour that is past or a moment away: YouTube would publish at once", async () => {
    const { yt, ref, world } = await sent();
    for (const ms of [-HOUR, 0, 5000, 59_000])
      expect(
        await problemOf(
          yt.early!.change(YT, ref, {
            publishAt: new Date(world.now + ms),
            texts: item.texts,
          }),
        ),
      ).toBe("refused");
    expect(world.publicTubes).toEqual([]);
    await yt.publish(YT, ref, item);
    expect(
      await problemOf(
        yt.early!.change(YT, ref, {
          publishAt: new Date(world.now + HOUR),
          texts: item.texts,
        }),
      ),
    ).toBe("refused");
  });

  test("a take-back first removes the hour, and deletes nothing it does not see private", async () => {
    const plan = async () => {
      const l = await sent();
      await l.yt.early!.change(YT, l.ref, {
        publishAt: new Date(l.world.now + HOUR),
        texts: item.texts,
      });
      l.world.calls.length = 0;
      return l;
    };
    const { yt, ref, world } = await plan();
    await yt.early!.takeBack(YT, ref);
    expect(world.calls.map((c) => c.method)).toEqual([
      "GET",
      "PUT",
      "GET",
      "DELETE",
    ]);
    // Its hour comes while it is taken back: it stays.
    const late = await plan();
    late.world.wait(HOUR - 59_000);
    expect(await problemOf(late.yt.early!.takeBack(YT, late.ref))).toBe(
      "refused",
    );
    // Its hour is still there after that: not deleted. Then made public by hand.
    const hand = await plan();
    hand.world.next(/^PUT/, { body: {} });
    expect(await hand.yt.early!.takeBack(YT, hand.ref)).toBe("not_yet");
    hand.world.tubes[0]!.status = { privacyStatus: "unlisted" };
    expect(await problemOf(hand.yt.early!.takeBack(YT, hand.ref))).toBe(
      "refused",
    );
    expect(hand.world.tubes).toHaveLength(1);
    // Deleted there meanwhile.
    const gone = await plan();
    gone.world.next(
      /^DELETE/,
      fail({ error: { errors: [{ reason: "videoNotFound" }] } }, 404),
    );
    await gone.yt.early!.takeBack(YT, gone.ref);
    const no = await plan();
    no.world.next(
      /^DELETE/,
      fail({ error: { errors: [{ reason: "forbidden" }] } }, 403),
    );
    expect(await problemOf(no.yt.early!.takeBack(YT, no.ref))).toBe("refused");
    for (const l of [late, hand, gone, no])
      expect(l.world.deletedPublic).toBe(0);
    const between = await plan();
    between.world.next(/^PUT/, { body: {} });
    between.world.next(/^GET .*youtube\/v3\/videos/, {
      body: {
        items: [between.world.tubes[0]].map((v) => ({
          id: v!.id,
          snippet: { channelId: "UC-one" },
          status: v!.status,
        })),
      },
    });
    between.world.next(/^GET .*youtube\/v3\/videos/, { body: { items: [] } });
    await between.yt.early!.takeBack(YT, between.ref);
    expect(between.world.made(/^DELETE/)).toEqual([]);
  });

  test("the old hour that YouTube still shows is looked at again, and not for ever", async () => {
    const plan = async (looks: number, left = HOUR) => {
      const l = await sent();
      const at = l.world.now + left;
      await l.yt.early!.change(YT, l.ref, {
        publishAt: new Date(at),
        texts: item.texts,
      });
      l.world.oldHourLooks = looks;
      l.world.calls.length = 0;
      const back = () =>
        l.yt.early!.takeBack(YT, l.ref).catch((e) => e.problem as string);
      return { ...l, at, back };
    };
    const once = await plan(1);
    expect(await once.back()).toBe("not_yet");
    expect(once.world.made(/^DELETE/)).toEqual([]);
    expect(await once.back()).toBe("gone");
    expect(once.world.tubes).toEqual([]);

    // Each look costs one request: its hour is removed once, and again only later.
    const ever = await plan(Infinity);
    for (let s = 0; s < 120; s += 5) {
      expect(await ever.back(), `${s} s`).toBe("not_yet");
      ever.world.wait(5000);
    }
    expect(ever.world.made(/^PUT .*youtube\/v3\/videos/)).toHaveLength(1);
    expect(await ever.back()).toBe("refused");
    expect(ever.world.made(/^PUT .*youtube\/v3\/videos/)).toHaveLength(2);
    ever.world.wait(60_000);
    expect(await ever.back()).toBe("refused");
    expect(ever.world.made(/^DELETE/)).toEqual([]);

    // Its old hour is near: the owner needs the time.
    const near = await plan(Infinity, 3 * 60_000);
    expect(await near.back()).toBe("refused");
    // That hour comes while it is looked at: it may have been out for a moment.
    const passed = await plan(1);
    expect(await passed.back()).toBe("not_yet");
    passed.world.now = passed.at;
    expect(await passed.back()).toBe("refused");
    expect(await passed.back()).toBe("gone");
    // Made public by hand meanwhile.
    const hand = await plan(1);
    expect(await hand.back()).toBe("not_yet");
    hand.world.tubes[0]!.status = { privacyStatus: "public" };
    expect(await hand.back()).toBe("refused");
    // Another hour given after that is one more to remove.
    const again = await plan(1);
    expect(await again.back()).toBe("not_yet");
    await again.yt.early!.change(YT, again.ref, {
      publishAt: new Date(again.at),
      texts: item.texts,
    });
    expect(await again.back()).toBe("not_yet");
    expect(await again.back()).toBe("gone");
    for (const l of [once, ever, near, passed, hand, again]) {
      expect(l.world.deletedPublic).toBe(0);
      expect(l.world.hidden).toBe(0);
    }
  });

  test("however slow each request is, what was ever public is not deleted, nor hidden", async () => {
    // From the hour that has just passed to one that is far enough, with a
    // whole call spent before any one of its requests, or after it.
    for (const left of [-1, 1, 11, 29, 31, 45, 59, 61, 75, 120])
      for (const request of [0, 1, 2, 3])
        for (const after of [false, true])
          for (const change of [false, true]) {
            const l = await sent();
            const { world, yt, ref } = l;
            const at = world.now + HOUR;
            const texts = item.texts;
            await yt.early!.change(YT, ref, { publishAt: new Date(at), texts });
            world.now = at - left * 1000;
            let n = 0;
            const { handle } = world;
            world.handle = function (call) {
              const slow = n === request;
              n += 1;
              if (slow && !after) this.now += CALL_MS;
              const reply = handle.call(this, call);
              if (slow && after) this.now += CALL_MS;
              return reply;
            };
            const work = change
              ? yt.early!.change(YT, ref, {
                  publishAt: new Date(at + HOUR),
                  texts,
                })
              : yt.early!.takeBack(YT, ref);
            const problem = await problemOf(work);
            const its = `${left} s, request ${request}, ${after ? "after" : "before"}, ${change ? "change" : "take back"}`;
            expect(world.deletedPublic, its).toBe(0);
            expect(world.hidden, its).toBe(0);
            if (left > 100) expect(problem, its).toBe("none");
          }
  });

  test("one that has just arrived may be in no list yet: it waits, and is not sent again", async () => {
    const l = lab();
    l.world.listedAfterMs = 5 * 60_000;
    const started = await l.yt.start(YT, item);
    await upload(l, started.upload!);
    expect(await l.yt.look(YT, started)).toEqual({ state: "waiting" });
    l.world.wait(4 * 60_000);
    expect(await l.yt.look(YT, started)).toEqual({ state: "waiting" });
    l.world.wait(60_000);
    expect(await l.yt.look(YT, started)).toMatchObject({ state: "ready" });
    // It was there once: now it is deleted. One that never comes is, in the end.
    l.world.tubes = [];
    expect(await l.yt.look(YT, started)).toEqual({ state: "gone" });
    const yt = l.make().parts.youtube_shorts;
    expect(await yt.look(YT, started)).toEqual({ state: "waiting" });
    l.world.wait(10 * 60_000);
    expect(await yt.look(YT, started)).toEqual({ state: "gone" });
  });

  test("an access of an hour is kept, and renewed once when it ended", async () => {
    const { yt, world } = lab();
    await yt.account(YT);
    await yt.account(YT);
    expect(world.made(/oauth2/)).toHaveLength(1);
    world.endAccessTokens();
    await yt.account(YT);
    expect(world.made(/oauth2/)).toHaveLength(2);
    world.wait(2 * HOUR);
    await yt.account(YT);
    expect(world.made(/oauth2/)).toHaveLength(3);
    world.next(/channels/, fail({ error: {} }, 401));
    world.next(/channels/, fail({ error: {} }, 401));
    expect(await problemOf(yt.account(YT))).toBe("sign_in");
    world.endAccessTokens();
    world.next(/oauth2/, fail({}, 503));
    expect(await problemOf(yt.account(YT))).toBe("no_answer");
  });

  test("an access that is good for another channel, or for none", async () => {
    const { yt, world } = lab();
    expect(await problemOf(yt.account({ ...YT, externalId: "UC-two" }))).toBe(
      "sign_in",
    );
    world.channels = [];
    expect(await problemOf(yt.account(YT))).toBe("account_refused");
  });

  test.each([
    ["quotaExceeded", 403, "limit"],
    ["uploadLimitExceeded", 400, "limit"],
    ["rateLimitExceeded", 403, "limit"],
    ["insufficientPermissions", 403, "sign_in"],
    ["channelSuspended", 403, "account_refused"],
    ["invalidDescription", 400, "text_refused"],
    ["backendError", 503, "no_answer"],
    ["somethingNew", 429, "limit"],
    ["somethingNew", 409, "no_answer"],
    ["somethingNew", 400, "refused"],
  ])("%s (%i) is %s", async (reason, status, problem) => {
    const { yt, world } = lab();
    world.next(
      /^POST .*\/upload\//,
      fail({ error: { errors: [{ reason }] } }, status),
    );
    expect(await problemOf(yt.start(YT, item))).toBe(problem);
  });

  test("the quota is new at midnight in California, winter and summer", () => {
    const at = (iso: string) => nextQuotaDay(Date.parse(iso)).toISOString();
    expect(at("2027-01-06T12:00:00Z")).toBe("2027-01-07T08:01:00.000Z");
    expect(at("2027-07-06T06:59:00Z")).toBe("2027-07-06T07:01:00.000Z");
  });

  test("numbers, and without the reports only what the video itself tells", async () => {
    const { yt, ref, world } = await sent();
    await yt.publish(YT, ref, item);
    expect(await yt.numbers(YT, ref)).toMatchObject({
      views: 700,
      shares: null,
      watching: null,
      final: false,
    });
    world.wait(72 * HOUR);
    expect(await yt.numbers(YT, ref)).toEqual({
      views: 700,
      likes: 21,
      comments: null,
      shares: 6,
      saves: null,
      averageWatchMs: 17_000,
      after3s: null,
      watching: [1.2, 0.9, 0.4],
      final: true,
    });
    world.refreshTokens.get("refresh-1")!.scope = "youtube.force-ssl";
    expect(await yt.numbers(YT, ref)).toMatchObject({
      views: 700,
      averageWatchMs: null,
      watching: null,
    });
    world.next(/reports/, "lose");
    expect(await problemOf(yt.numbers(YT, ref))).toBe("no_answer");
  });

  test("the cover goes to an address of its own", async () => {
    const l = await sent();
    const to = await l.yt.cover!(YT, l.ref, {
      bytes: 1000,
      mime: "image/jpeg",
    });
    await upload(l, to);
    expect(l.video.cover).toBe(1);
    expect(
      l.world.made(/thumbnails\/set/)[0]!.headers["x-upload-content-type"],
    ).toBe("image/jpeg");
  });

  test("finds a video of its own channel at every form of its link", async () => {
    const { yt, ref } = await sent();
    for (const link of [
      `https://www.youtube.com/shorts/${ref}`,
      `https://youtube.com/watch?v=${ref}&t=1`,
      `https://youtu.be/${ref}?x=1`,
    ])
      expect(await yt.find(YT, link)).toBe(ref);
    for (const link of [
      "https://www.youtube.com/@films",
      `https://youtube.example/shorts/${ref}`,
      "nothing",
      "https://youtu.be/none",
    ])
      expect(await yt.find(YT, link)).toBeNull();
    expect(yt.early!.manage("a/b")).toBe(
      "https://studio.youtube.com/video/a%2Fb/edit",
    );
  });
});

describe("what is switched on", () => {
  test("nothing without keys; each company by itself, and the other one is never called", async () => {
    expect(realPlatforms({})).toBeUndefined();
    const { world } = lab();
    const only = realPlatforms(
      { google: CLIENT },
      { fetchImpl: server.fetch(world) },
    )!;
    expect(only).toMatchObject({ kind: "real", on: ["youtube_shorts"] });
    expect(realPlatforms({ meta: APP })!.on).toEqual(["instagram", "facebook"]);
    const all: [PlatformPart, Who][] = [
      [only.parts.facebook, FB],
      [only.parts.tiktok, FB],
      [realPlatforms({ meta: APP })!.parts.youtube_shorts, YT],
    ];
    for (const [part, who] of all) {
      expect(part.can).toBe(PLATFORM_CAN[part.platform]);
      expect(part.early?.manage("1") ?? "https://").toContain("https://");
      expect(await problemOf(part.start(who, item))).toBe("no_answer");
      expect(await problemOf(part.look(who, { ref: "1", upload: null }))).toBe(
        "no_answer",
      );
    }
    expect(world.calls).toEqual([]);
  });

  test("Meta's sign-in has its secrets in two addresses, as documented: none gets into an error", async () => {
    const { world, signIns } = lab();
    const meta = signIns.find((s) => s.platforms.includes("facebook"))!;
    const { inspect } = await import("node:util");
    const redirectUri = "http://localhost:8080/api/accounts/back";
    const url = meta.url({
      state: "s",
      redirectUri,
      challenge: "c",
      instagramOnly: false,
    });
    const secrets = [APP.appSecret, "person-", "code-", "client_secret"];
    const finish = async (part: typeof meta) => {
      const code = world.allow(url).searchParams.get("code")!;
      return part
        .finish({
          code,
          redirectUri,
          verifier: "v",
          instagramOnly: false,
          signal: AbortSignal.timeout(5000),
        })
        .then(
          () => expect.unreachable("it was to fail"),
          (error: unknown) =>
            inspect(error, { depth: 9, showHidden: true }) +
            String((error as Error).stack),
        );
    };
    const said: string[] = [];
    for (const which of [/code=/, /fb_exchange_token/])
      for (const fault of [
        "lose" as const,
        { status: 500, body: `client_secret=${APP.appSecret}` },
        fail({ error: { code: 1, message: APP.appSecret } }),
        { body: { access_token: 5, quoted: "person-short" } },
      ]) {
        world.next(which, fault);
        said.push(await finish(meta));
      }
    // And where the network itself names the address.
    const broken = realPlatforms(
      { meta: APP },
      {
        fetchImpl: (to) => {
          const address = to instanceof Request ? to.url : to.toString();
          throw new TypeError(`fetch failed: ${address}`, { cause: address });
        },
      },
    )!;
    said.push(await finish(broken.signIns[0]! as typeof meta));
    expect(said).toHaveLength(9);
    for (const s of secrets) expect(said.join()).not.toContain(s);
    // These two and no other call carry the key of the app in the address.
    expect(
      world.calls
        .filter((c) => c.query.has("client_secret"))
        .map((c) => c.path),
    ).toEqual(
      world.calls
        .filter((c) => c.path.endsWith("/access_token"))
        .map((c) => c.path),
    );
  });

  test("no secret in an address or an error, whatever a platform answers", async () => {
    const l = lab();
    const { ig, fb, yt, world } = l;
    const secrets = [
      IG.secret,
      YT.secret,
      APP.appSecret,
      CLIENT.clientSecret,
      LINK,
      "signature",
    ];
    const errors: unknown[] = [];
    const hear = (work: Promise<unknown>) =>
      work.catch((e: unknown) => errors.push(e));
    await hear(ig.start(IG, { ...item, texts: { caption: "a".repeat(2201) } }));
    world.next(/rupload/, fail({ message: LINK }));
    await hear(fb.start(FB, item));
    world.next(/media\?/, "lose");
    await hear(ig.start(IG, item));
    await hear(
      yt.start(YT, { ...item, texts: { title: "<", description: "" } }),
    );
    world.next(/oauth2/, "lose");
    world.endAccessTokens();
    await hear(yt.account(YT));
    await hear(yt.account({ ...YT, secret: "ended" }));
    expect(errors).toHaveLength(6);
    const { inspect } = await import("node:util");
    const said = errors.map((e) => inspect(e, { depth: 9, showHidden: true }));
    const parts = inspect([ig, fb, yt, l.signIns], { depth: 9 });
    for (const s of secrets) {
      expect(said.join()).not.toContain(s);
      expect(parts).not.toContain(s);
    }
    // The proof is public by design, the access is in a header.
    for (const c of world.calls)
      for (const s of [IG.secret, YT.secret, "signature"])
        expect(`${c.path}?${c.query}`).not.toContain(s);
  });
});
