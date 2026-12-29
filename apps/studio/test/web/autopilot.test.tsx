// @vitest-environment jsdom
import {
  AUTOPILOT_DEFAULTS,
  AUTOPILOT_PRESETS,
  type AutopilotDay,
  type AutopilotNote,
  type AutopilotOverview,
  type Decision,
  type OneYes,
  type WaitingForYes,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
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
import { runMigrations } from "../../src/db/migrate.js";
import { channel } from "../../src/db/schema.js";
import { buildServer } from "../../src/index.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { freshDatabase } from "../helpers/db.js";
import { channelInput } from "../helpers/fixtures.js";
import {
  alert,
  button,
  cleanup,
  click,
  dialog,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V14-9 (#404, PRD FR-AP-8): the Autopilot's page. What it shows is invented
// here; what it asks the Studio for is checked, and `autopilot-day.test.ts` has
// what the Studio does then.

const HOUR = 3_600_000;
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let real: StudioApi;
let nb: string;
let sw: string;
let day: AutopilotDay;
let overview: AutopilotOverview;
let waiting: WaitingForYes;
let log: Decision[];
let asked: unknown[][];
const soon = new Date(
  Math.ceil(Date.now() / HOUR) * HOUR + 26 * HOUR,
).toISOString();
const topicId = "7b3c7a0e-5f0e-4c86-9d5a-0d3f1a2b3c4d";
const videoId = "1b3c7a0e-5f0e-4c86-9d5a-0d3f1a2b3c4d";

const settings = { ...AUTOPILOT_DEFAULTS, ...AUTOPILOT_PRESETS.full };
const its = (channelId: string, on: boolean) => ({
  ...{ channelId, on, mode: "full" as const, settings, changed: [] },
  ...{ stoppedAt: null, pausedAt: null, failures: 0 },
});
const topic = (title: string, points: number | null, over = {}) => ({
  ...{ topicId: points === null ? null : topicId, title, points },
  ...{ why: "Easy to show", sensitive: null, ...over },
});
const note = (
  kind: AutopilotNote["kind"],
  over: Partial<AutopilotNote> = {},
): AutopilotNote => ({
  ...{
    key: `${nb}/${Date.parse(soon)}/${kind}`,
    kind,
    decision: 5,
    channelId: nb,
    videoId: null,
  },
  ...{ hour: null, bad: false, title: `Title of ${kind}` },
  ...{ text: `Text of ${kind}`, topics: [], failures: [], ...over },
});
const decision = (id: number, over: Partial<Decision>): Decision => ({
  ...{ id, at: new Date(Date.now() - 60_000).toISOString(), channelId: nb },
  ...{ videoId: null, topicId: null, hour: null, kind: "x", sort: "tell" },
  ...{ text: `Text ${id}`, why: `Why ${id}`, ...over },
});
const offer = (over: Partial<OneYes> = {}): OneYes => ({
  ...{ videoId, channelId: nb, title: "Coin", state: "told", why: null },
  ...{ first: { yeses: 3, of: 3 }, film: null, coverAssetId: null },
  platforms: [
    {
      ...{ platform: "instagram", by: "studio", account: "nb", at: null },
      ...{ texts: [], obstacle: null },
    },
  ],
  ...{ hour: soon, next: null, tellsAt: null, repaired: false },
  ...{ cannot: null, seen: "s", ...over },
});

/** The Studio's answers, invented; every change is written down. */
function stub(): StudioApi {
  const say =
    <T,>(name: string, answer: T) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return (typeof answer === "function" ? answer() : answer) as never;
    };
  const now = () => structuredClone(overview);
  return {
    ...real,
    autopilotDay: async () => structuredClone(day),
    autopilotCount: async () => ({
      ...{ asks: structuredClone(day.asks), steps: day.steps.length },
      ...{ notes: day.notes.length, planned: 0 },
      stopped: {
        ...{ all: !!overview.stop.at, at: overview.stop.at },
        posting: !!overview.stop.at,
      },
    }),
    autopilot: async () => now(),
    waitingForYes: async () => waiting,
    autopilotLog: async ({ show, before }) => {
      asked.push(["log", show, before]);
      const all = show
        ? log.filter((d) => (show === "guardrails") === (d.sort === "guard"))
        : log;
      return before
        ? { decisions: all.slice(2), next: null }
        : { decisions: all.slice(0, 2), next: all.length > 2 ? 7 : null };
    },
    noteSeen: async ({ key }) => {
      asked.push(["noteSeen", key]);
      day.notes = day.notes.filter((n) => n.key !== key);
    },
    pickTopic: say("pickTopic", undefined),
    giveTopic: say("giveTopic", undefined),
    leaveHour: say("leaveHour", { decision: 12 }),
    refuseTopic: say("refuseTopic", undefined),
    endPause: say("endPause", now),
    stopChannel: say("stopChannel", now),
    changeAutopilot: say("changeAutopilot", now),
    changeAutopilotForAll: say("changeAutopilotForAll", now),
    oneYes: async () => offer(),
    sayNo: say("sayNo", () => offer({ state: "no" })),
  };
}
const does = async (label: string) => {
  await until(() => expect(button(label)?.disabled, label).toBe(false));
  await click(button(label));
};
const changes = () => asked.filter(([name]) => name !== "log");
const open = async (path = "/autopilot") => {
  await render(stub(), path);
  await until(() => expect(text()).toContain("AI limits"));
};
const phone = () =>
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: fresh.database.db });
  real = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  const add = async (slug: string, name: string) =>
    (
      await fresh.database.db
        .insert(channel)
        .values({ ...channelInput(slug), name })
        .returning()
    )[0]!.id;
  nb = await add("night-byte", "Night Byte");
  sw = await add("small-wonders", "Small Wonders");
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  asked = [];
  waiting = [];
  log = [];
  overview = {
    forAll: { dailyMax: 2, weekShare: 70 },
    stop: { at: null, held: 0, left: [] },
    today: { day: "2027-01-06", timeZone: "UTC", started: 0, byHand: 0 },
    channels: [its(nb, true), its(sw, false)],
  };
  day = {
    ...{ asks: [], steps: [], notes: [], coming: [] },
    ai: [
      { agent: "claude-cli", fiveHours: 34, week: 48, fits: 11 },
      { agent: "codex-cli", fiveHours: null, week: null, fits: null },
    ],
  };
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

