// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { act } from "react";
import { createRoot } from "react-dom/client";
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
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { PAGES } from "../../src/web/pages.js";
import { FOLDS, PHONE } from "../../src/web/phone.js";
import { named } from "../../src/web/phone-media.js";
import { Sheet } from "../../src/web/sheet.js";
import { setTheme, themeChoice } from "../../src/web/theme.js";
import { seedCatalog } from "../helpers/catalog.js";
import { freshDatabase } from "../helpers/db.js";
import {
  button,
  cleanup,
  click,
  dialog,
  heading,
  location,
  press,
  render,
  text,
  until,
} from "./harness.js";

// V12-83 in the browser (PRD FR-UI-12): the frame on a phone. What needs a
// real layout (sizes, sideways scroll) is measured by test/phone/check.ts.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let queue: JobQueue;
let api: StudioApi;

/** Tells the page that the window became as wide as a phone, or a computer. */
let turn: (phone: boolean) => void;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  // The page of a video reads its jobs.
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(fresh.database.db, queue);
  await jobs.start();
  app = buildServer({ db: fresh.database.db, jobs });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  await seedCatalog(fresh.database.db);
}, 60_000);
beforeEach(() => {
  let phone = true;
  const listeners = new Set<() => void>();
  turn = (to) => {
    phone = to;
    for (const listener of listeners) listener();
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE && phone,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  }));
  setTheme("system");
});
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const bar = () => document.querySelector(".phone-bar");
const inBar = (to: string) => bar()!.querySelector(`a[href="${to}"]`);
const inMore = (to: string) => document.querySelector(`.more a[href="${to}"]`);
const overlay = () => document.querySelector(".overlay");

