import { Readable } from "node:stream";
import {
  ChannelInput,
  ChannelUpdate,
  changeOf,
  type Platform,
  type PostingPlatform,
} from "@media/schema";
import { eq } from "drizzle-orm";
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
import { factsOf } from "../src/autopilot/plan-facts.js";
import { ChannelService } from "../src/channels/service.js";
import {
  autopilotStart,
  channel,
  channelPosting,
  event,
  post,
  video,
} from "../src/db/schema.js";
import { lockHours, planFinished } from "../src/posting/planning.js";
import { Sending } from "../src/posting/sending.js";
import {
  begin,
  close,
  db,
  finished,
  offer,
  open,
  press,
  row,
  run,
  studio as autopilotStudio,
  use,
  world,
  yes,
} from "./helpers/one-yes-world.js";
import { AT, HOUR, MINUTE } from "./helpers/posting-world.js";
import { connectAccounts } from "./helpers/sign-in.js";

// FR-PO-12: the channel's list of platforms decides where posts go. An account
// elsewhere gets nothing, and taking a platform off stops its open posts.

let studio: typeof autopilotStudio;
beforeAll(open, 60_000);
afterAll(() => close());
beforeEach(() => vi.setSystemTime(AT - HOUR));
afterEach(() => vi.restoreAllMocks());

const channels = () => new ChannelService(db(), { sending: studio.sending });
const list = async () => (await channels().get(world.channelId)).platforms;
/** The owner saves the channel with this list. */
async function save(...platforms: Platform[]) {
  const { id, archivedAt, deletingAt, voiceVersionId, pictureAssetId, ...its } =
    await channels().get(world.channelId);
  void [archivedAt, deletingAt, voiceVersionId, pictureAssetId];
  return channels().update(id, {
    ...its,
    platforms,
    platformChange: changeOf(its.platforms, platforms),
  });
}
/** A video of the owner's, planned at AT. */
async function byHand(
  on: readonly PostingPlatform[],
  rules: Parameters<typeof world.begin>[1] = {},
) {
  await world.begin(on, rules);
  studio = world.studio();
}
const part = (p: PostingPlatform) => world.platforms.parts[p];
const said = async (p: PostingPlatform) =>
  (await world.row(p))!.story.map((l) => l.what);
async function until(minutes: number) {
  for (;;) {
    await studio.sending.run();
    await world.work(studio.sending);
    if (Date.now() >= AT + minutes * MINUTE) return;
    vi.setSystemTime(Math.min(Date.now() + MINUTE, AT + minutes * MINUTE));
  }
}
const WEEK = [1, 2, 3, 4, 5, 6, 7];
const NOT_THERE = "the channel does not post on";

