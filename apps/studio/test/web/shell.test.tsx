// @vitest-environment jsdom
import { PRODUCT_NAME } from "@media/schema";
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
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { PAGES } from "../../src/web/pages.js";
import { setTheme, startTheme, themeChoice } from "../../src/web/theme.js";
import { seedCatalog } from "../helpers/catalog.js";
import { freshDatabase } from "../helpers/db.js";
import {
  alert,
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
  type,
  until,
} from "./harness.js";

// V12-04 in the browser: the menu, the command palette, global auto, the
// themes, the dialogs and the states every page has (PRD FR-UI-1, 2, 8, 9, 10).

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let bare: Awaited<ReturnType<typeof freshDatabase>>;
let seed: Awaited<ReturnType<typeof seedCatalog>>;
const servers: FastifyInstance[] = [];
let api: StudioApi;
let empty: StudioApi;

async function studio(db: Awaited<ReturnType<typeof freshDatabase>>) {
  await runMigrations(db.database);
  const app = buildServer({ db: db.database.db });
  servers.push(app);
  return createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
}

beforeAll(async () => {
  [fresh, bare] = await Promise.all([freshDatabase(), freshDatabase()]);
  [api, empty] = await Promise.all([studio(fresh), studio(bare)]);
  seed = await seedCatalog(fresh.database.db);
}, 60_000);
beforeEach(() => {
  // The Mac's theme is dark in these tests.
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  setTheme("system");
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  for (const app of servers) await app.close();
  await fresh?.drop();
  await bare?.drop();
});

const options = () =>
  [...document.querySelectorAll('[role="option"]')].map(
    (o) => o.querySelector("span")!.textContent,
  );
const picked = () =>
  document.querySelector('[role="option"][aria-selected="true"] span')
    ?.textContent;
const search = () =>
  document.querySelector<HTMLInputElement>('[role="combobox"]')!;
const autoSwitch = () =>
  document.querySelector<HTMLButtonElement>('.sidebar [role="switch"]')!;
const openPalette = () => press("k", { metaKey: true });

describe("menu", () => {
  test("shows only pages that exist, and each one opens and explains itself", async () => {
    await render(api, "/channels");
    const labels = [
      ...document.querySelectorAll('nav[aria-label="Main"] a'),
    ].map((a) => a.textContent);
    expect(labels).toEqual(PAGES.map((p) => p.label));
    for (const page of PAGES) {
      await click(link(page.label));
      // The Inbox's title says what needs the owner (the seed: nothing does).
      await until(() =>
        expect(heading()).toBe(
          page.to === "/inbox" ? "Nothing needs you" : page.label,
        ),
      );
      // Avatars opens the one of the first channel, its name on top.
      const [first] = await api.channels();
      const [at, name] =
        page.to === "/avatars"
          ? [`/avatars/${first!.id}`, first!.name]
          : [page.to, page.label];
      expect(location()).toBe(at);
      expect(link(page.label)?.getAttribute("aria-current")).toBe("page");
      // An avatar has its channel's name, so its tab also names the section.
      expect(document.title).toBe(
        at === page.to
          ? `${name} · ${PRODUCT_NAME}`
          : `${name} · ${page.label} · ${PRODUCT_NAME}`,
      );
      if (page.to !== "/inbox")
        expect(
          document.querySelector(":is(.page-head, .rail-head) p")!.textContent!
            .length,
        ).toBeGreaterThan(40);
    }
  });

  test("lists the live channels, and the top bar says where you are", async () => {
    await render(api, `/channels/${seed.devShorts.id}`);
    await until(() => expect(heading()).toBe("Dev Shorts"));
    const channels = () =>
      [...document.querySelectorAll(".nav-channels a")].map(
        (a) => a.children[1]!.textContent,
      );
    await until(() => expect(channels()).toEqual(["Chaîne FR", "Dev Shorts"]));
    const here = document.querySelectorAll('.sidebar [aria-current="page"]');
    expect(here).toHaveLength(1);
    expect(here[0]!.textContent).toContain("Dev Shorts");
    expect(document.querySelector(".crumbs")!.textContent).toBe(
      "ChannelsDev Shorts",
    );
  });

  test("the logo leads home, also from the collapsed panel", async () => {
    await render(api, "/settings");
    const logo = () =>
      document.querySelector<HTMLAnchorElement>(".sidebar a.workspace")!;
    expect(logo().getAttribute("aria-label")).toBe(`${PRODUCT_NAME}, home`);
    await click(logo());
    await until(() => expect(location()).toBe("/inbox"));
    await click(link("Settings"));
    await press("[");
    expect(document.querySelector(".side-collapsed")).not.toBeNull();
    await click(logo());
    await until(() => expect(location()).toBe("/inbox"));
    await press("[");
  });

  test("an empty studio says what to do next on each page", async () => {
    await render(empty, "/channels");
    await until(() => expect(text()).toContain("No channels yet."));
    // The menu asks for its own list of channels.
    await until(() =>
      expect(text()).toContain("Create one to start making videos."),
    );
    await click(link("Topics"));
    await until(() =>
      expect(text()).toContain("Topics are found for a channel"),
    );
    await click(link("Library"));
    await until(() => expect(button("Music0")).toBeTruthy());
    await click(button("Music0"));
    await until(() => expect(text()).toContain("No music yet."));
    await click(link("Videos"));
    await until(() => expect(button("Make the first one")).toBeTruthy());
    await click(button("Make the first one"));
    await until(() =>
      expect(dialog()?.textContent).toContain("Create your first channel"),
    );
    expect(button("Start video")!.disabled).toBe(true);
    await click(link("Create your first channel"));
    await until(() => expect(dialog()?.textContent).toMatch(/^New channel/));
  });
});

