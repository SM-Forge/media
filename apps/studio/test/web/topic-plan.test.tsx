// @vitest-environment jsdom
import { topicKeys } from "@media/schema";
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
import { Planner } from "../../src/autopilot/planner.js";
import { runMigrations } from "../../src/db/migrate.js";
import { trendScan, trendTopic } from "../../src/db/schema.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { TrendService } from "../../src/trends/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { PHONE } from "../../src/web/phone.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  dialog,
  location,
  render,
  text,
  until,
} from "./harness.js";

// V15-11 (#447): one panel for what is planned, on a library card, on a
// topic's page and in the Autopilot's week.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let id: string;
let ids: Record<string, string>;
let n = 0;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const { db } = fresh.database;
  queue = new JobQueue(fresh.url);
  // Its answers are real; it begins no video, the AIs being unknown.
  const planner = new Planner({
    db,
    budget: () => Promise.reject(new Error("not known")),
    videos: { makeByItself: () => Promise.reject(new Error("no video here")) },
    tell: () => Promise.resolve(true),
  });
  app = buildServer({ db, planner, trends: new TrendService(db, queue) });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
beforeEach(async () => {
  n += 1;
  id = (
    await api.createChannel({
      ...NEW_CHANNEL,
      ...{ slug: `plan-${n}`, name: `Plan ${n}`, ctaKeyword: "PLAN" },
      topicSources: [{ type: "hacker_news" }],
    })
  ).id;
  await api.changePosting(id, {
    hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
    ...{ timeZone: "UTC", before: "yes", noticeHours: 4, lateHours: 3 },
  });
  await api.changeAutopilot(id, {
    on: true,
    settings: { byHand: true, variety: false, never: [], maxPerWeek: 1 },
  });
  const { db } = fresh.database;
  const [scan] = await db
    .insert(trendScan)
    .values({
      ...{ channelId: id, status: "done", input: {} as never },
      ...{ date: new Date().toISOString().slice(0, 10) },
      completedAt: new Date(),
    })
    .returning();
  const rows = await db
    .insert(trendTopic)
    .values(
      ["Glaciers", "Volcanoes", "Tides"].map((title, i) => ({
        ...{ scanId: scan!.id, channelId: id, rank: i + 1, title },
        ...{ url: `https://example.org/${title}`, signal: "12 points" },
        source: { type: "hacker_news" as const },
        ...{ score: 95 - i, why: "Because.", angle: "Show it." },
        keys: topicKeys({ url: `https://example.org/${title}`, title }),
        mark: {
          ...{ subject: title, area: "", sensitive: "none" as const },
          ...{ asked: [], never: [], reason: "" },
        },
      })),
    )
    .returning();
  ids = Object.fromEntries(rows.map((r) => [r.title, r.id]));
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const week = () => api.autopilotWeek(id, {});
const chosen = async () =>
  (await week()).hours
    .filter((h) => h.chosen)
    .map((h) => [h.topic, h.selection?.state]);
const inDialog = (label: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  );
/** Buttons of the hours, as "Schedule: Wed 10 Mar, 18:00". */
const slots = (verb: string) =>
  [
    ...(dialog()?.querySelectorAll<HTMLButtonElement>(".cands button") ?? []),
  ].filter((b) => b.textContent === verb);
const press = async (label: string) => {
  await until(() => expect(inDialog(label)?.disabled).toBe(false));
  await click(inDialog(label));
};

test("from a card: scheduled, locked, unlocked, moved and removed, and the page follows each time", async () => {
  await render(api, `/topics?channel=${id}&tab=new`);
  await until(() => expect(button("Schedule: Tides")).toBeTruthy());
  await click(button("Schedule: Tides"));
  await until(() => expect(slots("Schedule").length).toBeGreaterThan(4));
  await click(slots("Schedule").at(-1));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "confirmed"]]),
  );
  // The same panel goes on with what it is now.
  await press("Lock");
  await until(() => expect(inDialog("Unlock")).toBeTruthy());
  expect(dialog()!.textContent).toContain("Locked");
  expect(dialog()!.textContent).toContain("(estimate)");
  expect(await chosen()).toEqual([["Tides", "locked"]]);
  await press("Unlock");
  await until(() => expect(inDialog("Lock")).toBeTruthy());

  const at = async () => (await week()).hours.find((h) => h.chosen)!.hour;
  const before = await at();
  await press("Move");
  await until(() => expect(slots("Move here").length).toBeGreaterThan(3));
  expect(document.activeElement?.textContent).toBe(
    "Move it to another posting hour",
  );
  await click(slots("Move here").at(-1));
  await until(async () => expect(await at()).not.toBe(before));
  expect(await chosen()).toEqual([["Tides", "confirmed"]]);

  await press("Remove from the plan");
  await until(() => expect(dialog()).toBeNull());
  expect(await chosen()).toEqual([]);
  // The library was read again: it can be scheduled again, and says so.
  await until(() => expect(button("Schedule: Tides")).toBeTruthy());
  await click(button("Undo"));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "confirmed"]]),
  );
});