describe("an account whose platform is not on the list gets nothing", () => {
  test("by hand: not planned by itself, and refused when the owner asks", async () => {
    await byHand(["instagram"], {
      hours: [{ time: "18:00", days: WEEK }],
    });
    await world.connect("facebook", false);
    const id = await world.finished("Second");
    const plan = (platforms: Platform[]) =>
      studio.calendar.plan(id, {
        platforms,
        plannedAt: new Date(AT + 2 * HOUR).toISOString(),
      });
    const { ready } = await studio.calendar.read({
      from: new Date(AT - HOUR).toISOString(),
      to: new Date(AT + HOUR).toISOString(),
    });
    expect(ready[0]).toMatchObject({ videoId: id, platforms: ["instagram"] });
    await expect(plan(["facebook"])).rejects.toThrow(NOT_THERE);
    await expect(plan(["instagram", "facebook"])).rejects.toThrow(NOT_THERE);
    await expect(
      studio.calendar.act(id, { action: "next", platforms: ["facebook"] }),
    ).rejects.toThrow(NOT_THERE);
    await db().transaction((tx) =>
      planFinished(tx, { id, channelId: world.channelId }),
    );
    const rows = await db().select().from(post).where(eq(post.videoId, id));
    expect(rows.map((r) => r.platform)).toEqual(["instagram"]);
    const [its] = (await studio.posting.overview()).channels;
    expect(its!.accounts).toEqual(["instagram"]);
  });

  test("the Autopilot: neither its plan, nor its yes, nor its facts", async () => {
    await begin({ before: "yes" });
    studio = autopilotStudio;
    await db()
      .update(channel)
      .set({ platforms: ["instagram"] });
    const id = use(await finished());
    expect(await row("youtube_shorts")).toBeUndefined();
    expect((await offer()).platforms.map((p) => p.platform)).toEqual([
      "instagram",
    ]);
    await yes();
    await run(-20, -5, -4, -2, 0, 1, 2, 3, 5);
    expect((await row("instagram", id))!.postedAt).not.toBeNull();
    expect(part("youtube_shorts").calls).toEqual([]);
    const connected = async () =>
      (await db().transaction((tx) => factsOf(tx, world.channelId, Date.now())))
        .facts.connected;
    expect(await connected()).toBe(true);
    await db()
      .update(channel)
      .set({ platforms: ["facebook"] });
    expect(await connected()).toBe(false);
  });

  test("what an older Studio planned there is stopped before anything is sent, and told", async () => {
    await byHand(["instagram", "youtube_shorts"]);
    await db()
      .update(channel)
      .set({ platforms: ["instagram"] });
    await until(5);
    expect(part("youtube_shorts").calls).toEqual([]);
    expect(part("instagram").online).toBe(1);
    expect(await world.row("youtube_shorts")).toMatchObject({
      state: "stopped",
    });
    expect(await said("youtube_shorts")).toEqual(["off_list"]);
    const told = await db()
      .select()
      .from(event)
      .where(eq(event.type, "post_stopped"));
    expect(told).toMatchObject([
      { actor: "system", data: { platforms: ["youtube_shorts"] } },
    ]);
  });
});

