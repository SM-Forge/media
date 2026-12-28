// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { STEP_KINDS, type PostingPlatform } from "@media/schema";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { markTold, planByItself } from "../../src/autopilot/one-yes.js";
import {
  account,
  asset,
  autopilotChannel,
  autopilotStart,
  channel,
  channelPosting,
  post,
  step,
  video,
} from "../../src/db/schema.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { standingsOf } from "../../src/autopilot/standing.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { dayAndTime } from "../../src/web/one-yes.js";
import { freshDatabase } from "../helpers/db.js";
import { channelInput } from "../helpers/fixtures.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  heading,
  link,
  location,
  render,
  text,
  until,
} from "./harness.js";

// V14-6 (#401, PRD FR-AP-5): the page of the one yes, and its card in the Inbox.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;
const db = () => fresh.database.db;
/** On the hour, more than a day from now. */
const soon = () => new Date(Math.ceil(Date.now() / HOUR) * HOUR + 26 * HOUR);

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: db() });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});
beforeEach(async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  await db().delete(video);
  await db().delete(autopilotStart);
  await db().delete(channel);
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput("small-wonders"),
      name: "Small Wonders",
      platforms: ["instagram", "youtube_shorts", "tiktok"],
    })
    .returning();
  channelId = c!.id;
  await db()
    .insert(channelPosting)
    .values({
      channelId,
      hours: [{ time: "17:30", days: [1, 2, 3, 4, 5, 6, 7] }],
      timeZone: "Europe/Paris",
      before: "nothing",
    });
  await db().insert(autopilotChannel).values({ channelId, on: true });
  for (const platform of ["instagram", "youtube_shorts"] as PostingPlatform[])
    await db().insert(account).values({
      channelId,
      platform,
      externalId: platform,
      name: "smallwonders",
      sealed: "x",
      state: "connected",
      connectedAt: new Date(),
      checkedAt: new Date(),
    });
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

async function finished(hour: Date | null = soon(), begun = true) {
  const title = "Why a zipper holds";
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title,
      status: "done",
      topic: { type: "text", text: title },
    })
    .returning();
  const id = v!.id;
  const [a] = await db()
    .insert(asset)
    .values({
      kind: "final",
      objectKey: `60d/${randomUUID()}`,
      ttlClass: "60d",
      bytes: 1000,
      sha256: "a".repeat(64),
      mime: "video/mp4",
      videoId: id,
      verifiedAt: new Date(),
    })
    .returning();
  await db()
    .insert(step)
    .values(
      STEP_KINDS.map((kind) => ({
        videoId: id,
        kind,
        version: 1,
        status: "approved" as const,
        output:
          kind === "final"
            ? { durationMs: 54_000, videoAssetId: a!.id }
            : kind === "publish_pack"
              ? words("Tiny hooks")
              : null,
      })),
    );
  if (begun) {
    await db()
      .insert(autopilotStart)
      .values({ channelId, videoId: id, startedAt: new Date(), hour });
    await db().transaction(async (tx) => {
      await (await planByItself(tx, { id, channelId, title }))!();
    });
  }
  return id;
}
const words = (caption: string) => ({
  coverTitle: "One",
  posts: {
    instagram: { caption },
    facebook: { text: caption },
    tiktok: { caption },
    youtube_shorts: { title: caption, description: caption },
  },
  hashtags: ["#zip", "#how", "#small"],
  ctaKeyword: null,
  coverAssetId: randomUUID(),
  zipAssetId: randomUUID(),
});
const posts = (id: string) =>
  db().select().from(post).where(eq(post.videoId, id));
const open = (id: string) => render(api, `/videos/${id}/yes`);

