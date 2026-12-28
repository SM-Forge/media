import type {
  AutopilotChanges,
  Platform,
  PostingPlatform,
} from "@media/schema";
import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { planByItself } from "../src/autopilot/one-yes.js";
import {
  account,
  asset,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelPosting,
  event,
  settings,
  step,
  video,
} from "../src/db/schema.js";
import { readData } from "../src/notify/post-cards.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";

// V14-6 (#401, PRD FR-AP-5, ADR-M27): one yes for a finished video. The hour is
// 18:00 in Paris, on Wednesday 6 January; simulated platforms, no Telegram.

const ON: readonly PostingPlatform[] = ["instagram", "youtube_shorts"];
const DAY = 24 * HOUR;
let world: PostingWorld;
let studio: ReturnType<PostingWorld["studio"]>;
let id: string;
const db = () => world.db;

beforeAll(async () => {
  world = await postingWorld();
});
afterAll(() => world.drop());

/** A channel that posts at 18:00, and its Autopilot. `gentle` 0: no first videos. */
async function begin(
  its: AutopilotChanges = {},
  more: Partial<typeof channelPosting.$inferInsert> = {},
) {
  await db().delete(autopilotDecision);
  await db().delete(autopilotStart);
  await world.begin(ON, {
    hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
    before: "nothing",
    ...more,
  });
  await db().delete(video);
  await db()
    .insert(autopilotChannel)
    .values({
      channelId: world.channelId,
      on: true,
      changes: { gentle: 0, ...its },
    })
    .onConflictDoNothing();
  vi.setSystemTime(AT - 20 * HOUR);
  studio = world.studio();
}

/** The Autopilot has made one for this hour, and it is finished now. */
async function finished(title = "First text", hour: number | null = AT) {
  const videoId = await world.finished(title);
  await db()
    .insert(autopilotStart)
    .values({
      channelId: world.channelId,
      videoId,
      startedAt: new Date(),
      hour: hour === null ? null : new Date(hour),
    });
  await db().transaction(async (tx) => {
    await (await planByItself(tx, {
      id: videoId,
      channelId: world.channelId,
      title,
    }))!();
  });
  return videoId;
}

const offer = (of = id) => studio.oneYes.offer(of);
const yes = async (of = id) => {
  const { seen, hour } = await offer(of);
  return studio.oneYes.yes(of, { seen, at: hour! });
};
const row = (platform: PostingPlatform = "instagram", of = id) =>
  world.row(platform, of);
/** The Studio runs at these minutes from the hour. */
async function run(...minutes: number[]) {
  for (const m of minutes) {
    vi.setSystemTime(AT + m * MINUTE);
    await studio.sending.run();
    await world.work(studio.sending);
    await studio.messages.run();
  }
}
const AROUND = [-5, -4, -2, 0, 1, 2, 3, 5, 8, 12];
const isOut = async (of = id) => (await row("instagram", of))?.postedAt != null;
const log = async () =>
  (
    await db()
      .select({ kind: autopilotDecision.kind })
      .from(autopilotDecision)
      .orderBy(asc(autopilotDecision.at), asc(autopilotDecision.id))
  ).map((d) => d.kind);
const texts = () => world.chat.map((m) => m.card.text);
async function press(answer: "yes" | "stop" | "now", n = world.chat.length) {
  const message = world.chat[n - 1]!;
  const data = message.card.buttons
    .flat()
    .flatMap((b) => ("data" in b ? b.data : []))
    .find((d) => readData(d)?.answer === answer)!;
  const its = { id: `p${n}`, messageId: message.id, data };
  await studio.messages.press(its, { together: [its], waitedMs: 0 });
}

