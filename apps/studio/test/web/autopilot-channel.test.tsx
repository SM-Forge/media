// @vitest-environment jsdom
import { AUTOPILOT_PRESETS } from "@media/schema";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "vitest";
import { Planner } from "../../src/autopilot/planner.js";
import { runMigrations } from "../../src/db/migrate.js";
import { account, worker } from "../../src/db/schema.js";
import { buildServer } from "../../src/index.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  dialog,
  field,
  heading,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V14-8 (#403): the mode, the settings, the week before switching on, and the
// limits for all channels.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let api: StudioApi;
let id: string;
let n = 0;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const { db } = fresh.database;
  // Its answers about an hour are real; it begins no video, the AIs being unknown.
  const planner = new Planner({
    db,
    clock: Date.now,
    budget: () => Promise.reject(new Error("not known")),
    videos: { makeByItself: () => Promise.reject(new Error("no video here")) },
    tell: () => Promise.resolve(true),
  });
  app = buildServer({ db, planner });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}, 60_000);
beforeEach(async () => {
  n += 1;
  const made = await api.createChannel({
    ...NEW_CHANNEL,
    slug: `planes-${n}`,
    name: `Planes ${n}`,
    ctaKeyword: "WINGS",
  });
  id = made.id;
  await api.changePosting(id, {
    hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
    timeZone: "UTC",
    before: "yes",
    noticeHours: 4,
    lateHours: 3,
  });
});
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});

const connect = () =>
  fresh.database.db.insert(account).values({
    channelId: id,
    platform: "instagram",
    externalId: id,
    name: "planes",
    sealed: "sealed",
    connectedAt: new Date(),
    checkedAt: new Date(),
  });
const stored = async () =>
  (await api.autopilot()).channels.find((c) => c.channelId === id)!;
const mode = (value: string) =>
  document.querySelector<HTMLInputElement>(
    `input[type="radio"][value="${value}"]`,
  )!;
const settingsPage = async () => {
  await render(api, `/autopilot/${id}`);
  await until(() => expect(mode("show")).toBeTruthy());
};
const inDialog = (label: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === label,
  );
const week = async () => {
  await click(link("See the week"));
  await until(() => expect(text()).toContain("Its plan"));
};

test("every channel starts off, with Show me first chosen and recommended", async () => {
  await settingsPage();
  expect(heading()).toBe(`Autopilot for Planes ${n}`);
  expect(text()).toContain("Off. Choose how much it may do alone.");
  expect(mode("show").checked).toBe(true);
  expect(mode("full").checked).toBe(false);
  expect(mode("show").closest("label")!.textContent).toContain(
    "Recommended to begin with",
  );
  expect(document.querySelectorAll("label em")).toHaveLength(1);
  expect(button("Switch it off")).toBeUndefined();
  // One group of radio buttons with a name, each named and described.
  expect(mode("ask").closest("fieldset")!.textContent).toContain("Mode");
  for (const m of ["ask", "show", "full"])
    for (const by of ["aria-labelledby", "aria-describedby"])
      expect(
        document.getElementById(mode(m).getAttribute(by)!)!.textContent,
      ).not.toBe("");
});

test("FR-AP-6: Rhythm previews a custom time and its production conflict before Save", async () => {
  await settingsPage();
  const rhythm = [...document.querySelectorAll("summary")].find((item) =>
    item.textContent?.includes("Rhythm"),
  )!;
  await click(rhythm);
  const make = field<HTMLSelectElement>("make");
  expect(make.value).toBe("night");
  expect(make.textContent).toContain("Night before at 20:00");
  expect(make.textContent).toContain("Same day at 07:00");
  await type(make, "custom");
  await type(field<HTMLSelectElement>("generationDaysBefore"), "0");
  await type(field<HTMLInputElement>("generationTime"), "22:30");
  await until(() =>
    expect(rhythm.parentElement?.textContent).toContain(
      "It starts earlier to allow three hours for production.",
    ),
  );
  expect(rhythm.parentElement?.textContent).toMatch(/Posting slot .*18:00/);
  expect((await stored()).settings.make).toBe("night");
  await click(button("Save"));
  await until(async () =>
    expect((await stored()).settings.make).toEqual({
      daysBefore: 0,
      time: "22:30",
    }),
  );
});