// V15-12 (#448): the same on a phone's layout. Sizes are test/phone's.
test("on a phone: a card schedules and locks, and the topic's page shows it", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await render(api, `/topics?channel=${id}&tab=new`);
  await until(() => expect(button("Schedule: Tides")).toBeTruthy());
  // A phone has one layout: the reasons are in sight, the channel is a list.
  expect(text()).toContain("Because.");
  expect(document.querySelector('select[aria-label="Channel"]')).toBeTruthy();
  await click(button("Schedule: Tides"));
  await until(() => expect(slots("Schedule").length).toBeGreaterThan(4));
  await click(slots("Schedule").at(-1));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "confirmed"]]),
  );
  await press("Lock");
  await until(() => expect(inDialog("Unlock")).toBeTruthy());
  await cleanup();

  await render(api, `/topics/${id}/${ids.Tides}`);
  await until(() => expect(text()).toContain("Locked"));
  expect(text()).toContain("Tides");
});

test("Remove says what it does before it is pressed; the page says so after, schedules it, and Undo keeps a lock", async () => {
  const at = (await week()).hours.at(-1)!;
  await api.pickTopic(id, {
    ...{ hour: at.hour, decision: at.decision },
    ...{ title: "Tides", topicId: ids.Tides!, state: "locked" },
  });
  await render(api, `/topics/${id}/${ids.Tides}`);
  const manage = async () => {
    await until(() => expect(button("Manage the plan: Tides")).toBeTruthy());
    await click(button("Manage the plan: Tides"));
    await until(() =>
      expect(inDialog("Remove from the plan")?.disabled).toBe(false),
    );
  };
  await manage();
  const hint = inDialog("Remove from the plan")!.getAttribute(
    "aria-describedby",
  )!;
  expect(document.getElementById(hint)!.textContent).toContain(
    "the Autopilot does not pick it again by itself, for any hour",
  );
  await press("Remove from the plan");
  await until(() => expect(text()).toContain("you took it out of the plan"));
  expect(text()).not.toContain("the Autopilot may still make a video");
  await click(button("Undo"));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "locked"]]),
  );
  await until(() =>
    expect(text()).toContain("the Autopilot may still make a video"),
  );

  await manage();
  await press("Remove from the plan");
  await until(() => expect(button("Schedule: Tides")).toBeTruthy());
  await cleanup();
  // On its card too, where the filter of what is not eligible finds it.
  await render(api, `/topics?channel=${id}&tab=new`);
  await until(() =>
    expect(text()).toContain("Not eligible: you took it out of the plan"),
  );
  await click(button("Schedule: Tides"));
  await until(() => expect(slots("Schedule").length).toBeGreaterThan(0));
  await click(slots("Schedule").at(-1));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "confirmed"]]),
  );
});

test("in the week: confirmed there; an answer from an old view is refused and the view renewed", async () => {
  await render(api, `/autopilot/${id}/week`);
  await until(() => expect(text()).toContain("Provisional"));
  const manage = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".ap-week button")].find(
      (b) => b.getAttribute("aria-label")?.startsWith("Manage Glaciers"),
    );
  await click(manage());
  await until(() => expect(inDialog("Confirm")).toBeTruthy());
  // Somebody else decides about that hour meanwhile.
  const at = (await week()).hours.find((h) => h.topic === "Glaciers")!;
  await api.pickTopic(id, {
    ...{ hour: at.hour, decision: at.decision },
    ...{ title: "Glaciers", topicId: ids.Glaciers! },
    state: "locked",
  });
  await press("Confirm");
  await until(() => expect(text()).toContain("changed since"));
  expect(await chosen()).toEqual([["Glaciers", "locked"]]);
  await until(() => expect(inDialog("Unlock")).toBeTruthy());
  await press("Unlock");
  await until(() =>
    expect(document.querySelector(".ap-week")!.textContent).toContain(
      "Confirmed",
    ),
  );
});

