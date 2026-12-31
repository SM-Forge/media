import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { check, chrome, openStudio, there } from "../phone/browser.js";
import { fillHard, NOW } from "./fill-hard.js";

// #481: every page, with hard content, in the windows people have: phones, one
// of them on its side, tablets and computers, also low ones. known.json has the
// faults of today; it can only get shorter:
//
//   LAYOUT_WRITE=1 CHROME=<path> npx vitest run --project studio layout.test
//
// makes it anew, after a repair and never to let a new fault through. With
// LAYOUT_HOLD=<file> this Studio stays open until that file is deleted: it has
// what check.ts needs to look at one page, again and again.

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const SIZES = [
  ...["360x640", "390x844", "844x390"],
  ...["768x1024", "1024x768", "1180x820"],
  ...["1280x720", "1366x650", "1440x900", "1920x1080"],
];

/** `view` says nothing to the page: it gives the grid lines of its own on the list. */
const GRID = ["/videos?view=grid", "/videos?view=grid&show=in_progress"];

let studio: Awaited<ReturnType<typeof openStudio>>;
let pages: string[];
let byHand: string;

beforeAll(async () => {
  if (!chrome) return;
  studio = await openStudio(async (lab) => {
    ({ pages, byHand } = await fillHard(lab));
  });
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await studio?.close();
});

there(
  "the check finds each fault of the guide, and none where it is right",
  { timeout: 60_000 },
  async () => {
    const { said, code } = await check(
      ...["--guide", file("../../../../docs/design-guide.html")],
      ...["--sizes", "360,768,1440", "--themes", "dark"],
    );
    expect(said.match(/✓/g), said).toHaveLength(72);
    expect(code, said).toBe(0);
  },
);

there(
  "no page has a fault that is not known, in any window",
  { timeout: 240_000 },
  async () => {
    const look = (...what: string[]) =>
      studio.look(
        ...what,
        ...["--now", NOW, "--themes", "dark", "--only", "sideways,layout"],
        ...["--known", file("known.json")],
        ...(process.env.LAYOUT_WRITE ? ["--write"] : []),
      );
    const all = await look(
      ...["--also", pages.join(","), "--sizes", SIZES.join(",")],
    );
    // The browser remembers the grid, no address opens it. A phone has only that.
    const grid = await look(
      ...["--pages", GRID.join(","), "--sizes", SIZES.slice(2).join(",")],
      ...["--tap", '[aria-label="Layout"] button:last-child'],
    );
    if (process.env.LAYOUT_WRITE) return;
    const said = all.said + grid.said;
    // Every page was opened: also each one that is on the list.
    const looks = [...said.matchAll(/^[✓✗] (\/\S*) \d+x\d+ dark$/gm)];
    expect(looks).toHaveLength(
      62 * SIZES.length + GRID.length * (SIZES.length - 2),
    );
    const opened = new Set(
      looks.map(([, page]) =>
        page!.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id"),
      ),
    );
    const known = JSON.parse(
      readFileSync(file("known.json"), "utf8"),
    ) as object;
    expect(
      Object.keys(known).filter((page) => page !== "menu" && !opened.has(page)),
    ).toEqual([]);
    const wrong = said.split("\n").filter((line) => !line.startsWith("✓"));
    expect([all.code, grid.code], wrong.join("\n")).toEqual([0, 0]);
  },
);

there(
  "a post by hand on a phone: each button is whole, and as large as a finger",
  { timeout: 60_000 },
  async () => {
    const { said, code } = await studio.look(
      ...["--pages", byHand, "--sizes", "360x640,390x844", "--now", NOW],
      ...["--themes", "dark", "--only", "sideways,layout,small"],
    );
    expect(said.match(/✓/g), said).toHaveLength(2);
    expect(code, said).toBe(0);
  },
);

test.runIf(process.env.LAYOUT_HOLD)(
  "it stays open for whoever repairs a page",
  { timeout: 7_200_000 },
  async () => {
    const hold = process.env.LAYOUT_HOLD!;
    const args = [...studio.args, "--now", NOW];
    writeFileSync(hold, JSON.stringify({ args, pages, byHand }, null, 2));
    while (existsSync(hold)) await new Promise((r) => setTimeout(r, 500));
  },
);