test("Full auto says that this Mac has to be awake, and that the first videos wait", async () => {
  await settingsPage();
  expect(text()).not.toContain("This Mac has to be awake at the posting hour");
  expect(text()).toContain("until the Studio runs on a machine that is always");
  await click(mode("full"));
  expect(text()).toContain("This Mac has to be awake at the posting hour");
  expect(text()).toContain(
    "The first 3 videos of this channel still wait for your yes.",
  );
  await click(button("Wait for my yes"));
  expect(field<HTMLSelectElement>("before").value).toBe("yes");
  expect(text()).not.toContain("This Mac has to be awake at the posting hour");
  // Only looked at: nothing is stored.
  expect(await stored()).toMatchObject({ on: false, mode: "show" });
});

test("with a server as the worker, nothing says to keep a Mac awake", async () => {
  // POC-7: a server does not sleep.
  const { db } = fresh.database;
  await db
    .insert(worker)
    .values({ id: "linux-cpu", runtime: "linux-cpu", lastSeenAt: new Date() });
  try {
    await settingsPage();
    await click(mode("full"));
    await until(() => expect(text()).not.toContain("Mac"));
    expect(text()).not.toMatch(/awake|sleeps|always on/);
  } finally {
    await db.delete(worker);
  }
});

test("a changed setting is marked, and one click puts it back", async () => {
  await settingsPage();
  await click(button("The storyboard waits for me"));
  await click(button("The voice waits for me"));
  await click(button("More: points"));
  expect(button("Put back: The storyboard")).toBeTruthy();
  expect(button("Put back: Good enough from")).toBeTruthy();
  expect(text()).toContain("Undo my 2 changes to the mode");

  await click(button("Put back: The storyboard"));
  expect(button("Put back: The storyboard")).toBeUndefined();
  // The button is gone; the focus goes on with the setting.
  expect(document.activeElement).toBe(button("The storyboard waits for me"));
  await click(button("Undo my 1 change to the mode"));
  expect(button("Put back: The voice")).toBeUndefined();
  // Not of the mode, so that button leaves it.
  expect(text()).toContain("75 points or more");
  await click(button("Put back: Good enough from"));
  expect(text()).toContain("70 points or more");
  expect(document.querySelector(".savebar")).toBeNull();
});

test("nothing holds before it is saved, and Discard forgets it", async () => {
  await settingsPage();
  await click(mode("ask"));
  await type(field("never"), "politics, weather,");
  expect(field("never").value).toBe("politics, weather,");
  await type(field<HTMLTextAreaElement>("ideas"), "Why, oh why\nWings");
  await click(button("Discard"));
  expect(mode("show").checked).toBe(true);
  expect(field<HTMLTextAreaElement>("ideas").value).toBe("");
  expect((await stored()).settings.ideas).toEqual([]);

  await click(mode("ask"));
  await type(field("never"), "politics, weather,");
  await type(field<HTMLTextAreaElement>("ideas"), "Why, oh why\nWings");
  await click(button("Save"));
  await until(async () =>
    expect(await stored()).toMatchObject({
      on: false,
      mode: "ask",
      settings: {
        ...AUTOPILOT_PRESETS.ask,
        never: ["politics", "weather"],
        ideas: ["Why, oh why", "Wings"],
      },
    }),
  );
  await until(() => expect(document.querySelector(".savebar")).toBeNull());
});

test("a list with an entry that is too long cannot be saved", async () => {
  await settingsPage();
  await type(field("never"), "x".repeat(61));
  expect(field("never").getAttribute("aria-invalid")).toBe("true");
  expect(text()).toContain("each of at most 60 characters");
  expect(button("Save")!.disabled).toBe(true);
});

test("leaving with a draft asks; the week keeps it", async () => {
  await settingsPage();
  await click(mode("ask"));
  await week();
  expect(dialog()).toBeNull();
  expect(text()).toContain("“Ask me”");
  await click(link("Back to the settings"));
  expect(mode("ask").checked).toBe(true);
  await click(link("Videos"));
  await until(() =>
    expect(dialog()?.textContent).toContain("Leave without saving?"),
  );
  await click(inDialog("Cancel"));
  expect(location()).toBe(`/autopilot/${id}`);
  await click(link("Videos"));
  await until(() => expect(inDialog("Leave")).toBeTruthy());
  await click(inDialog("Leave"));
  await until(() => expect(location()).toBe("/videos"));
});

