// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import type { Platform } from "@media/schema";
import { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { asset, channel, post, step, video } from "../../src/db/schema.js";
import { PostReminders } from "../../src/index.js";
import type { StudioApi } from "../../src/web/api.js";
import { calendarSearch } from "../../src/web/calendar.js";
import {
  addDays,
  dayOf,
  mondayOf,
  shortDay,
  timeOf,
} from "../../src/web/calendar-week.js";
import { PHONE } from "../../src/web/phone.js";
import { channelInput } from "../helpers/fixtures.js";
import { startLab } from "../helpers/lab.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  field,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V12-10 in the browser (PRD FR-CA-1 to FR-CA-3): the owner plans a finished
// video, moves it, takes it off, and says where it was posted, against a real
// Studio and database.

let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());
beforeEach(async () => {
  await lab.db.delete(video);
  await lab.db.delete(channel);
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

const DAY = 24 * 60 * 60_000;
async function newChannel(name = "Dev Shorts") {
  const [c] = await lab.db
    .insert(channel)
    .values({ ...channelInput(name.toLowerCase().replace(" ", "-")), name })
    .returning();
  return c!.id;
}
/** A finished video, with its files and its texts. */
async function finished(channelId: string, title: string): Promise<string> {
  const [v] = await lab.db
    .insert(video)
    .values({
      channelId,
      title,
      topic: { type: "text", text: title },
      status: "done",
    })
    .returning();
  const file = async (kind: "final" | "publish_pack") => {
    const id = randomUUID();
    await lab.db.insert(asset).values({
      id,
      kind,
      objectKey: `60d/${id}`,
      ttlClass: "60d",
      bytes: 1,
      sha256: "a".repeat(64),
      mime: "video/mp4",
      videoId: v!.id,
      verifiedAt: new Date(),
    });
    return id;
  };
  await lab.db.insert(step).values([
    {
      videoId: v!.id,
      kind: "final",
      version: 1,
      status: "approved",
      output: {
        videoAssetId: await file("final"),
        durationMs: 40_000,
        integratedLufs: -14,
        truePeakDb: -1.5,
      },
    },
    {
      videoId: v!.id,
      kind: "publish_pack",
      version: 1,
      status: "approved",
      output: {
        coverTitle: title,
        posts: {
          instagram: { caption: "Park it. Comment GIT." },
          tiktok: { caption: "Comment GIT for more" },
          youtube_shorts: null,
        },
        hashtags: ["#git", "#devtips", "#terminal"],
        ctaKeyword: "GIT",
        coverAssetId: await file("publish_pack"),
        zipAssetId: await file("publish_pack"),
      },
    },
  ]);
  return v!.id;
}
const plan = (id: string, platforms: Platform[], at: Date) =>
  api.planPosts(id, { platforms, plannedAt: at.toISOString() });
const posts = async (videoId: string) =>
  (
    await api.calendar({
      from: new Date(0).toISOString(),
      to: new Date(1).toISOString(),
      videoId,
    })
  ).posts.filter((p) => p.videoId === videoId);
const day = (d: Date) =>
  document.querySelector(`.day[aria-label="${shortDay(d)}"]`)!;
const side = () => document.querySelector(".cal-side")!;
const labelled = <T extends Element = HTMLInputElement>(label: string) =>
  document.querySelector<T>(`[aria-label="${label}"]`)!;
/** What the browser sends: jsdom has no drag and drop. */
async function dragTo(from: Element, to: Element) {
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (k: string, v: string) => void data.set(k, v),
    getData: (k: string) => data.get(k) ?? "",
    get types() {
      return [...data.keys()];
    },
  };
  for (const [at, name] of [
    [from, "dragstart"],
    [to, "dragover"],
    [to, "drop"],
  ] as const)
    await act(async () => {
      at.dispatchEvent(
        Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
          dataTransfer,
        }),
      );
    });
}

/** Presses it once it can be: a change under way disables the panel. */
async function pressReady(
  find: () => HTMLButtonElement | HTMLInputElement | undefined,
): Promise<void> {
  await until(() => {
    expect(find(), "element to press").toBeTruthy();
    expect(find()!.disabled, "it is disabled").toBe(false);
  });
  await click(find());
}