describe("while a page loads", () => {
  test("a page that loads shows its own shape", async () => {
    // Nothing answers until the page was looked at.
    let stop: () => void;
    let stopped: Promise<never>;
    const slow = new Proxy(api, { get: () => () => stopped });
    const id = "0199a000-0000-7000-8000-000000000000";
    for (const [path, shape, looksLike] of [
      ["/inbox", "inbox", ".next"],
      ["/activity", "activity", ".sk-day"],
      ["/calendar", "calendar", ".week .day:nth-child(7)"],
      ["/channels", "channels", ".channel-card"],
      [`/channels/${id}`, "channel", ".tabs"],
      ["/videos", "videos", ".toolbar"],
      [`/videos/${id}`, "review", ".rail + .stage + .details"],
      ["/topics", "topics", ".topic"],
      ["/voices", "voice", ".lab .rail"],
      [`/voices/${id}`, "voice", ".lab .rail"],
      [`/voices/new?channel=${id}`, "voice", ".lab .rail"],
      ["/voices/blind-test", "blindTest", ".blind-lines"],
      [`/avatars/${id}`, "avatar", ".avatar-screen"],
      ["/library?kind=music", "library", ".sk-row"],
      ["/settings", "settings", ".card"],
    ] as const) {
      stopped = new Promise((_, reject) => {
        stop = () => reject(new Error("stopped"));
      });
      await render(slow, path);
      await until(() => {
        const loading = document.querySelector("main .skeleton");
        expect(loading?.getAttribute("data-shape"), path).toBe(shape);
        expect(loading!.querySelector(looksLike), path).toBeTruthy();
      });
      expect(text()).toContain("Loading…");
      stop!();
      await cleanup();
    }
  });
});

describe("the left panel", () => {
  const collapsed = () => document.querySelector(".side-collapsed") !== null;
  const toggle = () =>
    document.querySelector<HTMLButtonElement>('.topbar [aria-label="Menu"]')!;
  const inSettings = (label: string) =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Menu"] button',
      ),
    ].find((b) => b.textContent === label);

  test("collapses to icons from the top bar, [, ⌘K and Settings, and stays so", async () => {
    await render(api, "/settings");
    expect(collapsed()).toBe(false);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await click(toggle());
    expect(collapsed()).toBe(true);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    // The names are still there for a screen reader, and as tooltips.
    expect(link("Videos")!.title).toBe("Videos");

    await cleanup();
    await render(api, "/settings");
    expect(collapsed()).toBe(true);
    await press("[");
    expect(collapsed()).toBe(false);
    expect(link("Videos")!.title).toBe("");

    await openPalette();
    await type(search(), "collapse the menu");
    await press("Enter");
    expect(collapsed()).toBe(true);
    await click(inSettings("Collapsed"));
    expect(collapsed()).toBe(true);
    await click(inSettings("Expanded"));
    expect(collapsed()).toBe(false);
  });

  test("the tour shows it with its names, then leaves it as it was", async () => {
    localStorage.setItem("sidebar", "0");
    await render(api, "/help");
    expect(collapsed()).toBe(true);
    await until(() => expect(button("Take the tour")).toBeTruthy());
    await click(button("Take the tour"));
    expect(collapsed()).toBe(false);
    await press("Escape");
    expect(collapsed()).toBe(true);
    localStorage.removeItem("sidebar");
  });
});

