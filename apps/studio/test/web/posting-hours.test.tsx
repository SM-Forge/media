// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import type { PostingHours, PostState } from "@media/schema";
import { eq } from "drizzle-orm";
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
import {
  account,
  asset,
  channel,
  post,
  settings,
  step,
  video,
} from "../../src/db/schema.js";
import type { StudioApi } from "../../src/web/api.js";
import { dayOf, shortDay, timeOf } from "../../src/web/calendar-week.js";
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
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V13-4 in the browser (PRD FR-PO-3 to FR-PO-5, FR-UI-12): the hours of a
// channel, and the calendar of what the Studio posts, against a real Studio.

const HOUR = 3_600_000;
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const HOURS: PostingHours = {
  hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
  timeZone: ZONE,
  before: "yes",
  noticeHours: 4,
  lateHours: 3,
};
let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
let channelId: string;
beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());
beforeEach(async () => {
  await lab.db.delete(video);
  await lab.db.delete(channel);
  await lab.db.delete(settings);
  channelId = await newChannel("Dev Shorts");
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

async function newChannel(name: string) {
  const [c] = await lab.db
    .insert(channel)
    .values({ ...channelInput(name.toLowerCase().replace(" ", "-")), name })
    .returning();
  return c!.id;
}
const connect = (state: "connected" | "sign_in" = "connected") =>
  lab.db.insert(account).values({
    channelId,
    platform: "instagram",
    externalId: "1",
    name: "Dev",
    sealed: "x",
    state,
    connectedAt: new Date(),
    checkedAt: new Date(),
  });
async function finished(title: string, caption = "Park it.") {
  const [v] = await lab.db
    .insert(video)
    .values({
      channelId,
      title,
      topic: { type: "text", text: title },
      status: "done",
    })
    .returning();
  const id = randomUUID();
  await lab.db.insert(asset).values({
    id,
    kind: "final",
    objectKey: `60d/${id}`,
    ttlClass: "60d",
    bytes: 1,
    sha256: "a".repeat(64),
    mime: "video/mp4",
    videoId: v!.id,
  });
  await lab.db.insert(step).values({
    videoId: v!.id,
    kind: "publish_pack",
    version: 1,
    status: "approved",
    output: {
      posts: {
        instagram: { caption },
        tiktok: { caption: "Park it" },
        youtube_shorts: null,
      },
      hashtags: ["#git", "#devtips", "#terminal"],
    },
  });
  return v!.id;
}
/** A post of the Studio, `hours` from now. */
async function planned(
  title: string,
  hours: number,
  state: PostState = "planned",
  caption?: string,
) {
  const videoId = await finished(title, caption);
  const at = new Date(Date.now() + hours * HOUR);
  await lab.db.insert(post).values({
    videoId,
    channelId,
    platform: "instagram",
    plannedAt: at,
    state,
  });
  return { videoId, at };
}
const row = async (videoId: string) =>
  (await lab.db.select().from(post).where(eq(post.videoId, videoId))).find(
    (p) => p.platform === "instagram",
  );
const card = (title: string) =>
  [...document.querySelectorAll(".post-card")].find((c) =>
    c.textContent!.includes(title),
  );
const side = () => document.querySelector(".cal-side")!;
const free = () => [...document.querySelectorAll(".free-hour")];
const press = async (label: string) => {
  await until(() => {
    expect(button(label), label).toBeTruthy();
    expect(button(label)!.disabled, label).toBe(false);
  });
  await click(button(label));
};
/** In the open question. */
const within = (label: string) =>
  [...dialog()!.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
const next = async (n = 0) =>
  new Date(
    (await api.posting()).channels.find((c) => c.channelId === channelId)!.next[
      n
    ]!,
  );
const phone = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));

test("the tab Posting: hours with their days, what comes before, how late, and the pause at once", async () => {
  await render(api, `/channels/${channelId}?tab=posting`);
  await until(() => expect(text()).toContain("No hours yet"));
  expect(text()).toContain("No account is connected yet");
  // The safe choice is the default.
  expect(
    document.querySelector<HTMLInputElement>('[name="before"]:checked')!.value,
  ).toBe("yes");
  expect(text()).toContain(
    "Nothing goes out until you say yes. The choice until the Studio runs on a machine that is always on.",
  );
  await press("Mon, Wed and Fri at 18:00");
  expect(text()).toContain("3 videos a week.");
  await press("Saturday");
  await press("Add an hour");
  await type(field("hour-1"), "");
  await press("Save");
  await until(() => expect(alert()).toContain("Give every hour a time"));
  await type(field("hour-1"), "07:15");
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday"])
    await click(
      document.querySelectorAll(`.days button[aria-label="${day}"]`)[1],
    );
  await click(document.querySelector('[name="before"][value="stop"]'));
  await type(field<HTMLSelectElement>("noticeHours"), "8");
  await type(field<HTMLSelectElement>("lateHours"), "6");
  // At once, and what was typed stays to be saved.
  await press("Pause posting for this channel");
  await until(() =>
    expect(text()).toContain("Posting is paused for Dev Shorts"),
  );
  expect(text()).toContain("Not saved yet:");
  await press("Save");
  await until(() => expect(text()).toContain("Next free hour:"));
  expect((await api.posting()).channels[0]).toMatchObject({
    hours: [
      { time: "18:00", days: [1, 3, 5, 6] },
      { time: "07:15", days: [5] },
    ],
    timeZone: ZONE,
    before: "stop",
    noticeHours: 8,
    lateHours: 6,
    paused: true,
  });

  await press("Remove 07:15");
  await press("Discard");
  expect(field("hour-1").value).toBe("07:15");
  // Leaving with a change asks first.
  await press("Remove 07:15");
  await click(document.querySelector('.tabs a[href$="tab=videos"]'));
  await until(() => expect(dialog()?.textContent).toContain("Leave without"));
  await press("Leave");
  await until(() => expect(location()).toContain("tab=videos"));
});

test("another time zone is said, and can be this one", async () => {
  await api.changePosting(channelId, { ...HOURS, timeZone: "Asia/Tokyo" });
  await render(api, `/channels/${channelId}?tab=posting`);
  await until(() => expect(text()).toContain("the time of Asia/Tokyo"));
  await press(`Use the time of ${ZONE.replaceAll("_", " ")}, as here`);
  await press("Save");
  await until(async () =>
    expect((await api.posting()).channels[0]!.timeZone).toBe(ZONE),
  );
});

test("an archived channel shows its hours and changes nothing", async () => {
  await api.changePosting(channelId, HOURS);
  await lab.db.update(channel).set({ archivedAt: new Date() });
  await render(api, `/channels/${channelId}?tab=posting`);
  await until(() =>
    expect(
      document.querySelector<HTMLFieldSetElement>(".posting-fields")?.disabled,
    ).toBe(true),
  );
});

test("a free hour is filled with a click, and a waiting video takes the next one", async () => {
  await connect();
  await api.changePosting(channelId, HOURS);
  const one = await finished("Git stash");
  const two = await finished("Ctrl+A");
  const [first, second] = [await next(0), await next(1)];
  await render(api, "/calendar");
  await until(() => expect(text()).toContain("It has no date yet."));
  await press("Plan Git stash on the next free hour");
  await until(() => expect(card("Git stash")?.textContent).toContain("18:00"));
  expect((await row(one))!.plannedAt).toEqual(first);
  await until(() => expect(side().textContent).toContain("Waits for your yes"));
  // The other one, from the hour's side.
  const label = `Free hour of Dev Shorts: ${shortDay(second)} at ${timeOf(second)}. Fill it`;
  if (!button(label)) await click(button("Next week"));
  await press(label);
  await until(() => expect(dialog()?.textContent).toContain("On Instagram"));
  await click(dialog()!.querySelector("li button"));
  await until(async () => expect((await row(two))?.plannedAt).toEqual(second));
});

test("yes, stop, after all, and a move with the form or to a free hour", async () => {
  await connect();
  await api.changePosting(channelId, HOURS);
  const { videoId } = await planned("Git stash", 30);
  await render(api, `/calendar?video=${videoId}`);
  await until(() =>
    expect(card("Git stash")?.textContent).toContain("Your yes?"),
  );
  const yes = [...document.querySelectorAll("button")].find((b) =>
    b.textContent!.startsWith("Yes, post it"),
  );
  await click(yes);
  await until(() => expect(side().textContent).toContain("Goes out "));
  await press("Stop it");
  await until(() =>
    expect(card("Git stash")?.textContent).toContain("Stopped"),
  );
  expect((await row(videoId))!.state).toBe("stopped");
  await press("Let it go out after all");
  await until(() =>
    expect(card("Git stash")?.textContent).toContain("Your yes?"),
  );

  await press("Move");
  const input = (name: string) =>
    document.querySelector<HTMLInputElement>(
      `.move-form [aria-label="${name}"]`,
    )!;
  await type(input("Day"), "2020-01-01");
  await press("Move it");
  await until(() => expect(alert()).toContain("still to come"));
  const later = new Date(Date.now() + 40 * HOUR);
  await type(input("Day"), dayOf(later));
  await type(input("Time"), "09:15");
  await press("Move it");
  await until(async () =>
    expect(timeOf((await row(videoId))!.plannedAt)).toBe("09:15"),
  );
  await until(() => expect(card("Git stash")?.textContent).toContain("09:15"));
  const to = await next();
  await press("Move");
  await press(`${shortDay(to)}, ${timeOf(to)}`);
  await until(async () => expect((await row(videoId))!.plannedAt).toEqual(to));
  await press("Take it off the calendar");
  await until(() => expect(text()).toContain("You took it off the calendar."));
});

test("dragged onto a free hour of its own channel, never of another", async () => {
  await connect();
  await api.changePosting(channelId, HOURS);
  const other = await newChannel("Other One");
  await api.changePosting(other, {
    ...HOURS,
    hours: [{ time: "06:45", days: [1, 2, 3, 4, 5, 6, 7] }],
  });
  const id = await finished("Git stash");
  await render(api, "/calendar");
  await click(
    (await until(() => expect(button("Next week")).toBeTruthy()),
    button("Next week")),
  );
  await until(() => expect(free().length).toBe(14));
  const drag = async (to: Element) => {
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => void data.set(k, v),
      getData: (k: string) => data.get(k) ?? "",
      get types() {
        return [...data.keys()];
      },
    };
    for (const [at, name] of [
      [document.querySelector(".cal-ready li")!, "dragstart"],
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
  };
  await drag(free().find((f) => f.textContent!.includes("Other One"))!);
  await until(() => expect(text()).toContain("That hour belongs to Other One"));
  expect(await row(id)).toBeUndefined();
  await drag(free().find((f) => f.textContent!.includes("Dev Shorts"))!);
  await until(async () =>
    expect(timeOf((await row(id))!.plannedAt)).toBe("18:00"),
  );
});

test("every state has its words, and what stops a platform is said before the hour", async () => {
  await connect();
  await api.changePosting(channelId, { ...HOURS, before: "stop" });
  const week = 24 * 7;
  for (const [hours, state, status, says] of [
    [2, "planned", "Unless you stop", "unless you stop it"],
    [week, "planned", "Planned", "You can stop it any time"],
    [-1, "planned", "Late", "Late, and it still goes out"],
    [-4, "planned", "Late: decide", "Next free hour:"],
    [-5, "failed", "Failed", "Instagram refused it, twice"],
    [0, "sending", "Posting", "Posting now"],
    [week, "handed", "Handed over", "Instagram has it already"],
    [week, "stopped", "Stopped", "Its hour is free again"],
  ] as const) {
    await lab.db.delete(video);
    const { videoId } = await planned("Git stash", hours, state);
    await render(api, `/calendar?video=${videoId}`);
    await until(() => expect(side()?.textContent, status).toContain(says));
    expect(card("Git stash")!.textContent).toContain(status);
    expect(button("Move") === undefined, status).toBe(state === "sending");
    await cleanup();
  }
  const long = await planned("Long", week, "planned", "x".repeat(2300));
  await render(api, `/calendar?video=${long.videoId}`);
  await until(() =>
    expect(side()?.textContent).toContain("characters too long"),
  );
  expect(card("Long")!.textContent).toContain("Not ready");
});

test("one Stop for everything, from any page, and on again", async () => {
  await render(api, "/calendar");
  await until(() => expect(text()).toContain("You post them yourself"));
  // Nothing could go out: no legend. The Stop is there: it is not only for posts.
  await until(() => expect(button("Stop everything")).toBeTruthy());
  expect(document.querySelector(".cal-legend")).toBeNull();
  await cleanup();

  await connect();
  const { videoId } = await planned("Git stash", 30);
  await render(api, `/calendar?video=${videoId}`);
  await press("Stop everything");
  await until(() =>
    expect(dialog()?.textContent).toContain("1 video waits and keeps its hour"),
  );
  await press("Keep going");
  expect((await api.posting()).stopped).toBe(false);
  await press("Stop everything");
  await click(within("Stop everything"));
  await until(() =>
    expect(card("Git stash")?.textContent).toContain("On hold"),
  );
  expect(text()).toContain("Everything is stopped");
  await press("Go on with everything");
  await click(within("Go on"));
  await until(() =>
    expect(card("Git stash")?.textContent).toContain("Your yes?"),
  );
  await act(async () => {
    await api.changePosting(channelId, { paused: true });
  });
  await cleanup();
  await render(api, `/calendar?video=${videoId}`);
  await press("Go on posting");
  await until(async () =>
    expect((await api.posting()).channels[0]!.paused).toBe(false),
  );
});

test("on a phone: a list with the free hours, and the post in a sheet", async () => {
  phone();
  await connect();
  await api.changePosting(channelId, HOURS);
  const { videoId } = await planned("Git stash", 30);
  await finished("Waiting");
  await render(api, "/calendar");
  await until(() => expect(card("Git stash")).toBeTruthy());
  expect(free().length).toBeGreaterThan(10);
  expect(text()).toContain("It has no date yet.");
  await click(card("Git stash"));
  await until(() =>
    expect(dialog()?.textContent).toContain("Waits for your yes"),
  );
  await press("Move");
  const to = await next();
  await press(`${shortDay(to)}, ${timeOf(to)}`);
  await until(async () => expect((await row(videoId))!.plannedAt).toEqual(to));
});
