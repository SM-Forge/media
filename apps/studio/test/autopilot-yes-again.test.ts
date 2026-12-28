import type { PostingPlatform } from "@media/schema";
import { AutopilotService } from "../src/autopilot/service.js";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { autopilotChannel, postMessage, video } from "../src/db/schema.js";
import {
  AROUND,
  beforePublish,
  begin,
  close,
  DAY,
  db,
  finish,
  finished,
  id,
  isOut,
  log,
  offer,
  open,
  press,
  refilm,
  restart,
  rewrite,
  row,
  run,
  studio,
  texts,
  use,
  world,
  yes,
} from "./helpers/one-yes-world.js";
import { AT, HOUR } from "./helpers/posting-world.js";

// The ways around the one yes that a review of #414 found: an old answer, a retry,
// a setting switched back, a film made again, a message sent twice, two hours,
// and a deleted video.

const IG = ["instagram"] as const;
const act = (
  action: "now" | "retry" | "not_there" | "stop" | "resume",
  platforms: readonly PostingPlatform[] = IG,
) => studio.calendar.act(id, { action, platforms: [...platforms] });
const mode = (before: "yes" | "stop" | "nothing") =>
  db()
    .update(autopilotChannel)
    .set({ changes: { gentle: 0, before } });
const hourOf = (platform: PostingPlatform, at: number) =>
  studio.calendar.plan(id, {
    platforms: [platform],
    plannedAt: new Date(at).toISOString(),
  });

beforeAll(open);
afterAll(close);

describe("an answer from before", () => {
  beforeEach(async () => {
    await begin();
    use(await finished());
  });

  test("a yes from before the No is refused; one that saw the No counts", async () => {
    const { seen, hour } = await offer();
    await studio.oneYes.no(id);
    await expect(studio.oneYes.yes(id, { seen, at: hour! })).rejects.toThrow(
      "changed since you looked",
    );
    expect((await offer()).state).toBe("no");
    expect(await yes()).toMatchObject({ state: "approved" });
    await run(...AROUND);
    expect(await isOut()).toBe(true);
  });

  test("a yes from before a stop in the calendar is refused", async () => {
    const { seen, hour } = await offer();
    await act("stop", ["instagram", "youtube_shorts"]);
    await act("resume", ["instagram", "youtube_shorts"]);
    await expect(studio.oneYes.yes(id, { seen, at: hour! })).rejects.toThrow(
      "changed since you looked",
    );
  });

  test("a yes in Telegram from before a stop in the calendar is refused", async () => {
    vi.setSystemTime(AT - 10 * HOUR);
    await studio.messages.run();
    const [m] = await db().select().from(postMessage);
    const yesTo = () => studio.oneYes.yesTo(id, { at: m!.at, seen: m!.seen });
    await act("stop", ["instagram", "youtube_shorts"]);
    await expect(yesTo()).rejects.toThrow("changed since you looked");
    await act("resume", ["instagram", "youtube_shorts"]);
    await expect(yesTo()).rejects.toThrow("changed since you looked");
    // The new question has it.
    await studio.messages.run();
    await press("yes");
    expect((await offer()).state).toBe("approved");
  });
});

describe("“Try again”", () => {
  /** Instagram has refused it twice, so the owner decides. */
  const refused = async (before: "yes" | "nothing" = "yes") => {
    await begin({ before });
    use(await finished());
    if (before === "yes") await yes();
    for (let i = 0; i < 2; i += 1)
      world.platforms.parts.instagram.next("start", "film_refused");
    await run(-5, -4, 0, 5, 12, 20, 30, 40);
    expect((await row())!.state).toBe("failed");
  };

  test("asks again where a text is not the one of the yes", async () => {
    await refused();
    await rewrite("Other text");
    await act("retry");
    expect(await offer()).toMatchObject({ state: "waits", why: "changed" });
    expect((await row())!.approvedAt).toBeNull();
    await run(41, 42, 44, 47, 60, 75);
    expect(await isOut()).toBe(false);
    await yes();
    await run(76, 77, 78, 80, 85, 95, 110);
    expect(await isOut()).toBe(true);
  });

  test("goes on with the yes where nothing changed, and writes no other", async () => {
    await refused();
    await act("retry");
    expect((await row())!.approvedAt).not.toBeNull();
    await run(41, 42, 44, 47, 60, 75);
    expect(await isOut()).toBe(true);
    expect((await log()).filter((k) => k === "approved")).toHaveLength(1);
  });

  test("writes no yes for a video nobody was asked about", async () => {
    await refused("nothing");
    await act("retry");
    await run(41, 42, 44, 47);
    expect(await isOut()).toBe(true);
    expect(await log()).not.toContain("approved");
  });
});

