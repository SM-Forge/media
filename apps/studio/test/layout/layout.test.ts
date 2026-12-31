import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { channel, step, video } from "../../src/db/schema.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import {
  check,
  chrome,
  openStudio,
  there,
  type Lab,
} from "../phone/browser.js";
import { fillHard, fillWeek, LONG_NAME, NOW } from "./fill-hard.js";
import { fillStates } from "./fill-states.js";

// #481: every page, with hard content, in the windows people have: phones, also
// on their side, tablets and computers, also low ones. known.json has the
// faults of today; it can only get shorter:
//
//   LAYOUT_WRITE=1 CHROME=<path> npx vitest run --project studio layout.test
//
// makes it anew, after a repair and never to let a new fault through. With
// LAYOUT_HOLD=<file> this Studio stays open until that file is deleted: it has
// what check.ts needs to look at one page, again and again.

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const PHONES = ["360x640", "390x844", "844x390", "667x375"];
const COMPUTERS = [
  ...["768x1024", "1024x768", "1180x820", "844x390@mouse"],
  ...["1280x720", "1366x650", "1440x900", "1920x1080"],
];
const SIZES = [...PHONES, ...COMPUTERS];

/** `view` says nothing to the page: it gives the grid lines of its own on the list. */
const GRID = ["/videos?view=grid", "/videos?view=grid&show=in_progress"];

// #488. What no finding says: a short word of ours or a number (#524) broken
// over two lines, and a title that is cut and has the rest of it nowhere, or leaves the phone's
// bar. A scene opens under a finger.
const WORDS_HOLD = String.raw`(() => {
  const seen = [...document.querySelectorAll("#root *")].filter(
    (e) => e.checkVisibility() && !e.closest("[aria-hidden=true], .screen, .scene-still, svg, .sr-only, .rail-closed h1"),
  );
  const range = document.createRange();
  const broken = (n) =>
    [...n.data.matchAll(/(?<=^|[\s“"(])(\p{L}{2,12}|\d+([.,]\d+)*%?)(?=$|[\s.,:;…”")])/gu)].filter((m) => {
      range.setStart(n, m.index);
      range.setEnd(n, m.index + m[0].length);
      return new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top / 4))).size > 1;
    });
  const texts = (e) => [...e.childNodes].filter((n) => n.nodeType === 3);
  const title = (e) => getComputedStyle(e).webkitLineClamp !== "none";
  const words = seen.filter((e) => !title(e)).flatMap(texts).flatMap(broken).map(([word]) => word);
  const titles = seen.every(
    // Without any room, "gone" says it.
    (e) => !title(e) || e.clientWidth < 24 || e.scrollHeight <= e.clientHeight + 3 ||
      e.closest("[title], summary"),
  );
  const bar = [...document.querySelectorAll(".phone-top > *")].every((e) => e.getBoundingClientRect().top >= 0);
  return words.length ? "in pieces: " + words.join(", ") : titles && bar;
})()`;

let studio: Awaited<ReturnType<typeof openStudio>>;
let pages: string[];
let byHand: string;
let topic: string;
let voices: string[];
let voice: string;
let lab: Lab;

