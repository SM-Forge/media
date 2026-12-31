// @vitest-environment jsdom
import { fullLook, type AvatarLook, type ChannelInput } from "@media/schema";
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
import type { StudioApi } from "../../src/web/api.js";
import { surprise } from "../../src/web/avatar-draft.js";
import { avatarFromSeed, NEW_CHANNEL } from "../../src/web/channel-form.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
  cleanup,
  click,
  dialog,
  field,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
  windowOf,
} from "./harness.js";

// V12-09 in the browser (PRD FR-AV-3): the owner designs the presenter of a
// channel, saves versions, compares two and approves one, against a real
// Studio and database.

let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());
beforeEach(() => {
  // jsdom has none, and the player asks for one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const newChannel = (slug: string, over: Partial<ChannelInput> = {}) =>
  api.createChannel({
    ...NEW_CHANNEL,
    slug,
    name: `Channel ${slug}`,
    ctaKeyword: "CODE",
    ...over,
  });
const history = async (id: string) =>
  (await api.avatars()).find((h) => h.channelId === id)!;
const group = (label: string) =>
  document.querySelector(`[role="group"][aria-label="${label}"]`)!;
const pick = (label: string, option: string) =>
  click(
    [...group(label).querySelectorAll("button")].find(
      (b) => b.textContent === option,
    ),
  );
const chosen = (label: string) =>
  group(label).querySelector('[aria-pressed="true"]');
/** The presenters on the stage. */
const presenters = () => [
  ...document.querySelectorAll<SVGElement>(".avatar-screen svg"),
];
const drawn = () => presenters().at(-1)!;

test("without a channel, the page says what comes first", async () => {
  await render(api, "/avatars");
  await until(() => expect(text()).toContain("No channel yet"));
  expect(link("New channel")!.getAttribute("href")).toBe("/channels/new");
});

test("every choice is drawn at once, then saved, approved and used", async () => {
  const c = await newChannel("design");
  await render(api, "/avatars");
  await until(() => expect(location()).toBe(`/avatars/${c.id}`));
  await until(() => expect(presenters()).toHaveLength(1));
  expect(text()).toContain("No avatar yet");

  await click(button("Skin: Deep brown"));
  await pick("Hair", "Bun");
  await click(button("Hair colour: Grey"));
  await pick("Outfit", "Hoodie");
  await click(button("Outfit colour: Red"));
  await click(button("Lines: Light"));
  const beard = button("Beard")!;
  const had = beard.getAttribute("aria-checked");
  await click(beard);
  expect(button("Beard")!.getAttribute("aria-checked")).not.toBe(had);
  if (button("Glasses")!.getAttribute("aria-checked") === "false")
    await click(button("Glasses"));
  await until(() =>
    expect(drawn().querySelector('[data-outfit="hoodie"]')).not.toBeNull(),
  );
  const fills = [...drawn().querySelectorAll("[fill]")].map((e) =>
    e.getAttribute("fill"),
  );
  for (const colour of ["#5f3a26", "#8b8f96", "#c2362d"])
    expect(fills).toContain(colour);
  expect(drawn().dataset.style).toBe("rich");
  await pick("Style", "Flat");
  expect(drawn().dataset.style).toBeUndefined();
  await type(field("blinkMs"), "5000");
  await type(field("movement"), "0");
  expect(text()).toContain("5.0 s");
  await pick("On screen", "Whole video");
  // A colour of their own.
  await type(
    document.querySelector('[aria-label="Outfit colour: your own"]')!,
    "#123456",
  );
  expect(chosen("Outfit colour")).toBeNull();

  await click(button("Save as v1"));
  await until(() => expect(text()).toContain("v1 · Waiting for your approval"));
  expect((await api.channel(c.id)).avatar).toBeNull();
  await click(button("Approve this look"));
  await until(() => expect(text()).toContain("v1 · In use"));
  const { avatar } = await api.channel(c.id);
  expect(avatar!.presence).toBe("always");
  expect(avatar!.look).toMatchObject({
    skin: "#5f3a26",
    hair: "#8b8f96",
    hairStyle: "bun",
    outfit: "hoodie",
    shirt: "#123456",
    ink: "#ededef",
    glasses: true,
    style: "flat",
    blinkMs: 5000,
    movement: 0,
  });
  expect((await history(c.id)).inUse).toBe(1);
  await until(() => expect(text()).toContain("v1 in use"));
});

test("a new avatar has black lines and stands on a checkerboard; the browser remembers another background", async () => {
  const c = await newChannel("backdrop");
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(presenters()).toHaveLength(1));
  expect(chosen("Lines")!.getAttribute("aria-label")).toBe("Lines: Black");
  expect(drawn().dataset.style).toBe("rich");
  expect(drawn().querySelector("[data-halo], pattern")).toBeNull();
  const lab = () => document.querySelector<HTMLElement>(".avatar-lab")!;
  expect(lab().dataset.backdrop).toBe("checks");
  expect(lab().style.getPropertyValue("--channel-bg")).toBe(
    c.brandKit.palette.bg,
  );
  await click(button("Background: The channel's colour"));
  expect(lab().dataset.backdrop).toBe("channel");
  // Only what is behind it here: there is nothing to save.
  expect(text()).toContain("No avatar yet");
  await cleanup();
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(presenters()).toHaveLength(1));
  expect(lab().dataset.backdrop).toBe("channel");
  await click(button("Background: Checkerboard"));
});

