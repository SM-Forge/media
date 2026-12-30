import { randomUUID } from "node:crypto";
import type { PostingPlatform } from "@media/schema";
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
import { markRead, notifications } from "../src/activity/events.js";
import { OneYes } from "../src/autopilot/one-yes.js";
import {
  account,
  channel,
  post,
  postingRun,
  postMessage,
  settings,
  video,
} from "../src/db/schema.js";
import { readData, type Answer } from "../src/notify/post-cards.js";
import { PostMessages } from "../src/notify/post-messages.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./helpers/posting-world.js";

// PRD FR-NT-3, ADR-M21: what the owner is asked in Telegram, and that a press
// does what it says, once, and only to what they saw.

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
const minute = async () => {
  await studio.sending.run();
  await world.work(studio.sending);
  await studio.messages.run();
};
async function until(minutes: number, each = MINUTE) {
  for (;;) {
    await minute();
    if (Date.now() >= AT + minutes * MINUTE) return;
    vi.setSystemTime(Math.min(Date.now() + each, AT + minutes * MINUTE));
  }
}
const part = (p: PostingPlatform) => world.platforms.parts[p];
const text = (i = -1) => world.chat.at(i)!.card.text;
const head = (i = -1) => text(i).split("\n")[0];
/** The answers a message offers now. */
const offers = (i = -1): Answer[] =>
  world.chat
    .at(i)!
    .card.buttons.flat()
    .flatMap((b) => ("data" in b ? readData(b.data)!.answer : []));
/** What a press of this button sends, also long after the button has gone. */
const button = (answer: Answer, i = -1) => {
  const { id, card } = world.chat.at(i)!;
  const data = card.buttons
    .flat()
    .flatMap((b) => ("data" in b ? b.data : []))
    .find((d) => readData(d)!.answer === answer)!;
  return { id: randomUUID(), data, messageId: id };
};
type Pressed = ReturnType<typeof button>;
const press = async (
  p: Pressed,
  waitedMs = 1000,
  together: Pressed[] = [p],
) => {
  await studio.messages.press(p, { together, waitedMs });
  return world.notes.at(-1)!;
};