describe("taking a platform off", () => {
  test("stops what is planned, by hand and with the Studio, and leaves the others", async () => {
    await byHand(["instagram", "facebook"]);
    await save("instagram", "facebook", "tiktok");
    await studio.calendar.plan(world.videoId, {
      platforms: ["tiktok"],
      plannedAt: new Date(AT).toISOString(),
    });
    expect(
      await channels().stops(world.channelId, ["facebook", "tiktok"]),
    ).toEqual([
      { platform: "facebook", posts: 1 },
      { platform: "tiktok", posts: 1 },
    ]);
    await world.connect("tiktok");
    expect(await world.row("tiktok")).toMatchObject({ state: "hand" });
    // One that is not on its list, and none.
    expect(await channels().stops(world.channelId, ["youtube_shorts"])).toEqual(
      [],
    );
    const { stopped } = await save("instagram");
    expect(stopped).toEqual([
      expect.objectContaining({ platform: "facebook", what: "stopped" }),
      expect.objectContaining({ platform: "tiktok", what: "stopped" }),
    ]);
    // One by hand is nowhere: it leaves the calendar, and nobody is reminded.
    expect(await world.row("tiktok")).toBeUndefined();
    const facebook = (
      await studio.calendar.act(world.videoId, {
        action: "approve",
        platforms: ["instagram"],
      })
    ).find((p) => p.platform === "facebook");
    expect(facebook).toMatchObject({
      state: "stopped",
      obstacle: { type: "off_list" },
    });
    await until(10);
    expect(part("facebook").calls).toEqual([]);
    expect(part("instagram").online).toBe(1);
  });

  test("without open posts it says nothing, and what is published stays", async () => {
    await byHand(["instagram", "facebook"]);
    await until(5);
    expect(await channels().stops(world.channelId, ["instagram"])).toEqual([]);
    expect(await save("facebook")).not.toHaveProperty("stopped");
    expect((await world.row("instagram"))!.postedAt).not.toBeNull();
    expect(part("instagram").online).toBe(1);
  });

  test("every way back to it is refused while it is off", async () => {
    await byHand(["instagram", "facebook"]);
    await save("instagram");
    const act = (action: "resume" | "next" | "now" | "not_there") =>
      studio.calendar.act(world.videoId, { action, platforms: ["facebook"] });
    await expect(act("resume")).rejects.toThrow(NOT_THERE);
    await expect(act("next")).rejects.toThrow("no posting hours");
    await expect(act("now")).rejects.toThrow(NOT_THERE);
    await db()
      .update(post)
      .set({ state: "failed", problem: "refused" })
      .where(eq(post.platform, "facebook"));
    await expect(
      studio.calendar.act(world.videoId, {
        action: "retry",
        platforms: ["facebook"],
      }),
    ).rejects.toThrow(NOT_THERE);
  });

  test("a video that waits at YouTube is taken back", async () => {
    await byHand(["youtube_shorts", "instagram"]);
    await until(-20);
    expect(await world.row("youtube_shorts")).toMatchObject({
      remote: "scheduled",
    });
    expect((await save("instagram")).stopped).toMatchObject([
      { platform: "youtube_shorts", what: "stopped" },
    ]);
    expect(await world.row("youtube_shorts")).toMatchObject({
      state: "stopped",
      remote: null,
    });
    await until(10);
    expect(part("youtube_shorts").online).toBe(0);
  });

  test("taking it back fails: the answer says so, then a notice, and it is tried on", async () => {
    await byHand(["youtube_shorts", "instagram"]);
    await until(-20);
    for (let i = 0; i < 4; i += 1)
      part("youtube_shorts").next("takeBack", "refused");
    expect((await save("instagram")).stopped).toMatchObject([
      { platform: "youtube_shorts", what: "there" },
    ]);
    for (let i = 0; i < 4; i += 1) {
      vi.setSystemTime(Date.now() + MINUTE);
      await studio.sending.run();
    }
    expect(await world.events()).toContain("post_stuck");
    expect(world.told.join("\n")).toContain("YouTube");
    await until(-5);
    expect(await world.row("youtube_shorts")).toMatchObject({
      state: "stopped",
      remote: null,
    });
    await until(5);
    expect(part("youtube_shorts").online).toBe(0);
  });

  test("a yes and a message of the Autopilot are over, and an old message starts nothing", async () => {
    await begin({ before: "yes" });
    studio = autopilotStudio;
    const id = use(await finished());
    await run(-60);
    const asked = world.chat.length;
    expect(asked).toBeGreaterThan(0);
    await yes();
    await save("instagram");
    const [its] = await db()
      .select()
      .from(autopilotStart)
      .where(eq(autopilotStart.videoId, id));
    expect(Object.keys(its!.yes!)).toEqual(["instagram"]);
    await save("facebook");
    await press("yes", asked).catch(() => undefined);
    await run(-20, -5, -4, -2, 0, 1, 2, 3, 5);
    for (const p of ["instagram", "youtube_shorts"] as const)
      expect(part(p).online, p).toBe(0);
  });

  test("put back, nothing comes back by itself; planned again, it goes out", async () => {
    await byHand(["instagram", "facebook"]);
    await save("instagram");
    expect(await save("instagram", "facebook")).not.toHaveProperty("stopped");
    await until(-10);
    expect(await world.row("facebook")).toMatchObject({ state: "stopped" });
    expect(part("facebook").calls).toEqual([]);
    await studio.calendar.act(world.videoId, {
      action: "resume",
      platforms: ["facebook"],
    });
    await until(5);
    expect(part("facebook").online).toBe(1);
  });

  test("a post planned at that very moment is stopped too", async () => {
    await byHand(["instagram", "facebook"]);
    const late = await world.finished("Late");
    let saving!: ReturnType<typeof save>;
    await db().transaction(async (tx) => {
      await lockHours(tx, world.channelId);
      saving = save("instagram");
      // It has locked the video it saw, and waits for the hours.
      await new Promise((r) => setTimeout(r, 300));
      await tx.insert(post).values({
        videoId: late,
        channelId: world.channelId,
        platform: "facebook",
        plannedAt: new Date(AT + HOUR),
        state: "planned",
      });
    });
    expect((await saving).stopped).toHaveLength(2);
    expect(await world.row("facebook", late)).toMatchObject({
      state: "stopped",
    });
  });
});