test("on the topic's page: warnings, replace, and start now only when nothing holds it", async () => {
  const at = (await week()).hours.at(-1)!;
  await api.pickTopic(id, {
    ...{ hour: at.hour, decision: at.decision },
    ...{ title: "Glaciers", topicId: ids.Glaciers! },
  });
  const started: string[] = [];
  let held: "stopped" | null = "stopped";
  await render(
    {
      ...api,
      autopilotWeek: async (channel, draft) => {
        const its = await api.autopilotWeek(channel, draft);
        return {
          ...{ ...its, held },
          hours: its.hours.map((h) => ({ ...h, warnings: ["search_failed"] })),
        };
      },
      startTopic: async (_, { title, topicId, decision }) => {
        started.push(`${title} ${topicId} ${typeof decision}`);
        throw new Error("It cannot start now. The AI limits are full.");
      },
    },
    `/topics/${id}/${ids.Glaciers}`,
  );
  const open = async () => {
    await until(() => expect(button("Manage the plan: Glaciers")).toBeTruthy());
    await click(button("Manage the plan: Glaciers"));
    await until(() => expect(inDialog("Start now")).toBeTruthy());
  };
  await open();
  expect(dialog()!.textContent).toContain("The latest search failed.");
  expect(inDialog("Start now")!.disabled).toBe(true);
  expect(dialog()!.textContent).toContain("Everything is stopped.");
  held = null;
  // Any answer reads the week again.
  await press("Lock");
  await until(() => expect(inDialog("Unlock")).toBeTruthy());
  await press("Start now");
  expect(started).toEqual([]);
  await press("Yes, start now");
  await until(() => expect(text()).toContain("The AI limits are full."));
  expect(started).toEqual([`Glaciers ${ids.Glaciers} number`]);
  expect(location()).toBe(`/topics/${id}/${ids.Glaciers}`);
  await press("Replace");
  await until(() => expect(button("Make it: Tides")).toBeTruthy());
  await click(button("Make it: Tides"));
  await until(async () =>
    expect(await chosen()).toEqual([["Tides", "confirmed"]]),
  );
});

test("with the Autopilot off there is no plan to change", async () => {
  await api.changeAutopilot(id, { on: false });
  await render(api, `/topics/${id}/${ids.Glaciers}`);
  await until(() => expect(button("Schedule: Glaciers")).toBeTruthy());
  await click(button("Schedule: Glaciers"));
  await until(() =>
    expect(dialog()!.textContent).toContain("Autopilot of this channel is off"),
  );
  expect(slots("Schedule")).toEqual([]);
});

// #462: replacing the topic of an hour that is due starts its video.
test("replacing says beforehand when the hour is due, and only then", async () => {
  const at = (await week()).hours.at(-1)!;
  await api.pickTopic(id, {
    ...{ hour: at.hour, decision: at.decision },
    ...{ title: "Glaciers", topicId: ids.Glaciers! },
  });
  let makeAt = new Date(Date.now() + 3_600_000).toISOString();
  await render(
    {
      ...api,
      autopilotWeek: async (channel, draft) => {
        const its = await api.autopilotWeek(channel, draft);
        return { ...its, hours: its.hours.map((h) => ({ ...h, makeAt })) };
      },
    },
    `/topics/${id}/${ids.Glaciers}`,
  );
  const open = async () => {
    await until(() => expect(button("Manage the plan: Glaciers")).toBeTruthy());
    await click(button("Manage the plan: Glaciers"));
    await press("Replace");
    await until(() => expect(button("Make it: Tides")).toBeTruthy());
  };
  const said = () => document.body.textContent;
  await open();
  expect(said()).not.toContain("This hour is due");
  await cleanup();
  makeAt = new Date(Date.now() - 60_000).toISOString();
  await render(
    {
      ...api,
      autopilotWeek: async (channel, draft) => {
        const its = await api.autopilotWeek(channel, draft);
        return { ...its, hours: its.hours.map((h) => ({ ...h, makeAt })) };
      },
    },
    `/topics/${id}/${ids.Glaciers}`,
  );
  await open();
  expect(said()).toContain(
    "This hour is due: the video of the topic you choose is made at once.",
  );
  await click(button("My own topic"));
  await until(() => expect(said()).toContain("What should it be about?"));
  expect(said()).toContain("This hour is due");
});