describe("a yes", () => {
  test("is asked for once, a day before; pressed, it goes out and the message follows", async () => {
    await begin(["instagram", "youtube_shorts"], { before: "yes" });
    vi.setSystemTime(AT - 25 * HOUR);
    await minute();
    expect(world.chat).toEqual([]);
    vi.setSystemTime(AT - HOUR);
    await minute();
    await minute();
    expect(world.chat).toHaveLength(1);
    expect(text()).toBe(
      "May this go out Wed 6 Jan at 18:00?\n“First text”\nDev Shorts · Instagram, YouTube Shorts\n\nNothing goes out without your yes.",
    );
    expect(offers()).toEqual(["yes", "stop"]);
    expect(world.told[0]).toContain(
      `http://studio.invalid/posts/${world.videoId}/instagram`,
    );
    const yes = button("yes");
    expect(await press(yes)).toEqual({
      text: "You said yes: it goes out Wed 6 Jan at 18:00",
      alert: false,
    });
    expect(offers()).toEqual([]);
    // Pressed twice, or on another device.
    expect(await press(yes)).toMatchObject({
      alert: true,
      text: expect.stringContaining("Nothing was done"),
    });
    const row = await world.row("instagram");
    expect(row!.story.filter((l) => l.what === "approved")).toHaveLength(1);
    await until(5);
    expect(part("instagram").online).toBe(1);
    expect(part("youtube_shorts").online).toBe(1);
    expect(head(0)).toBe("This is online on Instagram, YouTube Shorts");
    expect(world.chat).toHaveLength(2);
    expect(text()).toContain("Instagram: https://");
    expect(text()).toContain("YouTube Shorts: https://");
  });

  test("given in the Studio, the message shows it and its old button does nothing", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    const stop = button("stop");
    await studio.calendar.act(world.videoId, {
      action: "stop",
      platforms: ["instagram"],
    });
    expect((await press(yes)).text).toContain(
      "Nothing was done. Stopped: nothing goes out",
    );
    expect(offers()).toEqual([]);
    expect((await press(stop)).alert).toBe(true);
    await until(30);
    expect(part("instagram").calls).toEqual([]);
  });

  test("does not count after a move: a new message asks for the new hour", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    await studio.calendar.plan(world.videoId, {
      platforms: ["instagram"],
      plannedAt: new Date(AT + HOUR).toISOString(),
    });
    expect((await press(yes)).text).toContain(
      "It has another hour now: Wed 6 Jan at 19:00",
    );
    expect((await world.row("instagram"))!.approvedAt).toBeNull();
    expect(world.chat).toHaveLength(2);
    expect(offers(0)).toEqual([]);
    expect(head()).toBe("May this go out Wed 6 Jan at 19:00?");
    await press(button("yes"));
    expect((await world.row("instagram"))!.approvedAt).not.toBeNull();
  });

  test.each([
    ["text", () => world.rewrite("Another text")],
    ["cover", () => world.draw()],
  ])("does not count for another %s", async (_, change) => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    await change();
    expect((await press(yes)).text).toContain(
      "Nothing was done. This has changed since: a new message asks you again",
    );
    expect((await world.row("instagram"))!.approvedAt).toBeNull();
    expect(world.chat).toHaveLength(2);
    expect(offers()).toEqual(["yes", "stop"]);
  });

  test("that waited past the limit does not post: the owner is asked again", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    vi.setSystemTime(AT + 4 * HOUR);
    expect((await press(yes, 4 * HOUR)).alert).toBe(true);
    await until(250);
    expect(part("instagram").calls).toEqual([]);
    expect(offers()).toEqual(["now", "stop"]);
  });

  test("within the limit it still posts, and the question says that the hour is over", async () => {
    await begin(["instagram"], { before: "yes" });
    await until(5);
    expect(world.chat).toHaveLength(1);
    expect(head()).toBe(
      "Its hour was Wed 6 Jan at 18:00. May it still go out now?",
    );
    await press(button("yes"));
    await until(10);
    expect(part("instagram").online).toBe(1);
  });

  test("loses against a Stop that came with it, in either order", async () => {
    for (const order of [
      ["yes", "stop"],
      ["stop", "yes"],
    ] as const) {
      await begin(["instagram"], { before: "yes" });
      await minute();
      const both = order.map((a) => button(a));
      for (const p of both) await press(p, 1000, both);
      expect((await world.row("instagram"))!.state).toBe("stopped");
      expect(head()).toBe("Stopped: nothing goes out");
    }
  });

  test("is not asked for on what is paused, and asked again after", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    await studio.posting.change(world.channelId, { paused: true });
    expect((await press(yes)).text).toContain("Posting is paused");
    expect((await world.row("instagram"))!.approvedAt).toBeNull();
    await studio.posting.change(world.channelId, { paused: false });
    await minute();
    expect(world.chat).toHaveLength(1);
    expect(offers()).toEqual(["yes", "stop"]);
  });

  test("a platform more is a new question", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    await world.connect("facebook");
    await world.plan(["facebook"]);
    await minute();
    expect(world.chat).toHaveLength(2);
    expect(offers(0)).toEqual([]);
    expect(text()).toContain("Instagram, Facebook");
  });

  test("two presses at the same moment do it once", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    await Promise.all([press(yes), press(yes)]);
    const row = await world.row("instagram");
    expect(row!.story.filter((l) => l.what === "approved")).toHaveLength(1);
    expect(world.notes.filter((n) => n.alert)).toHaveLength(1);
  });
});