test("a finished video is planned, moved and taken off", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  await render(api, "/calendar");
  await until(() => expect(text()).toContain("Finished, without a date"));
  expect(text()).toContain(
    "Choose a post, or drag a finished video onto a day",
  );

  // Next week, so every day is still to come.
  await click(button("Next week"));
  const monday = addDays(mondayOf(new Date()), 7);
  await until(() => expect(day(monday)).toBeTruthy());
  const wednesday = addDays(monday, 2);
  await dragTo(document.querySelector(".cal-ready li")!, day(wednesday));
  await until(() => expect(day(wednesday).textContent).toContain("Git stash"));
  expect(text()).toContain(`Planned for ${shortDay(wednesday)}, 18:30`);
  expect(text()).toContain("Nothing waits for a date");
  expect((await posts(id)).map((p) => p.platform)).toEqual([
    "instagram",
    "tiktok",
  ]);

  // Dragged to another day, it keeps its time.
  await type(labelled("Time"), "09:15");
  await pressReady(() => button("Move it"));
  await until(() => expect(day(wednesday).textContent).toContain("09:15"));
  const friday = addDays(monday, 4);
  await dragTo(document.querySelector(".post-card")!, day(friday));
  await until(() => expect(day(friday).textContent).toContain("09:15"));
  expect(day(wednesday).textContent).not.toContain("Git stash");

  // Moved to another week, the page follows it.
  const after = addDays(friday, 7);
  await type(labelled("Day"), dayOf(after));
  await pressReady(() => button("Move it"));
  await until(() => expect(day(after)?.textContent).toContain("Git stash"));
  expect(location()).toContain(`week=${dayOf(addDays(monday, 7))}`);

  await pressReady(() => button("Remove from the calendar"));
  await until(() => expect(side().textContent).toContain("Without a date"));
  expect(await posts(id)).toEqual([]);
  // The message that came last.
  await click(
    [...document.querySelectorAll("button")]
      .filter((b) => b.textContent === "Undo")
      .at(-1),
  );
  await until(() => expect(day(after).textContent).toContain("Git stash"));
});

test("without a mouse: chosen, then planned at a day and a time", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  await render(api, `/calendar?video=${id}`);
  await until(() => expect(button("Plan it")).toBeTruthy());
  expect(side().textContent).toContain("On Instagram, TikTok.");
  const to = addDays(new Date(), 30);
  await type(labelled("Day"), dayOf(to));
  await type(labelled("Time"), "12:15");
  await pressReady(() => button("Plan it"));
  await until(() => expect(day(to)?.textContent).toContain("12:15"));
  expect(timeOf(new Date((await posts(id))[0]!.plannedAt))).toBe("12:15");

  // The + plans the next one on a free day. It is there before the week loads.
  const other = await finished(c, "Ctrl+A");
  await click(button("This week"));
  await until(() => expect(button("This week")).toBeUndefined());
  await until(() =>
    expect(button("Plan Ctrl+A on the next free day")).toBeTruthy(),
  );
  await pressReady(() => button("Plan Ctrl+A on the next free day"));
  await until(async () => expect(await posts(other)).toHaveLength(2));
});

test("a reminder opens the post: files, texts, ticks and links", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  await finished(c, "Another one");
  // Due since an earlier week: the page goes there.
  const at = new Date(Date.now() - 9 * DAY);
  await plan(id, ["instagram", "tiktok"], at);
  await render(api, `/calendar?video=${id}`);
  await until(() => expect(day(at)?.textContent).toContain("Post it now"));
  expect(text()).toContain("1 video is ready to post");
  await until(() => expect(link("Video")).toBeTruthy());
  expect(decodeURIComponent(link("Video")!.href)).toContain(
    'filename="git-stash-final.mp4"',
  );
  expect(decodeURIComponent(link("Cover")!.href)).toContain(
    'filename="git-stash-cover.png"',
  );
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void copied.push(t) },
  });
  await click(button("Copy the TikTok caption"));
  await until(() =>
    expect(copied).toEqual(["Comment GIT for more\n\n#git #devtips #terminal"]),
  );

  await pressReady(() => labelled("Posted on Instagram"));
  await until(() => expect(side().textContent).toContain("1 of 2 posted"));
  const url = "Link of the Instagram post";
  await type(labelled(url), "not a link");
  await click(button("Save"));
  await until(() => expect(text()).toContain("The calendar did not change"));
  await type(labelled(url), "instagram.com/reel/abc");
  await click(button("Save"));
  await until(() =>
    expect(labelled<HTMLAnchorElement>("Open the Instagram post")?.href).toBe(
      "https://instagram.com/reel/abc",
    ),
  );

  await pressReady(() => labelled("Posted on TikTok"));
  await until(() => expect(day(at).textContent).toContain("Posted"));
  expect(text()).not.toContain("ready to post");
  expect(button("Remove from the calendar")).toBeUndefined();
  expect(document.querySelector(".post-card")!.getAttribute("draggable")).toBe(
    "false",
  );
  await pressReady(() => labelled("Posted on TikTok"));
  await until(() => expect(day(at).textContent).toContain("1 of 2 posted"));
});

