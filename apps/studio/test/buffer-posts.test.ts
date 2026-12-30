import type { PostNumbers } from "@media/schema";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { PlatformPart, PostItem } from "../src/posting/platform.js";
import { COVER_MS } from "../src/posting/real/buffer-posts.js";
import { realPlatforms } from "../src/posting/real/index.js";
import {
  BUFFER_ACCOUNT,
  FakeBuffer,
  FakeBufferServer,
  OTHER_BUFFER_ACCOUNT,
  typedError,
} from "./helpers/fake-buffer.js";
import { platformContract } from "./helpers/platform-contract.js";

// V16-3 (#468, FR-PO-5, FR-PO-6, FR-PO-9): TikTok through a local Buffer.

const server = new FakeBufferServer();
let world: FakeBuffer;
let part: PlatformPart;
beforeAll(() => server.start());
afterAll(() => server.stop());
function lab() {
  world = server.world = new FakeBuffer();
  const its = world;
  part = realPlatforms(
    { buffer: true },
    { fetchImpl: server.fetch, now: () => its.now },
  )!.parts.tiktok;
}

const who = BUFFER_ACCOUNT;
const ended = {
  ...who,
  secret: JSON.stringify({ key: "ended-key", organizationId: "org-1" }),
};

/** Reading is #469's: until then these two stand in, so that all else is tested. */
function withReading(its: PlatformPart): PlatformPart {
  const sent = async (w: typeof who) => {
    await its.account(w);
    return world.online.filter((p) => p.channelId === w.externalId);
  };
  return {
    ...its,
    find: async (w, link) => {
      const post = (await sent(w)).find((p) =>
        p.externalLink!.startsWith(link),
      );
      return post ? `post:${post.id}` : null;
    },
    numbers: async (w, ref) => {
      if (!(await sent(w)).some((p) => ref === `post:${p.id}`))
        return its.publish(w, "none", { texts: {}, aiLabel: true }) as never;
      return {
        ...{ views: 1, likes: 1, comments: 1, shares: 1, saves: null },
        ...{ averageWatchMs: null, after3s: null, watching: null },
        final: false,
      } satisfies PostNumbers;
    },
  };
}

platformContract("tiktok", () => {
  lab();
  return {
    part: withReading(part),
    who,
    other: OTHER_BUFFER_ACCOUNT,
    signedOut: ended,
    now: () => world.now,
    wait: (ms) => world.wait(ms),
    sendFilm: () => Promise.reject(new Error("it fetches the film itself")),
    badFilm: () => world.badFilm(),
    loseAnswer: (call) =>
      world.next(call === "start" ? "Upload" : "Publish", "lose"),
    overLimit: () => void (world.atLimit = true),
    lose: (ref) => {
      world.posts = world.posts.filter((p) => ref !== `post:${p.id}`);
    },
    online: () => world.online.length,
  };
});

const LINK = "https://films.example/1.mp4?signature=made-up";
const item: PostItem = {
  film: { url: LINK, bytes: 1000 },
  coverUrl: null,
  texts: { caption: "A caption. #one" },
  aiLabel: true,
  publishAt: null,
};
const drafted = async () => {
  const started = await part.start(who, item);
  const look = await part.look(who, started);
  if (look.state !== "ready") throw new Error(look.state);
  return { started, ref: look.ref };
};
const names = () => world.calls.map((c) => c.name);

