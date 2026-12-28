// @vitest-environment jsdom
import { STEP_KINDS, STEP_LABELS } from "@media/schema";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "vitest";
import { channel, step, video } from "../../src/db/schema.js";
import type { StudioApi } from "../../src/web/api.js";
import { channelInput } from "../helpers/fixtures.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
  cleanup,
  click,
  dialog,
  heading,
  link,
  location,
  press,
  render,
  text,
  until,
} from "./harness.js";

// V12-11 in the browser (PRD FR-UI-7): the first visit, the tour, the
// checklist, the help, and the sample workspace on the pages.

let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;

beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
beforeEach(() => localStorage.clear());
afterEach(async () => {
  await cleanup();
  await api.removeSample();
  await lab.db.delete(channel);
});
afterAll(() => lab?.stop());

const firstVisit = { firstVisit: true };
const title = () => dialog()?.querySelector("h2")?.textContent;
const newChannel = () => lab.db.insert(channel).values(channelInput());
const radio = (value: string) =>
  document.querySelector<HTMLInputElement>(`[name="start"][value="${value}"]`);
const banner = () => document.querySelector(".sample-banner");

test("the first visit is welcomed, once, and can start in the sample", async () => {
  await render(api, "/inbox", firstVisit);
  expect(title()).toBe("Short videos, without a camera");
  await click(button("Get started"));
  expect(title()).toBe("Where do you want to start?");
  await until(() => expect(radio("sample")?.checked).toBe(true));
  // No channel yet, so nothing to go on with.
  expect(radio("mine")).toBeNull();
  await click(button("Continue"));
  await until(() => expect(title()).toBe("You are ready"));
  await click(button("Start"));
  expect(dialog()).toBeNull();
  await until(() => expect(location()).toBe("/videos"));
  await until(() => expect(text()).toContain("Undo your last commit"));
  expect(banner()!.textContent).toContain("Nothing runs in it");

  await cleanup();
  expect(localStorage.getItem("onboarded")).toBe("1");
});

test("skipped, it does not come back; with channels it offers to go on with them", async () => {
  await newChannel();
  await render(api, "/inbox", firstVisit);
  await click(button("Get started"));
  await until(() => expect(radio("mine")).toBeTruthy());
  expect(radio("mine")!.checked).toBe(true);
  await click(button("Back"));
  await click(button("Skip"));
  expect(dialog()).toBeNull();
  expect(localStorage.getItem("onboarded")).toBe("1");
});

test("starting with a channel opens the wizard, importing opens the channels", async () => {
  for (const [start, to] of [
    ["create", "/channels/new"],
    ["import", "/channels"],
  ] as const) {
    await render(api, "/inbox", firstVisit);
    await click(button("Get started"));
    await click(radio(start));
    await click(button("Continue"));
    await click(button(start === "create" ? "Create the channel" : "Start"));
    await until(() => expect(location()).toBe(to));
    await cleanup();
  }
});

test("the tour goes over the real screens, with the keys too, and can be taken again", async () => {
  await render(api, "/settings");
  await click(link("Help"));
  await until(() => expect(heading()).toBe("Help"));
  await click(button("Take the tour"));
  await until(() => expect(location()).toBe("/inbox"));
  const seen = [title()];
  await press("ArrowRight");
  await until(() => expect(location()).toBe("/autopilot"));
  await press("ArrowLeft");
  await until(() => expect(location()).toBe("/inbox"));
  // Every stop points at something that is there.
  while (button("Next")) {
    expect(document.querySelector(".tour-hole"), title()).toBeTruthy();
    await click(button("Next"));
    seen.push(title());
  }
  expect(document.querySelector(".tour-hole")).toBeTruthy();
  expect(new Set(seen).size).toBe(12);
  await until(() => expect(location()).toBe("/help"));
  await click(button("Done"));
  expect(dialog()).toBeNull();

  await until(() => expect(button("Take the tour")).toBeTruthy());
  await click(button("Take the tour"));
  await press("Escape");
  expect(dialog()).toBeNull();
});