test("the week says what it would do, and switching on is one button", async () => {
  await connect();
  await settingsPage();
  await type(field<HTMLTextAreaElement>("ideas"), "Why wings bend");
  await week();
  expect(heading()).toBe("What it will do this week");
  await until(() => expect(text()).toContain("Why wings bend"));
  expect(text()).toContain("It was not checked yet.");
  expect(text()).toContain("Goes out only after your yes");
  expect(text()).toContain("Stays empty:");
  expect(text()).toMatch(/1 new video\s*about/);
  expect(text()).toContain("How full Claude’s week is now is not known yet");
  expect(await stored()).toMatchObject({ on: false, settings: { ideas: [] } });

  await click(button("Why this one? Why wings bend"));
  expect(dialog()!.textContent).toContain(`The ideas of Planes ${n}`);
  expect(dialog()!.textContent).toContain("From your own list");
  await click(inDialog("Close"));

  await switchOn();
  await until(async () =>
    expect(await stored()).toMatchObject({
      on: true,
      mode: "show",
      settings: { ideas: ["Why wings bend"], byHand: false },
    }),
  );
  // What it does from now on is on its daily view; its settings are one click away.
  await until(() => expect(location()).toBe("/autopilot"));
  await until(() =>
    expect(link(`Mode and settings: Planes ${n}`)).toBeTruthy(),
  );
  await click(link(`Mode and settings: Planes ${n}`));
  expect(location()).toBe(`/autopilot/${id}`);
  await until(() => expect(text()).toContain("On, with “Show me first”."));
  await click(button("Switch it off"));
  await until(async () => expect((await stored()).on).toBe(false));
  await until(() => expect(button("Undo")).toBeTruthy());
  await click(button("Undo"));
  await until(async () => expect((await stored()).on).toBe(true));
});

const answers = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".ap-week button")].filter(
    (b) => b.textContent === label,
  );

test("what is saved here shows at once in the menu, whatever page is open", async () => {
  await connect();
  await api.changeAutopilot(id, {
    on: true,
    settings: { ideas: ["Why wings bend"], topic: "me" },
  });
  await settingsPage();
  const shown = () =>
    Number(
      document.querySelector('nav .count[aria-label$="to look at"]')
        ?.textContent ?? 0,
    );
  const things = async () => {
    const { asks, notes, steps } = await api.autopilotCount();
    return asks.length + notes + steps;
  };
  const before = await things();
  await until(() => expect(shown()).toBe(before));
  await until(() => expect(button("Switch it off")).toBeTruthy());
  await click(button("Switch it off"));
  // Without waiting for the next look, 30 seconds later.
  await until(() => expect(shown()).toBeLessThan(before));
  expect(shown()).toBe(await things());
  expect(location()).toBe(`/autopilot/${id}`);
});

test("another topic and an empty hour: only for the plan that holds", async () => {
  await api.changeAutopilot(id, {
    settings: { ideas: ["Why wings bend", "Why seats recline"], byHand: true },
  });
  await render(api, `/autopilot/${id}/week`);
  await until(() => expect(text()).toContain("Why wings bend"));
  expect(answers("Leave it empty")).toEqual([]);
  expect(text()).toContain("that you can say here once it is on");
  await cleanup();

  await api.changeAutopilot(id, { on: true });
  await render(api, `/autopilot/${id}/week`);
  await until(() => expect(answers("Leave it empty")).toHaveLength(2));
  await click(answers("Pick the topic")[0]);
  expect(inDialog("My own topic")).toBeTruthy();
  await click(button("Make it: Why seats recline"));
  await until(() => expect(text()).toContain("You chose it"));
  await until(() => expect(dialog()).toBeNull());

  await until(() => expect(answers("Leave it empty")[0]!.disabled).toBe(false));
  await click(answers("Leave it empty")[0]);
  await until(() => expect(text()).toContain("You left it empty"));
  await until(() =>
    expect(answers("Fill it after all")[0]!.disabled).toBe(false),
  );
  await click(answers("Fill it after all")[0]);
  await until(() => expect(text()).not.toContain("You left it empty"));

  // A draft is not what holds: no answer is about it.
  await click(link("Change the settings"));
  await click(button("More: points"));
  await click(link("See the week"));
  await until(() => expect(text()).toContain("once your changes are saved"));
  expect(answers("Leave it empty")).toEqual([]);
  expect(answers("Pick the topic")).toEqual([]);
});