test("shows all that goes out, and one press approves it", async () => {
  const at = soon();
  const id = await finished(at);
  await open(id);
  await until(() => expect(heading()).toBe("Why a zipper holds"));
  const when = dayAndTime(at.toISOString(), Date.now());
  expect(text()).toContain(`Post it ${when}?`);
  expect(text()).toContain("Without your yes it does not go out.");
  expect(text()).toContain("54 seconds");
  for (const its of ["Instagram", "YouTube Shorts", "smallwonders"])
    expect(text()).toContain(its);
  expect(text()).toContain("Tiny hooks");
  expect(text()).toContain("you post it by hand");
  await click(button("Yes, post it"));
  await until(() => expect(text()).toContain(`Goes out ${when}`));
  expect(text()).toContain(`It goes out ${when}`);
  const its = await posts(id);
  expect(its.map((p) => p.state).sort()).toEqual([
    "hand",
    "planned",
    "planned",
  ]);
  // From here on it can be stopped, and let go after all.
  await click(button("Stop this video"));
  await until(() => expect(button("Let it go out after all")).toBeTruthy());
  expect(text()).toContain("It does not go out");
  await click(button("Let it go out after all"));
  await until(() => expect(button("Stop this video")).toBeTruthy());
});

test("what changed since it was shown gets no yes: the page says so and shows it", async () => {
  const id = await finished();
  await open(id);
  await until(() => expect(button("Yes, post it")).toBeTruthy());
  await db()
    .update(step)
    .set({ output: words("Other words") })
    .where(and(eq(step.videoId, id), eq(step.kind, "publish_pack")));
  await click(button("Yes, post it"));
  await until(() => expect(text()).toContain("This has changed since"));
  await until(() => expect(text()).toContain("Other words"));
  expect((await posts(id)).every((p) => p.approvedAt === null)).toBe(true);
});

test("the Inbox counts it and takes the answer there", async () => {
  const at = soon();
  const id = await finished(at);
  await render(api, "/inbox");
  const when = dayAndTime(at.toISOString(), Date.now());
  await until(() => expect(text()).toContain("Post “Why a zipper holds”?"));
  expect(heading()).toBe("1 video needs you");
  expect(text()).toContain(`Finished, 54 seconds. Its hour is ${when}.`);
  expect(link("Watch it")!.getAttribute("href")).toBe(`/videos/${id}/yes`);
  await click(button(`Yes, post it ${when}`));
  await until(() => expect(heading()).toBe("Nothing needs you"));
  expect(await api.waitingForYes()).toEqual([]);
});

test("“Not this one” in the Inbox: the video stays, and nothing goes out", async () => {
  const id = await finished();
  await render(api, "/inbox");
  await until(() => expect(button("Not this one")).toBeTruthy());
  await click(button("Not this one"));
  await until(() => expect(text()).toContain("The video stays in Videos"));
  expect((await api.oneYes(id)).state).toBe("no");
});

test("without an hour of its own the owner chooses: the next free one, or now", async () => {
  const id = await finished(new Date(Date.now() - DAY));
  const { next } = await api.oneYes(id);
  await open(id);
  await until(() => expect(button("Post it now")).toBeTruthy());
  expect(text()).toContain("It was not finished in time for its hour.");
  await click(button(`Yes, post it ${dayAndTime(next!, Date.now())}`));
  await until(() => expect(button("Stop this video")).toBeTruthy());
  expect((await api.oneYes(id)).hour).toBe(next);
});

test("late: it says so, and “now” is one press", async () => {
  const id = await finished();
  await db()
    .update(post)
    .set({ plannedAt: new Date(Date.now() - 5 * HOUR) });
  await open(id);
  await until(() => expect(text()).toContain("Its hour has passed"));
  await click(button("Post it now"));
  await until(() => expect(text()).toContain("It goes out now"));
});