beforeAll(async () => {
  if (!chrome) return;
  studio = await openStudio(async (made) => {
    lab = made;
    ({ pages, byHand, topic, voices } = await fillHard(lab));
    voice = `/voices/${(await lab.api.voices())[0]!.id}`;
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
  { timeout: 420_000 },
  async () => {
    const look = (...what: string[]) =>
      studio.look(
        ...what,
        ...["--now", NOW, "--themes", "dark", "--only", "sideways,layout"],
        ...["--known", file("known.json"), "--holds", WORDS_HOLD],
        ...(process.env.LAYOUT_WRITE ? ["--write"] : []),
      );
    const all = await look(
      ...["--also", pages.join(","), "--sizes", SIZES.join(",")],
    );
    // The browser remembers the grid, no address opens it. A phone has only that.
    const grid = await look(
      ...["--pages", GRID.join(","), "--sizes", COMPUTERS.join(",")],
      ...["--tap", '[aria-label="Layout"] button:last-child'],
    );
    if (process.env.LAYOUT_WRITE) return;
    const said = all.said + grid.said;
    // Every page was opened: also each one that is on the list.
    const looks = [
      ...said.matchAll(/^[✓✗] (\/\S*) \d+x\d+(?:@mouse)? dark$/gm),
    ];
    expect(looks).toHaveLength(
      63 * SIZES.length + GRID.length * COMPUTERS.length,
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

// #500. A phone is a phone however it is held; a low window is not one.
there(
  "a phone on its side keeps the phone's page and leaves room to read; a tablet and a low window keep theirs",
  { timeout: 60_000 },
  async () => {
    const steps = pages.filter((p) => /[?]step=/.test(p));
    const script = steps.find((p) => p.endsWith("step=script"))!;
    const look = (page: string, sizes: string, holds: string, tap = "") =>
      studio.look(
        ...["--pages", page, "--sizes", sizes, "--holds", holds],
        ...["--themes", "dark", "--now", NOW, "--only", "holds"],
        ...(tap ? ["--tap", tap] : []),
      );
    const said = await Promise.all([
      // The banner of the sample goes when the owner removes it.
      look(
        script,
        "844x390,667x375",
        `(() => {
          const high = (e) => document.querySelector(e)?.getBoundingClientRect().height ?? 0;
          return !document.querySelector(".sidebar") && !!document.querySelector(".phone-top .phone-steps") &&
            high(".stage-body") + high(".sample-banner") >= 260;
        })()`,
      ),
      // Its keyboard leaves about 170 px: the box still has a field in sight.
      look(
        "/inbox",
        "844x170,667x170",
        boxStays("body.clientHeight >= 60"),
        ".phone-bar .new",
      ),
      studio.look(
        ...["--pages", [...steps, "/inbox", "/videos", "/calendar"].join(",")],
        ...["--sizes", "844x390", "--themes", "dark", "--now", NOW],
        ...["--only", "small,zooms,tiny"],
      ),
      studio.look(
        ...["--pages", script, "--themes", "dark", "--only", "holds"],
        ...["--sizes", "844x390@mouse,1024x768@tablet,1024x400@tablet"],
        ...["--holds", `!!document.querySelector(".sidebar")`],
        ...["--now", NOW],
      ),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(7 + steps.length + 3);
    expect(new Set(said.map((s) => s.code)), all).toEqual(new Set([0]));
  },
);

there(
  "turning a phone keeps the words that are typed, the open box and the place",
  { timeout: 60_000 },
  async () => {
    const step = (kind: string) =>
      pages.find((p) => p.endsWith(`step=${kind}`))!;
    const typed = `[...document.querySelectorAll(".modal textarea")].some((e) => e.value === "half a sentence")`;
    // What is at the top before the turn; its first line may be above it.
    const top = (part: string, far: number) => `(() => {
      window.part = document.querySelector("${part}");
      // An iPhone does not keep the place by itself, as Chrome would.
      part.style.overflowAnchor = "none";
      part.scrollTop = ${far};
      const { left, top, width } = part.getBoundingClientRect();
      const it = document.elementFromPoint(left + width / 4, top + 72);
      window.first = it.closest("li") ?? it;
    })()`;
    const same = `(() => {
      const [part, it] = [window.part, window.first].map((e) => e.getBoundingClientRect());
      // Upright a page can end before that comes to the top.
      const end = window.part.scrollTop + window.part.clientHeight >= window.part.scrollHeight - 2;
      return (it.top <= part.top + 80 || (end && it.bottom <= part.bottom)) && it.bottom >= part.top + 60;
    })()`;
    const turn = (page: string, how: string[]) =>
      ["390x844", "844x390"].map((size, i, both) =>
        studio.look(
          ...["--pages", page, "--sizes", size, "--turn", both[1 - i]!],
          ...["--themes", "dark", "--now", NOW, "--only", "holds", ...how],
        ),
      );
    const said = [
      ...(await Promise.all([
        ...turn(step("preview"), [
          "--tap",
          "[aria-label^=Comments],.comment-new,.modal textarea:=half a sentence",
          // The same film, so one that plays goes on.
          ...["--before", `window.film = document.querySelector(".screen")`],
          ...["--holds", `${typed} && window.film.isConnected`],
        ]),
        ...turn("/inbox", [
          ...["--tap", ".phone-bar .new,.modal textarea:=half a sentence"],
          ...["--holds", typed],
        ]),
      ])),
      ...(await Promise.all([
        ...turn("/videos", ["--before", top("main", 1500), "--holds", same]),
        ...turn(step("storyboard"), [
          ...["--before", top(".stage-body", 420), "--holds", same],
        ]),
      ])),
    ];
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(8);
  },
);

there(
  "a page that loads has the shape of a phone's page",
  { timeout: 60_000 },
  async () => {
    // One page of each shape in skeleton.tsx.
    const each = [
      ..."/inbox /videos /calendar /topics /activity /channels /settings".split(
        " ",
      ),
      ...["/library?kind=font", "/voices", "/voices/blind-test", "/avatars"],
      ...["tab=voice", "step=script", "step=preview", "/yes"].map((end) =>
        pages.find((p) => p.endsWith(end))!,
      ),
      pages.find((p) => p.startsWith("/posts/"))!,
    ];
    const { said, code } = await studio.look(
      ...["--loading", "--pages", each.join(","), "--now", NOW],
      ...["--sizes", "390x844,844x390", "--themes", "dark"],
      ...["--only", "sideways,layout,holds"],
      // As wide as the page that comes, and without a computer's panels.
      "--holds",
      `!!document.querySelector("main .skeleton") && [...document.querySelectorAll("main .skeleton")].every((e) => {
        const wide = document.querySelector("main").clientWidth;
        return [...e.lastElementChild.children].some((c) => c.getBoundingClientRect().width >= wide * 0.75) &&
          ![...e.querySelectorAll(".rail:not(.sk-rail), .details")].some((c) => c.checkVisibility());
      })`,
    );
    expect(said.match(/✓/g), said).toHaveLength(each.length * 2);
    expect(code, said).toBe(0);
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

// #487. What no finding says: words can be read and still be too narrow, and
// two things that belong together can stand apart.
there(
  "text beside a button keeps 240 px, and a score stands beside its title",
  { timeout: 60_000 },
  async () => {
    const channel = pages.find((p) => p.startsWith("/channels/"))!;
    const holds = `(() => {
      const at = (e) => e.getBoundingClientRect();
      const texts = ".page-head-text, .setting > div:not(.segmented), .help-words dd";
      const score = document.querySelector(".page-head > .score");
      const title = document.querySelector(".page-head h1");
      // A switch or a status is small enough to stay beside them.
      return [...document.querySelectorAll(texts)].every(
        (e) => at(e).width >= 240 || e.parentElement.querySelector(":scope > :is(.switch, .status)"),
      ) && (!score || (at(title).left - at(score).right <= 16 && at(title).top < at(score).bottom));
    })()`;
    const { said, code } = await studio.look(
      ...["--pages", ["/settings", "/help", topic, channel].join(",")],
      ...["--sizes", "360,390,768,1024,1440", "--themes", "dark"],
      ...["--now", NOW, "--only", "holds", "--holds", holds],
    );
    expect(said.match(/✓/g), said).toHaveLength(20);
    expect(code, said).toBe(0);
  },
);

// #497. No finding says that Approve stands alone, or that it can be pressed
// while a panel hides what it approves.
there(
  "a video's step keeps its room, its buttons and its film; a panel over it covers Approve too",
  { timeout: 60_000 },
  async () => {
    const steps = pages.filter((p) => /[?]step=/.test(p));
    const film = steps.filter((p) => /=(preview|final)$/.test(p));
    const free = `(e) => {
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
    }`;
    const heads = `["Steps", "Details"].every((name) => free(document.querySelector('.stage-head [aria-label="' + name + '"]')))`;
    const whole = `(() => {
      const free = ${free}, at = (e) => e.getBoundingClientRect();
      const body = at(document.querySelector(".stage-body"));
      const gate = [...document.querySelectorAll(".gatebar .btn")];
      const main = gate.find((b) => b.matches(".primary"));
      const beside = document.querySelector(".player-wrap > :last-child");
      return body.width >= 470 && body.height >= 300 && gate.every(free) && ${heads} &&
        (!main || gate.some((b) => b !== main && Math.abs(at(b).top - at(main).top) < 2)) &&
        (!beside || (at(beside).width >= 200 && at(beside).right <= body.right &&
          at(beside).left >= at(document.querySelector(".monitor")).right));
    })()`;
    const covered = `(() => {
      const free = ${free};
      return !!document.querySelector(".overlay.panel") && ${heads} &&
        ![...document.querySelectorAll(".gatebar .btn")].some(free);
    })()`;
    const look = (which: string[], sizes: string, holds: string, tap = "") =>
      studio.look(
        ...["--pages", which.join(","), "--sizes", sizes, "--themes", "dark"],
        ...["--now", NOW, "--only", `holds${tap && ",sideways,layout"}`],
        ...["--holds", holds, ...(tap ? ["--tap", tap] : [])],
      );
    const said = [
      await look(steps, "768x1024,1024x768,1280x720,1366x1024", whole),
      ...(await Promise.all(
        ["Steps", "Details"].map((name) =>
          look(film, "768x1024,1024x768", covered, `[aria-label=${name}].btn`),
        ),
      )),
    ];
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(steps.length * 4 + 8);
    expect(steps).toHaveLength(10);
  },
);

// #498. No finding says that what a voice is made with is off the page, that a
// panel hides the avatar it changes, or that a sentence is cut.
there(
  "a tablet has the parts of Voices and Avatars in sight, and a blind test shows whole sentences and names",
  { timeout: 60_000 },
  async () => {
    const avatar = pages.find((p) => p.startsWith("/avatars/"))!;
    const at = "const at = (e) => e.getBoundingClientRect();";
    const whole = `(e) => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1`;
    const look = (which: string, sizes: string, holds: string, tap = "") =>
      studio.look(
        ...["--pages", which, "--sizes", sizes, "--themes", "dark"],
        ...["--now", NOW, "--holds", `(() => { ${at} ${holds} })()`],
        ...["--only", `holds${tap && ",sideways,layout"}`],
        ...["--known", file("known.json"), ...(tap ? ["--tap", tap] : [])],
      );
    const said = await Promise.all([
      look(
        "/voices/new,/voices/new?from=clone",
        "768x1024,1024x768,1180x820",
        `const body = at(document.querySelector(".stage-body"));
        return body.width >= 470 && !document.querySelector(".overlay") &&
          [".stage-head .primary", ".stage-body textarea", ".stage-body [name=warmth]", ".stage-body [name=speed]"].every((one) => {
            const box = at(document.querySelector(one));
            return box.width > 90 && box.left >= body.left && box.right <= body.right;
          });`,
      ),
      look(
        avatar,
        "768x1024,1024x768",
        `const screen = at(document.querySelector(".avatar-screen"));
        const ratio = screen.width / screen.height;
        return screen.width >= 160 && ratio > 1 && ratio < 1.3 &&
          screen.right <= at(document.querySelector(".overlay.panel > .modal")).left;`,
        "[aria-label=Look].btn",
      ),
      ...["More settings", "Your voices"].map((name) =>
        look(
          "/voices/new",
          "768x1024",
          `return at(document.querySelector(".overlay.panel > .modal")).width === 320;`,
          `[aria-label="${name}"].btn`,
        ),
      ),
      look(
        "/voices/blind-test",
        "360,390,768,1440",
        `const menu = document.querySelector("[name=moreVoices]");
        menu.options[1].text = "${LONG_NAME} ".repeat(3);
        const lines = [...document.querySelectorAll(".blind-lines textarea")];
        return at(menu).right <= at(menu.closest(".card")).right - 12 &&
          lines.length === 4 && lines.every(${whole}) &&
          (innerWidth < 1440 || lines.every((line) => at(line).height < 36));`,
      ),
      look(
        voices[1]!,
        "360,390,768,1440",
        `const names = [...document.querySelectorAll(".blind-who small")];
        return names.length === 2 && names.every((e) =>
          at(e).width >= 200 && at(e).height <= 60 && (${whole})(e));`,
      ),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(18);
    expect(said.map((s) => s.code)).toEqual(said.map(() => 0));
  },
);

// After the look at all pages: these names would be on many of them.
there(
  "a long name stays inside its button: a voice, a saved view",
  { timeout: 60_000 },
  async () => {
    const look = (...args: string[]) =>
      studio.look("--themes", "dark", "--now", NOW, ...args);
    const inside = (
      these: string,
    ) => `[...document.querySelectorAll("${these}")]
      .filter((e) => e.checkVisibility())
      .every((e) => {
        const box = e.parentElement.closest(".card, .views, .page");
        return e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1 &&
          e.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1;
      })`;
    const save = `.view-add,[name=viewName]:=${LONG_NAME},.modal .primary`;
    const said = await Promise.all([
      look(
        ...["--pages", voices.join(","), "--sizes", "390,768,1024,1440"],
        ...["--in", ".page", "--only", "outside,cut,holds"],
        ...["--holds", inside(".page :is(.btn, .choices button, .listen)")],
      ),
      ...[
        ["768,1440", save],
        ["390", `[aria-label=Filters],${save}`],
      ].map(([sizes, tap]) =>
        look(
          ...["--pages", "/videos?q=command", "--sizes", sizes!, "--tap", tap!],
          ...["--in", ".views", "--only", "outside,cut,holds"],
          ...[
            "--holds",
            `!!document.querySelector(".view-mine") && ${inside(".view-mine button")}`,
          ],
        ),
      ),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(11);
    expect(
      said.map((s) => s.code),
      all,
    ).toEqual([0, 0, 0]);
  },
);

// #488. A question, the search and a card are no page of their own.
there(
  "a title of one word is whole in a question and in the search, and no cover cuts a line",
  { timeout: 60_000 },
  async () => {
    const look = (...args: string[]) =>
      studio.look(
        ...["--themes", "dark", "--now", NOW],
        ...["--only", "sideways,outside,cut,halfline,holds", ...args],
      );
    const said = await Promise.all([
      look(
        ...["--pages", `/videos?q=${LONG_NAME}`, "--sizes", "360,768,1440"],
        ...["--tap", ".delete-video", "--holds"],
        `(() => {
          const [box, title] = [document.querySelector(".confirm"), document.querySelector(".confirm h2")];
          return title.textContent.length > 60 &&
            title.getBoundingClientRect().right <= box.getBoundingClientRect().right - 12;
        })()`,
      ),
      look(
        ...["--pages", "/help", "--sizes", "768,1440"],
        ...[
          "--tap",
          `.search-trigger,[role=combobox]:=${LONG_NAME}`,
          "--holds",
        ],
        `[...document.querySelectorAll(".command-it > *")].some((e) => e.textContent.length > 50) &&
          [...document.querySelectorAll(".command-it")].every((row) =>
            [...row.children].every((e) => e.clientHeight <= row.clientHeight))`,
      ),
      look(
        ...["--pages", "/videos", "--sizes", "390x844,844x390,1440x900"],
        ...["--only", "holds", "--holds"],
        // Its lines are as high as its box, so the last one is whole; and a
        // finger, which can't hover, has each title whole.
        `[...document.querySelectorAll(".poster-title")].every((e) => {
          const lines = e.clientHeight / parseFloat(getComputedStyle(e).lineHeight);
          return Math.abs(lines - Math.round(lines)) < 0.15;
        }) && (!matchMedia("(any-pointer: coarse)").matches ||
          [...document.querySelectorAll(".vtitle a, .vcard .cover-link")].every((e) => e.scrollHeight <= e.clientHeight + 3))`,
      ),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(8);
    expect(
      said.map((s) => s.code),
      all,
    ).toEqual([0, 0, 0]);
  },
);

// #489. A box is no page of its own, and no finding knows a refusal. The pages
// here can only read, so whatever is sent is refused.
const BOX = `const at = (e) => e.getBoundingClientRect();
  const free = (e) => {
    const { top, bottom, left, right } = at(e);
    return top >= 0 && bottom <= innerHeight &&
      e.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  };
  const box = [...document.querySelectorAll(".modal")].at(-1);
  const body = box.querySelector(".modal-body");
  const stays = () => ["h2", "[aria-label=Close]", ".modal-foot .btn"]
    .flatMap((part) => [...box.querySelectorAll(part)]).every(free);`;
const boxStays = (first = "true") => `(() => {
  ${BOX}
  if (!(${first}) || box.querySelectorAll(".modal-foot .btn").length < 2) return false;
  return [0, 1e5].every((y) => {
    body.scrollTop = y;
    return stays();
  });
})()`;
const APART = `free(document.querySelector(".toast")) &&
  (at(document.querySelector(".toast")).bottom <= at(box).top || at(document.querySelector(".toast")).top >= at(box).bottom)`;
const REFUSED = `document.activeElement.matches(".refusal[role=alert]") && free(document.activeElement)`;

there(
  "a box keeps its title and buttons, shows why it refused, and no message lies on it",
  { timeout: 60_000 },
  async () => {
    const look = (
      page: string,
      sizes: string,
      tap: string,
      holds: string,
      only = "sideways,cut,flush,holds",
    ) =>
      studio.look(
        ...["--pages", page, "--sizes", sizes, "--tap", tap],
        ...["--themes", "dark", "--now", NOW, "--only", only],
        ...["--holds", holds],
      );
    const newVideo = ".topbar .actions .btn:last-child";
    const channel = pages.find((p) => p.endsWith("tab=videos"))!;
    // Side by side, but not all: each is a browser of its own.
    const said = [
      ...(await Promise.all([
        look(
          "/library?kind=font",
          "390x640,768x600,1366x650",
          ".page-head .actions .btn,.modal .primary",
          boxStays(REFUSED),
        ),
        look(
          "/library?kind=font",
          "768x600,1280x720",
          `${newVideo},.modal .primary`,
          boxStays(REFUSED),
        ),
        look(
          channel,
          "390x640,768x600,1366x650",
          ".page-head .btn.danger",
          boxStays(),
        ),
        look(
          byHand,
          "390x480",
          ".cal-platforms input",
          `(() => { ${BOX} return ${APART} && stays(); })()`,
          "holds",
        ),
      ])),
      ...(await Promise.all([
        look(
          byHand,
          "768x600,1024x600",
          `.cal-platforms input,${newVideo}`,
          boxStays(APART),
        ),
        look(
          "/videos?q=command",
          "768x1024,1440x900",
          ".view-add",
          boxStays(
            `at(box.querySelector("input")).width >= at(box).width - 40`,
          ),
        ),
        look(
          "/topics",
          "390x844,1440x900",
          "section[aria-label='Discovery settings'] .btn",
          // What needs a job or a plan is put there: the room is the CSS's.
          `(() => {
            const gap = (html, above, below) => {
              const it = document.querySelector(".page").appendChild(document.createElement("div"));
              it.innerHTML = html;
              const [a, b] = [above, below].map((e) => it.querySelector(e).getBoundingClientRect());
              it.remove();
              return b.top - a.bottom;
            };
            return !!document.querySelector(".discovery-form") &&
              gap('<div class="modal"><div class="modal-body"><form class="move-form"><p>a</p><i>b</i></form></div></div>', "form p", "i") >= 8 &&
              gap('<section class="plan-step"><h3>a</h3><p>b</p><button class="btn">c</button></section>', "p", "button") >= 8 &&
              gap('<div class="scan-jobs"><div class="job">a</div></div><p style="margin: 0">b</p>', ".job", "p") >= 8 &&
              gap('<section class="files-section"><p>a</p><a>b</a></section>', "p", "a") >= 8;
          })()`,
        ),
        look(
          voice,
          "390x844,1280x720",
          ".details section:last-child .actions .btn",
          boxStays(),
        ),
      ])),
    ];
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(17);
    expect(new Set(said.map((s) => s.code)), all).toEqual(new Set([0]));
  },
);

// #505. Words that break can be whole and still not be readable, a menu says
// nothing about a name it cuts, and a radio button may be as large as a field.
there(
  "a phone shows long names, big numbers and each field of the settings whole",
  { timeout: 60_000 },
  async () => {
    const page = (end: string) => pages.find((p) => p.endsWith(end))!;
    const channel = page("tab=videos").split("?")[0]!;
    const look = (which: string, holds: string, tap = "", sizes = "360,390") =>
      studio.look(
        ...["--pages", which, "--sizes", sizes, "--themes", "dark"],
        ...["--now", NOW, "--only", "sideways,layout,holds"],
        ...["--known", file("known.json"), ...(tap ? ["--tap", tap] : [])],
        "--holds",
        `(() => {
          const at = (e) => e.getBoundingClientRect();
          const all = (these) => [...document.querySelectorAll(these)];
          const line = (e) => {
            const range = document.createRange();
            range.selectNodeContents(e);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top / 8))).size === 1;
          };
          // As wide as its longest name asks.
          const whole = (menu) => {
            const [has, was] = [at(menu).width, menu.style.cssText];
            menu.style.cssText = "flex: none; width: max-content; max-width: none";
            const asks = at(menu).width;
            menu.style.cssText = was;
            return has >= asks - 1;
          };
          ${holds}
        })()`,
      );
    // Side by side, but not all: each is a browser of its own.
    const said = [
      ...(await Promise.all([
        look(
          page("/yes"),
          // A name that cannot break, whatever it is made of.
          `const tag = document.querySelector(".yes-page .page-head-text");
          const name = tag.appendChild(document.createElement("b"));
          name.textContent = "${LONG_NAME}";
          name.style.whiteSpace = "nowrap";
          const { left, right } = at(document.querySelector(".yes-page > .card"));
          name.remove();
          return left >= 12 && right <= innerWidth - 12;`,
        ),
        look(
          page("view=statistics"),
          `const tiles = all(".tile").filter((tile) => tile.querySelector("b:not(.none)"));
          return tiles.length > 0 && tiles.every((tile) => {
            const [number, words] = [tile.querySelector("b"), tile.querySelector("small")];
            number.textContent = "99,999,999";
            const [a, b] = [at(number), at(words)];
            return line(number) && number.scrollWidth <= number.clientWidth &&
              (b.left >= a.right || b.top >= a.bottom) && b.width >= 80;
          });`,
          "",
          // The narrowest computer with four tiles in a row, or two.
          "360,390,1010,1050",
        ),
        look(
          "/settings",
          `const rows = all(".agent-work");
          return rows.length > 5 && rows.every((row) => {
            const [model, effort] = row.querySelectorAll("select");
            return whole(model) && whole(effort) && at(model).top === at(effort).top &&
              at(model).top >= at(row.querySelector("small")).bottom;
          });`,
          "section[aria-label=Models] .segmented button:last-child",
          "360,390,768",
        ),
      ])),
      ...(await Promise.all([
        look(
          `${channel}?tab=basics,${channel}?tab=brand`,
          `const fields = all(".field-pair > .field");
          const style = document.querySelector("[name=captionStyle]");
          return fields.length === 2 && fields.every((e) => at(e).width >= 240) &&
            (!style || whole(style));`,
        ),
        look(
          `${channel}?tab=sources`,
          `const fields = all(".source-list input");
          const tab = document.querySelector(".tabs a[aria-current]");
          return fields.length === 2 && fields.every((e) => at(e).width >= 240) &&
            !!tab.querySelector("i") && line(tab.firstChild) &&
            // The dialog of a real sign-in: nobody can sign in here.
            (() => {
              const box = document.querySelector("#root").appendChild(document.createElement("div"));
              box.className = "account-dialog modal";
              box.innerHTML = '<div class="modal-body"><label><input type="radio"><b>${LONG_NAME}</b> <span>Instagram and Facebook</span></label></div>';
              const [name, what] = [box.querySelector("b"), box.querySelector("span")].map(at);
              box.remove();
              return name.width >= 200 && what.width >= 200 && what.top >= name.bottom;
            })();`,
          // A search, a feed and a front page.
          ".view-add:nth-child(4),.view-add:last-child,.view-add:first-child",
        ),
        look(
          page("step=script"),
          `const radios = all(".hook-edit [type=radio]");
          return radios.length > 1 && radios.every((e) => {
            const [button, round] = [at(e), at(e.closest("label") ?? e)];
            return button.width === 22 && button.height === 22 && button.left >= 12 &&
              round.width >= 44 && round.height >= 44 &&
              at(e.closest(".hook-edit").querySelector("textarea, input:not([type])")).left - button.right >= 8;
          });`,
          ".phone-gate .change,.phone-rows li:nth-child(2) button",
        ),
      ])),
    ];
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(17);
    expect(new Set(said.map((s) => s.code)), all).toEqual(new Set([0]));
  },
);

// #499. A week with every kind of post is news in the inbox: after the pages.
let filled: ReturnType<typeof fillWeek> | undefined;
const fullWeek = () => (filled ??= fillWeek(lab));

there(
  "a full week is whole at every size: a list or seven days, today in sight, a small picture",
  { timeout: 60_000 },
  async () => {
    const { warned, asked, failed, hours } = await fullWeek();
    const by = `const at = (e) => e.getBoundingClientRect();
      const all = (these) => [...document.querySelectorAll(these)];
      const today = document.querySelector(":is(.day, .cal-day).today > header");`;
    const inSight = "at(today).top >= 0 && at(today).bottom <= innerHeight";
    // The kinds: posted, by hand, failed, not ready, stopped, a yes, a free hour.
    const kinds = `[".posted", ".planned.by-hand", ".failed", ".blocked", ".stopped", ".yes", ".due"]
      .every((kind) => document.querySelector(".post-card" + kind)) && !!document.querySelector(".free-hour")`;
    const list = `(async () => { ${by}
      if (all(".week").length || !(${inSight})) return false;
      document.querySelector(".cal-days-head [aria-expanded=false]").click();
      await new Promise((done) => setTimeout(done, 100));
      const cards = all(".cal-day .post-card");
      // The menu of the channels: at the left when nothing is beside it (#524).
      const menu = at(document.querySelector(".toolbar [name=channel]"));
      const beside = all(".toolbar > *").some((e) => !e.querySelector("[name=channel]") && at(e).bottom > menu.top);
      return (beside || menu.left < at(document.querySelector(".toolbar")).left + 1) && all(".cal-day").length === 7 && ${kinds} &&
        cards.every((e) => at(e).width >= 440 && at(e).height < 130);
    })()`;
    const week = `(() => { ${by}
      const room = at(document.querySelector(".week"));
      return ${inSight} && all(".day").length === 7 && ${kinds} && !all(".cal-side").length &&
        all(".day").every((e) => at(e).width >= 128 && at(e).right <= room.right + 1);
    })()`;
    const phone = `(() => { ${by}
      const pictures = all(".cal-day .post-card > img");
      return pictures.length > 2 && pictures.every((e) => at(e).width === 36 && at(e).height === 64) &&
        all(".cal-day .post-card").every((e) => {
          const [icons, status] = [".platforms", ".status"].map((part) => at(e.querySelector(part)));
          return at(e).height < 130 && (icons.right <= status.left || icons.bottom <= status.top);
        });
    })()`;
    // 32: a warning, whose button may stand beside it. 31: the days of an hour. 41: a picture.
    const note = `all(".post-note > div:not(.actions)").some((e) => at(e).width >= 226)`;
    const dialog = `(() => { ${by}
      const box = document.querySelector(".modal.cal-post");
      return !!box && at(box).bottom <= innerHeight && !!box.querySelector(".post-says") && ${note};
    })()`;
    const beside = `(() => { ${by}
      return !document.querySelector(".modal") && at(document.querySelector(".cal-side")).width === 320 && ${note} &&
        all(".day").every((e) => at(e).width >= 128);
    })()`;
    const parts = `(() => { ${by}
      const days = all(".days").map((e) => [...e.children]);
      const poster = document.querySelector(".post-out > .poster");
      return days.every((its) => its.every((e) => at(e).width >= 36)) &&
        (poster ? at(poster).width === 88 : days.length > 0);
    })()`;
    const look = (page: string, sizes: string, holds: string, tap = "") =>
      studio.look(
        ...["--pages", page, "--sizes", sizes, "--themes", "dark"],
        ...["--now", NOW, "--only", "sideways,layout,holds"],
        ...["--holds", holds, ...(tap ? ["--tap", tap] : [])],
      );
    const menu = '.topbar [aria-label="Menu"]';
    const post = pages.find((p) => p.startsWith("/posts/"))!;
    const said = [
      ...(await Promise.all([
        look("/calendar", "768x1024,1024x768,1180x820", list),
        look("/calendar", "1024x768,1180x820", week, menu),
        look("/calendar", "1280x720,1440x900", week),
        look("/calendar", "360x640,390x844", phone),
      ])),
      ...(await Promise.all([
        look(warned, "768x1024,1024x768,1440x900", dialog),
        look(warned, "1920x1080", beside),
        look(`${hours},${post}`, "390x844,768x1024,1180x820", parts),
        look(`${asked},${failed}`, "360x640,390x844", WORDS_HOLD),
      ])),
    ];
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(23);
    expect(new Set(said.map((s) => s.code)), all).toEqual(new Set([0]));
  },
);

// #507. No finding says that a menu cuts its choice, that a hint is cut, that
// an icon lost its name, or that a rule of the page is in a scene.
there(
  "Topics shows whole words, an icon stays beside its name, and a scene keeps its colours",
  { timeout: 60_000 },
  async () => {
    await fullWeek();
    const at = `const at = (e) => e.getBoundingClientRect();
      const all = (these) => [...document.querySelectorAll(these)];`;
    const words = `(() => { ${at}
      const pen = document.createElement("canvas").getContext("2d");
      // Beside its words, a menu has its arrow: 19 px at its own width.
      const whole = (e, text) => {
        const its = getComputedStyle(e);
        // Not "font": it is empty as soon as one of its parts is not the usual one.
        pen.font = its.fontWeight + " " + its.fontSize + " " + its.fontFamily;
        return pen.measureText(text).width + (e.matches("select") ? 18 : 12) <= e.clientWidth - parseFloat(its.paddingLeft) - parseFloat(its.paddingRight);
      };
      const hint = document.querySelector("[name=topicSearch]");
      const menus = all(".topic-library > .toolbar > select");
      const main = all(".topic > .actions > .primary");
      const fields = all(".topic-filters label > *");
      return whole(hint, hint.placeholder) &&
        menus.length === 2 && menus.every((e) => [...e.options].every((o) => whole(e, o.text))) &&
        main.length > 0 && main.every((e) =>
          e.clientHeight <= 44 && [...e.parentElement.children].some((b) => b !== e && Math.abs(at(b).top - at(e).top) < 2)) &&
        fields.length > 10 && fields.every((e) => at(e).right <= at(e.parentElement).right + 1) &&
        all(".topic-filters select").every((e) => [...e.options].every((o) => whole(e, o.text)));
    })()`;
    const beside = (icons: string, least: number) => `(() => { ${at}
      const icons = all("${icons}");
      return icons.length >= ${least} && icons.every((icon) => {
        const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        texts.currentNode = icon;
        const word = document.createRange();
        word.setStart(texts.nextNode(), 0);
        word.setEnd(texts.currentNode, 1);
        const gap = at(word).left - at(icon).right;
        // The dot between two names is on their line.
        const dot = icon.closest(".platform-name")?.previousSibling;
        const mark = document.createRange();
        if (dot) mark.selectNode(dot);
        const off = dot ? Math.abs(at(mark).bottom - at(word).bottom) : 0;
        return gap >= 5 && gap <= 8 && (off < 1 || off > 12) && at(word).top < at(icon).bottom && at(word).bottom > at(icon).top;
      });
    })()`;
    const scene = `(() => {
      const code = document.querySelector(".scene-still pre");
      const its = code && getComputedStyle(code);
      return !!its && its.backgroundColor === "rgba(0, 0, 0, 0)" && its.borderTopWidth === "0px";
    })()`;
    const look = (page: string, sizes: string, holds: string, tap = "") =>
      studio.look(
        ...["--pages", page, "--sizes", sizes, "--now", NOW],
        ...["--themes", page.startsWith("/library") ? "light" : "dark"],
        ...["--only", "sideways,layout,holds", "--holds", holds],
        ...["--known", file("known.json"), ...(tap ? ["--tap", tap] : [])],
      );
    const filters = "[aria-controls=topic-filters]";
    const said = await Promise.all([
      look("/topics", "360,375,390,768,1024,1440", words, filters),
      look("/channels", "390,768,1024,1440", beside(".channel-text p svg", 10)),
      look(
        "/activity",
        "390,1440",
        beside(".event-text span > svg:last-child", 2),
      ),
      look("/library?kind=scene", "1440", scene),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(13);
    expect(new Set(said.map((s) => s.code)), all).toEqual(new Set([0]));
  },
);

// #487. These tests change the channels: they come last.
async function inboxHolds(sizes: string, holds: string) {
  const { said, code } = await studio.look(
    "--pages",
    "/inbox",
    "--sizes",
    sizes,
    "--now",
    NOW,
    "--themes",
    "dark",
    "--only",
    "holds",
    "--holds",
    holds,
  );
  expect(code, said).toBe(0);
  expect(said.match(/✓/g), said).toHaveLength(sizes.split(",").length);
}

async function archiveSamples() {
  await lab.db
    .update(channel)
    .set({ archivedAt: new Date(NOW) })
    .where(eq(channel.sample, true));
}

async function fillNight() {
  const [first] = await lab.api.channels();
  const title =
    "How to find which program is listening on a port and stop it without restarting the computer";
  const startAt = new Date("2025-06-11T00:00:00Z");
  const [made] = await lab.db
    .insert(video)
    .values({
      channelId: first!.id,
      title,
      topic: { type: "text", text: title },
      startAt,
      startedAt: startAt,
    })
    .returning();
  await lab.db.insert(step).values({
    videoId: made!.id,
    kind: "script",
    version: 1,
    status: "failed",
    input: {},
    failure: { reason: "invalid_output", detail: "Missing script" },
  });
}

there(
  "the Inbox channel filter becomes a select when the buttons do not fit",
  { timeout: 60_000 },
  async () => {
    await archiveSamples();
    await inboxHolds(
      "390x844,768x1024,1024x768,1180x820",
      `(async () => {
      const head = document.querySelector(".inbox-head");
      const select = head.querySelector('select[aria-label="Channel"]');
      const buttons = head.querySelector('.segmented[aria-label="Channel"]');
      if (!select || select.options.length !== 5 ||
          buttons?.checkVisibility({ visibilityProperty: true }) ||
          select.getBoundingClientRect().right > head.getBoundingClientRect().right) return false;
      const chosen = select.options[1].value;
      select.value = chosen;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      for (let i = 0; i < 10; i++) {
        if (new URLSearchParams(location.search).get("channel") === chosen) return true;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return false;
    })()`,
    );
    const live = await lab.api.channels();
    for (const [i, c] of live.entries()) {
      await lab.db
        .update(channel)
        .set({ name: `Channel ${i + 1}` })
        .where(eq(channel.id, c.id));
    }
    await inboxHolds(
      "1024x768",
      `(async () => {
      const group = document.querySelector('.inbox-head .segmented[aria-label="Channel"]');
      const buttons = group?.querySelectorAll("button");
      if (!group?.checkVisibility({ visibilityProperty: true }) || buttons.length !== 5) return false;
      buttons[1].click();
      const head = group.closest(".inbox-head");
      head.style.maxWidth = "200px";
      for (let i = 0; i < 10; i++) {
        const select = head.querySelector("select");
        if (select?.selectedIndex === 1) return true;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return false;
    })()`,
    );
  },
);

there(
  "Made last night puts the actions beneath a title that needs the room",
  { timeout: 60_000 },
  async () => {
    await fillNight();
    const holds = `(() => {
      const row = document.querySelector('.night[aria-label="Made last night"] .row');
      if (!row) return false;
      const text = row.querySelector(".row-text").getBoundingClientRect();
      const actions = row.querySelector(".actions").getBoundingClientRect();
      return text.width >= 240 && actions.top >= text.bottom - 1;
    })()`;
    await inboxHolds("1024x768", holds);
  },
);

there(
  "the menu scrolls and Stop stays in sight in a low window",
  { timeout: 60_000 },
  async () => {
    for (let i = 0; i < 16; i++) {
      await lab.api.createChannel({
        ...NEW_CHANNEL,
        name: `Extra channel ${i + 1}`,
        slug: `extra-channel-${i + 1}`,
        ctaKeyword: "EXTRA",
      });
    }
    const holds = `(async () => {
      const side = document.querySelector(".sidebar");
      const links = [...side.querySelectorAll(".nav-channels a")];
      const last = links.at(-1);
      const stop = side.querySelector("button.foot-stop[title='Stop everything']");
      const menu = document.querySelector('.topbar [aria-label="Menu"]');
      const setup = side.querySelector(".setup-widget");
      if (links.length < 20 || !setup || !stop) return false;
      const inSight = (e) => {
        const { top, bottom, left, right } = e.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight && e.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
      };
      const scrolls = () => {
        let scroller = last.parentElement;
        while (scroller !== side && getComputedStyle(scroller).overflowY !== "auto")
          scroller = scroller.parentElement;
        scroller.scrollTop = 0;
        if (!inSight(stop) || inSight(last)) return false;
        last.scrollIntoView({ block: "nearest", behavior: "instant" });
        return scroller.scrollTop > 0 && inSight(last) && inSight(stop);
      };
      const both = async () => {
        if (menu.getAttribute("aria-pressed") === "false") menu.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (!scrolls()) return false;
        menu.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return menu.getAttribute("aria-pressed") === "false" && scrolls();
      };
      const withSetup = await both();
      setup.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const hide = document.querySelector(".setup-pop .modal-foot button");
      if (!hide || !inSight(hide)) return false;
      hide.click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const withoutSetup = !side.querySelector(".setup-widget") && await both();
      document.querySelector(".toast button")?.click();
      return withSetup && withoutSetup;
    })()`;
    // One after the other: each hides the checklist, which its browser remembers
    // for every tab, so a second one could open without it.
    for (const size of ["1366x650", "1280x720"]) await inboxHolds(size, holds);
  },
);

// #506. After the look at all pages: these would be rows in many lists.
there(
  "a video's details: short scenes keep a number, one mouth stands still, notes have room",
  { timeout: 60_000 },
  async () => {
    const { again, failed, rejected, mouth } = await fillStates(lab);
    const pack = pages.find((p) => p.endsWith("step=publish_pack"))!;
    const look = (
      page: string,
      sizes: string,
      holds: string,
      ...more: string[]
    ) =>
      studio.look(
        ...["--pages", page, "--sizes", sizes, "--themes", "dark"],
        ...["--now", NOW, "--only", "sideways,layout,holds"],
        ...["--holds", holds, ...more],
      );
    const said = await Promise.all([
      look(
        [again, failed, rejected].join(","),
        "768x1024,1440x900",
        `(async () => {
          const at = (e) => e.getBoundingClientRect();
          const clips = [...document.querySelectorAll(".clip")];
          const short = clips.filter((e) => !e.querySelector(".clip-name").checkVisibility());
          if (!clips.length) return !!document.querySelector(".making");
          short.at(-1)?.focus();
          await new Promise((done) => setTimeout(done, 100));
          const name = document.querySelector(".lanes-name").textContent;
          const ruler = at(document.querySelector(".ruler > div"));
          const marks = [...document.querySelectorAll(".ruler div span")];
          return marks.length > 5 && marks.every((e) => at(e).right <= ruler.right && at(e).bottom <= ruler.bottom) &&
            clips.every((e) => at(e.querySelector("b")).left >= at(e).left && at(e.querySelector("b")).right <= at(e).right) &&
            (!short.length || name === short.at(-1).getAttribute("aria-label"));
        })()`,
      ),
      look(
        mouth,
        "390x844,1440x900",
        `[...document.querySelectorAll(".t-lip")].filter((e) => getComputedStyle(e).display !== "none" && getComputedStyle(e).opacity > 0).length === 1`,
        "--still",
      ),
      look(
        pack,
        "390x844,768x1024,1024x768,1280x720,1440x900",
        // Made-up content has no files: the picture is put there.
        `(() => {
          const at = (e) => e.getBoundingClientRect();
          const body = document.querySelector(".pack-thumbnail .card-body");
          if (!body.querySelector("img")) body.prepend(document.createElement("img"));
          return [...body.querySelectorAll("dl > div")].every((row) => {
            const [name, note] = row.children;
            const icon = at(name.querySelector("svg")), words = document.createRange();
            words.selectNodeContents(name.firstElementChild.lastChild);
            const text = at(words);
            return (at(note).width >= 240 || at(note).top >= at(name).bottom - 1) && at(note).width >= 180 &&
              text.left - icon.right >= 5 && Math.abs(icon.top + icon.bottom - text.top - text.bottom) <= 4;
          });
        })()`,
      ),
    ]);
    const all = said.map((s) => s.said).join("\n");
    expect(all.match(/✓/g), all).toHaveLength(13);
    expect(
      said.map((s) => s.code),
      all,
    ).toEqual([0, 0, 0]);
  },
);

test.runIf(process.env.LAYOUT_HOLD)(
  "it stays open for whoever repairs a page",
  { timeout: 7_200_000 },
  async () => {
    const hold = process.env.LAYOUT_HOLD!;
    const args = [...studio.args, "--now", NOW];
    const states = await fillStates(lab);
    writeFileSync(
      hold,
      JSON.stringify(
        { args, pages, byHand, topic, voices, states, ...(await fullWeek()) },
        null,
        2,
      ),
    );
    while (existsSync(hold)) await new Promise((r) => setTimeout(r, 500));
  },
);