test("without an account, switching on explains it: post by hand, and the week with that first", async () => {
  await settingsPage();
  await week();
  await until(() => expect(text()).toContain("No account is connected"));
  await switchOn();
  expect(dialog()!.textContent).toContain("Where should the videos go?");
  await click(inDialog("I post by hand"));
  // Said, not switched on: the week was another one until now.
  expect((await stored()).on).toBe(false);
  await switchOn();
  await until(async () =>
    expect(await stored()).toMatchObject({
      on: true,
      settings: { byHand: true },
    }),
  );
});

test("going to connect an account saves nothing, and the draft waits here", async () => {
  await api.changeAutopilot(id, { on: true, mode: "ask" });
  const before = await stored();
  await settingsPage();
  await click(mode("full"));
  await week();
  await until(() => expect(text()).toContain("No account is connected"));
  await click(button("Connect an account"));
  await until(() => expect(location()).toBe(`/channels/${id}?tab=accounts`));
  expect(dialog()).toBeNull();
  expect(await stored()).toEqual(before);
  await cleanup();

  await settingsPage();
  expect(mode("full").checked).toBe(true);
  expect(text()).toContain("Not saved yet.");
  expect(await stored()).toEqual(before);
  // Once: after Discard it is gone for good.
  await click(button("Discard"));
  await cleanup();
  await settingsPage();
  expect(mode("ask").checked).toBe(true);
});

test("every other way off the page asks, and saves nothing", async () => {
  await settingsPage();
  const before = await stored();
  await click(mode("full"));
  for (const label of [
    "Change where it looks",
    "Change the posting hours",
    "Change which AI works first",
    "Change it",
    "Videos",
  ]) {
    await click(link(label) ?? named(label));
    await until(() =>
      expect(dialog()?.textContent).toContain("Leave without saving?"),
    );
    await click(inDialog("Cancel"));
    expect(location()).toBe(`/autopilot/${id}`);
  }
  expect(await stored()).toEqual(before);
});
const named = (label: string) =>
  document.querySelector<HTMLElement>(`a[aria-label="${label}"]`);
const switchOn = async () => {
  const its = () => button(`Switch it on for Planes ${n}`)!;
  await until(() => expect(its().disabled).toBe(false));
  await click(its());
};

test("a draft never replaces what another window saved since, unless the owner says so", async () => {
  await connect();
  await settingsPage();
  await click(mode("full"));
  // The other window; this one does not know it.
  await api.changeAutopilot(id, { on: true, mode: "ask" });
  await click(button("Save"));
  await until(() =>
    expect(text()).toContain("It was changed somewhere else since you began"),
  );
  expect(text()).toContain(
    "Saved now: on, with “Ask me”. Yours is “Full auto”",
  );
  expect(await stored()).toMatchObject({ on: true, mode: "ask" });
  expect(mode("full").checked).toBe(true);
  expect(button("Save")).toBeUndefined();

  await click(button("Keep my changes"));
  expect(await stored()).toMatchObject({ mode: "ask" });
  await click(button("Save"));
  await until(async () => expect((await stored()).mode).toBe("full"));
  // Stored is not yet answered: the page is done when its bar is gone.
  await until(() => expect(document.querySelector(".savebar")).toBeNull());

  await click(mode("ask"));
  await api.changeAutopilot(id, { mode: "show" });
  await click(button("Save"));
  await until(() => expect(button("Take what is saved")).toBeTruthy());
  await click(button("Take what is saved"));
  expect(mode("show").checked).toBe(true);
  expect(document.querySelector(".savebar")).toBeNull();
});

test("switching on is refused too when something else is stored since", async () => {
  await connect();
  await settingsPage();
  await week();
  await until(() =>
    expect(button(`Switch it on for Planes ${n}`)!.disabled).toBe(false),
  );
  await api.changeAutopilot(id, { mode: "full" });
  await switchOn();
  await until(() => expect(text()).toContain("was changed since"));
  expect(await stored()).toMatchObject({ on: false, mode: "full" });
  // The page shows what is stored now, and its week, before it can be tried again.
  await until(() => expect(text()).toContain(`Planes ${n}, “Full auto”.`));
});