test("a quiet day: nothing waits, the channels, the week and the limits", async () => {
  day.coming = [
    {
      ...{ channelId: nb, hour: soon, videoId: null, finished: false },
      ...{ title: "Why clocks jump", is: "by_itself", why: null },
    },
    {
      channelId: nb,
      hour: new Date(Date.parse(soon) + 48 * HOUR).toISOString(),
      ...{ videoId: null, finished: false, title: null, is: "empty" },
      why: "You left it empty.",
    },
  ];
  await open();
  expect(text()).toContain("It works for 1 channel.");
  expect(text()).toContain("Nothing. The next video goes out by itself.");
  expect(text()).toContain("Full auto. 1 video in the next 7 days");
  expect(text()).toContain("Off. You start each video yourself");
  expect(text()).toMatch(/Stays empty.*You left it empty\./);
  expect(text()).toContain("Claude, week48 % used");
  expect(text()).toContain("Codex, weeknot known now");
  expect(text()).toContain("Room this week for 11 more videos in Claude’s.");
  expect(document.querySelector(".nav .count")).toBeNull();
});

test("a topic is picked, or the hour left empty and that taken back", async () => {
  day.asks = [
    {
      ...{
        channelId: sw,
        hour: soon,
        decision: 7,
        until: soon,
        sensitive: false,
      },
      options: [topic("Why glass is clear", 82), topic("Own idea", null)],
    },
  ];
  await open();
  expect(text()).toContain("Waits for you (1)");
  expect(text()).toContain("The two best it found.");
  expect(
    document.querySelector('.nav a[href="/autopilot"] .count')?.textContent,
  ).toBe("1");
  await click(document.querySelectorAll(".picks button")[1]);
  expect(changes().at(-1)).toEqual([
    ...["pickTopic", sw],
    { hour: soon, decision: 7, title: "Own idea", topicId: null },
  ]);
  await does("None of these");
  await does("Undo");
  expect(changes().slice(-2)).toEqual([
    ["leaveHour", sw, { hour: soon, decision: 7, empty: true }],
    ["leaveHour", sw, { hour: soon, decision: 12, empty: false }],
  ]);
  await cleanup();
  // The same question stands in the Inbox, and in its count.
  await render(stub(), "/inbox");
  await until(() => expect(text()).toContain("Waits for your topic (1)"));
});