describe("global auto", () => {
  test("is switched from the sidebar, and undone from its message", async () => {
    await render(api, "/settings");
    await until(() => expect(autoSwitch().disabled).toBe(false));
    expect(autoSwitch().getAttribute("aria-checked")).toBe("false");
    await click(autoSwitch());
    await until(() => expect(text()).toContain("Global auto is on"));
    expect((await api.settings()).globalAuto).toBe(true);
    // The settings page shows the same state.
    expect(
      document
        .querySelector('[name="globalAuto"]')!
        .getAttribute("aria-checked"),
    ).toBe("true");
    await click(button("Undo"));
    await until(() =>
      expect(autoSwitch().getAttribute("aria-checked")).toBe("false"),
    );
    expect((await api.settings()).globalAuto).toBe(false);
  });

  test("a change the Studio refuses is said, and the switch stays", async () => {
    await render(
      {
        ...api,
        updateSettings: () => Promise.reject(new Error("no answer")),
      },
      "/channels",
    );
    await until(() => expect(autoSwitch().disabled).toBe(false));
    await click(autoSwitch());
    await until(() => expect(alert()).toContain("Global auto did not change"));
    expect(alert()).toContain("no answer");
    expect(autoSwitch().getAttribute("aria-checked")).toBe("false");
  });

  test("says when the setting cannot be read", async () => {
    await render(
      { ...api, settings: () => Promise.reject(new Error("no answer")) },
      "/channels",
    );
    await until(() => expect(text()).toContain("Not available"));
    expect(autoSwitch().disabled).toBe(true);
  });
});

describe("command palette", () => {
  test("⌘K lists every page, the main actions, the channels and recent videos", async () => {
    await render(api, "/channels");
    await openPalette();
    await until(() => expect(options()).toContain("Git rebase"));
    await until(() => expect(options()).toContain("Dev Shorts"));
    await until(() => expect(options()).toContain("Turn global auto on"));
    expect(options()).toEqual(
      expect.arrayContaining([
        "New video",
        "New channel",
        "Use the light theme",
        ...PAGES.map((p) => p.label),
      ]),
    );
    expect(document.activeElement).toBe(search());
  });

  test("the arrows choose, Enter opens, and typing filters", async () => {
    await render(api, "/channels");
    await click(document.querySelector(".search-trigger"));
    await until(() => expect(options()).toContain("Git rebase"));
    expect(picked()).toBe("New video");
    await press("ArrowDown");
    expect(picked()).toBe("New channel");
    await press("ArrowUp");
    await press("ArrowUp");
    expect(picked()).toBe(options().at(-1));
    await type(search(), "go lib");
    expect(options()).toEqual(["Library"]);
    await press("Enter");
    await until(() => expect(heading()).toBe("Library"));
    expect(dialog()).toBeNull();
  });

  test("opens a channel and a video by name, and says when nothing matches", async () => {
    await render(api, "/settings");
    await openPalette();
    await until(() => expect(options()).toContain("Dev Shorts"));
    await type(search(), "dev-shorts");
    await press("Enter");
    await until(() => expect(heading()).toBe("Dev Shorts"));
    await openPalette();
    await type(search(), "git rebase");
    await until(() =>
      expect(options()).toEqual([
        "Git rebase",
        "Every video with “git rebase”",
      ]),
    );
    await click(document.querySelector('[role="option"]'));
    await until(() => expect(location()).toMatch(/^\/videos\/[0-9a-f-]{36}$/));
    await openPalette();
    await type(search(), "zzz");
    expect(text()).toContain("Nothing found for “zzz”.");
    await press("Enter");
    expect(dialog()).toBeTruthy();
  });

  test("runs the actions: new video, new channel, global auto and the themes", async () => {
    const run = async (command: string) => {
      await openPalette();
      await until(() => expect(options()).toContain(command));
      await type(search(), command);
      await press("Enter");
    };
    await render(api, `/channels/${seed.devShorts.id}`);
    await run("New video");
    // It starts with the channel you were on.
    await until(() =>
      expect(
        dialog()!.querySelector<HTMLSelectElement>('[name="channel"]')!.value,
      ).toBe(seed.devShorts.id),
    );
    // ⌘K does not open over a dialog.
    await openPalette();
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    await click(button("Cancel"));
    await run("Turn global auto on");
    await until(() => expect(text()).toContain("Global auto is on"));
    await run("Turn global auto off");
    await until(() => expect(text()).toContain("Global auto is off"));
    await run("Use the light theme");
    expect(document.documentElement.dataset.theme).toBe("light");
    await run("Use the Mac's theme");
    expect(themeChoice()).toBe("system");
    await run("New channel");
    await until(() => expect(dialog()?.textContent).toMatch(/^New channel/));
  });
});