test("switching it off beside a draft keeps the draft", async () => {
  await connect();
  await api.changeAutopilot(id, { on: true });
  await settingsPage();
  await click(mode("ask"));
  await click(button("Switch it off"));
  await until(async () => expect((await stored()).on).toBe(false));
  await until(() => expect(text()).toContain("Switching it on saves it too."));
  expect(button("Keep my changes")).toBeUndefined();
  await click(button("Save"));
  await until(async () =>
    expect(await stored()).toMatchObject({ on: false, mode: "ask" }),
  );
});

test("it can be switched on only with the week of exactly these settings", async () => {
  await connect();
  const open: (() => void)[] = [];
  let broken = false;
  const slow: StudioApi = {
    ...api,
    autopilotWeek: async (...its) => {
      await new Promise<void>((go) => open.push(go));
      if (broken) throw new Error("No week today");
      return api.autopilotWeek(...its);
    },
  };
  const its = () => button(`Switch it on for Planes ${n}`)!;
  const answer = async () => {
    await until(() => expect(open.length).toBeGreaterThan(0));
    for (const go of open.splice(0)) go();
  };
  await render(slow, `/autopilot/${id}/week`);
  await until(() => expect(text()).toContain("Looking at the week"));
  expect(its().disabled).toBe(true);
  await answer();
  await until(() => expect(its().disabled).toBe(false));

  // Other settings: the week on the page is not theirs yet.
  await click(link("Back to the settings"));
  await click(mode("full"));
  await click(link("See the week"));
  expect(its().disabled).toBe(true);
  broken = true;
  await answer();
  // Tried again before it is given up.
  for (let i = 0; i < 4 && !text().includes("No week today"); i++) {
    await until(() =>
      expect(open.length > 0 || text().includes("No week today")).toBe(true),
    );
    for (const go of open.splice(0)) go();
  }
  await until(() => expect(text()).toContain("No week today"));
  expect(its().disabled).toBe(true);
  expect((await stored()).on).toBe(false);
});

test("no switch lets a sensitive topic out without the owner's yes", async () => {
  await settingsPage();
  expect(
    [...field<HTMLSelectElement>("sensitive").options].map(
      (o) => o.textContent,
    ),
  ).toEqual(["Ask me", "Leave it out"]);
  expect(text()).toContain("that cannot be switched off");
});

test("a stopped channel, an archived one, the sample and one that is gone", async () => {
  await api.setArchived(id, true);
  await render(api, `/autopilot/${id}`);
  await until(() => expect(text()).toContain("This channel is archived."));
  await cleanup();
  await render(api, "/autopilot/00000000-0000-4000-8000-000000000000");
  await until(() => expect(heading()).toBe("Autopilot"));
  await until(() => expect(text()).toMatch(/gone|not here|deleted/i));
});

test("the limits for all channels, with a way back", async () => {
  await render(api, "/autopilot/guardrails");
  await until(() => expect(button("More: videos a day")).toBeTruthy());
  expect(text()).toContain("A sensitive topic never goes out without your yes");
  const was = (await api.autopilot()).forAll;
  await click(button("Less: share of the week"));
  await until(async () =>
    expect((await api.autopilot()).forAll.weekShare).toBe(was.weekShare - 5),
  );
  await until(() => expect(button("Undo")).toBeTruthy());
  await click(button("Undo"));
  await until(async () => expect((await api.autopilot()).forAll).toEqual(was));
});

test("Undo takes back what this window did, not what another one saved before the answer came", async () => {
  // Another window is quicker than the answer to this one.
  let then = async (): Promise<unknown> => undefined;
  const slow = async <T,>(answer: Promise<T>) => {
    const its = await answer;
    await then();
    then = async () => undefined;
    return its;
  };
  await api.changeAutopilot(id, { on: true, mode: "ask" });
  await render(
    {
      ...api,
      changeAutopilot: (...a) => slow(api.changeAutopilot(...a)),
    },
    `/autopilot/${id}`,
  );
  await until(() => expect(button("Switch it off")).toBeTruthy());
  then = () => api.changeAutopilot(id, { mode: "full" });
  await click(button("Switch it off"));
  await until(() => expect(button("Undo")).toBeTruthy());
  await click(button("Undo"));
  await until(() => expect(text()).toContain("The Autopilot did not change"));
  expect(await stored()).toMatchObject({ on: false, mode: "full" });
  await cleanup();

  const was = (await api.autopilot()).forAll;
  await render(
    {
      ...api,
      changeAutopilotForAll: (c) => slow(api.changeAutopilotForAll(c)),
    },
    "/autopilot/guardrails",
  );
  await until(() => expect(button("Less: share of the week")).toBeTruthy());
  then = () => api.changeAutopilotForAll({ weekShare: 40 });
  await click(button("Less: share of the week"));
  await until(() => expect(button("Undo")).toBeTruthy());
  await click(button("Undo"));
  await until(() => expect(text()).toContain("The limit did not change"));
  expect((await api.autopilot()).forAll.weekShare).toBe(40);
  await api.changeAutopilotForAll(was);
});