test("the owner's topic is gone: another one is asked for, and nothing is called sensitive", async () => {
  day.asks = [
    {
      ...{
        channelId: nb,
        hour: soon,
        decision: 7,
        until: soon,
        sensitive: false,
      },
      options: [topic("A quiet walk", 80)],
      gone: { title: "Old books", why: "There is a video about exactly this." },
    },
  ];
  await open();
  expect(text()).toContain("Pick another topic for");
  expect(text()).toContain(
    "Your topic “Old books” cannot be made any more. There is a video about exactly this.",
  );
  expect(text()).not.toContain("does not decide alone");
});

test("it explains itself while it is still read", async () => {
  let arrives = () => {};
  const later = new Promise<void>((r) => (arrives = r));
  const api = stub();
  await render(
    { ...api, autopilotDay: () => later.then(api.autopilotDay) },
    "/autopilot",
  );
  await until(() =>
    expect(document.querySelector(".page-head p")?.textContent).toContain(
      "what waits for you",
    ),
  );
  arrives();
  await until(() => expect(text()).toContain("AI limits"));
});

test("a page that is no Autopilot page asks for the short answer only", async () => {
  let whole = 0;
  const api = stub();
  await render(
    { ...api, autopilotDay: () => (whole++, api.autopilotDay()) },
    "/inbox",
  );
  await until(() => expect(button("Stop everything")).toBeTruthy());
  expect(whole).toBe(0);
});

test("a sensitive topic: yes, no, or another one", async () => {
  day.asks = [
    {
      ...{
        channelId: nb,
        hour: soon,
        decision: 7,
        until: soon,
        sensitive: true,
      },
      options: [
        topic("The rescue of 1939", 87, { sensitive: "People died." }),
        topic("Why old books smell", 83),
      ],
    },
  ];
  await open();
  expect(text()).toContain("87 points. People died. So the Studio does not");
  // Said only once it is written down; the yes promises it all the same.
  expect(text()).not.toContain("you see the video before it goes out");
  await does("Leave it out");
  expect(changes()).toEqual([
    [
      "refuseTopic",
      nb,
      { hour: soon, decision: 7, title: "The rescue of 1939", topicId },
    ],
  ]);
  await does("What else is there?");
  await does("Make it: Why old books smell");
  await until(() => expect(dialog()).toBeNull());
  await does("Yes, make it");
  expect(
    changes()
      .slice(1)
      .map((c) => (c[2] as { title: string }).title),
  ).toEqual(["Why old books smell", "The rescue of 1939"]);
  expect(changes().at(-1)![2]).toMatchObject({ seeFirst: true });
  expect(changes().at(-2)![2]).not.toHaveProperty("seeFirst");
  await cleanup();
  day.asks[0]!.promised = true;
  await open();
  expect(text()).toContain("you see the video before it goes out");
});

test("a step that waits and one that failed lead to the video", async () => {
  const step = { videoId, channelId: nb, title: "Coin", version: 1 };
  day.steps = [
    { ...step, step: "storyboard", failed: false },
    { ...step, videoId: topicId, step: "voice", failed: true },
  ];
  await open();
  expect(text()).toContain("Look at the storyboard of “Coin”");
  expect(text()).toContain("“Coin” stopped at: voice");
  const links = [...document.querySelectorAll(".needs a")];
  expect(links[0]!.getAttribute("href")).toBe(
    `/videos/${videoId}?step=storyboard`,
  );
});

test("the next video to go out can be stopped here", async () => {
  day.coming = [
    {
      ...{ channelId: nb, hour: soon, videoId, finished: true },
      ...{ title: "Coin", is: "by_itself", why: null },
    },
  ];
  await open();
  await until(() =>
    expect(text()).toMatch(/on Instagram, unless you stop it\. For Instagram/),
  );
  await does("Stop this video");
  await until(() => expect(changes()).toEqual([["sayNo", videoId]]));
});