test("a platform has its own time, leaves, and comes back", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  const monday = addDays(mondayOf(new Date()), 7);
  const at = new Date(`${dayOf(monday)}T18:30`);
  await plan(id, ["instagram", "tiktok"], at);
  await render(api, `/calendar?video=${id}&platform=instagram`);
  await pressReady(() => button("Give TikTok its own time"));
  await type(labelled("Time on TikTok"), "20:00");
  await pressReady(() => button("Move TikTok"));
  await until(() =>
    expect(document.querySelectorAll(".post-card")).toHaveLength(2),
  );
  // The panel shows the one that moved, and leads to the other.
  await until(() =>
    expect(side().textContent).toContain(`Instagram: ${shortDay(at)}, 18:30`),
  );
  await click(button(`Instagram: ${shortDay(at)}, 18:30`));
  await until(() => expect(labelled("Posted on Instagram")).toBeTruthy());
  await pressReady(() => button("Remove from the calendar"));
  await pressReady(() => button("Instagram"));
  await until(async () =>
    expect((await posts(id)).map((p) => timeOf(new Date(p.plannedAt)))).toEqual(
      ["20:00", "20:00"],
    ),
  );
  await pressReady(() => button("Do not post on Instagram"));
  await until(async () => expect(await posts(id)).toHaveLength(1));
});

test("on a phone, one platform is taken off a post by hand, and the others stay (#492)", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));
  const c = await newChannel();
  const three = ["instagram", "tiktok", "youtube_shorts"] as const;
  await lab.db.update(channel).set({ platforms: [...three] });
  const id = await finished(c, "Three places");
  const at = new Date(`${dayOf(addDays(new Date(), 1))}T18:30`);
  await plan(id, [...three], at);
  await render(api, `/calendar?video=${id}&platform=tiktok`);
  await until(() => expect(dialog()).toBeTruthy());
  const on = async () => (await posts(id)).map((p) => p.platform).sort();
  await pressReady(() => button("Do not post on TikTok"));
  await until(async () =>
    expect(await on()).toEqual(["instagram", "youtube_shorts"]),
  );
  await pressReady(() => button("Undo"));
  await until(async () => expect(await on()).toEqual(three));
  expect(new Set((await posts(id)).map((p) => +new Date(p.plannedAt)))).toEqual(
    new Set([+at]),
  );
});

test("one channel at a time, and the first videos of a long list", async () => {
  const dev = await newChannel();
  const other = await newChannel("Other one");
  for (let i = 1; i <= 7; i += 1) await finished(dev, `Dev ${i}`);
  await finished(other, "Elsewhere");
  await render(api, "/calendar");
  await until(() => expect(button("Show all 8")).toBeTruthy());
  await click(button("Show all 8"));
  expect(document.querySelectorAll(".cal-ready li")).toHaveLength(8);
  await type(field<HTMLSelectElement>("channel"), other);
  await until(() =>
    expect(document.querySelectorAll(".cal-ready li")).toHaveLength(1),
  );
  expect(location()).toContain(`channel=${other}`);
  expect(text()).toContain("Elsewhere");
});

test("a due post is news in the bell, and the switch needs Telegram", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  await plan(id, ["instagram"], new Date(Date.now() + 60_000));
  await lab.db.update(post).set({ plannedAt: new Date(Date.now() - 60_000) });
  await new PostReminders(lab.db, undefined, "", { warn: () => {} }).run();
  await render(api, "/calendar");
  await until(() =>
    expect(text()).toContain("The bell reminds you: Telegram is not connected"),
  );
  await until(() => expect(button("Notifications, 1 unread")).toBeTruthy());
  await click(button("Notifications, 1 unread"));
  await until(() => expect(text()).toContain("The post on Instagram is due"));
  await click(document.querySelector(".notifications a.event"));
  await until(() => expect(location()).toContain(`video=${id}`));
  await until(() => expect(side().textContent).toContain("Post it now"));
  await pressReady(() => labelled("Posted on Instagram"));
  await until(() => expect(button("Notifications")).toBeTruthy());
});

test("the Telegram reminder is switched off and on", async () => {
  const connected: StudioApi = {
    ...api,
    system: async () => ({ ...(await api.system()), telegram: true }),
  };
  await render(connected, "/calendar");
  await until(() => expect(button("Telegram messages")).toBeTruthy());
  await click(button("Telegram messages"));
  await until(async () =>
    expect((await api.settings()).postReminders).toBe(false),
  );
  await until(() =>
    expect(button("Telegram messages")!.getAttribute("aria-checked")).toBe(
      "false",
    ),
  );
  await click(button("Telegram messages"));
  await until(async () =>
    expect((await api.settings()).postReminders).toBe(true),
  );
});

test("an error says so, and the address is checked", async () => {
  await render(
    { ...api, calendar: () => Promise.reject(new Error("no database")) },
    "/calendar",
  );
  await until(() => expect(alert()).toContain("Could not load"));
  expect(
    calendarSearch({
      week: "2026-12-24",
      video: "v",
      platform: "myspace",
      channel: 3,
    }),
  ).toEqual({ week: "2026-12-21", video: "v" });
  expect(calendarSearch({ week: "soon", platform: "tiktok" })).toEqual({});
});