test("a look saved with the dots around it loses them once it is changed", async () => {
  const { seed, look, presence } = avatarFromSeed(
    "dots",
    NEW_CHANNEL.brandKit.palette,
  );
  const before = { ...look };
  delete before.halo;
  const c = await newChannel("dots", {
    avatar: { seed, look: before, presence },
  });
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(presenters()).toHaveLength(1));
  expect(drawn().querySelector("[data-halo]")).not.toBeNull();
  await pick("Outfit", "Hoodie");
  await until(() => expect(drawn().querySelector("[data-halo]")).toBeNull());
});

test("two versions side by side; an earlier one is used again", async () => {
  const first = avatarFromSeed("one", NEW_CHANNEL.brandKit.palette);
  const c = await newChannel("versions", { avatar: first });
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(text()).toContain("v1 · In use"));
  // One version: nothing to compare it with, until it is changed.
  expect(document.querySelector('[name="compare"]')).toBeNull();
  await pick("Outfit", "Blazer");
  expect(text()).toContain("v1 · unsaved changes");
  await type(field<HTMLSelectElement>("compare"), "1");
  await until(() => expect(presenters()).toHaveLength(2));
  expect(text()).toContain("Your changes");
  const [before, after] = presenters();
  expect(before!.querySelector("[data-outfit]")).toBeNull();
  expect(after!.querySelector('[data-outfit="blazer"]')).not.toBeNull();

  await click(button("Discard"));
  expect(text()).toContain("v1 · In use");
  await until(() => expect(presenters()).toHaveLength(1));
  await pick("Outfit", "Blazer");
  await press("s", { metaKey: true });
  await until(() => expect(button("Approve this look")).toBeTruthy());
  await until(() => expect(text()).toContain("v2 to approve"));
  await click(button("Approve this look"));
  await until(async () => expect((await history(c.id)).inUse).toBe(2));

  await click(button("Open version 1"));
  expect(text()).toContain("v1 · Used before");
  await click(button("Use this look"));
  await until(async () =>
    expect((await api.channel(c.id)).avatar).toEqual(first),
  );
  expect((await history(c.id)).versions).toHaveLength(2);
});