test("Full auto: before the message, after it, and one of the first", async () => {
  await db()
    .update(autopilotChannel)
    .set({ mode: "full", changes: { gentle: 1 } });
  const id = await finished();
  await open(id);
  await until(() => expect(text()).toContain("0 of 1 have your yes"));
  await cleanup();
  await db()
    .update(autopilotChannel)
    .set({ changes: { gentle: 0 } });
  const hour = soon();
  const second = await finished(new Date(hour.getTime() + HOUR));
  await open(second);
  await until(() => expect(text()).toContain("You get a message"));
  expect(text()).toContain("unless you stop it");
  await cleanup();
  const at = new Date(hour.getTime() + HOUR);
  // As the message has it.
  const posts = (["instagram", "youtube_shorts"] as const).map((platform) => ({
    platform,
    plannedAt: at,
  }));
  const standings = await standingsOf(db(), second, posts, Date.now());
  const seen = Object.fromEntries(
    [...standings!].map(([platform, { asked }]) => [platform, asked]),
  );
  expect(await markTold(db(), second, { at, seen })).toBe(true);
  await open(second);
  await until(() => expect(text()).toContain("You were told."));
});

test("changing something: the texts and the cover at their step, the film from its gate", async () => {
  const id = await finished();
  await open(id);
  await until(() => expect(button("Change something")).toBeTruthy());
  await click(button("Change something"));
  expect(dialog()!.textContent).toContain("Its hour is kept");
  expect(link("The texts")!.getAttribute("href")).toBe(
    `/videos/${id}?step=publish_pack`,
  );
  expect(link("The cover")!.getAttribute("href")).toBe(
    `/videos/${id}?step=thumbnail`,
  );
  await click(button("The film"));
  await until(() => expect(location()).toBe(`/videos/${id}`));
  expect(await api.oneYes(id)).toMatchObject({ state: "making" });
  await cleanup();
  await open(id);
  await until(() => expect(text()).toContain("It is being made"));
  expect(link("Open the video")).toBeTruthy();
});

test("the states with nothing to decide send the owner on", async () => {
  const id = await finished();
  for (const [set, words] of [
    [{ state: "failed" as const }, "A platform did not take it"],
    [
      { state: "planned" as const, problem: "unsure" as const },
      "Its hour has come",
    ],
    [{ problem: null, postedAt: new Date() }, "It is online"],
  ] as const) {
    await db().update(post).set(set);
    await open(id);
    await until(() => expect(text()).toContain(words));
    expect(link("See its posts")!.getAttribute("href")).toContain("/calendar");
    await cleanup();
  }
});

test("it cannot get a yes now: the reason instead of the button", async () => {
  const id = await finished();
  await db().update(channelPosting).set({ paused: true });
  await open(id);
  await until(() => expect(text()).toContain("stopped or paused"));
  expect(button("Yes, post it")).toBeUndefined();
  expect(button("Not this one")).toBeTruthy();
});

test("a video the owner began has no such page", async () => {
  const id = await finished(null, false);
  await open(id);
  await until(() => expect(text()).toContain("There is no yes to give here"));
  expect(link("Open the video")!.getAttribute("href")).toBe(`/videos/${id}`);
});

test("the Studio does not answer: it says so", async () => {
  await render(
    { ...api, oneYes: () => Promise.reject(new Error("away")) },
    `/videos/${randomUUID()}/yes`,
  );
  await until(() => expect(alert()).toBeTruthy());
});

test("the calendar sends the owner to the page", async () => {
  const id = await finished();
  await render(api, `/posts/${id}/instagram`);
  await until(() => expect(link("See it and say yes")).toBeTruthy());
  expect(link("See it and say yes")!.getAttribute("href")).toBe(
    `/videos/${id}/yes`,
  );
  expect(button("Post it now")).toBeUndefined();
});

test("days in words", () => {
  const now = new Date(2027, 0, 6, 12).getTime();
  const at = (day: number) => new Date(2027, 0, day, 17, 30).toISOString();
  expect([5, 6, 7, 8].map((d) => dayAndTime(at(d), now))).toEqual([
    "yesterday at 17:30",
    "today at 17:30",
    "tomorrow at 17:30",
    "on Fri 8 Jan at 17:30",
  ]);
});