test("the CSS and the hook mean the same phone", () => {
  const folder = join(import.meta.dirname, "../../src/web/phone");
  const index = readFileSync(join(folder, "index.css"), "utf8");
  const imports = [...index.matchAll(/@import "\.\/(.+)" (.+);/g)];
  expect(imports.map(([, file, query]) => [file, query])).toEqual(
    imports.map(([, file]) => [
      file,
      file === "sideways.css" ? "(--sideways)" : "(--phone)",
    ]),
  );
  expect(named("(--phone) and (height < 500px)")).toBe(
    `${PHONE} and (height < 500px)`,
  );
  expect(named("(--folds)")).toBe(FOLDS);
  expect(() => named("(--fone)")).toThrow();
  // Every file of the folder is in, so none can reach the computer layout.
  expect(imports.map(([, file]) => file).sort()).toEqual(
    readdirSync(folder)
      .filter((f) => f !== "index.css")
      .sort(),
  );
  // No other style sheet says for itself what a phone is.
  const web = join(folder, "..");
  for (const file of readdirSync(web, { recursive: true }).map(String)) {
    if (!file.endsWith(".css")) continue;
    const css = readFileSync(join(web, file), "utf8");
    expect(
      css.match(/@media[^{]*(?:76[78]|device-|pointer: coarse\) and)[^{]*/g) ??
        [],
      file,
    ).toEqual(file.endsWith("sideways.css") ? ["@media (width < 768px) "] : []);
  }
});

describe("the bottom bar", () => {
  test("has the owner's order, and New opens the form", async () => {
    await render(api, "/inbox");
    expect([...bar()!.children].map((e) => e.lastChild!.textContent)).toEqual([
      "Inbox",
      "Autopilot",
      "New",
      "Calendar",
      "More",
    ]);
    await click(bar()!.querySelector(".new"));
    expect(dialog()?.textContent).toMatch(/^New video/);
  });

  test("reaches every page, and each one is left again", async () => {
    await render(api, "/inbox");
    for (const { to, label } of PAGES) {
      const direct = inBar(to);
      if (direct) await click(direct);
      else {
        await click(inBar("/more"));
        await until(() => expect(inMore(to), label).toBeTruthy());
        await click(inMore(to));
      }
      await until(() => expect(location()).toMatch(new RegExp(`^${to}`)));
      expect(bar(), label).toBeTruthy();
      expect(bar()!.querySelector("[aria-current]")!.getAttribute("href")).toBe(
        direct ? to : "/more",
      );
      if (direct) {
        expect(button("Back"), label).toBeUndefined();
        continue;
      }
      // Also from Avatars, which opens its first one by itself.
      await until(() => expect(heading()).toBeTruthy());
      await click(button("Back"));
      await until(() => expect(location()).toBe("/more"));
    }
  });

  test("is hidden on a video, and back leads to where one came from", async () => {
    const [video] = await api.videos();
    const page = await render(api, "/videos?show=all&sort=oldest");
    const from = location();
    for (const step of ["topic", "research"])
      await act(async () =>
        page.history.push(`/videos/${video!.id}?step=${step}`),
      );
    await until(() => expect(heading()).toBe(video!.title));
    expect(bar()).toBeNull();
    // Past both steps, and with the list's own filter.
    await click(button("Back"));
    await until(() => expect(location()).toBe(from));
    expect(bar()).toBeTruthy();
  });

  test("a video opened by a link goes back to the videos", async () => {
    const [video] = await api.videos();
    await render(api, `/videos/${video!.id}`);
    await until(() => expect(heading()).toBe(video!.title));
    expect(document.querySelector(".phone-top b")!.textContent).toBe(
      video!.title,
    );
    await click(button("Back"));
    await until(() => expect(location()).toBe("/videos"));
  });
});

test("More has the search, the theme, the worker and help", async () => {
  await render(api, "/more");
  await click(button("Light"));
  expect(themeChoice()).toBe("light");
  await click(button("As the phone"));
  expect(themeChoice()).toBe("system");
  expect(document.querySelector('.more [role="switch"]')).toBeNull();
  await until(() => expect(text()).toContain("No worker yet"));
  expect(inMore("/help")).toBeTruthy();

  await click(document.querySelector(".more-search"));
  // Typing starts at once; no command about keys or the menu, and a way out.
  expect(document.activeElement?.getAttribute("role")).toBe("combobox");
  expect(dialog()!.textContent).not.toContain("Keyboard shortcuts");
  expect(dialog()!.textContent).not.toContain("Collapse the menu");
  await click(dialog()!.querySelector('[aria-label="Close"]'));
  expect(dialog()).toBeNull();
});

test("a page that loads has a phone's own shape", async () => {
  // Nothing answers until the page was looked at.
  let stop: () => void;
  let stopped: Promise<never>;
  const slow = new Proxy(api, { get: () => () => stopped });
  const id = "0199a000-0000-7000-8000-000000000000";
  for (const [path, looksLike] of [
    ["/inbox", ".inbox-phone .next"],
    ["/videos", ".search-row + .views + .grid-v"],
    ["/calendar", ".cal-day"],
    [`/channels/${id}`, ".tabs > :nth-child(12)"],
    [`/videos/${id}`, ".sk-steps + .stage-body + .phone-gate"],
    [`/videos/${id}?step=preview`, ".stage-body > .phone-film"],
    ["/topics", ".topic > .actions"],
    ["/voices", ".sk-rail + .lab-title"],
    ["/avatars", ".avatar-screen"],
  ] as const) {
    stopped = new Promise((_, reject) => {
      stop = () => reject(new Error("stopped"));
    });
    await render(slow, path);
    await until(() =>
      expect(
        document.querySelector(`main .skeleton ${looksLike}`),
        path,
      ).toBeTruthy(),
    );
    expect(document.querySelector(".skeleton :is(aside, .toolbar)")).toBeNull();
    stop!();
    await cleanup();
  }
});

test("a computer keeps its layout, also when the window changes", async () => {
  turn(false);
  await render(api, "/more");
  await until(() => expect(location()).toBe("/inbox"));
  const parts = () =>
    [".sidebar", ".topbar", ".phone-top", ".phone-bar"].filter((s) =>
      document.querySelector(s),
    );
  expect(parts()).toEqual([".sidebar", ".topbar"]);
  await act(async () => turn(true));
  expect(parts()).toEqual([".phone-top", ".phone-bar"]);
});

test("the tour points at the phone's menu", async () => {
  await render(api, "/help");
  await until(() => expect(button("Take the tour")).toBeTruthy());
  await click(button("Take the tour"));
  await until(() => expect(location()).toBe("/inbox"));
  const title = () => document.querySelector("#tour")!.textContent;
  const seen = [title()];
  while (button("Next")) {
    await click(button("Next"));
    seen.push(title());
    await until(() =>
      expect(document.querySelector(".tour-hole"), title()!).toBeTruthy(),
    );
  }
  expect(seen.slice(0, 6)).toEqual([
    "The Inbox",
    "The Autopilot",
    "New video",
    "The calendar",
    "Notifications",
    "More",
  ]);
  expect(new Set(seen).size).toBe(13);
  expect(location()).toBe("/more");
  await click(button("Done"));
});

describe("the sheet", () => {
  async function open(light?: boolean) {
    const close = vi.fn();
    const box = document.createElement("div");
    const opener = document.createElement("button");
    document.body.append(opener, box);
    opener.focus();
    const root = createRoot(box);
    await act(async () =>
      root.render(
        <Sheet
          title="Change..."
          onClose={close}
          {...(light === undefined ? {} : { light })}
          actions={<button type="button">Send</button>}
        >
          <textarea data-autofocus />
        </Sheet>,
      ),
    );
    return {
      close,
      box,
      end: () => {
        act(() => root.unmount());
        expect(document.activeElement).toBe(opener);
        box.remove();
        opener.remove();
      },
    };
  }
  const touch = async (at: Element, type: string, clientY: number) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, {
      touches: [{ clientY }],
      changedTouches: [{ clientY }],
    });
    await act(async () => void at.dispatchEvent(event));
  };

  test("is named, keeps the focus, and gives it back", async () => {
    const { box, close, end } = await open();
    const sheet = box.querySelector<HTMLElement>('[role="dialog"]')!;
    const name = document.getElementById(
      sheet.getAttribute("aria-labelledby")!,
    );
    expect(name!.textContent).toBe("Change...");
    // Not on the text field: that would open the keyboard over the sheet.
    expect(document.activeElement).toBe(sheet);
    await press("Tab", { shiftKey: true });
    expect(document.activeElement!.textContent).toBe("Send");
    await press("Tab");
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Close");
    await press("Escape");
    expect(close).toHaveBeenCalledTimes(1);
    await click(sheet.querySelector('[aria-label="Close"]'));
    expect(close).toHaveBeenCalledTimes(2);
    // Closed, the focus is back on what opened it (checked in `end`).
    end();
  });

  test("closes on a tap outside, unless that would lose what was typed", async () => {
    const first = await open();
    await click(first.box.querySelector("textarea"));
    expect(first.close).not.toHaveBeenCalled();
    await click(overlay());
    expect(first.close).toHaveBeenCalledTimes(1);
    first.end();
    const form = await open(false);
    await click(overlay());
    expect(form.close).not.toHaveBeenCalled();
    form.end();
  });

  test("closes when a finger pulls it down by its title", async () => {
    const { box, close, end } = await open();
    const sheet = box.querySelector<HTMLElement>(".sheet")!;
    const title = box.querySelector("h2")!;
    await touch(title, "touchstart", 100);
    await touch(title, "touchmove", 140);
    expect(sheet.style.transform).toBe("translateY(40px)");
    await touch(title, "touchend", 140);
    expect(sheet.style.transform).toBe("");
    // The content scrolls: a pull there is no pull of the sheet.
    await touch(box.querySelector("textarea")!, "touchstart", 100);
    await touch(box.querySelector("textarea")!, "touchend", 300);
    await touch(title, "touchstart", 100);
    await touch(title, "touchcancel", 300);
    expect(close).not.toHaveBeenCalled();
    await touch(title, "touchstart", 100);
    await touch(title, "touchend", 200);
    expect(close).toHaveBeenCalledTimes(1);
    end();
  });
});
