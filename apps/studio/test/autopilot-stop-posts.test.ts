import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { AutopilotService } from "../src/autopilot/service.js";
import {
  autopilotDecision,
  channelPosting,
  post,
  settings,
} from "../src/db/schema.js";
import { PostingService } from "../src/posting/service.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";

// V14-2 (#397, FR-AP-3, FR-PO-5, ADR-M25): the one Stop, for what goes out, and
// how it and the Stop of posting alone relate.

let w: PostingWorld;
beforeAll(async () => {
  w = await postingWorld();
}, 60_000);
afterAll(() => w?.drop());

type Studio = ReturnType<PostingWorld["studio"]>;
const on = ["instagram", "youtube_shorts"] as const;
/** Runs the Studio each minute between two moments, in minutes from the hour. */
async function run(s: Studio, from: number, to: number) {
  for (let m = from; m <= to; m += 1) {
    vi.setSystemTime(AT + m * MINUTE);
    await s.sending.run();
    await w.work(s.sending);
  }
}
async function begin() {
  await w.db.delete(autopilotDecision);
  await w.begin(on);
  const s = w.studio();
  return { s, pilot: new AutopilotService(w.db, s.sending) };
}
const online = () =>
  Promise.all(on.map(async (p) => (await w.row(p))!.postedAt !== null));
const posting = async (s: Studio) => {
  const now = await s.posting.overview();
  return { all: now.stopped, channel: now.channels[0]!.paused };
};

describe.each(["everything", "the channel"] as const)("a Stop of %s", (of) => {
  const press = (pilot: AutopilotService, stopped: boolean) =>
    of === "everything"
      ? pilot.stop(stopped)
      : pilot.stopChannel(w.channelId, stopped);

  test.each([-30, -4, -3, -2, -1])(
    "%i minutes from the hour: nothing goes out, and afterwards the owner is asked",
    async (minute) => {
      const { s, pilot } = await begin();
      await run(s, -35, minute);
      const { stop } = await press(pilot, true);
      expect(stop.left).toEqual([]);
      expect((await w.row("youtube_shorts"))!.remote).not.toBe("scheduled");
      await run(s, minute, 20);
      expect(await online()).toEqual([false, false]);
      await press(pilot, false);
      await run(s, 21, 40);
      expect(await online()).toEqual([false, false]);
      for (const p of on)
        expect(await w.row(p)).toMatchObject({ state: "ask", problem: "late" });
    },
  );

  test("ended before the hour, the post goes out at its hour", async () => {
    const { s, pilot } = await begin();
    await run(s, -35, -30);
    await press(pilot, true);
    await run(s, -30, -20);
    await press(pilot, false);
    await run(s, -20, -1);
    expect(await online()).toEqual([false, false]);
    await run(s, 0, 12);
    expect(await online()).toEqual([true, true]);
  });

  test("what is online stays online", async () => {
    const { s, pilot } = await begin();
    await run(s, -35, 12);
    expect((await press(pilot, true)).stop.left).toEqual([]);
    await run(s, 12, 15);
    expect(await online()).toEqual([true, true]);
    await press(pilot, false);
  });

  test("what a platform does not give back is named, also in the log", async () => {
    const { s, pilot } = await begin();
    await run(s, -35, -30);
    expect((await w.row("youtube_shorts"))!.remote).toBe("scheduled");
    const back = vi
      .spyOn(w.platforms.parts.youtube_shorts.early!, "takeBack")
      .mockRejectedValue(new Error("no"));
    const { stop } = await press(pilot, true);
    back.mockRestore();
    expect(stop.left).toMatchObject([
      { videoId: w.videoId, platform: "youtube_shorts" },
    ]);
    const lines = await w.db
      .select({ kind: autopilotDecision.kind })
      .from(autopilotDecision)
      .orderBy(autopilotDecision.id);
    expect(lines.map((l) => l.kind)).toEqual(["stopped", "posts_left"]);
    await press(pilot, false);
  });
});

test.each([
  ["moved to an hour that passes during the Stop", -15, 5],
  ["left at its hour, which YouTube does not keep", 0, 5],
])(
  "YouTube does not give it back; %s: the owner is asked",
  async (_, moved, after) => {
    const { s, pilot } = await begin();
    await run(s, -35, -30);
    const early = w.platforms.parts.youtube_shorts.early!;
    const back = vi.spyOn(early, "takeBack").mockRejectedValue(new Error("no"));
    const look = vi
      .spyOn(w.platforms.parts.youtube_shorts, "look")
      .mockImplementation((__, { ref }) =>
        Promise.resolve({ state: "scheduled", ref: ref! }),
      );
    const publish = vi.spyOn(w.platforms.parts.youtube_shorts, "publish");
    try {
      await pilot.stop(true);
      if (moved)
        await w.db
          .update(post)
          .set({ plannedAt: new Date(AT + moved * MINUTE) })
          .where(eq(post.platform, "youtube_shorts"));
      await run(s, -29, moved + after);
      expect((await w.row("youtube_shorts"))!.remote).toBe("scheduled");
      await pilot.stop(false);
      await run(s, moved + after, moved + after + 3);
      expect(publish).not.toHaveBeenCalled();
      expect(await w.row("youtube_shorts")).toMatchObject({
        state: "ask",
        problem: "late",
        postedAt: null,
      });
    } finally {
      for (const spy of [back, look, publish]) spy.mockRestore();
    }
  },
);