describe("a save changes only what the owner changed (FR-PO-12)", () => {
  const settings = async () => {
    const its = await channels().get(world.channelId);
    return ChannelUpdate.parse(
      Object.fromEntries(
        Object.entries(its).filter(([k]) => k in ChannelInput.shape),
      ),
    );
  };

  test("a window that still shows the old list does not bring a platform back", async () => {
    await byHand(["instagram", "facebook"]);
    const old = await settings();
    await save("facebook");
    const saved = await channels().update(world.channelId, {
      ...old,
      name: "Renamed",
      platformChange: { add: ["tiktok"], off: [] },
    });
    expect(saved.name).toBe("Renamed");
    expect(saved.platforms).toEqual(["facebook", "tiktok"]);
    expect(await world.row("instagram")).toMatchObject({ state: "stopped" });
    // Taken off there, and here from an old page: it is off once.
    const again = await channels().update(world.channelId, {
      ...old,
      platformChange: { add: [], off: ["instagram"] },
    });
    expect(again).not.toHaveProperty("stopped");
    expect(await list()).toEqual(["facebook", "tiktok"]);
  });

  test("a page from before the update changes no platform", async () => {
    await byHand(["instagram", "facebook"]);
    const old = await settings();
    // Its list is the one of now: the rest is saved as before.
    await channels().update(world.channelId, { ...old, name: "Same list" });
    for (const platforms of [["facebook"], ["instagram", "tiktok"]] as const)
      await expect(
        channels().update(world.channelId, {
          ...old,
          name: "Lost",
          platforms: [...platforms],
        }),
      ).rejects.toThrow("Load the page again");
    expect((await channels().get(world.channelId)).name).toBe("Same list");
    expect(await list()).toEqual(old.platforms);
    expect(await world.row("instagram")).toMatchObject({ state: "planned" });
  });

  test("two windows that take off one each leave the last one", async () => {
    await byHand(["instagram", "facebook"]);
    const old = await settings();
    await save("facebook");
    await expect(
      channels().update(world.channelId, {
        ...old,
        platforms: ["instagram"],
        platformChange: { add: [], off: ["facebook"] },
      }),
    ).rejects.toThrow("no platform left");
    expect(await list()).toEqual(["facebook"]);
    expect(await world.row("facebook")).toMatchObject({ state: "planned" });
  });
});

describe("at the very moment of sending", () => {
  test("the list changes between the claim and the call: nothing goes out", async () => {
    await byHand(["instagram", "facebook"]);
    await until(-1);
    vi.setSystemTime(AT);
    type Inner = { stillWanted(c: unknown): Promise<boolean> };
    const inner = Sending.prototype as unknown as Inner;
    const real = inner.stillWanted;
    let changed: Awaited<ReturnType<typeof save>> | undefined;
    vi.spyOn(inner, "stillWanted").mockImplementation(async function (
      this: Inner,
      c,
    ) {
      changed ??= await save("facebook");
      return real.call(this, c);
    });
    await studio.sending.advance({
      videoId: world.videoId,
      platform: "instagram",
    });
    expect(changed!.stopped).toHaveLength(1);
    expect(part("instagram").calls).not.toContain("publish");
    expect(await world.row("instagram")).toMatchObject({
      state: "stopped",
      postedAt: null,
      doing: null,
    });
  });

  test("the call is being made: it is not cut, and its true state is shown", async () => {
    await byHand(["instagram", "facebook"]);
    await until(-1);
    vi.setSystemTime(AT);
    let stopped: Awaited<ReturnType<typeof save>>["stopped"];
    part("instagram").on = async (call, when) => {
      if (call !== "publish" || when !== "before" || stopped) return;
      ({ stopped } = await save("facebook"));
    };
    await studio.sending.advance({
      videoId: world.videoId,
      platform: "instagram",
    });
    expect(stopped).toMatchObject([{ platform: "instagram", what: "unsure" }]);
    expect(part("instagram").online).toBe(1);
    const its = await world.row("instagram");
    expect(its!.postedAt).not.toBeNull();
    expect(its!.link).toMatch(/^https:/);
    // The owner is told that it was faster.
    expect(await world.events()).toContain("post_stuck");
  });

  test("a save and a run at once: either it is out and says so, or it is stopped", async () => {
    for (let i = 0; i < 8; i += 1) {
      // Each round begins before the hour: nothing is out before the race.
      vi.setSystemTime(AT - 5 * MINUTE);
      await byHand(["instagram", "facebook"]);
      await until(-1);
      expect(part("instagram").online).toBe(0);
      vi.setSystemTime(AT);
      await Promise.all([
        studio.sending.run(),
        new Promise((r) => setTimeout(r, i * 4)).then(() => save("facebook")),
      ]);
      await until(5);
      const its = (await world.row("instagram"))!;
      expect(part("instagram").online).toBe(its.postedAt ? 1 : 0);
      if (!its.postedAt) expect(its.state).toBe("stopped");
      expect(part("facebook").online).toBe(1);
    }
    // Eight worlds are built here: slow on a busy machine, and no wait.
  }, 60_000);

  test("a film that waits for a worker is not handed out", async () => {
    await byHand(["youtube_shorts"]);
    // As with a real platform: only a worker brings the bytes.
    delete (world.platforms as { receive?: unknown }).receive;
    studio = world.studio();
    await studio.sending.run();
    await db()
      .update(channel)
      .set({ platforms: ["instagram"] });
    expect(await studio.sending.upload()).toBeUndefined();
    await db()
      .update(channel)
      .set({ platforms: ["youtube_shorts"] });
    expect(await studio.sending.upload()).toBeDefined();
  });
});