describe("a stop", () => {
  test("is offered in time, takes back what YouTube has, and says so", async () => {
    await begin(["youtube_shorts"], { before: "stop", noticeHours: 1 });
    vi.setSystemTime(AT - 2 * HOUR);
    await minute();
    expect(world.chat).toEqual([]);
    vi.setSystemTime(AT - HOUR);
    await minute();
    expect(head()).toBe("Goes out Wed 6 Jan at 18:00 unless you stop it");
    expect((await world.row("youtube_shorts"))!.remote).toBe("scheduled");
    expect(await press(button("stop"))).toEqual({
      text: "Stopped: nothing goes out",
      alert: false,
    });
    expect(part("youtube_shorts").items.filter((i) => i.publishAt)).toEqual([]);
    await until(20);
    expect(part("youtube_shorts").online).toBe(0);
  });

  test("not pressed, it goes out", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await until(5);
    expect(part("instagram").online).toBe(1);
    expect(head(0)).toBe("This is online on Instagram");
  });

  test("pressed while the Mac was asleep, it comes before the post that is late", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await minute();
    const stop = button("stop");
    vi.setSystemTime(AT + HOUR);
    const awake = world.studio(undefined, () => press(stop, HOUR).then());
    await awake.sending.run();
    expect(part("instagram").calls).toEqual([]);
    expect(world.notes.at(-1)!.text).toBe("Stopped: nothing goes out");
    await until(90);
    expect(part("instagram").online).toBe(0);
  });

  test("is still offered while the film is prepared", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await until(-2);
    expect((await world.row("instagram"))!.state).toBe("sending");
    expect(offers()).toEqual(["stop"]);
    await press(button("stop"));
    await until(20);
    expect(part("instagram").online).toBe(0);
  });

  test("too late: it says that it is online, and where", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await minute();
    const stop = button("stop");
    await until(5);
    const note = await press(stop);
    expect(note.alert).toBe(true);
    expect(note.text).toContain("This is online on Instagram");
    expect(text(0)).toContain("Instagram: https://");
  });

  test("one is online already: the other is still stopped", async () => {
    await begin(["instagram", "facebook"], { before: "stop", noticeHours: 1 });
    await minute();
    const stop = button("stop");
    for (let i = 0; i < 9; i += 1) part("facebook").next("start", "no_answer");
    await until(1);
    expect(part("instagram").online).toBe(1);
    const note = await press(stop);
    expect(note).toEqual({ text: "This is online on Instagram", alert: true });
    expect(text(0)).toContain("Facebook: Stopped: nothing goes out");
    await until(30);
    expect(part("facebook").online).toBe(0);
  });

  test("YouTube does not give it back: it says so, with the way there, and follows", async () => {
    await begin(["youtube_shorts"], { before: "stop", noticeHours: 1 });
    await minute();
    const { remoteRef } = (await world.row("youtube_shorts"))!;
    for (let i = 0; i < 6; i += 1)
      part("youtube_shorts").next("takeBack", "no_answer");
    const note = await press(button("stop"));
    expect(note.alert).toBe(true);
    expect(note.text).toContain("YouTube Shorts has not given it back yet");
    expect(text(0)).toContain(remoteRef!);
    await until(-20);
    expect(head(0)).toBe("Stopped: nothing goes out");
    expect(part("youtube_shorts").online).toBe(0);
  });

  test("while it is being posted: what came of it is said", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await until(-1);
    const stop = button("stop");
    part("instagram").next("publish", "answer_lost");
    for (let i = 0; i < 3; i += 1) part("instagram").next("look", "no_answer");
    vi.setSystemTime(AT);
    await studio.sending.run();
    expect((await press(stop)).text).toContain("it may still go online there");
    await until(15);
    expect(head(0)).toBe("Too late to stop it: this is online on Instagram");
  });

  test("after a yes, on the message of before, still stops", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const [yes, stop] = [button("yes"), button("stop")];
    await press(yes);
    expect(await press(stop)).toEqual({
      text: "Stopped: nothing goes out",
      alert: false,
    });
  });

  test("an old one does not stop what was let go again", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    await minute();
    const stop = button("stop");
    await press(stop);
    await studio.calendar.act(world.videoId, {
      action: "resume",
      platforms: ["instagram"],
    });
    expect((await press(stop)).text).toContain("This was settled already");
    expect((await world.row("instagram"))!.state).toBe("planned");
    await minute();
    expect(world.chat).toHaveLength(2);
    expect(offers()).toEqual(["stop"]);
  });
});