describe("once asked", () => {
  test("it waits for a yes, also when the setting is switched back", async () => {
    await begin({ before: "nothing" });
    use(await finished());
    expect((await offer()).state).toBe("free");
    await mode("yes");
    vi.setSystemTime(AT - 10 * HOUR);
    await studio.messages.run();
    expect(texts()).toHaveLength(1);
    await mode("nothing");
    expect(await offer()).toMatchObject({ state: "waits", why: "mode" });
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });

  test("also at night and without Telegram: the Inbox asked", async () => {
    await begin({ before: "nothing" });
    use(await finished());
    await db().update(autopilotChannel).set({ on: false });
    world.telegram(false);
    await studio.messages.run();
    await db().update(autopilotChannel).set({ on: true });
    expect(await offer()).toMatchObject({ state: "waits", why: "off" });
  });
});

describe("a film made again", () => {
  test.each([true, false])(
    "waits for a yes, whatever the setting (after a No: %s)",
    async (no) => {
      await begin({ before: "nothing" });
      use(await finished());
      if (no) await studio.oneYes.no(id);
      await studio.oneYes.change(id);
      await refilm();
      await finish();
      expect(await offer()).toMatchObject({
        state: "waits",
        why: "changed",
        hour: new Date(AT).toISOString(),
      });
      await run(...AROUND);
      expect(await isOut()).toBe(false);
    },
  );
});

describe("a message sent twice", () => {
  /** Telegram took the first; the Studio stopped before that was written down. */
  const twice = async () => {
    await begin({ before: "stop" });
    use(await finished());
    vi.setSystemTime(AT - 4 * HOUR);
    restart(() => world.chat.length === 0);
    await expect(studio.messages.run()).rejects.toThrow();
    restart();
    expect(texts()).toHaveLength(1);
    // Nothing goes out for a message that is not on record.
    expect((await offer()).state).toBe("will_tell");
    await run(-235);
    expect(texts()).toHaveLength(2);
    expect((await offer()).state).toBe("told");
  };

  test.each([1, 2])("Stop counts from message %i", async (n) => {
    await twice();
    await press("stop", n);
    expect((await offer()).state).toBe("no");
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });

  test("Stop counts from the forgotten one, also once another message took its place", async () => {
    await twice();
    await rewrite("Other text");
    await run(-230);
    expect(texts()).toHaveLength(3);
    await press("stop", 1);
    expect((await offer()).state).toBe("no");
  });

  test("Stop counts from the forgotten one, also once it has another hour", async () => {
    await twice();
    for (const p of ["instagram", "youtube_shorts"] as const)
      await hourOf(p, AT + 5 * HOUR);
    await run(-230);
    await press("stop", 1);
    expect((await offer()).state).toBe("no");
  });

  test("not told again in time: it waits", async () => {
    await begin({ before: "stop" });
    use(await finished());
    vi.setSystemTime(AT - 4 * HOUR);
    restart(() => world.chat.length === 0);
    await expect(studio.messages.run()).rejects.toThrow();
    restart();
    await run(-200);
    expect(await offer()).toMatchObject({ state: "waits", why: "not_told" });
  });
});

describe("two platforms at two hours", () => {
  test("each message counts for its own", async () => {
    await begin({ before: "stop" });
    use(await finished());
    await hourOf("youtube_shorts", AT + HOUR);
    await run(-240, -200, -180, -170);
    expect(texts()).toHaveLength(2);
    expect((await offer()).state).toBe("told");
    await run(...AROUND, 55, 56, 60, 61, 62, 65);
    expect(await isOut()).toBe(true);
    expect((await row("youtube_shorts"))!.postedAt).not.toBeNull();
  });

  test("the message of one did not arrive: only that one waits", async () => {
    await begin({ before: "stop" });
    use(await finished());
    await hourOf("youtube_shorts", AT + HOUR);
    await run(-240, -200);
    world.telegram(false);
    await run(-180, -140);
    world.telegram(true);
    await run(...AROUND, 60, 65);
    expect(await isOut()).toBe(true);
    expect((await row("youtube_shorts"))!.postedAt).toBeNull();
  });

  test("each yes in Telegram counts for its own", async () => {
    await begin();
    use(await finished());
    await hourOf("youtube_shorts", AT + HOUR);
    vi.setSystemTime(AT - 10 * HOUR);
    await studio.messages.run();
    expect(texts()).toHaveLength(2);
    await press("yes", 1);
    expect((await row())!.approvedAt).not.toBeNull();
    expect((await row("youtube_shorts"))!.approvedAt).toBeNull();
    expect((await offer()).state).toBe("waits");
    await press("yes", 2);
    expect((await offer()).state).toBe("approved");
    // No question was asked twice.
    expect(texts()).toHaveLength(2);
    await run(...AROUND, 55, 56, 60, 61, 62, 65);
    expect(await isOut()).toBe(true);
    expect((await row("youtube_shorts"))!.postedAt).not.toBeNull();
  });
});