describe("one yes", () => {
  beforeEach(async () => {
    await begin();
    id = await finished();
  });

  test("shows the film, the cover, the texts and the hour, and nothing goes out without it", async () => {
    expect(await offer()).toMatchObject({
      state: "waits",
      why: "mode",
      hour: new Date(AT).toISOString(),
      film: { durationMs: 40_000 },
      platforms: [
        {
          platform: "instagram",
          by: "studio",
          account: expect.any(String) as string,
          texts: [{ text: expect.stringContaining("First text") as string }],
        },
        { platform: "youtube_shorts", by: "studio" },
      ],
      cannot: null,
    });
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });

  test("approves all of it at once, and it goes out at its hour", async () => {
    expect(await yes()).toMatchObject({ state: "approved", why: null });
    expect((await row())!.approvedAt).not.toBeNull();
    const approved = await db()
      .select({ kind: event.stepKind, actor: event.actor })
      .from(event)
      .where(eq(event.type, "step_approved"));
    expect(approved.map((e) => `${e.actor} ${e.kind}`).sort()).toEqual([
      "owner final",
      "owner publish_pack",
    ]);
    await run(...AROUND);
    expect(await isOut()).toBe(true);
    expect(await offer()).toMatchObject({ state: "posted" });
    expect(await log()).toEqual(["approved", "posted", "posted"]);
  });

  test.each<[string, () => Promise<unknown>]>([
    ["a text", () => rewrite("Other text")],
    ["the cover", () => draw()],
    [
      "the hour",
      () =>
        studio.calendar.plan(id, {
          platforms: [...ON],
          plannedAt: new Date(AT + 2 * HOUR).toISOString(),
        }),
    ],
    ["the film", () => refilm()],
    ["the account", () => reconnect()],
  ])(
    "is refused where %s has changed since it was shown, and asks again after it",
    async (_, change) => {
      const { seen, hour } = await offer();
      await change();
      await expect(studio.oneYes.yes(id, { seen, at: hour! })).rejects.toThrow(
        "changed",
      );
      expect((await row())!.approvedAt).toBeNull();
      expect(await log()).toEqual([]);
      await yes();
      expect((await offer()).state).toBe("approved");
    },
  );

  test.each<[string, () => Promise<unknown>]>([
    ["a text", () => rewrite("Other text")],
    ["the film", () => refilm()],
    ["the account", () => reconnect()],
  ])("no longer counts once %s changes", async (_, change) => {
    await yes();
    await change();
    expect(await offer()).toMatchObject({ state: "waits", why: "changed" });
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });

  test("two answers at once: one counts, the other changes nothing", async () => {
    const { seen, hour } = await offer();
    const both = await Promise.allSettled([
      studio.oneYes.yes(id, { seen, at: hour! }),
      studio.oneYes.yes(id, { seen, at: hour! }),
    ]);
    expect(both.map((b) => b.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await log()).toEqual(["approved"]);
    // A yes and a No: whichever is last, both sides say the same.
    await Promise.allSettled([
      studio.oneYes.no(id),
      studio.oneYes.yes(id, { seen, at: hour! }),
    ]);
    const { state } = await offer();
    expect((await row())!.state).toBe(state === "no" ? "stopped" : "planned");
  });

  test("a yes shortly after the hour sends it at once; later it needs another hour, or “now”", async () => {
    vi.setSystemTime(AT + HOUR);
    await yes();
    await run(61, 62, 63, 65, 70);
    expect(await isOut()).toBe(true);

    id = await finished("Second", AT + DAY);
    vi.setSystemTime(AT + DAY + 4 * HOUR);
    await studio.sending.run();
    const late = await offer();
    expect(late).toMatchObject({
      state: "late",
      next: new Date(AT + 2 * DAY).toISOString(),
    });
    await expect(
      studio.oneYes.yes(id, { seen: late.seen, at: late.hour! }),
    ).rejects.toThrow("choose when");
    // Nothing took the next hour by itself.
    expect((await row())!.plannedAt.getTime()).toBe(AT + DAY);
    expect(
      await studio.oneYes.yes(id, { seen: late.seen, at: late.next! }),
    ).toMatchObject({ state: "approved", hour: late.next });
  });

  test("late, and the owner says now", async () => {
    vi.setSystemTime(AT + 5 * HOUR);
    await studio.sending.run();
    const { seen } = await offer();
    await studio.oneYes.yes(id, { seen, at: "now" });
    await run(301, 302, 303, 305, 310);
    expect(await isOut()).toBe(true);
  });

  test("“now” is not for one whose hour still comes", async () => {
    const { seen } = await offer();
    await expect(studio.oneYes.yes(id, { seen, at: "now" })).rejects.toThrow(
      "changed",
    );
  });

  test("is refused while everything, all posting or the channel is stopped, and possible after", async () => {
    for (const stoppedAt of [new Date(), null]) {
      const set = { stoppedAt, postingStopped: true };
      await db()
        .insert(settings)
        .values({ id: 1, ...set })
        .onConflictDoUpdate({ target: settings.id, set });
      await expect(yes()).rejects.toThrow("stopped");
      await db()
        .update(settings)
        .set({ stoppedAt: null, postingStopped: false });
    }
    await db().update(channelPosting).set({ paused: true });
    await expect(yes()).rejects.toThrow("stopped or paused");
    await db().update(channelPosting).set({ paused: false });
    expect(await yes()).toMatchObject({ state: "approved" });
  });

  test("a yes from before a Stop counts for an hour still ahead, never for one that passed during it", async () => {
    await yes();
    await db()
      .insert(settings)
      .values({ id: 1, stoppedAt: new Date(), postingStopped: true })
      .onConflictDoUpdate({
        target: settings.id,
        set: { stoppedAt: new Date(), postingStopped: true },
      });
    await run(...AROUND);
    expect(await isOut()).toBe(false);
    await db().update(settings).set({
      stoppedAt: null,
      postingStopped: false,
      wentOnAt: new Date(),
    });
    await run(20, 30);
    expect(await isOut()).toBe(false);
    expect(await offer()).toMatchObject({ state: "late" });
  });

  test("a broken film, one that is gone and an archived channel get no yes", async () => {
    await db().update(channel).set({ archivedAt: new Date() });
    await expect(yes()).rejects.toThrow("archived");
    await db().update(channel).set({ archivedAt: null });
    await db().delete(asset).where(eq(asset.kind, "final"));
    await expect(yes()).rejects.toThrow("not stored");
  });

  test("a No leaves its hour empty for the Autopilot, and the owner can take it back", async () => {
    await yes();
    expect(await studio.oneYes.no(id)).toMatchObject({ state: "no" });
    await studio.oneYes.no(id);
    expect(await log()).toEqual(["approved", "declined"]);
    const other = await finished("Second", null);
    expect((await offer(other)).hour).toBe(new Date(AT + DAY).toISOString());
    expect((await studio.oneYes.waiting()).map((w) => w.videoId)).toEqual([
      other,
    ]);
    await run(...AROUND);
    expect(await isOut()).toBe(false);

    vi.setSystemTime(AT - 10 * HOUR);
    expect(await yes()).toMatchObject({
      state: "approved",
      hour: new Date(AT).toISOString(),
    });
  });

  test("changing the film brings the video back to it, keeps the hour, and asks again", async () => {
    expect(await studio.oneYes.change(id)).toMatchObject({
      state: "making",
      hour: new Date(AT).toISOString(),
    });
    expect(await row()).toBeUndefined();
    const [final] = await db()
      .select({ status: step.status })
      .from(step)
      .where(eq(step.kind, "final"));
    expect(final!.status).toBe("waiting_owner");
    // Another video does not get its hour meanwhile.
    const other = await finished("Second", null);
    expect((await offer(other)).hour).toBe(new Date(AT + DAY).toISOString());
    await studio.oneYes.change(id);
    await expect(studio.oneYes.no(id)).rejects.toThrow("not finished");

    await db().update(video).set({ status: "done" });
    await db().update(step).set({ status: "approved" });
    await db().transaction(async (tx) => {
      await (await planByItself(tx, {
        id,
        channelId: world.channelId,
        title: "First text",
      }))!();
    });
    expect(await offer()).toMatchObject({
      state: "waits",
      hour: new Date(AT).toISOString(),
    });
    expect(await log()).toEqual(["changing"]);
  });

  test("a film a platform has already is given back before it changes", async () => {
    await yes();
    await expect(studio.oneYes.change(id)).rejects.toThrow("has this video");
    await studio.oneYes.no(id);
    await run(-1100, -1099);
    expect(await studio.oneYes.change(id)).toMatchObject({ state: "making" });
  });

  test("the calendar sends the owner to the whole of it, and a stop there takes the yes back", async () => {
    const act = (action: "approve" | "now" | "stop" | "resume") =>
      studio.calendar.act(id, { action, platforms: [...ON] });
    await expect(act("approve")).rejects.toThrow("its own page");
    await expect(act("now")).rejects.toThrow("its own page");
    await yes();
    expect((await act("stop"))[0]).toMatchObject({
      state: "stopped",
      approvedAt: null,
    });
    expect((await act("resume"))[0]).toMatchObject({
      autopilot: { before: "yes", why: "changed" },
      approvedAt: null,
    });
    await yes();
    await act("now");
    await run(-1190, -1189, -1188, -1185);
    expect(await isOut()).toBe(true);
  });

  test("a platform the owner left out in the calendar is not part of the yes", async () => {
    await studio.calendar.act(id, {
      action: "stop",
      platforms: ["youtube_shorts"],
    });
    expect((await offer()).platforms.map((p) => p.platform)).toEqual([
      "instagram",
    ]);
    await yes();
    expect((await row("youtube_shorts"))!.state).toBe("stopped");
    expect((await offer()).state).toBe("approved");
    // Let go after all, it is not covered by a yes that did not show it.
    await studio.calendar.act(id, {
      action: "resume",
      platforms: ["youtube_shorts"],
    });
    expect(await offer()).toMatchObject({ state: "waits", why: "changed" });
    await run(...AROUND);
    expect((await row("youtube_shorts"))!.postedAt).toBeNull();
    expect(await isOut()).toBe(true);
  });

  test("finished after its own hour: it waits, and takes the next one only by the owner's choice", async () => {
    vi.setSystemTime(AT + HOUR);
    const missed = await finished("Second", AT);
    const o = await offer(missed);
    expect(o).toMatchObject({
      state: "waits",
      why: "missed",
      hour: null,
      next: new Date(AT + DAY).toISOString(),
    });
    expect(await row("instagram", missed)).toBeUndefined();
    expect(
      await studio.oneYes.yes(missed, { seen: o.seen, at: o.next! }),
    ).toMatchObject({ state: "approved" });
    expect((await row("instagram", missed))!.plannedAt.getTime()).toBe(
      AT + DAY,
    );
  });

  test("404 for a video the owner began", async () => {
    const own = await world.finished("By hand");
    await expect(offer(own)).rejects.toThrow("yourself");
  });
});

describe("Full auto", () => {
  const FULL = { before: "stop" as const };

  test("tells the owner the set hours before, and posts it if they do nothing", async () => {
    await begin(FULL);
    id = await finished();
    expect(await offer()).toMatchObject({
      state: "will_tell",
      tellsAt: new Date(AT - 4 * HOUR).toISOString(),
    });
    await run(-300, -241);
    expect(texts()).toEqual([]);
    await run(-240);
    expect(texts()).toEqual([
      expect.stringMatching(/today at 18:00|tonight at 18:00/) as string,
    ]);
    expect(texts()[0]).toContain("“First text” goes out unless you stop it.");
    expect((await offer()).state).toBe("told");
    await run(...AROUND);
    expect(await isOut()).toBe(true);
    expect(await log()).toEqual(["told", "posted", "posted"]);
  });

  test("the message did not arrive: it waits for a yes, also when Telegram is back", async () => {
    await begin(FULL);
    id = await finished();
    world.telegram(false);
    await run(-240, -230, -211);
    expect((await offer()).state).toBe("will_tell");
    await run(-209);
    expect(await offer()).toMatchObject({ state: "waits", why: "not_told" });
    world.telegram(true);
    await run(-200);
    expect(texts()).toEqual([expect.stringContaining("Post it") as string]);
    await run(...AROUND);
    expect(await isOut()).toBe(false);
    expect(await log()).toEqual(["not_told"]);
  });

  test("Telegram was away for some minutes: the late message still counts", async () => {
    await begin(FULL);
    id = await finished();
    world.telegram(false);
    await run(-240, -230);
    world.telegram(true);
    await run(-225);
    expect((await offer()).state).toBe("told");
  });

  test("messages switched off: it waits from the start", async () => {
    await begin(FULL);
    await db().insert(settings).values({ id: 1, postReminders: false });
    id = await finished();
    await studio.messages.run();
    expect(await offer()).toMatchObject({ state: "waits", why: "not_told" });
  });

  test("changed after the message: it asks again and does not go out", async () => {
    await begin(FULL);
    id = await finished();
    await run(-240, -200);
    await rewrite("Other text");
    expect(await offer()).toMatchObject({ state: "waits", why: "changed" });
    await run(-100, ...AROUND);
    expect(await isOut()).toBe(false);
    expect(texts()).toHaveLength(2);
  });

  test("changed while there is still time: it tells the owner once more", async () => {
    await begin(FULL);
    id = await finished();
    await run(-240);
    await rewrite("Other text");
    await run(-235, -234);
    expect((await offer()).state).toBe("told");
    expect(texts()).toHaveLength(2);
    expect(await log()).toEqual(["told", "told"]);
  });

  test("stopped in the message: nothing goes out", async () => {
    await begin(FULL);
    id = await finished();
    await run(-240);
    await press("stop");
    expect(await offer()).toMatchObject({ state: "no" });
    expect(texts()[0]).toContain("Stopped");
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });

  test("the first videos wait for a yes; only a yes counts", async () => {
    await begin({ ...FULL, gentle: 1 });
    id = await finished();
    expect(await offer()).toMatchObject({
      state: "waits",
      why: "first",
      first: { yeses: 0, of: 1 },
    });
    await studio.oneYes.no(id);
    const second = await finished("Second", AT + DAY);
    expect((await offer(second)).why).toBe("first");
    await yes(second);
    const third = await finished("Third", AT + 2 * DAY);
    expect((await offer(third)).state).toBe("will_tell");
    // The one that was told to wait still waits.
    expect(await offer(id)).toMatchObject({ state: "no" });
  });

  test("without asking: it goes out, and nobody is told before", async () => {
    await begin({ before: "nothing" });
    id = await finished();
    expect((await offer()).state).toBe("free");
    await run(...AROUND);
    expect(await isOut()).toBe(true);
  });

  test("switched off, the finished video waits", async () => {
    await begin(FULL);
    await db().update(autopilotChannel).set({ on: false });
    id = await finished();
    expect(await offer()).toMatchObject({ state: "waits", why: "off" });
    expect(await log()).toEqual(["yes_needed"]);
  });

  test("an early post is told the evening before, and never at night", async () => {
    const early = AT + 14 * HOUR; // Thursday 08:00
    await begin(FULL);
    id = await finished("First text", early);
    expect((await offer()).tellsAt).toBe(
      new Date(AT + 3.5 * HOUR).toISOString(),
    );
    const night = await finished("Second", early + DAY);
    // Its evening passed before it was finished.
    vi.setSystemTime(early + DAY - 8 * HOUR);
    expect(await offer(night)).toMatchObject({ why: "not_told" });
    await studio.messages.run();
    expect(texts()).toEqual([]);
    vi.setSystemTime(early + DAY - HOUR);
    await studio.messages.run();
    expect(texts().join("\n")).toContain("“Second”");
  });
});

describe("in Telegram", () => {
  beforeEach(async () => {
    await begin();
    vi.setSystemTime(AT - 21 * HOUR);
    id = await finished();
  });

  test("asks as soon as it is finished, and the yes counts", async () => {
    await studio.messages.run();
    expect(texts()).toEqual([
      expect.stringContaining("“First text”. Post it tomorrow at 18:00?"),
    ]);
    expect(world.told[0]).toContain(`/videos/${id}/yes`);
    await press("yes");
    expect((await offer()).state).toBe("approved");
    await run(...AROUND);
    expect(await isOut()).toBe(true);
  });

  test("a press for something that changed approves nothing", async () => {
    await studio.messages.run();
    await rewrite("Other text");
    await press("yes");
    expect((await offer()).state).toBe("waits");
    expect(world.notes.at(-1)!.text).toContain("Nothing was done");
    // A new message shows what it is now.
    expect(texts()).toHaveLength(2);
    await press("yes", 2);
    expect((await offer()).state).toBe("approved");
  });

  test("“Not this one” is a No", async () => {
    await studio.messages.run();
    await press("stop");
    expect((await offer()).state).toBe("no");
    await press("stop").catch(() => undefined);
    expect(await log()).toEqual(["declined"]);
  });

  test("late, and answered there", async () => {
    await studio.messages.run();
    // 23:00: it is asked in the morning.
    await run(300);
    expect(texts()).toHaveLength(1);
    await run(14 * 60);
    expect(texts()).toHaveLength(2);
    await press("now");
    const at = (Date.now() - AT) / MINUTE;
    await run(at + 1, at + 2, at + 3, at + 5);
    expect(await isOut()).toBe(true);
    expect(await log()).toEqual(["approved", "posted", "posted"]);
  });
});

test("nothing changes for a video made by hand, with every Autopilot off", async () => {
  await world.begin(ON, { before: "yes" });
  studio = world.studio();
  const [ig] = await studio.calendar.act(world.videoId, {
    action: "approve",
    platforms: [...ON],
  });
  expect(ig).not.toHaveProperty("autopilot");
  expect(ig!.approvedAt).not.toBeNull();
  expect(await studio.oneYes.waiting()).toEqual([]);
  id = world.videoId;
  await run(...AROUND);
  expect(await isOut()).toBe(true);
  expect(await db().select().from(autopilotDecision)).toEqual([]);
});

const rewrite = async (title: string) => {
  await db()
    .update(step)
    .set({
      output: {
        coverTitle: "One",
        posts: Object.fromEntries(
          (
            [
              ["instagram", { caption: title }],
              ["facebook", { text: title }],
              ["tiktok", { caption: title }],
              ["youtube_shorts", { title, description: title }],
            ] as [Platform, object][]
          ).map((p) => p),
        ),
        hashtags: ["#git", "#devtips", "#terminal"],
        ctaKeyword: null,
      },
    })
    .where(eq(step.kind, "publish_pack"));
};
const draw = async () => {
  const jpegAssetId = await world.film(id, "thumbnail_jpeg");
  await db()
    .update(step)
    .set({ output: { options: [{ jpegAssetId }], choice: { option: 0 } } })
    .where(eq(step.kind, "thumbnail"));
};
const refilm = async () => {
  const videoAssetId = await world.film(id);
  await db()
    .update(step)
    .set({ output: { durationMs: 41_000, videoAssetId } })
    .where(eq(step.kind, "final"));
};
const reconnect = async () => {
  await db().update(account).set({ externalId: "another" });
};