describe("a post", () => {
  beforeEach(lab);

  test("a hidden draft first, then its words, its label, its frame, and always automatic", async () => {
    const { ref } = await drafted();
    expect(ref).toBe(`post:${world.posts[0]!.id}`);
    expect(world.posts[0]).toMatchObject({ status: "draft", text: "" });
    expect(world.calls[0]!.headers.prefer).toBe("wait=15");
    await part.publish(who, ref, { ...item, aiLabel: false });
    expect(world.online[0]).toMatchObject({
      text: "A caption. #one",
      isAiGenerated: false,
      schedulingType: "automatic",
      thumbnailOffset: COVER_MS,
    });
    const other = await drafted();
    await part.publish(who, other.ref, item);
    expect(world.online[1]!.isAiGenerated).toBe(true);
    expect(await part.look(who, { ref, upload: null })).toEqual({
      state: "online",
      ref,
      link: `https://www.tiktok.com/@films1/video/7${ref.slice(-3)}`,
    });
  });

  test("a film that is still on its way has no draft yet", async () => {
    world.storeMs = 60_000;
    const started = await part.start(who, item);
    expect(await part.look(who, started)).toEqual({ state: "waiting" });
    expect(names()).toEqual(["Upload", "Film"]);
    world.wait(60_000);
    expect(await part.look(who, started)).toMatchObject({ state: "ready" });
    // Deleted there after seven days.
    world.assets = [];
    world.posts = [];
    expect(await part.look(who, started)).toEqual({ state: "gone" });
  });

  test("a lost answer to the draft: the next look finds it, and makes no second one", async () => {
    const started = await part.start(who, item);
    world.next("Draft", "lose");
    await expect(part.look(who, started)).rejects.toMatchObject({
      problem: "no_answer",
    });
    const ref = `post:${world.posts[0]!.id}`;
    expect(await part.look(who, started)).toEqual({ state: "ready", ref });
    // Even when it went out meanwhile.
    await part.publish(who, ref, item);
    expect(await part.look(who, started)).toMatchObject({ state: "online" });
    expect(world.posts).toHaveLength(1);
  });

  test("while it is being sent it waits, and is not sent again", async () => {
    world.sendMs = 60_000;
    const { ref } = await drafted();
    await part.publish(who, ref, item);
    expect(await part.look(who, { ref, upload: null })).toEqual({
      state: "waiting",
    });
    await part.publish(who, ref, item);
    expect(world.sends).toBe(1);
  });

  test("a stale read: Buffer says it is being sent, and that is no bad key", async () => {
    for (const [status, problem] of [
      ["sending", null],
      ["sent", null],
      ["draft", "refused"],
    ] as const) {
      const { ref } = await drafted();
      const post = world.posts.at(-1)!;
      const { handle } = world;
      world.handle = function (call) {
        if (call.name !== "Edit") return handle.call(this, call);
        Object.assign(post, { status, sentAt: Infinity });
        return typedError("editPost", "UnauthorizedError");
      };
      const error = await part.publish(who, ref, item).catch((e) => e);
      expect(error?.problem ?? null).toBe(problem);
      world.handle = handle;
    }
    // And when that cannot be read, nobody knows.
    const { ref } = await drafted();
    world.next("Publish", typedError("publishPostNow", "UnauthorizedError"));
    world.next("Post", { status: 429 });
    await expect(part.publish(who, ref, item)).rejects.toMatchObject({
      problem: "no_answer",
    });
  });

  test("every state Buffer knows", async () => {
    const { ref } = await drafted();
    const post = world.posts[0]!;
    const look = async (change: object) => {
      Object.assign(post, change);
      return part.look(who, { ref, upload: null });
    };
    for (const status of ["draft", "needs_approval", "scheduled"])
      expect(await look({ status })).toEqual({ state: "ready", ref });
    expect(await look({ status: "new to us" })).toEqual({ state: "unknown" });
    for (const [error, problem] of [
      ["You reached TikTok's posting limit", "limit"],
      ["Please reconnect the channel", "account_refused"],
      ["The caption is not allowed", "text_refused"],
      ["This video format is not supported", "film_refused"],
      ["Something else", "refused"],
    ])
      expect(await look({ status: "error", error })).toEqual({
        state: "refused",
        problem,
      });
    await expect(part.publish(who, ref, item)).rejects.toMatchObject({
      problem: "refused",
    });
    // It can be out all the same: only the owner can tell.
    for (const error of ["The request timed out", "It may have been posted"])
      expect(await look({ status: "error", error })).toEqual({
        state: "unknown",
      });
    // Without a link of its own, or with an odd one: the account's.
    for (const externalLink of [null, "no link", "http://elsewhere.example"])
      expect(await look({ status: "sent", externalLink })).toMatchObject({
        link: "https://www.tiktok.com/@films1",
      });
  });

  test("gone is only said while the account itself still answers", async () => {
    const { ref } = await drafted();
    world.posts = [];
    const look = () => part.look(who, { ref, upload: null });
    expect(await look()).toEqual({ state: "gone" });
    world.channels = [];
    await expect(look()).rejects.toMatchObject({ problem: "account_refused" });
    await expect(part.publish(who, ref, item)).rejects.toMatchObject({
      problem: "refused",
    });
  });

  test("two channels with one key: neither has the film or the post of the other", async () => {
    const { started, ref } = await drafted();
    const other = { ...who, externalId: "chan-3" };
    for (const its of [started, { ref, upload: null } as const])
      expect(await part.look(other, its)).toEqual({ state: "gone" });
    await expect(part.publish(other, ref, item)).rejects.toMatchObject({
      problem: "refused",
    });
    expect(world.posts).toHaveLength(1);
  });

  test.each([
    [401, "sign_in"],
    [403, "sign_in"],
    [413, "film_refused"],
    [415, "film_refused"],
    [422, "film_refused"],
    [400, "refused"],
    [429, "limit"],
    [502, "no_answer"],
    [504, "no_answer"],
  ])("the upload answers %d: %s", async (status, problem) => {
    world.next("Upload", {
      status,
      headers: { "retry-after": "90" },
      body: { error: LINK },
    });
    const error = await part.start(who, item).catch((e) => e);
    expect(error).toMatchObject({
      problem,
      retryAt: status === 429 ? new Date(world.now + 90_000) : null,
    });
    expect(`${error.stack}`).not.toContain("signature");
  });

  test.each([
    ["UnauthorizedError", { problem: "account_refused" }],
    ["UnexpectedError", { problem: "no_answer" }],
    ["RestProxyError", { problem: "no_answer" }],
    ["LimitReachedError", { problem: "limit" }],
  ])("no draft, %s", async (type, problem) => {
    const started = await part.start(who, item);
    world.next("Draft", typedError("createPost", type));
    await expect(part.look(who, started)).rejects.toMatchObject(problem);
  });

  test("a draft that is refused, and a key without the permission", async () => {
    const started = await part.start(who, item);
    world.next("Draft", typedError("createPost", "InvalidInputError"));
    expect(await part.look(who, started)).toEqual({
      state: "refused",
      problem: "refused",
    });
    world.next("Draft", {
      body: { errors: [{ extensions: { code: "INSUFFICIENT_SCOPE" } }] },
    });
    await expect(part.look(who, started)).rejects.toMatchObject({
      problem: "sign_in",
    });
    world.next("Draft", { status: 403 });
    await expect(part.look(who, started)).rejects.toMatchObject({
      problem: "sign_in",
    });
  });

  test("each limit says when to try again", async () => {
    const { ref } = await drafted();
    const at = async () => {
      const error = await part.publish(who, ref, item).catch((e) => e);
      expect(error.problem).toBe("limit");
      return error.retryAt.toISOString();
    };
    // Noon in London is 13:00 in Paris, where the day of the account ends.
    world.atLimit = true;
    expect(await at()).toBe("2027-01-06T23:00:00.000Z");
    world.atLimit = false;
    const limit = (more: object) =>
      world.next("Edit", typedError("editPost", "LimitReachedError", more));
    limit({ usageLimit: { resetsAt: "2027-01-08T00:00:00.000Z" } });
    expect(await at()).toBe("2027-01-08T00:00:00.000Z");
    limit({ usageLimit: null });
    expect(await at()).toBe("2027-01-06T13:00:00.000Z");
    world.next("Publish", {
      status: 429,
      headers: { ratelimit: '"30d"; r=0; t=864000' },
    });
    expect(await at()).toBe("2027-01-16T12:00:00.000Z");
    expect(world.sends).toBe(0);
  });

  test("a draft is deleted by its film too; twice is no error", async () => {
    const { started, ref } = await drafted();
    await part.discard!(who, started.ref!);
    expect(world.posts).toEqual([]);
    await part.discard!(who, ref);
    await part.discard!(who, started.ref!);
    const next = await drafted();
    world.next("Delete", typedError("deletePost", "VoidMutationError"));
    await expect(part.discard!(who, next.ref)).rejects.toMatchObject({
      problem: "no_answer",
    });
  });
});