test("the checklist follows the setup, and hides until Help brings it back", async () => {
  await newChannel();
  await render(api, "/inbox");
  await until(() => expect(text()).toContain("1 of 7 done"));
  await click(document.querySelector(".setup-widget"));
  expect(title()).toBe("Finish the setup");
  const done = () =>
    [...document.querySelectorAll(".setup-list .done b")].map(
      (b) => b.textContent,
    );
  expect(done()).toEqual(["Create a channel"]);
  await click(
    [...document.querySelectorAll(".setup-list a")].find((a) =>
      a.textContent!.startsWith("Design its avatar"),
    ),
  );
  await until(() => expect(location()).toMatch(/^\/avatars/));
  expect(dialog()).toBeNull();

  await click(document.querySelector(".setup-widget"));
  await click(button("Hide it"));
  expect(document.querySelector(".setup-widget")).toBeNull();
  await click(link("Help"));
  await until(() => expect(button("Show it in the menu")).toBeTruthy());
  await click(button("Show it in the menu"));
  expect(document.querySelector(".setup-widget")).toBeTruthy();
});

test("help explains every step and lists the shortcuts", async () => {
  await render(api, "/help");
  const steps = [...document.querySelectorAll(".help-steps li")];
  expect(steps.map((s) => s.querySelector("h3")!.textContent)).toEqual(
    STEP_KINDS.map((kind) => STEP_LABELS[kind]),
  );
  for (const s of steps)
    expect(s.querySelectorAll("p")[1]!.textContent!.length).toBeGreaterThan(10);
  expect(text()).toContain("Approve; save or send what you typed");
  await click(button("Show the welcome"));
  expect(title()).toBe("Short videos, without a camera");
});

test("the sample is marked, runs nothing, and goes without the owner's own work", async () => {
  await newChannel();
  await render(api, "/help");
  await until(() => expect(button("Add the sample")).toBeTruthy());
  await click(button("Add the sample"));
  await until(() => expect(banner()).toBeTruthy());

  // Its step waits, but there is nothing to approve.
  const [done] = await lab.db
    .select({ id: video.id })
    .from(video)
    .where(eq(video.status, "done"));
  await cleanup();
  const [script] = await lab.db
    .select({ videoId: step.videoId })
    .from(step)
    .where(eq(step.status, "waiting_owner"));
  await render(api, `/videos/${script!.videoId}`);
  await until(() =>
    expect(text()).toContain("A sample: in your own videos you approve"),
  );
  expect(button("Reject")).toBeUndefined();
  expect(document.querySelector('[aria-label^="Mode of the"]')).toBeNull();
  await cleanup();

  for (const kind of ["voice", "preview", "final"]) {
    await render(api, `/videos/${done!.id}?step=${kind}`);
    await until(() => expect(text()).toContain("A sample has no files"));
    await cleanup();
  }
  await render(api, `/videos/${done!.id}?step=publish_pack`);
  await until(() => expect(text()).toContain("A sample has no files:"));
  expect(text()).toContain("What each platform gets");
  expect(link("Download the pack")).toBeUndefined();
  await cleanup();
  await render(api, `/calendar?video=${done!.id}`);
  await until(() => expect(text()).toContain("A sample has no files."));
  await cleanup();

  // It is no choice for a new video.
  await render(api, "/videos");
  await until(() => expect(banner()).toBeTruthy());
  await press("n");
  await until(() =>
    expect(
      [...document.querySelectorAll('.modal [name="channel"] option')].map(
        (o) => o.textContent,
      ),
    ).toEqual(["Choose a channel", "Dev Shorts"]),
  );
  await press("Escape");

  await click(button("Remove it"));
  await until(() => expect(title()).toBe("Remove the sample workspace?"));
  await click(
    [...dialog()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Remove it",
    ),
  );
  await until(() => expect(banner()).toBeNull());
  expect(location()).toBe("/inbox");
  await until(() => expect(text()).toContain("The sample workspace is gone"));
  await cleanup();
  expect((await api.channels()).map((c) => c.name)).toEqual(["Dev Shorts"]);
});