describe("a missed hour", () => {
  const missed = async () => {
    await begin(["instagram", "facebook"]);
    vi.setSystemTime(AT + 4 * HOUR);
    await minute();
    expect(world.chat).toHaveLength(1);
    expect(head()).toBe("This missed its hour on Instagram, Facebook");
  };
  test("one message for all; post it anyway, once", async () => {
    await missed();
    const now = button("now");
    expect((await press(now)).alert).toBe(false);
    expect((await press(now)).alert).toBe(true);
    await until(250);
    expect(part("instagram").online).toBe(1);
    expect(part("facebook").online).toBe(1);
    expect(head(0)).toBe("This is online on Instagram, Facebook");
  });
  test("a press that waited through a sleep is asked for again", async () => {
    await missed();
    expect((await press(button("now"), 9 * HOUR)).text).toContain(
      "Press again",
    );
    expect(offers()).toEqual(["now", "stop"]);
    await until(250);
    expect(part("instagram").calls).toEqual([]);
  });
  test("why it cannot go now is said, and the question stays", async () => {
    await missed();
    await world.db.update(account).set({ state: "sign_in" });
    expect((await press(button("now"))).text).toContain(
      "cannot take this video yet",
    );
    expect(offers(0)).toEqual(["now", "stop"]);
  });
  test("a platform off the list is answered, and the others are posted (FR-PO-12)", async () => {
    await missed();
    const now = button("now");
    // As an older Studio left it: the question was asked, then the list decided.
    const lists = (platforms: PostingPlatform[]) =>
      world.db.update(channel).set({ platforms });
    await lists(["youtube_shorts"]);
    expect(await press(now)).toEqual({
      text: expect.stringMatching(
        /^The channel does not post on Instagram, Facebook\. Nothing was done\./,
      ),
      alert: true,
    });
    expect(offers(0)).toEqual([]);
    expect(head(0)).toBe(
      "Nothing goes out on Instagram, Facebook: it is not on the channel’s list of platforms",
    );

    await missed();
    const other = button("now");
    await lists(["facebook"]);
    expect((await press(other)).alert).toBe(false);
    await until(250);
    expect(part("facebook").online).toBe(1);
    expect(part("instagram").calls).toEqual([]);
    expect(text(0)).toContain("Instagram: Nothing goes out on Instagram");
    // Nobody asks about it again.
    expect(world.chat.flatMap((_, i) => offers(i))).toEqual([]);
  });
  test("the list changes while the press is followed: answered all the same", async () => {
    await missed();
    const now = button("now");
    const act = studio.calendar.act.bind(studio.calendar);
    vi.spyOn(studio.calendar, "act").mockImplementationOnce(async (...its) => {
      await world.db.update(channel).set({ platforms: ["facebook"] });
      return act(...its);
    });
    expect((await press(now)).alert).toBe(false);
    await until(250);
    expect(part("facebook").online).toBe(1);
    expect(part("instagram").calls).toEqual([]);
  });
  test("left out", async () => {
    await missed();
    expect(await press(button("stop"))).toEqual({
      text: "Stopped: nothing goes out",
      alert: false,
    });
  });
});