// #499: what the calendar shows goes by its own room. jsdom has no layout: the test says how wide the page is.
let room = 0;
const width = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetWidth",
)!;
async function roomOf(
  px: number,
  run: (resize: (px: number) => Promise<void>) => Promise<void>,
) {
  const watching = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly seen: () => void) {}
      observe() {
        watching.add(this.seen);
      }
      disconnect() {
        watching.delete(this.seen);
      }
    },
  );
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(".cal-page") ? room : 0;
    },
  });
  room = px;
  try {
    await run(async (px) => {
      room = px;
      await act(async () => watching.forEach((seen) => seen()));
    });
  } finally {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
  }
}

test("in a narrow page the week is a list: a video is planned on a day, on a free day and moved, without a drag (FR-UI-13, L9)", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  const other = await finished(c, "Ctrl+A");
  const monday = addDays(mondayOf(new Date()), 7);
  const thursday = addDays(monday, 3);
  const inList = (d: Date) =>
    document.querySelector(`.cal-day[aria-label="${shortDay(d)}"]`);
  await roomOf(724, async () => {
    await render(api, "/calendar");
    // This week begins with today, and the days before it are one press away.
    const today = new Date();
    await until(() => expect(inList(today)).toBeTruthy());
    expect(document.querySelector(".week")).toBeNull();
    const gone = (today.getDay() + 6) % 7;
    expect(document.querySelectorAll(".cal-day")).toHaveLength(7 - gone);
    if (gone) await click(button("Earlier this week: 0 posts"));
    expect(document.querySelectorAll(".cal-day")).toHaveLength(7);
    expect(dialog(), "no panel, and no dialog yet").toBeNull();

    await click(button("Next week"));
    await until(() => expect(inList(thursday)).toBeTruthy());
    expect(document.querySelectorAll(".cal-day")).toHaveLength(7);
    await click(button(`Plan a video on ${shortDay(thursday)}`));
    await click(
      [...dialog()!.querySelectorAll("button")].find((b) =>
        b.textContent!.includes("Git stash"),
      ),
    );
    await until(() => expect(button("Plan it")).toBeTruthy());
    expect(labelled("Day").value).toBe(dayOf(thursday));
    await pressReady(() => button("Plan it"));
    // It closes, and the week stays.
    await until(() => expect(dialog()).toBeNull());
    await until(() =>
      expect(inList(thursday)!.textContent).toContain("Git stash"),
    );
    expect(await posts(id)).toHaveLength(2);

    // To another day: in the dialog of the post.
    await click(inList(thursday)!.querySelector(".post-card"));
    await until(() => expect(labelled("Day")).toBeTruthy());
    expect(dialog()!.textContent).toContain("Git stash");
    await type(labelled("Day"), dayOf(monday));
    await pressReady(() => button("Move it"));
    await until(() =>
      expect(inList(monday)!.textContent).toContain("Git stash"),
    );
    expect(dialog()).toBeNull();

    await pressReady(() => button("Plan Ctrl+A on the next free day"));
    await until(async () => expect(await posts(other)).toHaveLength(2));
    expect(dialog()).toBeNull();
  });
});

test("the chosen post is a dialog while seven days have no room beside it, and stays open when the width changes", async () => {
  const c = await newChannel();
  const id = await finished(c, "Git stash");
  const at = new Date(`${dayOf(addDays(mondayOf(new Date()), 7))}T18:30`);
  await plan(id, ["instagram"], at);
  await roomOf(900, async (resize) => {
    await render(api, `/calendar?week=${dayOf(at)}`);
    await until(() => expect(day(at)?.textContent).toContain("Git stash"));
    expect(side()).toBeNull();
    expect(dialog()).toBeNull();
    // Dragged, as on a computer, no dialog opens over the week.
    const friday = addDays(at, 4);
    await dragTo(document.querySelector(".post-card")!, day(friday));
    await until(() => expect(day(friday).textContent).toContain("Git stash"));
    expect(dialog()).toBeNull();

    await click(document.querySelector(".post-card"));
    await until(() => expect(dialog()?.textContent).toContain("Git stash"));
    await resize(899);
    expect(document.querySelector(".week")).toBeNull();
    expect(dialog()?.textContent).toContain("Git stash");
    await resize(1236);
    expect(day(friday)).toBeTruthy();
    expect(dialog()).toBeNull();
    expect(side().textContent).toContain("Git stash");
    await resize(1235);
    await click(button("Close"));
    await until(() => expect(dialog()).toBeNull());
    expect(location()).not.toContain("video=");
  });
});