test("the way back of one limit leaves the other as another window set it", async () => {
  await render(api, "/autopilot/guardrails");
  await until(() => expect(button("More: videos a day")).toBeTruthy());
  const was = (await api.autopilot()).forAll;
  await click(button("Less: share of the week"));
  await until(() => expect(button("Undo")).toBeTruthy());
  await api.changeAutopilotForAll({ dailyMax: was.dailyMax + 1 });
  await click(button("Undo"));
  await until(async () =>
    expect((await api.autopilot()).forAll).toEqual({
      ...was,
      dailyMax: was.dailyMax + 1,
    }),
  );
  // This page still shows the old number: one step from it is not what was meant.
  await api.changeAutopilotForAll({ weekShare: 50 });
  await click(button("Less: share of the week"));
  await until(() => expect(text()).toContain("The limit did not change"));
  expect((await api.autopilot()).forAll.weekShare).toBe(50);
  await until(() => expect(text()).toContain("50 %"));
  await api.changeAutopilotForAll(was);
});

// #426: what the owner does while a save is on its way.

/** Saves reach the Studio at once; their answers wait until `answer` is called. */
function held() {
  const waiting: ((lost?: Error) => void)[] = [];
  const slow: StudioApi = {
    ...api,
    changeAutopilot: async (...its) => {
      const answer = api.changeAutopilot(...its);
      await answer.catch(() => undefined);
      await new Promise<void>((go, fail) =>
        waiting.push((lost) => (lost ? fail(lost) : go())),
      );
      return answer;
    },
  };
  const answer = async (lost?: Error) => {
    await until(() => expect(waiting.length).toBeGreaterThan(0));
    waiting.shift()!(lost);
  };
  return { slow, answer };
}
const heldPage = async (at = "") => {
  const its = held();
  await render(its.slow, `/autopilot/${id}${at}`);
  await until(() => expect(at ? text() : mode("show")).toBeTruthy());
  return its;
};
/** The draft is on the page with Save, and saving it stores it. */
const savesAsDraft = async (
  answer: () => Promise<void>,
  expected: Record<string, unknown>,
) => {
  await until(() => {
    expect(button("Save")?.disabled).toBe(false);
    expect(text()).not.toContain("changed somewhere else");
  });
  await click(button("Save"));
  await answer();
  await until(async () => expect(await stored()).toMatchObject(expected));
  await until(() => expect(document.querySelector(".savebar")).toBeNull());
};

test("a mode changed back while it is saved stays as a draft", async () => {
  await api.changeAutopilot(id, { mode: "ask" });
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("ask"));
  expect(button("Save")!.disabled).toBe(true);
  expect(button("Discard")!.disabled).toBe(true);
  await answer();
  await until(async () => expect((await stored()).mode).toBe("full"));
  await until(() => expect(button("Save")?.disabled).toBe(false));
  expect(mode("ask").checked).toBe(true);
  await savesAsDraft(answer, { mode: "ask" });
});

test("so does one setting, changed back by hand or put back to the default", async () => {
  const { answer } = await heldPage();
  const was = (await stored()).settings;
  await click(button("The storyboard waits for me"));
  await click(button("Save"));
  await click(button("The storyboard waits for me"));
  await answer();
  await savesAsDraft(answer, { settings: was });

  await click(button("More: points"));
  await click(button("Save"));
  await click(button("Put back: Good enough from"));
  await answer();
  await savesAsDraft(answer, { settings: was });
});

test("Discard after that takes what the save stored", async () => {
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("ask"));
  await answer();
  await until(() => expect(button("Discard")?.disabled).toBe(false));
  await click(button("Discard"));
  expect(mode("full").checked).toBe(true);
  expect(document.querySelector(".savebar")).toBeNull();
});

test("a look at the week during a save keeps the later change", async () => {
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("show"));
  await week();
  expect(dialog()).toBeNull();
  await answer();
  await until(async () => expect((await stored()).mode).toBe("full"));
  await click(link("Back to the settings"));
  await until(() => expect(button("Save")?.disabled).toBe(false));
  expect(mode("show").checked).toBe(true);
});