describe("each guardrail says what the owner can do", () => {
  type Case = [
    note: () => AutopilotNote,
    button: string,
    asks: () => unknown[],
  ];
  const seen = (kind: string) => () => [
    "noteSeen",
    `${nb}/${Date.parse(soon)}/${kind}`,
  ];
  const cases: Case[] = [
    [
      () => note("paused", { bad: true }),
      "Let it go on",
      () => ["endPause", nb, soon],
    ],
    [() => note("paused"), "Keep it paused", seen("paused")],
    [() => note("film", { videoId }), "Leave it so", seen("film")],
    [() => note("sources", { videoId }), "Later", seen("sources")],
    [
      () => note("no_topic", { hour: soon }),
      "Leave it empty",
      () => ["leaveHour", nb, { hour: soon, decision: 5, empty: true }],
    ],
    [() => note("sensitive", { hour: soon }), "Fine", seen("sensitive")],
    [
      () => note("sensitive", { hour: soon, topics: [topic("A leak", 95)] }),
      "Make it, and show me first",
      () => [
        ...["pickTopic", nb],
        { hour: soon, decision: 5, title: "A leak", topicId, seeFirst: true },
      ],
    ],
    [() => note("limits"), "Fine, wait", seen("limits")],
    [() => note("week_share"), "Leave it so", seen("week_share")],
    [
      () => note("week_share"),
      "Let it use 10 points more",
      () => [
        "changeAutopilotForAll",
        { weekShare: 80, from: { dailyMax: 2, weekShare: 70 } },
      ],
    ],
    [
      () => note("account"),
      "Make them, I post by hand",
      () => ["changeAutopilot", nb, { settings: { byHand: true } }],
    ],
    [() => note("asleep"), "OK", seen("asleep")],
  ];
  test.each(cases.map((c) => [`${c[0]().kind}: ${c[1]}`, ...c] as const))(
    "%s",
    async (_, its, label, asks) => {
      day.notes = [its()];
      await open();
      expect(text()).toContain(`Title of ${its().kind}`);
      await does(label);
      await until(() => expect(changes()).toEqual([asks()]));
      if (asks()[0] === "noteSeen")
        await until(() => expect(text()).not.toContain("Title of"));
    },
  );

  test("the ways to a page: the video, the accounts, the rule", async () => {
    day.notes = [note("film", { videoId }), note("account"), note("sensitive")];
    await open();
    const to = [...document.querySelectorAll(".ap-note a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(to).toEqual([`/channels/${nb}?tab=accounts`, `/autopilot/${nb}`]);
    await does("Open the video");
    expect(location()).toBe(`/videos/${videoId}`);
  });

  test("the failures are shown, and the channel goes on from there", async () => {
    day.notes = [
      note("paused", { failures: [{ text: "Coin failed", why: "Voice." }] }),
    ];
    overview.channels[0]!.pausedAt = soon;
    await open();
    expect(text()).toContain("Paused after failures. Nothing new is made here");
    await does("See the failures");
    expect(dialog()!.textContent).toContain("Coin failed");
    await click(
      [...dialog()!.querySelectorAll("button")].find(
        (b) => b.textContent === "Let it go on",
      ),
    );
    await until(() => expect(changes()).toEqual([["endPause", nb, soon]]));
    expect(dialog()).toBeNull();
  });

  test("what it found, and a topic of the owner's own", async () => {
    day.notes = [
      note("no_topic", { hour: soon, topics: [topic("Faster sorting", 66)] }),
    ];
    await open();
    await does("See what it found");
    await does("Make it: Faster sorting");
    await until(() => expect(dialog()).toBeNull());
    await does("Give it a topic");
    const make = () => dialog()!.querySelector("form")!;
    make().requestSubmit();
    await until(() => expect(alert()).toBe("Write a topic first."));
    await type(dialog()!.querySelector("input")!, "  The dark night sky ");
    expect(alert()).toBeUndefined();
    make().requestSubmit();
    await until(() =>
      expect(changes().at(-1)).toEqual([
        ...["giveTopic", nb],
        { hour: soon, decision: 5, title: "The dark night sky" },
      ]),
    );
    await until(() => expect(dialog()).toBeNull());
  });
});

test("a refused answer says so, and nothing is lost", async () => {
  day.asks = [
    {
      ...{
        channelId: nb,
        hour: soon,
        decision: 7,
        until: soon,
        sensitive: false,
      },
      options: [topic("Why glass is clear", 82)],
    },
  ];
  const api = stub();
  api.pickTopic = async () => {
    throw new Error("This choice is no longer available.");
  };
  await render(api, "/autopilot");
  await until(() => expect(document.querySelector(".picks")).toBeTruthy());
  await click(document.querySelector(".picks button"));
  await until(() =>
    expect(document.querySelector(".toasts")!.textContent).toContain(
      "This choice is no longer available.",
    ),
  );
});

test("the log: by day, narrowed, and earlier pages", async () => {
  log = [
    decision(9, { sort: "guard" }),
    decision(8, { sort: "post", videoId }),
    decision(3, { at: "2026-01-04T10:00:00.000Z", channelId: null }),
  ];
  await open();
  await until(() => expect(text()).toContain("Why 9"));
  expect(document.querySelector(".log .guard")?.textContent).toContain(
    "Text 9",
  );
  expect(
    document
      .querySelector(`.log a[href="/videos/${videoId}"]`)
      ?.getAttribute("aria-label"),
  ).toBe("Open the video: Text 8");
  await does("Show earlier");
  await until(() => expect(text()).toContain("4 January"));
  expect(button("Show earlier")).toBeUndefined();
  await does("Guardrails");
  await until(() => expect(text()).not.toContain("Text 8"));
  await type(document.querySelector<HTMLSelectElement>(".logbar select")!, sw);
  await until(() =>
    expect(asked.at(-1)).toEqual(["log", "guardrails", undefined]),
  );
});

test("a channel is switched off here, and on only on its own page", async () => {
  overview.channels[0]!.changed = ["storyboard"];
  await open();
  expect(text()).toContain("Full auto, with your changes.");
  await does("Autopilot for Night Byte");
  await until(() =>
    expect(changes()).toEqual([["changeAutopilot", nb, { on: false }]]),
  );
  await does("Autopilot for Small Wonders");
  await until(() => expect(location()).not.toBe("/autopilot"));
  expect(location()).toContain(sw);
  expect(changes()).toHaveLength(1);
});

test("a channel the owner stopped goes on again from its row", async () => {
  overview.channels[0]!.stoppedAt = soon;
  await open();
  await does("Let Night Byte go on");
  await until(() =>
    expect(changes()).toEqual([["stopChannel", nb, false, soon]]),
  );
});

describe("the one Stop", () => {
  const answer = async (label: string) =>
    click(
      [...dialog()!.querySelectorAll("button")].find(
        (b) => b.textContent === label,
      ),
    );
  const stopped = async () => (await real.autopilot()).stop.at !== null;
  /** In another window, which sees the Stop there is. */
  const goOn = async () =>
    real.stopAutopilot(false, (await real.autopilot()).stop.at);

  test("one on a computer's every page, with the question first; the posting follows", async () => {
    await render(real, "/voices");
    await until(() =>
      expect(text()).toContain("AutopilotOff on every channel"),
    );
    await does("Stop everything");
    expect(dialog()!.textContent).toContain("What is online stays online.");
    await press("Escape");
    expect(await stopped()).toBe(false);
    await does("Stop everything");
    await answer("Stop everything");
    await until(() => expect(text()).toContain("Everything is stopped"));
    expect(await stopped()).toBe(true);
    expect((await real.posting()).stopped).toBe(true);
    await cleanup();

    await render(real, "/autopilot");
    await until(() => expect(text()).toContain("Nothing is searched, made or"));
    await does("Go on");
    await answer("Go on");
    await until(async () => expect(await stopped()).toBe(false));
    await until(() => expect(text()).not.toContain("Everything is stopped"));
    expect((await real.posting()).stopped).toBe(false);
  });

  test("on a phone it is in the bar at the top, on a video too", async () => {
    phone();
    await render(real, "/calendar");
    await until(() =>
      expect(document.querySelector(".phone-top .stop-icon")).toBeTruthy(),
    );
    await click(document.querySelector(".phone-top .stop-icon"));
    await answer("Stop everything");
    // It shows as soon as it is stopped, and can be pressed once the page has loaded all again.
    const goIcon = ".phone-top .go-icon:not(:disabled)";
    await until(() => expect(document.querySelector(goIcon)).toBeTruthy());
    expect(await stopped()).toBe(true);
    await click(document.querySelector(goIcon));
    await answer("Go on");
    await until(async () => expect(await stopped()).toBe(false));
  });

  test("the posting stopped alone, by an older Studio: it goes on, or all is stopped", async () => {
    await real.stopPosting(true);
    await render(real, "/autopilot");
    await until(() => expect(text()).toContain("All posting is stopped"));
    await does("Go on");
    await answer("Go on");
    await until(async () => expect((await real.posting()).stopped).toBe(false));
    await cleanup();
    await real.stopPosting(true);
    await render(real, "/voices");
    await until(() => expect(text()).toContain("All posting is stopped"));
    await does("Stop everything");
    await answer("Stop everything");
    await until(async () => expect(await stopped()).toBe(true));
    await goOn();
    await real.stopAutopilot(false, null);
    await cleanup();
    phone();
    await real.stopPosting(true);
    await render(real, "/calendar");
    await until(() =>
      expect(document.querySelector(".phone-top .go-icon")).toBeTruthy(),
    );
    expect(document.querySelector(".phone-top .stop-icon")).toBeTruthy();
    await real.stopAutopilot(false, null);
  });

  test("an old “Go on?” does not end a Stop that came after it", async () => {
    // Only the posting is stopped when the question opens.
    await real.stopPosting(true);
    await render(real, "/voices");
    await until(() => expect(text()).toContain("All posting is stopped"));
    await does("Go on");
    // Another window.
    await real.stopAutopilot(true);
    await answer("Go on");
    await until(() => expect(text()).toContain("It was stopped again since"));
    expect(await stopped()).toBe(true);
    expect((await real.posting()).stopped).toBe(true);
    await cleanup();
    await goOn();
    await real.stopAutopilot(false, null);
    // The same with a Stop that ended and came again.
    await real.stopAutopilot(true);
    await render(real, "/voices");
    await until(() => expect(text()).toContain("Everything is stopped"));
    await does("Go on");
    await goOn();
    await real.stopAutopilot(true);
    await answer("Go on");
    await until(() => expect(text()).toContain("It was stopped again since"));
    expect(await stopped()).toBe(true);
    await goOn();
  });

  const lost = async () => {
    throw new Error("The Studio does not answer");
  };
  /** Pressed in the menu of any page. */
  const pressed = async (api: StudioApi, label: string) => {
    await render(api, "/voices");
    await does(label);
    await answer(label);
  };

  test("the answer got lost: it says what is true, not that nothing changed", async () => {
    const cut = async (on: boolean) => {
      await (on ? real.stopAutopilot(true) : goOn());
      return lost();
    };
    await pressed({ ...real, stopAutopilot: cut }, "Stop everything");
    await until(() => expect(text()).toContain("Every video keeps its hour"));
    expect(text()).not.toContain("Nothing was changed");
    await cleanup();
    await pressed({ ...real, stopAutopilot: cut }, "Go on");
    await until(() => expect(text()).toContain("It goes on"));
    expect(await stopped()).toBe(false);
  });

  test("it was not carried out: it says that it is not stopped", async () => {
    await pressed({ ...real, stopAutopilot: lost }, "Stop everything");
    await until(() => expect(text()).toContain("It is not stopped"));
    expect(text()).toContain("Press it again");
  });

  test("nothing answers any more: it is not known, and how to look", async () => {
    let gone = false;
    const until_ =
      <T,>(read: () => Promise<T>) =>
      () =>
        gone ? lost() : read();
    await pressed(
      {
        ...real,
        autopilot: until_(real.autopilot),
        autopilotCount: until_(real.autopilotCount),
        stopAutopilot: async () => {
          gone = true;
          return lost();
        },
      },
      "Stop everything",
    );
    await until(() =>
      expect(text()).toContain("It is not known if everything is stopped"),
    );
    expect(text()).toContain("open the Autopilot in a moment");
  });

  test("“Go on” that leaves the posting stopped says so", async () => {
    await real.stopPosting(true);
    await real.stopAutopilot(true);
    await pressed(real, "Go on");
    await until(() => expect(text()).toContain("all posting is still stopped"));
    expect(text()).toContain("Press “Go on” again");
    await real.stopAutopilot(false, null);
  });

  test("it is there and works when the first look fails: menu, phone and search", async () => {
    const blind = { ...real, autopilot: lost, autopilotCount: lost };
    await render(blind, "/voices");
    await until(() => expect(button("Stop everything")).toBeTruthy());
    await press("k", { metaKey: true });
    await type(dialog()!.querySelector("input")!, "stop every");
    await press("Enter");
    await until(() =>
      expect(dialog()?.textContent).toContain("Stop everything?"),
    );
    await answer("Stop everything");
    await until(async () => expect(await stopped()).toBe(true));
    await cleanup();
    await goOn();
    phone();
    await render(blind, "/voices");
    await until(() =>
      expect(document.querySelector(".phone-top .stop-icon")).toBeTruthy(),
    );
  });

  test("the question says what the switch of a channel does not hold", async () => {
    await render(real, "/voices");
    await does("Stop everything");
    expect(dialog()!.textContent).toMatch(
      /what is being made and\s+what you planned yourself go on/,
    );
    await answer("Keep going");
  });

  test("the search has it", async () => {
    await render(real, "/voices");
    await until(() => expect(button("Stop everything")).toBeTruthy());
    await press("k", { metaKey: true });
    await type(dialog()!.querySelector("input")!, "stop every");
    await press("Enter");
    await until(() =>
      expect(dialog()?.textContent).toContain("Stop everything?"),
    );
    await answer("Keep going");
  });
});
