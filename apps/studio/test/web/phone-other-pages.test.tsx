// @vitest-environment jsdom
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { PHONE } from "../../src/web/phone.js";
import { startLab } from "../helpers/lab.js";
import {
  alert,
  button,
  choose,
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

// V12-88 (PRD FR-UI-12): the other pages on a phone, opened over plain http,
// where a browser gives neither checksums nor a microphone. Sizes and sideways
// scroll are measured in a real browser: test/phone.

let lab: Awaited<ReturnType<typeof startLab>>;

beforeAll(async () => {
  lab = await startLab();
}, 60_000);
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal("crypto", {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => lab?.stop());

const REFUSED =
  "Files can't be added from here. Open the Studio on the computer.";
const next = () => click(document.querySelector('.wizard [type="submit"]'));
const file = (name: string, mime: string) =>
  new File(["bytes"], name, { type: mime });

test("the new channel form says files can't be added, and is completed without them", async () => {
  await render(lab.api, "/channels/new");
  await until(() => expect(dialog()).toBeTruthy());
  await type(field("name"), "From my phone");
  await next();
  await choose(field("references"), file("clip.mp4", "video/mp4"));
  await until(() => expect(alert()).toBe(REFUSED));
  await next();
  await next();
  await click(field("avatar"));
  await click(button("New look"));
  await next();
  await click(button("Create the channel"));
  await until(() => expect(heading()).toBe("From my phone"));
  const made = (await lab.api.channels()).find(
    (c) => c.slug === "from-my-phone",
  );
  expect((await lab.api.channel(made!.id)).avatar).toBeTruthy();
});

test("a logo and a reference say it in their tabs too", async () => {
  const { id } = await lab.api.createChannel({
    ...NEW_CHANNEL,
    slug: "tabs",
    name: "Tabs",
    ctaKeyword: "TABS",
  });
  await render(lab.api, `/channels/${id}?tab=brand`);
  await until(() =>
    expect(document.querySelector('[type="file"]')).toBeTruthy(),
  );
  await choose(
    document.querySelector<HTMLInputElement>('[type="file"]')!,
    file("logo.png", "image/png"),
  );
  await until(() => expect(alert()).toBe(REFUSED));
  await cleanup();
  await render(lab.api, `/channels/${id}?tab=references`);
  await until(() => expect(text()).toContain("Reference videos"));
  await choose(field("references"), file("clip.mp4", "video/mp4"));
  await until(() => expect(alert()).toBe(REFUSED));
});

test("recording a voice says in one line that it needs the computer", async () => {
  expect(navigator.mediaDevices).toBeUndefined();
  await render(lab.api, "/voices/new?from=clone");
  await until(() => expect(button("Record")).toBeTruthy());
  await click(button("Record"));
  await until(() =>
    expect(alert()).toBe(
      "You can't record from here. Open the Studio on the computer.",
    ),
  );
});

test("the list of voices is one row, opened by a tap, on a phone only", async () => {
  await render(lab.api, "/voices/new");
  await until(() => expect(document.querySelector(".rail")).toBeTruthy());
  const rail = document.querySelector<HTMLDetailsElement>("details.rail")!;
  expect(rail.open).toBe(false);
  expect(rail.querySelector("summary h1")?.textContent).toBe("Your voices");
  await click(rail.querySelector("summary"));
  expect(rail.open).toBe(true);
  await click(rail.querySelector('a[href*="from=clone"]'));
  await until(() => expect(location()).toContain("from=clone"));
  // Another voice starts with its list closed.
  await until(() =>
    expect(
      document.querySelector<HTMLDetailsElement>("details.rail")?.open,
    ).toBe(false),
  );
  await cleanup();

  vi.stubGlobal("matchMedia", undefined);
  await render(lab.api, "/voices/new");
  await until(() =>
    expect(document.querySelector("aside.rail .rail-head h1")).toBeTruthy(),
  );
  expect(link("Blind test")).toBeTruthy();
});

test("the settings of a computer's menu are not on a phone", async () => {
  await render(lab.api, "/settings");
  await until(() => expect(button("As the phone")).toBeTruthy());
  expect(button("Collapsed")).toBeFalsy();
});