describe("left at YouTube when its account was disconnected", () => {
  const leave = async () => {
    await begin(["youtube_shorts"], { before: "stop", noticeHours: 1 });
    await until(-20);
    expect(offers()).toEqual(["stop"]);
    part("youtube_shorts").signOut();
  };
  const disconnect = () =>
    studio.connections.change(world.channelId, {
      action: "disconnect",
      platform: "youtube_shorts",
      planned: 1,
      keep: false,
      anyway: [world.videoId],
    });
  test("the question says that it goes online by itself, when, and where to remove it", async () => {
    await leave();
    await disconnect();
    await minute();
    expect(head()).toBe(
      "YouTube Shorts has this with the hour Wed 6 Jan at 18:00",
    );
    expect(world.told.at(-1)).toContain("unless you remove it there");
    expect(world.told.at(-1)).toMatch(/simulated\.invalid\/.*\/manage\//);
    expect(offers()).toEqual([]);
    await until(30);
    // Its hour has passed, and the words are still true.
    expect(head()).toContain("has this with the hour");
    await studio.calendar.update(world.videoId, "youtube_shorts", {
      posted: true,
    });
    await minute();
    expect(head()).toBe("This is online on YouTube Shorts");
  });
  test("stopped: no message says that nothing goes out", async () => {
    await leave();
    await disconnect();
    await minute();
    await studio.calendar.act(world.videoId, {
      action: "stop",
      platforms: ["youtube_shorts"],
    });
    await minute();
    expect(world.told.join()).not.toContain("nothing goes out");
    expect(head()).toContain("it can be or come online on YouTube Shorts");
    expect(world.told.at(-1)).toContain("/manage/");
  });
});

describe("the messages", () => {
  test("a failure has its own, and it can come again", async () => {
    await begin(["instagram", "facebook"]);
    const fail = () => {
      for (let i = 0; i < 2; i += 1) part("instagram").next("start", "refused");
    };
    fail();
    await until(10);
    expect(world.chat.map((_, i) => head(i))).toEqual(
      ["This is online on Facebook", "This is not on Instagram"].sort((a) =>
        a === head(0) ? -1 : 1,
      ),
    );
    fail();
    await studio.calendar.act(world.videoId, {
      action: "retry",
      platforms: ["instagram"],
    });
    await until(20);
    expect(
      world.told.filter((t) => t.startsWith("This is not on Instagram")),
    ).toHaveLength(1);
    expect(world.chat).toHaveLength(3);
  });

  test("an account that wants a new sign-in, until it has one", async () => {
    await begin(["instagram"]);
    await world.db.update(account).set({ state: "sign_in" });
    await minute();
    await minute();
    expect(world.chat).toHaveLength(1);
    expect(world.told[0]).toContain(
      "Instagram wants a new sign-in\nDev Shorts",
    );
    expect(world.told[0]).toContain(
      `/channels/${world.channelId}?tab=accounts`,
    );
    expect((await notifications(world.db)).unread).toBe(1);
    await world.db.update(account).set({ state: "connected" });
    await minute();
    expect(head()).toBe("Instagram works again");
    expect((await notifications(world.db)).unread).toBe(0);
    await world.db.update(account).set({ state: "refused" });
    await minute();
    expect(head()).toBe("Instagram does not let the Studio post");
    await world.db.delete(account);
    await minute();
    expect(head()).toBe("Instagram is not connected any more");
  });

  test("TikTok is lost at Buffer, and the message says so", async () => {
    await begin(["tiktok"]);
    await world.db.update(account).set({ state: "sign_in" });
    await minute();
    expect(world.told[0]).toContain(
      "Buffer refused the key for TikTok: it needs a new one\nDev Shorts",
    );
    await world.db.update(account).set({ state: "refused" });
    await minute();
    expect(head()).toBe("Buffer cannot reach the TikTok account");
  });

  test("an access that ends: said once, two days before, with the posts after it", async () => {
    await begin(["youtube_shorts"], { before: "yes" });
    const ends = (at: number, more = {}) =>
      world.db.update(account).set({ endsAt: new Date(at), ...more });
    await ends(Date.now() + 49 * HOUR);
    await minute();
    const told = () => world.told.filter((t) => t.startsWith("The access"));
    expect(told()).toEqual([]);
    await ends(AT - 10 * MINUTE);
    await minute();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain(
      "The access to YouTube Shorts ends Wed 6 Jan at 17:50\nDev Shorts",
    );
    expect(told()[0]).toContain("1 post is planned for later than that.");
    expect(told()[0]).toContain("?tab=accounts");
    const problems = async () =>
      (await notifications(world.db)).events
        .filter((e) => e.type === "account_problem")
        .map((e) => [e.data.why, e.read]);
    expect(await problems()).toEqual([["ends", false]]);
    // Named a little differently each time: still one message, and it follows.
    await ends(AT + 10 * MINUTE);
    await minute();
    expect(told()).toHaveLength(1);
    expect(told()[0]).not.toContain("planned for later");
    // It ended: the other message takes over.
    await world.db.update(account).set({ state: "sign_in" });
    await minute();
    expect(
      world.told.filter((t) => t.startsWith("YouTube Shorts wants")).length,
    ).toBeGreaterThan(0);
    expect(await problems()).toEqual([
      [undefined, false],
      ["ends", true],
    ]);
    // A new sign-in, whose end is near again: a message of its own. Then renewed.
    const day = 24 * HOUR;
    await ends(AT, { state: "connected", connectedAt: new Date() });
    await minute();
    expect(told()).toHaveLength(1);
    await ends(AT + 7 * day);
    await minute();
    expect(told()).toEqual([
      expect.stringContaining("The access to YouTube Shorts goes on"),
    ]);
    expect((await problems()).every(([, read]) => read)).toBe(true);
  });

  test("the notification centre has the question, and drops it once it is answered", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const { events, unread } = await notifications(world.db);
    expect(unread).toBe(1);
    expect(events[0]).toMatchObject({
      type: "post_asked",
      data: { why: "yes" },
    });
    await press(button("yes"));
    await until(5);
    const after = await notifications(world.db);
    expect(after.events.map((e) => [e.type, e.read])).toEqual([
      ["post_published", false],
      ["post_asked", true],
    ]);
    await markRead(world.db, { id: after.events[0]!.id });
    expect((await notifications(world.db)).unread).toBe(0);
  });

  test("turned off: only the notification centre; on again, what is still open is asked", async () => {
    await begin(["instagram"], { before: "yes" });
    const set = (postReminders: boolean) =>
      world.db
        .insert(settings)
        .values({ id: 1, postReminders })
        .onConflictDoUpdate({ target: settings.id, set: { postReminders } });
    await set(false);
    await world.db.update(account).set({ state: "sign_in" });
    await minute();
    expect(world.chat).toEqual([]);
    expect((await notifications(world.db)).unread).toBe(2);
    await set(true);
    await minute();
    expect(world.chat.map((_, i) => head(i))).toEqual([
      "May this go out Wed 6 Jan at 18:00?",
    ]);
  });

  test("Telegram is down: posting goes on, and it is said when it is back", async () => {
    await begin(["instagram"], { before: "stop", noticeHours: 1 });
    world.telegram(false);
    await until(3);
    expect(part("instagram").online).toBe(1);
    expect(world.chat).toEqual([]);
    world.telegram(true);
    await minute();
    expect(world.chat.map((_, i) => head(i))).toEqual([
      "This is online on Instagram",
    ]);
  });

  test("an edit that did not arrive is made up for", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    world.telegram(false);
    await studio.messages.press(yes, { together: [yes], waitedMs: 0 });
    expect(offers()).toEqual(["yes", "stop"]);
    expect((await world.row("instagram"))!.approvedAt).not.toBeNull();
    world.telegram(true);
    await minute();
    expect(offers()).toEqual([]);
  });

  test("sent, and cut before that was written down: the copy works and changes too", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const first = button("yes");
    await world.db.update(postMessage).set({ messageId: null, shown: null });
    await minute();
    expect(world.chat).toHaveLength(2);
    await press(first);
    expect(offers(0)).toEqual([]);
    expect(offers(1)).toEqual([]);
    await begin(["instagram"], { before: "yes" });
    await minute();
    await world.db.update(postMessage).set({ messageId: null, shown: null });
    await press(button("yes"));
    expect(world.chat).toHaveLength(1);
    expect(offers()).toEqual([]);
  });

  test("a deleted video, an unknown button, an old row", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    const yes = button("yes");
    await world.db.delete(video);
    expect((await press(yes)).text).toContain(
      "Nothing was done. This is not on the calendar any more",
    );
    vi.setSystemTime(Date.now() + 40 * 24 * HOUR);
    await minute();
    expect(await world.db.select().from(postMessage)).toEqual([]);
    for (const data of [yes.data, "something else"])
      expect((await press({ ...yes, data })).text).toBe(
        "This message is too old: nothing was done.",
      );
  });

  test("an archived channel is not asked about; other hours stay as they are", async () => {
    await begin(["instagram"], { before: "yes" });
    await world.db.update(channel).set({ archivedAt: new Date() });
    await minute();
    expect(world.chat).toEqual([]);
  });

  test("without a public address the link is a line: Telegram refuses such a button", async () => {
    await begin(["instagram"], { before: "yes" });
    const messages = new PostMessages({
      db: world.db,
      oneYes: new OneYes(world.db),
      calendar: studio.calendar,
      bot: world.bot,
      manage: () => null,
      studioUrl: "http://localhost:8080/",
      log: { warn: () => {} },
    });
    await messages.run();
    expect(text()).toContain(
      `\nhttp://localhost:8080/posts/${world.videoId}/instagram`,
    );
    expect(world.chat[0]!.card.buttons).toHaveLength(1);
  });

  test("one message that Telegram refuses, or cannot change, stops no other", async () => {
    await begin(["instagram", "facebook"], { before: "yes" });
    await world.db
      .update(post)
      .set({ plannedAt: new Date(AT + HOUR) })
      .where(eq(post.platform, "facebook"));
    const warnings: string[] = [];
    let refuse = true;
    const messages = new PostMessages({
      db: world.db,
      oneYes: new OneYes(world.db),
      calendar: studio.calendar,
      bot: {
        ...world.bot,
        send: (card) => {
          if (!refuse) return world.bot.send(card);
          refuse = false;
          return Promise.resolve({ ok: false, status: 400 });
        },
        edit: () => Promise.resolve({ ok: false, status: 400 }),
      },
      manage: () => null,
      studioUrl: "http://studio.invalid",
      log: { warn: (_, msg) => warnings.push(msg) },
    });
    await messages.run();
    expect(world.chat).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    messages.soon();
    await messages.drain();
    expect(world.chat).toHaveLength(2);
    await world.db.delete(post);
    await messages.run();
    const rows = await world.db.select().from(postMessage);
    expect(rows.every((r) => r.doneAt)).toBe(true);
  });

  test("Telegram is disconnected: the notification centre goes on without it", async () => {
    await begin(["instagram"], { before: "yes" });
    await minute();
    await studio.calendar.plan(world.videoId, {
      platforms: ["instagram"],
      plannedAt: new Date(AT + HOUR).toISOString(),
    });
    const messages = new PostMessages({
      db: world.db,
      oneYes: new OneYes(world.db),
      calendar: studio.calendar,
      manage: () => null,
      studioUrl: "http://studio.invalid",
      log: { warn: () => {} },
    });
    await messages.run();
    const { events } = await notifications(world.db);
    expect(events.map((e) => [e.type, e.read])).toEqual([
      ["post_asked", false],
      ["post_asked", true],
    ]);
    expect(world.chat).toHaveLength(1);
  });

  test("how long an answer can have waited survives a restart", async () => {
    await begin(["instagram"]);
    await studio.sending.run();
    expect(await studio.messages.heard.read()).toBeUndefined();
    await studio.messages.heard.write(Date.now());
    expect(await world.studio().messages.heard.read()).toBe(Date.now());
    await world.db.delete(postingRun);
    expect(await studio.messages.heard.read()).toBeUndefined();
  });
});