test("poses, expressions and speech are tried on the stage", async () => {
  const c = await newChannel("acts");
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(presenters()).toHaveLength(1));
  // Held still, the pose is there at once.
  await click(button("Hold still"));
  const hand = () =>
    drawn().querySelectorAll("[data-arm] > g")[1]!.getAttribute("transform")!;
  const resting = hand();
  await pick("Pose", "Wave");
  expect(chosen("Pose")!.textContent).toBe("Wave");
  await until(() => expect(hand()).not.toBe(resting));
  await pick("Expression", "Worried");
  await until(() =>
    expect(drawn().querySelector("[data-sweat]")).not.toBeNull(),
  );
  await click(button("Move"));
  expect(button("Hold still")).toBeTruthy();
  await click(button("Make it talk"));
  await until(() => expect(drawn().dataset.mouth).not.toBe("X"));
  await click(button("Stop talking"));
  await until(() => expect(drawn().dataset.mouth).toBe("X"));

  // Head only: no arms to pose, and no outfit.
  await pick("Framing", "Head only");
  expect(document.querySelector('[aria-label="Pose"]')).toBeNull();
  expect(document.querySelector('[aria-label="Outfit"]')).toBeNull();
  await click(button("Surprise me"));
  await until(() => expect(button("Discard")).toBeTruthy());
  expect(chosen("Framing")!.textContent).toBe("Head only");
});

test("changes are not lost by leaving; an unknown channel says so", async () => {
  const c = await newChannel("leaving");
  await render(api, `/avatars/${c.id}`);
  await until(() => expect(presenters()).toHaveLength(1));
  await pick("Framing", "Head only");
  await click(link("Inbox"));
  await until(() =>
    expect(dialog()?.textContent).toContain("Leave without saving?"),
  );
  await click(button("Leave"));
  await until(() => expect(location()).toBe("/inbox"));
  await cleanup();

  await render(api, "/avatars/00000000-0000-4000-8000-000000000000");
  await until(() => expect(text()).toContain("There is no such channel."));
});

test("a surprise is another person, drawn the same way", () => {
  const from = avatarFromSeed("one", NEW_CHANNEL.brandKit.palette);
  const look: AvatarLook = {
    ...fullLook(from.look),
    framing: "head",
    shirt: "#123456",
    movement: 20,
  };
  const outfits = new Set<string>();
  for (const seed of ["a1", "b2", "c3", "d4"]) {
    const next = surprise({ ...from, presence: "always", look }, seed);
    expect(next).toMatchObject({
      seed,
      presence: "always",
      look: {
        framing: "head",
        style: "rich",
        shirt: "#123456",
        ink: look.ink,
        movement: 20,
      },
    });
    outfits.add(next.look.outfit!);
  }
  expect(outfits.size).toBe(3);
});

// V17-11 (#498, FR-UI-13): on a tablet the look opens over the page.
test.each([768, 1024, 1280])(
  "at %i px a look is changed, saved and approved",
  async (width) => {
    const c = await newChannel(`at-${width}`);
    const resize = windowOf(width);
    const panel = () => document.querySelector(".overlay.panel");
    await render(api, `/avatars/${c.id}`);
    await until(() => expect(presenters()).toHaveLength(1));
    // Closed at first: the avatar and Save are what one sees.
    expect(dialog()).toBeNull();
    expect(button("Save as v1")).toBeTruthy();
    if (width < 1280) {
      expect(document.querySelector(".rail, .details")).toBeNull();
      await click(button("Look"));
      // The avatar and Save stay outside the panel.
      expect(panel()!.contains(presenters()[0]!)).toBe(false);
      expect(panel()!.parentElement!.contains(button("Save as v1")!)).toBe(
        false,
      );
    } else expect(button("Look")).toBeUndefined();
    await click(button("Skin: Deep brown"));
    await type(field("movement"), "10");
    if (width < 1280) {
      await press("Escape");
      expect(panel()).toBeNull();
    }
    // Over the line and back: the look stays.
    await act(async () => resize(width < 1280 ? 1280 : 1024));
    await act(async () => resize(width));
    await click(button("Save as v1"));
    await until(() =>
      expect(text()).toContain("v1 · Waiting for your approval"),
    );
    await click(button("Approve this look"));
    await until(() => expect(text()).toContain("v1 · In use"));
    const { avatar } = await api.channel(c.id);
    expect(avatar!.look).toMatchObject({ skin: "#5f3a26", movement: 10 });

    if (width < 1280) await click(button("Look"));
    await click(button("Open version 1"));
    if (width < 1280) await click(button("Avatars"));
    await click(
      [...document.querySelectorAll(".voice-link")].find((a) =>
        a.textContent!.includes(c.name),
      ),
    );
    expect(panel()).toBeNull();
  },
);