describe("dialogs", () => {
  test("keep the focus inside, close on Escape and give the focus back", async () => {
    await render(api, "/channels");
    const opener =
      document.querySelector<HTMLButtonElement>(".search-trigger")!;
    opener.focus();
    await click(button("New video"));
    const inside = [
      ...dialog()!.querySelectorAll<HTMLElement>(
        "select, textarea, input, button:not([disabled])",
      ),
    ];
    expect(document.activeElement).toBe(inside[0]);
    await press("Tab", { shiftKey: true });
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(inside[0]);
    await press("Tab");
    expect(document.activeElement).toBe(inside[0]);
    await press("Escape");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  test("a click outside closes the palette, not a form with typed text", async () => {
    const outside = () => {
      document
        .querySelector(".overlay")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    };
    await render(api, "/channels");
    await openPalette();
    outside();
    await until(() => expect(dialog()).toBeNull());
    await click(button("New video"));
    outside();
    await press("a");
    expect(dialog()).toBeTruthy();
  });
});

describe("themes", () => {
  test("the button switches the theme, and the choice is kept", async () => {
    await render(api, "/channels");
    await click(button("Light theme"));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(themeChoice()).toBe("light");
    await click(button("Dark theme"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    setTheme("system");
    expect(themeChoice()).toBe("system");
  });

  test("follows the Mac until the owner chooses", () => {
    let change = () => {};
    const media = {
      matches: true,
      addEventListener: (_: string, listener: () => void) => {
        change = listener;
      },
    };
    vi.stubGlobal("matchMedia", () => media);
    startTheme();
    expect(document.documentElement.dataset.theme).toBe("light");
    media.matches = false;
    change();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  test("still switches when the browser blocks storage", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", {
      getItem: blocked,
      setItem: blocked,
      removeItem: blocked,
    });
    setTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("states", () => {
  test("a page that could not load can be tried again", async () => {
    let up = false;
    await render(
      {
        ...api,
        channels: (o) =>
          up ? api.channels(o) : Promise.reject(new Error("down")),
      },
      "/channels",
    );
    await until(() =>
      expect(alert()).toBe("Could not load: the Studio did not answer"),
    );
    up = true;
    await click(button("Try again"));
    await until(() =>
      expect(document.querySelector(".channel-card")).toBeTruthy(),
    );
    expect(alert()).toBeUndefined();
  });

  test("a page that breaks keeps the menu", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await render(
      {
        ...api,
        exportUrl: () => {
          throw new Error("broken");
        },
      },
      `/channels/${seed.devShorts.id}`,
    );
    await until(() => expect(heading()).toBe("This page stopped working"));
    expect(alert()).toBe("broken");
    await click(link("Settings"));
    await until(() => expect(heading()).toBe("Settings"));
    quiet.mockRestore();
  });
});