describe("the accounts of a channel", () => {
  test("say what the list is, and add a platform only when asked", async () => {
    await byHand(["instagram"]);
    await db()
      .update(channel)
      .set({ platforms: ["tiktok"] });
    const accounts = studio.connections;
    expect(await accounts.list(world.channelId)).toMatchObject({
      platforms: ["tiktok"],
      accounts: [{ platform: "instagram" }],
    });
    const now = await accounts.change(world.channelId, {
      action: "add_platform",
      platform: "instagram",
    });
    expect(now.platforms).toEqual(["tiktok", "instagram"]);
    // Pressed twice, it is there once.
    await accounts.change(world.channelId, {
      action: "add_platform",
      platform: "instagram",
    });
    expect(await list()).toEqual(["tiktok", "instagram"]);

    const { id: signIn } = await accounts.signIn({
      platform: "youtube_shorts",
      instagramOnly: false,
    });
    const connect = {
      action: "connect",
      signIn,
      choice: 0,
      pictures: {},
    } as const;
    await expect(
      accounts.change(world.channelId, { ...connect, add: ["facebook"] }),
    ).rejects.toThrow("these accounts only");
    await accounts.change(world.channelId, connect);
    expect(await list()).toEqual(["tiktok", "instagram"]);
    const again = await accounts.signIn({
      platform: "youtube_shorts",
      instagramOnly: false,
    });
    await accounts.change(world.channelId, {
      ...connect,
      signIn: again.id,
      add: ["youtube_shorts"],
    });
    expect(await list()).toEqual(["tiktok", "instagram", "youtube_shorts"]);
  });

  test("an imported channel posts where its archive says, whatever is connected", async () => {
    await byHand(["facebook"]);
    await db()
      .update(channel)
      .set({ platforms: ["facebook"] });
    const { stream } = await channels().export(world.channelId);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    await db().delete(video);
    await db().delete(channel);
    const its = await channels().import(Readable.from(chunks));
    expect(its.platforms).toEqual(["facebook"]);
    await connectAccounts(
      {
        signIn: (platform, instagramOnly) =>
          studio.connections.signIn({ platform, instagramOnly }),
        changeAccounts: (id, input) => studio.connections.change(id, input),
      },
      its.id,
    );
    await db()
      .insert(channelPosting)
      .values({ channelId: its.id, hours: [{ time: "18:00", days: WEEK }] })
      .onConflictDoUpdate({
        target: channelPosting.channelId,
        set: { hours: [{ time: "18:00", days: WEEK }] },
      });
    // The world is about the channel it began with, and this one has its id.
    expect(its.id).toBe(world.channelId);
    const id = await world.finished("Imported");
    await db().transaction((tx) => planFinished(tx, { id, channelId: its.id }));
    const rows = await db()
      .select({ platform: post.platform })
      .from(post)
      .where(eq(post.videoId, id));
    expect(rows).toEqual([{ platform: "facebook" }]);
  });
});
