import { PostingPlatform } from "@media/schema";
import { describe, expect, test } from "vitest";
import type { PostItem } from "../src/posting/platform.js";
import { simulatedPlatforms } from "../src/posting/simulated.js";
import { platformContract } from "./helpers/platform-contract.js";

// V13-1 (PRD FR-PO-8): the simulated platforms pass the shared tests, and can
// be told what goes wrong.

const START = Date.UTC(2027, 0, 6, 12);
const HOUR = 3_600_000;
const item: PostItem = {
  film: { url: "https://films.example/1.mp4", bytes: 1000 },
  coverUrl: null,
  texts: { caption: "One", text: "One", title: "One", description: "One" },
  aiLabel: true,
  publishAt: null,
};

function lab() {
  let now = START;
  const platforms = simulatedPlatforms(() => now);
  return { ...platforms, now: () => now, wait: (ms: number) => (now += ms) };
}

for (const platform of PostingPlatform.options)
  platformContract(platform, () => {
    const { parts, now, wait } = lab();
    const part = parts[platform];
    const signedOut = part.newAccount();
    part.signOut();
    return {
      part,
      who: part.newAccount(),
      other: part.newAccount(2),
      signedOut,
      now,
      wait,
      sendFilm: async (upload) => part.receive(upload),
      badFilm: () => part.next("start", "bad_film"),
      loseAnswer: (call) => part.next(call, "answer_lost"),
      overLimit: () => part.next("publish", "limit"),
      lose: (ref) => part.lose(ref),
      online: () => part.online,
    };
  });

describe("what a simulated platform is told", () => {
  test("it is slow: the film is not ready before its time", async () => {
    const { parts, wait } = lab();
    const part = parts.youtube_shorts;
    const who = part.newAccount();
    part.slowMs = HOUR;
    const started = await part.start(who, item);
    wait(2 * HOUR);
    expect(await part.look(who, started)).toEqual({ state: "waiting" });
    part.receive(started.upload!);
    expect(await part.look(who, started)).toEqual({ state: "waiting" });
    await expect(part.publish(who, "simulated-post-1")).rejects.toMatchObject({
      problem: "refused",
    });
    wait(HOUR);
    expect(await part.look(who, started)).toMatchObject({ state: "ready" });
    expect(() => part.receive("elsewhere")).toThrow("refused");
  });

  test("it refuses, does not answer or cannot tell, once for each time it was told", async () => {
    const { parts } = lab();
    const part = parts.instagram;
    const who = part.newAccount();
    part.next("start", "account_refused");
    part.next("start", "no_answer");
    for (const problem of ["account_refused", "no_answer"])
      await expect(part.start(who, item)).rejects.toMatchObject({ problem });
    expect(part.items).toEqual([]);
    const started = await part.start(who, item);
    part.next("look", "unknown");
    expect(await part.look(who, started)).toEqual({ state: "unknown" });
    expect(await part.look(who, started)).toMatchObject({ state: "ready" });
  });

  test("a day has room for so many posts, and the next one says when", async () => {
    const { parts, now, wait } = lab();
    const part = parts.facebook;
    const who = part.newAccount();
    const post = async () => {
      const { ref } = await part.start(who, item);
      await part.publish(who, ref!);
    };
    for (let i = 0; i < part.can.postsPerDay; i += 1) await post();
    wait(HOUR);
    await expect(post()).rejects.toMatchObject({
      problem: "limit",
      retryAt: new Date(now() + 23 * HOUR),
    });
    wait(23 * HOUR);
    await post();
  });

  test("a video that is online cannot be moved or taken back; one that is gone cannot be published", async () => {
    const { parts } = lab();
    const part = parts.youtube_shorts;
    const who = part.newAccount();
    const started = await part.start(who, item);
    part.receive(started.upload!);
    const ref = "simulated-post-1";
    await expect(part.numbers(who, ref)).rejects.toThrow("refused");
    await part.publish(who, ref);
    await expect(part.early!.takeBack(who, ref)).rejects.toThrow("refused");
    await expect(
      part.early!.change(who, ref, {
        publishAt: new Date(),
        texts: item.texts,
      }),
    ).rejects.toThrow("refused");
    await expect(part.publish(who, "other")).rejects.toThrow("refused");
  });

  test("YouTube refuses < and >, Instagram more than 30 hashtags", async () => {
    const { parts } = lab();
    const { youtube_shorts: yt, instagram: ig } = parts;
    const texts = { title: "a < b", description: "One" };
    await expect(
      yt.start(yt.newAccount(), { ...item, texts }),
    ).rejects.toMatchObject({ problem: "text_refused" });
    await expect(
      ig.start(ig.newAccount(), {
        ...item,
        texts: { caption: "#a ".repeat(31) },
      }),
    ).rejects.toMatchObject({ problem: "text_refused" });
  });
});

describe("a simulated sign-in", () => {
  const redirectUri = "https://studio.example/back";
  const code = "simulated";

  test("one window for Instagram and Facebook, one for YouTube, and it leads back", async () => {
    const [meta, google] = lab().signIns;
    expect(meta!.platforms).toEqual(["instagram", "facebook"]);
    expect(google!.platforms).toEqual(["youtube_shorts"]);
    expect(google!.url({ state: "s1", redirectUri })).toBe(
      `${redirectUri}?code=${code}&state=s1`,
    );
    const [both, page] = await meta!.finish({ code });
    expect(Object.keys(both!.accounts)).toEqual(["instagram", "facebook"]);
    expect(page!.missing).toEqual({ instagram: "not_linked" });
    expect(Object.keys(page!.accounts)).toEqual(["facebook"]);
    expect(await google!.finish({ code })).toHaveLength(2);
  });

  test("one of them can come back alone, or none", async () => {
    const [meta] = lab().signIns;
    meta!.missing = { facebook: "not_allowed" };
    const alone = await meta!.finish({ code });
    expect(alone).toHaveLength(1);
    expect(Object.keys(alone[0]!.accounts)).toEqual(["instagram"]);
    meta!.missing = { facebook: "not_allowed", instagram: "not_linked" };
    expect(await meta!.finish({ code })).toEqual([]);
    await expect(meta!.finish({ code: "other" })).rejects.toMatchObject({
      problem: "sign_in",
    });
  });
});