test("leaving during a save asks only for what would be lost", async () => {
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("show"));
  await click(link("Videos"));
  await until(() =>
    expect(dialog()?.textContent).toContain("Leave without saving?"),
  );
  await click(inDialog("Cancel"));
  await click(mode("full"));
  await click(link("Videos"));
  await until(() => expect(location()).toBe("/videos"));
  expect(dialog()).toBeNull();
  await answer();
  await until(() => expect(text()).toContain("Saved."));
});

test("what was saved by a page that is gone, and failed, is a draft on the way back", async () => {
  const its = held();
  const lost: StudioApi = {
    ...its.slow,
    // It never reaches the Studio.
    changeAutopilot: async (...a) => {
      await its.slow.changeAutopilot(a[0], {});
      throw new Error("No answer");
    },
  };
  await render(lost, `/autopilot/${id}`);
  await until(() => expect(mode("show")).toBeTruthy());
  await click(mode("full"));
  await click(button("Save"));
  await click(named("Change the posting hours"));
  await until(() => expect(location()).toBe(`/channels/${id}?tab=posting`));
  await its.answer();
  await until(() => expect(text()).toContain("was not saved"));
  await cleanup();
  await settingsPage();
  expect(mode("full").checked).toBe(true);
  expect(button("Save")).toBeTruthy();
});

test("a draft kept for the accounts after a lost answer is not “changed somewhere else”", async () => {
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("ask"));
  await answer(new Error("No answer"));
  await until(() => expect(button("Save")?.disabled).toBe(false));
  await week();
  await until(() => expect(text()).toContain("No account is connected"));
  await click(button("Connect an account"));
  await until(() => expect(location()).toBe(`/channels/${id}?tab=accounts`));
  await cleanup();
  await settingsPage();
  expect(mode("ask").checked).toBe(true);
  expect(text()).not.toContain("changed somewhere else");
  expect(button("Save")).toBeTruthy();
});

test.each([
  ["the answer is lost", "show", () => new Error("No answer")],
  ["another window was first (409)", "ask", undefined],
])("a save that fails: %s", async (_, other, lost) => {
  const { answer } = await heldPage();
  await click(mode("full"));
  if (!lost) await api.changeAutopilot(id, { mode: "ask" });
  await click(button("Save"));
  await click(mode("show"));
  await answer(lost?.());
  // What is stored: what was sent where only the answer was lost.
  await until(async () =>
    expect((await stored()).mode).toBe(lost ? "full" : other),
  );
  await until(() =>
    expect(button("Save") ?? button("Keep my changes")).toBeTruthy(),
  );
  expect(mode("show").checked).toBe(true);
  if (lost) expect(text()).not.toContain("changed somewhere else");
  else {
    expect(text()).toContain("Saved now: off, with “Ask me”");
    await click(button("Keep my changes"));
  }
  await savesAsDraft(answer, { mode: "show" });
});

test("switching on that fails without a change leaves no draft", async () => {
  await connect();
  const { answer } = await heldPage("/week");
  await until(() =>
    expect(button(`Switch it on for Planes ${n}`)?.disabled).toBe(false),
  );
  await api.changeAutopilot(id, { mode: "full" });
  await switchOn();
  await answer();
  await until(() => expect(text()).toContain(`Planes ${n}, “Full auto”.`));
  await click(link("Back to the settings"));
  await until(() => expect(mode("full")?.checked).toBe(true));
  expect(document.querySelector(".savebar")).toBeNull();
});

test("switched off during a save: the later change stays, against what is stored", async () => {
  await connect();
  await api.changeAutopilot(id, { on: true, mode: "ask" });
  const { answer } = await heldPage();
  await click(mode("full"));
  await click(button("Save"));
  await click(mode("ask"));
  await click(button("Switch it off"));
  // The save's answer first, as the Studio made them.
  await answer();
  await answer();
  await until(async () =>
    expect(await stored()).toMatchObject({ on: false, mode: "full" }),
  );
  await until(() => expect(text()).toContain("Switching it on saves it too."));
  expect(button("Keep my changes")).toBeUndefined();
  expect(mode("ask").checked).toBe(true);
  await savesAsDraft(answer, { on: false, mode: "ask" });
});