describe("a film that waits for a worker", () => {
  /** The Stop is in the database, and the Studio was cut off before it followed. */
  const cutOff = () => new AutopilotService(w.db);
  test.each(["everything", "the channel", "all posting"])(
    "is not handed out under a Stop of %s that nobody has followed yet",
    async (of) => {
      const { s } = await begin();
      vi.setSystemTime(AT - 35 * MINUTE);
      await s.sending.run();
      expect((await w.row("youtube_shorts"))!.sealedUpload).not.toBeNull();
      const press = (stopped: boolean) =>
        of === "everything"
          ? cutOff().stop(stopped)
          : of === "the channel"
            ? cutOff().stopChannel(w.channelId, stopped)
            : new PostingService(w.db).stop(stopped);
      await press(true);
      expect(await s.sending.upload()).toBeUndefined();
      await press(false);
      const claim = (await s.sending.upload())!;
      expect(claim).toBeDefined();
      // One that has it already is told to stop at its next word.
      const says = () => s.sending.uploadNews(claim.id, { state: "sending" });
      expect(await says()).toBe(true);
      await press(true);
      expect(await says()).toBe(false);
      await press(false);
    },
  );

  test("nor one of a post the owner has stopped", async () => {
    const { s } = await begin();
    vi.setSystemTime(AT - 35 * MINUTE);
    await s.sending.run();
    await w.db.update(post).set({ state: "stopped" });
    expect(await s.sending.upload()).toBeUndefined();
  });
});

describe("the Stop and the Stop of posting alone", () => {
  test("the Stop stops posting; posting alone cannot go on under it", async () => {
    const { s, pilot } = await begin();
    await pilot.stop(true);
    expect(await posting(s)).toEqual({ all: true, channel: false });
    await expect(s.posting.stop(false)).rejects.toThrow(
      "Everything is stopped",
    );
    await pilot.stopChannel(w.channelId, true);
    expect(await posting(s)).toEqual({ all: true, channel: true });
    await expect(
      s.posting.change(w.channelId, { paused: false }),
    ).rejects.toThrow("This channel is stopped");
    await pilot.stop(false);
    expect(await posting(s)).toEqual({ all: false, channel: true });
    await pilot.stopChannel(w.channelId, false);
    expect(await posting(s)).toEqual({ all: false, channel: false });
  });

  test("posting that was stopped on its own, before or meanwhile, stays stopped", async () => {
    const { s, pilot } = await begin();
    await s.posting.stop(true);
    expect((await pilot.overview()).stop.at).toBeNull();
    await pilot.stop(true);
    await pilot.stop(true);
    await pilot.stop(false);
    expect(await posting(s)).toEqual({ all: true, channel: false });
    await s.posting.stop(false);
    await pilot.stop(true);
    await s.posting.stop(true);
    await pilot.stop(false);
    expect((await posting(s)).all).toBe(true);
    await s.posting.stop(false);

    await pilot.stopChannel(w.channelId, true);
    await s.posting.change(w.channelId, { paused: true });
    await pilot.stopChannel(w.channelId, false);
    expect((await posting(s)).channel).toBe(true);
    await s.posting.change(w.channelId, { paused: false });
    expect(await posting(s)).toEqual({ all: false, channel: false });
  });

  test("a Stop of posting alone is as before: late within the limit, it still goes out", async () => {
    const { s } = await begin();
    await run(s, -35, -30);
    await s.posting.stop(true);
    await run(s, -30, 10);
    await s.posting.stop(false);
    await run(s, 10, 22);
    expect(await online()).toEqual([true, true]);
  });

  test("the database refuses a Stop that leaves posting on", async () => {
    await begin();
    await w.db.insert(settings).values({ id: 1 }).onConflictDoNothing();
    await expect(
      w.db.update(settings).set({ stoppedAt: new Date(AT - HOUR) }),
    ).rejects.toThrow();
    await expect(
      w.db
        .update(channelPosting)
        .set({ stoppedAt: new Date(AT - HOUR) })
        .where(eq(channelPosting.channelId, w.channelId)),
    ).rejects.toThrow();
  });
});