describe("a deleted video", () => {
  const remove = () => db().delete(video).where(eq(video.id, id));

  test("leaves its hour empty after a No", async () => {
    await begin();
    use(await finished());
    await studio.oneYes.no(id);
    await remove();
    const other = await finished("Second", null);
    expect((await offer(other)).hour).toBe(new Date(AT + DAY).toISOString());
    // For the Autopilot only.
    expect(
      (
        await studio.calendar.read({
          from: new Date(AT - HOUR).toISOString(),
          to: new Date(AT + HOUR).toISOString(),
        })
      ).free,
    ).toHaveLength(1);
  });

  test("gives it back where there was no No", async () => {
    await begin();
    use(await finished());
    await act("stop", ["instagram", "youtube_shorts"]);
    await remove();
    const other = await finished("Second", null);
    expect((await offer(other)).hour).toBe(new Date(AT).toISOString());
  });
});

describe("FR-AP-5: between two runs", () => {
  const change = (before: "nothing" | "yes") =>
    new AutopilotService(db(), studio.sending).change(world.channelId, {
      settings: { gentle: 0, before },
    });
  test("a second No invalidates an offer fetched after the first", async () => {
    await begin();
    use(await finished());
    await studio.oneYes.no(id);
    const { seen, hour } = await offer();
    await studio.oneYes.no(id);
    await expect(studio.oneYes.yes(id, { seen, at: hour! })).rejects.toThrow(
      "changed since",
    );
  });
  test("an Inbox question binds before the message run", async () => {
    await begin({ before: "nothing" });
    use(await finished());
    await change("yes");
    expect((await studio.oneYes.waiting()).map((x) => x.videoId)).toContain(id);
    await change("nothing");
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });
  test("a stricter setting withdraws a scheduled upload immediately", async () => {
    await begin({ before: "nothing" });
    use(await finished());
    await run(-120, -119, -118, -117);
    expect((await row("youtube_shorts"))?.remote).toBe("scheduled");
    await change("yes");
    vi.setSystemTime(AT);
    expect(world.platforms.parts.youtube_shorts.online).toBe(0);
  });
  test("a Stop after a crash and a change before resend still works", async () => {
    await begin({ before: "stop" });
    use(await finished());
    vi.setSystemTime(AT - 4 * HOUR);
    restart(() => world.chat.length === 0);
    await expect(studio.messages.run()).rejects.toThrow();
    restart();
    await rewrite("Other");
    await run(-235);
    expect(texts()).toHaveLength(2);
    await press("stop", 1);
    expect(world.notes.at(-1)?.text).toContain("Stopped");
    await run(...AROUND);
    expect(await isOut()).toBe(false);
  });
  test("a No after claim gives the claim back before publishing", async () => {
    await begin();
    use(await finished());
    await yes();
    await run(-5, -4, -3, -2, -1);
    let hit = false;
    beforePublish(async () => {
      hit = true;
      await studio.oneYes.no(id);
    });
    await run(0, 1, 2, 3);
    expect(hit).toBe(true);
    expect(world.platforms.parts.instagram.online).toBe(0);
  });
});

test("FR-AP-5: a schedule too near to withdraw warns in the offer and Telegram", async () => {
  await begin({ before: "nothing" });
  use(await finished());
  await run(-120, -119, -118, -117);
  vi.setSystemTime(AT - 30_000);
  world.platforms.parts.youtube_shorts.next("takeBack", "refused");
  await new AutopilotService(db(), studio.sending).change(world.channelId, {
    settings: { gentle: 0, before: "yes" },
  });
  expect((await offer()).state).toBe("posting");
  await studio.messages.run();
  expect(texts().some((t) => t.includes("may still go online"))).toBe(true);
});
test("FR-AP-5: a No inside the platform call reports that it may still go out", async () => {
  await begin();
  use(await finished());
  await yes();
  await run(-5, -4, -3, -2, -1);
  const part = world.platforms.parts.instagram;
  const publish = part.publish.bind(part);
  let state = "";
  vi.spyOn(part, "publish").mockImplementationOnce(async (who, ref) => {
    state = (await studio.oneYes.no(id)).state;
    await publish(who, ref);
  });
  await run(0, 1, 2, 3);
  expect(state).toBe("posting");
  expect(part.online).toBe(1);
  expect(await isOut()).toBe(true);
});
