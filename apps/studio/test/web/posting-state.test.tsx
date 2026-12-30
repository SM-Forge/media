// @vitest-environment jsdom
import { randomBytes, randomUUID } from "node:crypto";
import type { PostingPlatform } from "@media/schema";
import { and, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import {
  account,
  asset,
  channel,
  channelPosting,
  event,
  post,
  postingRun,
  settings,
  step,
  video,
} from "../../src/db/schema.js";
import { place } from "../../src/posting/accounts.js";
import { Sending } from "../../src/posting/sending.js";
import {
  simulatedPlatforms,
  type SimulatedPlatforms,
} from "../../src/posting/simulated.js";
import { Vault } from "../../src/posting/vault.js";
import type { StudioApi } from "../../src/web/api.js";
import { PHONE } from "../../src/web/phone.js";
import { channelInput } from "../helpers/fixtures.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
  cleanup,
  click,
  dialog,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V13-5 in the browser (PRD FR-PO-5 to FR-PO-7, FR-PO-10): what the owner sees
// and does when a post is late, refused, silent or perhaps online already,
// against a real Studio with simulated platforms.

const HOUR = 3_600_000;
const vault = new Vault(`1:${randomBytes(32).toString("base64")}`);
const platforms: SimulatedPlatforms = simulatedPlatforms(Date.now, true);
let sending!: Sending;
let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
let channelId: string;
beforeAll(async () => {
  lab = await startLab((db) => {
    sending = new Sending({
      db,
      vault,
      platforms,
      files: {
        downloadUrl: (id) =>
          Promise.resolve({ url: `https://files.invalid/${id}` }),
      },
    });
    return { sending };
  });
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());
beforeEach(async () => {
  for (const table of [event, video, channel, settings, postingRun])
    await lab.db.delete(table);
  const [c] = await lab.db
    .insert(channel)
    .values({
      ...channelInput("dev"),
      name: "Dev Shorts",
      platforms: ["instagram", "facebook", "youtube_shorts"],
    })
    .returning();
  channelId = c!.id;
  await lab.db.insert(channelPosting).values({
    channelId,
    hours: [],
    timeZone: "Europe/Paris",
    before: "nothing",
  });
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

async function planned(
  on: readonly PostingPlatform[],
  hours: number,
  more: Partial<typeof post.$inferInsert> = {},
) {
  for (const platform of on) {
    const id = randomUUID();
    const its = platforms.parts[platform].newAccount();
    await lab.db.insert(account).values({
      id,
      channelId,
      platform,
      externalId: its.externalId,
      name: its.name,
      sealed: vault.seal(its.secret, place(id)),
      state: "connected",
      connectedAt: new Date(),
      checkedAt: new Date(),
    });
  }
  const [v] = await lab.db
    .insert(video)
    .values({
      channelId,
      title: "Git stash",
      topic: { type: "text", text: "Git stash" },
      status: "done",
    })
    .returning();
  const videoId = v!.id;
  const videoAssetId = randomUUID();
  await lab.db.insert(asset).values({
    id: videoAssetId,
    kind: "final",
    objectKey: `60d/${videoAssetId}`,
    ttlClass: "60d",
    bytes: 1,
    sha256: "a".repeat(64),
    mime: "video/mp4",
    videoId,
    verifiedAt: new Date(),
  });
  const output = {
    coverTitle: "One",
    posts: {
      instagram: { caption: "Park it." },
      facebook: { text: "Park it." },
      tiktok: { caption: "Park it" },
      youtube_shorts: { title: "Park it", description: "Park it." },
    },
    hashtags: ["#git", "#devtips", "#terminal"],
    ctaKeyword: null,
    coverAssetId: randomUUID(),
    zipAssetId: randomUUID(),
  };
  await lab.db.insert(step).values(
    (["final", "publish_pack"] as const).map((kind) => ({
      videoId,
      kind,
      version: 1,
      status: "approved" as const,
      output: kind === "final" ? { durationMs: 40_000, videoAssetId } : output,
    })),
  );
  await lab.db.insert(post).values(
    on.map((platform) => ({
      videoId,
      channelId,
      platform,
      plannedAt: new Date(Date.now() + hours * HOUR),
      state: "planned" as const,
      ...more,
    })),
  );
  return videoId;
}
const row = async (videoId: string, platform: PostingPlatform = "instagram") =>
  (
    await lab.db
      .select()
      .from(post)
      .where(and(eq(post.videoId, videoId), eq(post.platform, platform)))
  )[0]!;
const press = async (label: string) => {
  await until(() => {
    expect(button(label), label).toBeTruthy();
    expect(button(label)!.disabled, label).toBe(false);
  });
  await click(button(label));
};
const shows = (what: string) => until(() => expect(text()).toContain(what));

test("too late: post it now, after a question, and its story to the end", async () => {
  const id = await planned(["instagram"], -4);
  await sending.run();
  await render(api, `/calendar?video=${id}`);
  await shows("Too late to go out without asking");
  await press("Post it now");
  await until(() =>
    expect(dialog()?.textContent).toContain("only deleted there"),
  );
  await click(
    [...dialog()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Post it now",
    ),
  );
  await until(async () => expect((await row(id)).postedAt).not.toBeNull());
  await cleanup();
  await render(api, `/posts/${id}/instagram`);
  await shows("Checked: it is online");
  expect(text()).toContain("The Studio asked you what to do");
  expect(text()).toContain("You said yes");
  expect(text()).toContain("Marked as made with AI");
  await shows("Park it.");
  expect(
    document.querySelector('a[href^="https://simulated"]')?.textContent,
  ).toContain("Open it on Instagram");
  expect(button("Move")).toBeUndefined();
});

test("online already? Look again, it is not there, it is online with its link", async () => {
  const id = await planned(["instagram"], -1, {
    state: "ask",
    problem: "unsure",
  });
  await render(api, `/posts/${id}/instagram`);
  await shows("Is it online on Instagram?");
  expect(document.querySelector(".post-page .status")!.textContent).toBe(
    "Online already?",
  );
  // Nothing else may be done with it before this is known.
  expect(button("Post it now")).toBeUndefined();
  expect(button("Move")).toBeUndefined();
  await press("Look again");
  await shows("Still no clear answer");
  await press("It is not there: post it");
  await until(() => expect(dialog()?.textContent).toContain("there twice"));
  await press("Cancel");
  expect((await row(id)).problem).toBe("unsure");
  await press("It is online on Instagram");
  await until(() => expect(dialog()?.textContent).toContain("Link (optional)"));
  await type(
    dialog()!.querySelector("input")!,
    "https://www.instagram.com/reel/abc/",
  );
  await press("Mark it as posted");
  await until(async () =>
    expect((await row(id)).link).toBe("https://www.instagram.com/reel/abc/"),
  );
  expect((await row(id)).postedAt).not.toBeNull();
});

test("a question about a platform off the list says so, and offers nothing that is refused (FR-PO-12)", async () => {
  const id = await planned(["instagram"], -4, { state: "ask" });
  await lab.db.update(channel).set({ platforms: ["facebook"] });
  for (const page of [`/posts/${id}/instagram`, `/calendar?video=${id}`]) {
    await render(api, page);
    await shows("It does not go out on Instagram");
    expect(text()).toContain("This channel does not post on Instagram");
    for (const label of ["Post it now", "Move"])
      expect(button(label), label).toBeUndefined();
    expect(text()).not.toContain("Next free hour");
    expect(button("Leave it out")).toBeTruthy();
    await cleanup();
  }
  // Whether it is online already is still a question; sending it again is not.
  await lab.db.update(post).set({ problem: "unsure" });
  await render(api, `/posts/${id}/instagram`);
  await shows("Is it online on Instagram?");
  expect(button("Look again")).toBeTruthy();
  expect(button("It is not there: post it")).toBeUndefined();
});

test("one of two is off the list: the question is about the other (FR-PO-12)", async () => {
  const id = await planned(["instagram", "facebook"], -4, { state: "ask" });
  await lab.db.update(channel).set({ platforms: ["facebook"] });
  await render(api, `/calendar?video=${id}`);
  await shows("Too late to go out without asking");
  expect(text()).toContain("does not post on Instagram");
  await press("Post it now");
  await until(() =>
    expect(dialog()?.textContent).toContain("It goes to Facebook right away"),
  );
});

/** Left at YouTube with this hour, when its account was disconnected. */
const leftWith = (hours: number, state: "ask" | "stopped") =>
  planned(["youtube_shorts"], hours, {
    state,
    problem: "unsure",
    remoteAt: new Date(Date.now() + hours * HOUR),
    story: [
      {
        at: new Date().toISOString(),
        what: "left_there",
        link: "https://studio.youtube.com/video/x/edit",
      },
    ],
  });

test("left at YouTube, before its hour: it goes online by itself, and only a removal there is an answer", async () => {
  const id = await leftWith(2, "stopped");
  const page = `/posts/${id}/youtube_shorts`;
  await render(api, page);
  await shows("Stopped, but YouTube Shorts still publishes it");
  expect(text()).toContain("unless you remove it there");
  expect(text()).not.toContain("It does not go out");
  expect(document.querySelector(".post-page .status")!.textContent).toBe(
    "Still goes online",
  );
  expect(
    [...document.querySelectorAll<HTMLAnchorElement>(".post-acts a")].map(
      (a) => a.href,
    ),
  ).toEqual(["https://studio.youtube.com/video/x/edit"]);
  await press("Let it go out after all");
  // The toast and the page: a question first, and no hour.
  await shows("First say whether it is online there");
  await shows("YouTube Shorts puts it online by itself");
  expect(button("It is not there: post it")).toBeUndefined();
  expect(button("Look again")).toBeUndefined();
  expect(button("Move")).toBeUndefined();
  await press("I removed it there");
  await until(() =>
    expect(dialog()?.textContent).toContain("You removed it from YouTube"),
  );
  await press("It is gone there");
  await until(async () =>
    expect(await row(id, "youtube_shorts")).toMatchObject({
      state: "stopped",
      problem: null,
      remoteAt: null,
    }),
  );
  await shows("It does not go out");
});

test("left at YouTube, its hour has passed: is it online? Both answers are there", async () => {
  const id = await leftWith(-1, "ask");
  await render(api, `/calendar?video=${id}`);
  await shows("Is it online on YouTube Shorts?");
  expect(text()).toContain("so the Studio cannot see it");
  expect(button("I removed it there")).toBeTruthy();
  await press("It is not there: post it");
  await until(() => expect(dialog()?.textContent).toContain("there twice"));
  await press("Cancel");
  await press("Leave it out");
  await shows("It may be online on YouTube Shorts");
});

test("refused: why, a fresh copy, or posted by hand", async () => {
  const id = await planned(["instagram"], -0.5, {
    state: "failed",
    problem: "film_refused",
  });
  await render(api, `/calendar?video=${id}`);
  await shows("Instagram refused the film.");
  expect(button("I posted it myself on Instagram")).toBeTruthy();
  await press("Send a fresh copy");
  await until(async () => expect((await row(id)).postedAt).not.toBeNull());
  await cleanup();
  const none = await planned(["facebook"], -0.5, {
    state: "failed",
    problem: "no_film",
  });
  await render(api, `/posts/${none}/facebook`);
  await shows("Its film is not stored any more");
  expect(button("Send a fresh copy")).toBeUndefined();
  await cleanup();
  const broken = await planned(["youtube_shorts"], -0.5, {
    state: "failed",
    problem: "broken_film",
  });
  await render(api, `/posts/${broken}/youtube_shorts`);
  await shows("The film is broken, so the Studio does not send it.");
  expect(button("Send a fresh copy")).toBeUndefined();
});

test("YouTube has it early; a Stop it does not take is said on every page, with the way there", async () => {
  const id = await planned(["youtube_shorts"], 30);
  await sending.run();
  expect(await row(id, "youtube_shorts")).toMatchObject({
    remote: "scheduled",
  });
  await render(api, `/posts/${id}/youtube_shorts`);
  await shows("YouTube Shorts has it already and publishes it by itself");
  const part = platforms.parts.youtube_shorts;
  for (let i = 0; i < 9; i += 1) part.next("takeBack", "refused");
  await press("Stop it");
  await shows("may still publish it");
  await shows("One post could not be taken back or changed yet");
  expect(
    [...document.querySelectorAll("a")].filter((a) =>
      a.href.includes("/manage/"),
    ),
  ).toHaveLength(2);
  await press("I took it back there");
  await until(() => expect(text()).not.toContain("may still publish it"));
  expect((await api.posting()).stuck).toEqual([]);
});

test("the access ends before the hour: said with the post, in the calendar and on its page", async () => {
  const id = await planned(["youtube_shorts"], 30);
  const ends = (hours: number) =>
    lab.db.update(account).set({ endsAt: new Date(Date.now() + hours * HOUR) });
  await ends(31);
  expect((await api.postStory(id, "youtube_shorts")).post).not.toHaveProperty(
    "accessEndsAt",
  );
  await ends(29);
  await render(api, `/calendar?video=${id}`);
  await shows("The access to YouTube Shorts ends before this hour");
  await cleanup();
  await render(api, `/posts/${id}/youtube_shorts`);
  await shows("The access to YouTube Shorts ends before this hour");
  expect(text()).toContain("cannot send, stop or check this post");
  await cleanup();
  await render(api, `/channels/${channelId}?tab=accounts`);
  await shows("Sign in again before then: after it, posts wait.");
  await cleanup();
  await ends(100);
  await render(api, `/channels/${channelId}?tab=accounts`);
  await shows("1 planned here. Access ends on");
});

test("no answer, and the Studio was asleep: said on top, and gone with one click", async () => {
  await planned(["instagram"], 0);
  const part = platforms.parts.instagram;
  part.next("start", "no_answer");
  await sending.run();
  await lab.db.update(postingRun).set({
    awayFrom: new Date(Date.now() - 2 * HOUR),
    awayTo: new Date(),
  });
  await render(api, "/calendar");
  await shows("No answer from Instagram since");
  await shows("The Studio was asleep or off from");
  await press("OK");
  await until(() => expect(text()).not.toContain("asleep or off"));
  await press("Try now");
  await until(() => expect(text()).not.toContain("No answer from Instagram"));
});

test("one page for each platform, on a phone too, and one for what is gone", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));
  const id = await planned(["instagram", "facebook"], 30);
  await render(api, `/posts/${id}/instagram`);
  await until(() =>
    expect(document.querySelectorAll('[aria-label="Platforms"] a').length).toBe(
      2,
    ),
  );
  expect(
    document.querySelector('.views [aria-current="page"]')!.textContent,
  ).toContain("Instagram");
  await click(document.querySelector('.views a[href$="/facebook"]'));
  await until(() => expect(location()).toContain("/facebook"));
  await shows("Next");
  await cleanup();
  for (const path of [`/posts/${id}/youtube_shorts`, `/posts/${id}/nowhere`]) {
    await render(api, path);
    await shows("It is not on the calendar any more");
    await cleanup();
  }
});

test("the bell says what happened, and leads to that post", async () => {
  const id = await planned(["instagram"], -4);
  await sending.run();
  await render(api, "/activity");
  await shows("The post on Instagram missed its hour. Post it anyway?");
  expect(
    document.querySelector(`a[href="/posts/${id}/instagram"]`),
  ).toBeTruthy();
});

test("TikTok's story names the frame it shows, and a draft that Buffer kept (#468)", async () => {
  const id = await planned(["tiktok"], -1, {
    state: "stopped",
    story: ["cover_failed", "draft_left"].map((what) => ({
      at: new Date().toISOString(),
      what: what as "draft_left",
    })),
  });
  await render(api, `/posts/${id}/tiktok`);
  await shows("it shows a frame of the opening words");
  await shows("Buffer did not confirm that its hidden draft is deleted");
});

test("a planned TikTok post is changed in the Studio, and a question names Buffer (FR-PO-5, FR-PO-6)", async () => {
  await lab.db.update(channel).set({ platforms: ["tiktok"] });
  const id = await planned(["tiktok"], 5);
  for (const before of ["yes", "stop", "nothing"] as const) {
    await lab.db.update(channelPosting).set({ before });
    await render(api, `/posts/${id}/tiktok`);
    await shows("Change it for TikTok here in the Studio, not in Buffer.");
    await cleanup();
  }
  await lab.db.update(post).set({
    state: "ask",
    problem: "unsure",
    plannedAt: new Date(Date.now() - HOUR),
    story: ["sent", "no_answer"].map((what) => ({
      at: new Date().toISOString(),
      what: what as "sent",
    })),
  });
  await cleanup();
  await render(api, `/posts/${id}/tiktok`);
  await shows("Is it online on TikTok?");
  await shows("Sent to Buffer. Nobody can see it yet");
  expect(text()).toContain("No answer from Buffer.");
  expect(text()).toContain(
    "no clear answer. Look there. For TikTok, look in Buffer too: the post may still wait there. Nothing is sent again",
  );
  await press("It is not there: post it");
  await until(() =>
    expect(dialog()?.textContent).toContain(
      "what has an hour there still goes",
    ),
  );
  await press("Cancel");
});

test("a TikTok post that was sent when the Stop came: where to look", async () => {
  await lab.db.update(channel).set({ platforms: ["tiktok"] });
  const id = await planned(["tiktok"], -1, {
    state: "stopped",
    stuckAt: new Date(),
  });
  await render(api, `/posts/${id}/tiktok`);
  await shows("TikTok may still publish it");
  expect(text()).toContain("look at the account in the TikTok app, and delete");
});
