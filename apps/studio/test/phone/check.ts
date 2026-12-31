// The Studio at phone sizes (PRD FR-UI-12): opens pages in a headless Chrome
// and lists what scrolls sideways, targets under 44 px, fields under 16 px and
// text under 12 px. It serves the built pages (npm run build) and passes only
// GET requests on to a running Studio, so nothing there can change.
//
//   npm run build && npm run check:phone -w @media/studio -- \
//     --chrome <path to Chrome> [--api http://127.0.0.1:8080]
//     [--pages /inbox,/videos] [--also /more pages] [--sizes 360,390,430] [--themes dark,light]
//     [--height 420: what an open keyboard leaves]
//     [--tap ".phone-bar .new,#other"] [--in ".phone-top,.phone-bar"]
//     [--holds "<an expression that must be true in the page>"]
//     [--each] [--skip /calendar,/videos/] [--only sideways,squeezed,small,zooms,tiny]
//     [--shots <folder outside the repo>] [--web <another dist/web>]
//     [--known <list of known faults> [--write]] [--now <time: the page's clock>]
//     [--still: for who asked their device for less motion]
//     [--guide docs/design-guide.html] [--loading: no answer comes]
//     [--turn 844x390 [--before "<what runs in the page just before>"]]
//
// Without --pages it opens every page: each tab of a channel, a voice of each
// kind, an avatar and the newest video too, as the Studio it reads has them.
// --tap clicks each selector in turn before it looks, and `selector:=text`
// types; --each looks after each of them too. --skip leaves out the pages that
// begin so. --holds asks the page what no finding says, such as how far two things
// are apart; words instead of true say what is wrong. --in looks only inside those; --only counts only those faults, and
// "layout" stands for all that ../layout/probe.js finds. A size is a width, or
// a window like 1366x650. A narrow one is a phone, and so is a low one: with a
// finger, on a screen of that size. 844x390@mouse is a low window on a computer
// instead, and 1024x400@tablet a tablet with its keyboard open. With --known, only a fault that is not on that list
// counts, and one on it that is gone; --write makes the list anew. --guide looks
// at the right and wrong examples of the guide instead of the Studio. Chrome
// can also come from CHROME; `npx remotion browser ensure` gets one.
//
// It ends with 0 when all is well, 1 when it found something, and 2 when it
// could not look. pages.test.ts runs it in CI, on made-up content.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { Readable, type Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    api: { type: "string", default: "http://127.0.0.1:8080" },
    chrome: { type: "string", default: process.env.CHROME ?? "" },
    pages: { type: "string", default: "" },
    also: { type: "string", default: "" },
    sizes: { type: "string", default: "360,390,430" },
    themes: { type: "string", default: "dark,light" },
    height: { type: "string", default: "844" },
    tap: { type: "string", default: "" },
    in: { type: "string", default: "" },
    only: { type: "string", default: "" },
    skip: { type: "string", default: "" },
    holds: { type: "string", default: "" },
    each: { type: "boolean", default: false },
    shots: { type: "string", default: "" },
    known: { type: "string", default: "" },
    now: { type: "string", default: "" },
    write: { type: "boolean", default: false },
    still: { type: "boolean", default: false },
    guide: { type: "string", default: "" },
    loading: { type: "boolean", default: false },
    turn: { type: "string", default: "" },
    before: { type: "string", default: "" },
    web: {
      type: "string",
      default: fileURLToPath(new URL("../../dist/web", import.meta.url)),
    },
  },
});
const list = (value: string) => value.split(",").filter(Boolean);
const only = list(options.only);
const probe = await readFile(
  new URL("../layout/probe.js", import.meta.url),
  "utf8",
);
if (!options.chrome) throw new Error("Say where Chrome is: --chrome <path>");

/** Every page there is, with something of the Studio on those that show one thing. */
async function everyPage(): Promise<string[]> {
  const read = async <T>(path: string): Promise<T[]> => {
    const got = await fetch(options.api + path);
    if (!got.ok) throw new Error(`${path} answers ${got.status}`);
    return (await got.json()) as T[];
  };
  const [channels, voices, videos, blindTests] = await Promise.all([
    read<{ id: string }>("/api/channels"),
    read<{ id: string; versions: { config: { source: string } }[] }>(
      "/api/voices",
    ),
    read<{ id: string; status: string }>("/api/videos"),
    read<{ id: string }>("/api/blind-tests"),
  ]);
  const kinds = ["library", "clone"].flatMap(
    (kind) =>
      voices.find((v) => v.versions[0]?.config.source === kind)?.id ?? [],
  );
  const [channel] = channels;
  const [first] = videos;
  const posts = first
    ? await fetch(
        `${options.api}/api/calendar?from=2026-01-01T00:00:00Z&to=2026-01-01T00:00:00Z&videoId=${first.id}`,
      ).then(
        async (r) => (await r.json()) as { posts?: { platform: string }[] },
      )
    : {};
  // The topic library of the first channel, and one topic's own page.
  const topic = channel
    ? await fetch(
        `${options.api}/api/topic-library?channelId=${channel.id}&limit=1`,
      ).then(
        async (r) => ((await r.json()) as { items?: { id: string }[] }).items,
      )
    : [];
  return [
    ...(topic ?? []).slice(0, 1).map((t) => `/topics/${channel!.id}/${t.id}`),
    ..."/inbox /autopilot /videos /calendar /more /topics /activity /settings /settings/storage /help".split(
      " ",
    ),
    ...videos.slice(0, 1).map((v) => `/videos/${v.id}`),
    ...videos
      .filter((v) => v.status === "done")
      .slice(0, 1)
      .map((v) => `/videos/${v.id}?view=statistics`),
    ...(posts.posts ?? [])
      .slice(0, 1)
      .map((p) => `/posts/${first!.id}/${p.platform}`),
    ..."/voices/new /voices/new?from=clone /voices/blind-test".split(" "),
    ...blindTests.slice(0, 2).map((t) => `/voices/blind-test/${t.id}`),
    ...kinds.map((id) => `/voices/${id}`),
    "/avatars",
    ..."scene font sfx drawing".split(" ").map((k) => `/library?kind=${k}`),
    "/channels",
    "/channels/new",
    ...(channel
      ? "basics brand avatar voice references style pipeline sources accounts posting statistics videos"
          .split(" ")
          .map((tab) => `/channels/${channel.id}?tab=${tab}`)
          .concat(
            `/autopilot/${channel.id}`,
            `/autopilot/${channel.id}/week`,
            "/autopilot/guardrails",
          )
      : []),
  ];
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webmanifest": "application/json",
};
/** What the Studio could not answer: its page showed an error, not itself. */
const refused = new Set<string>();
const server = createServer(async (request, answer) => {
  try {
    if (request.method !== "GET") {
      answer.writeHead(405).end();
      return;
    }
    const path = new URL(request.url!, "http://here").pathname;
    if (path.startsWith("/api/")) {
      const got = await fetch(options.api + request.url);
      // Made-up content has no files, and the pages say so.
      if (got.status >= 400 && !path.startsWith("/api/assets/"))
        refused.add(`${got.status} ${request.url}`);
      answer.writeHead(got.status, {
        "content-type": got.headers.get("content-type") ?? "text/plain",
      });
      if (got.body)
        Readable.fromWeb(got.body as Parameters<typeof Readable.fromWeb>[0])
          .on("error", () => answer.destroy())
          .pipe(answer);
      else answer.end();
      return;
    }
    const file = extname(path) ? normalize(path) : "/index.html";
    const body = await readFile(join(options.web, file));
    answer
      .writeHead(200, { "content-type": TYPES[extname(file)] ?? "" })
      .end(body);
  } catch {
    refused.add(`nothing: ${request.url}`);
    if (!answer.headersSent) answer.writeHead(404);
    answer.end();
  }
});

/** What may scroll sideways inside itself, and nothing else. */
const SCROLLS = '.segmented, .table-scroll[tabindex="0"]';
/** Runs in the page. `.segmented` may scroll inside itself: that is its design,
    and so may code where there is a mouse, and the box of a table of numbers
    (L7), as long as the keyboard reaches it. The box itself must be in sight.
    A film and the still of a scene cut what leaves their frame. */
const LOOK = (inside: string) => `(() => {
  const within = ${JSON.stringify(inside)};
  const wide = innerWidth;
  const root = [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? document.querySelector("#root");
  const seen = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && !e.closest(".sr-only, .skip-link, [aria-hidden=true]");
  };
  const asked = (e) => !within || e.closest(within);
  const all = [root, ...root.querySelectorAll("*")].filter((e) => seen(e) && asked(e) && !e.closest("svg *"));
  const name = layoutName;
  const px = (e) => Math.round(e.getBoundingClientRect().width) + "x" + Math.round(e.getBoundingClientRect().height);
  const font = (e) => parseFloat(getComputedStyle(e).fontSize);
  // A link that covers its whole row is as large as the row.
  const target = (e) => {
    if (e.matches("input")) return e.closest("label") ?? e;
    if (getComputedStyle(e, "::after").position !== "absolute") return e;
    return getComputedStyle(e).position === "static" ? e.offsetParent ?? e : e;
  };
  const inText = (e) => e.matches("a") && getComputedStyle(e).display === "inline" && e.closest("p, li, dd, small");
  const scrolls = (e) => ["auto", "scroll"].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1;
  const off = (e) => { const r = e.getBoundingClientRect(); return r.right > wide + 1 || r.left < -1; };
  // Remotion mounts a full-size canvas before measuring the avatar player.
  // Only that hidden, clipped child is exempt. Still check the frame and player.
  const unscaledAvatar = (e) => {
    const player = e.parentElement;
    if (!player.matches(".avatar-screen > div:first-child")) return false;
    const style = getComputedStyle(player);
    return style.opacity === "0" && style.overflowX === "hidden";
  };
  const targets = all.filter((e) => e.matches("button, a[href], select, textarea, input, summary, [role=slider]") && !inText(e)).map(target);
  const found = {
    sideways: [
      ...(document.scrollingElement.scrollWidth > wide ? ["the page, " + document.scrollingElement.scrollWidth] : []),
      ...all.filter((e) => scrolls(e) && !e.matches('${SCROLLS}' + (matchMedia("(pointer: coarse)").matches ? "" : ", pre"))).map((e) => ({ where: name(e) + " " + e.scrollWidth + ">" + e.clientWidth, by: e.scrollWidth - e.clientWidth - 1 })),
      ...all.filter((e) => off(e) && !off(e.parentElement) && !e.closest(".segmented, .screen, .scene-still") && !e.matches(".table-scroll *") && !unscaledAvatar(e)).map((e) => ({ where: "outside: " + name(e), by: Math.max(e.getBoundingClientRect().right - wide, -e.getBoundingClientRect().left) - 1 })),
    ],
    // Topics (#462): a list, a title or a tab that no longer shows what it is.
    squeezed: all.filter((e) => e.matches(".topic h3, .topic-library select") ? e.getBoundingClientRect().width < 120 : e.matches(".topic-tabs button") && (e.getBoundingClientRect().right > e.parentElement.getBoundingClientRect().right + 1 || e.getBoundingClientRect().left < e.parentElement.getBoundingClientRect().left - 1)).map((e) => name(e) + " " + px(e)),
    small: targets.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((e) => name(e) + " " + px(e)),
    zooms: all.filter((e) => e.matches("select, textarea, input:not([type=checkbox], [type=radio], [type=range])") && font(e) < 16).map(name),
    tiny: all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && font(e) < 12).map((e) => name(e) + " " + font(e)),
  };
  const only = ${JSON.stringify(only)};
  const layout = Object.keys(layoutProbe.finds);
  const probed = within ? {} : layoutMeasure(root);
  const wanted = (k) => !only.length || only.includes(k) || (only.includes("layout") && layout.includes(k));
  return Object.fromEntries(Object.entries({ ...found, ...probed }).filter(([k]) => wanted(k)).map(([k, v]) => [k, v.map((f) => (typeof f === "string" ? { where: f, by: 100 } : f))]).filter(([, v]) => v.length));
})()`;

/** In every page: how many requests are not answered yet; and with --now, its
    clock starts at that moment, in one time zone. */
const WATCH = `(() => {
  window.asking = 0;
  const ask = window.fetch;
  window.fetch = (...all) => {
    // Never an answer: the page stays as it is while it loads.
    if (${options.loading}) return new Promise(() => undefined);
    window.asking++;
    const got = ask(...all);
    // Until its last byte is here, and React had a moment to show it.
    got.then((r) => r.clone().arrayBuffer()).catch(() => undefined)
      .finally(() => setTimeout(() => window.asking--, 50));
    return got;
  };
  const start = ${options.now ? Date.parse(options.now) : 0}, real = Date, from = real.now();
  if (start) {
    const now = () => start + real.now() - from;
    window.Date = class extends real {
      constructor(...all) { if (all.length) super(...all); else super(now()); }
      static now() { return now(); }
    };
  }
})()`;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const profile = await mkdtemp(join(tmpdir(), "studio-phone-"));
const chrome = spawn(
  options.chrome,
  [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--mute-audio",
    "--hide-scrollbars",
    // Letters as wide as they are, not as this machine rounds them.
    "--font-render-hinting=none",
    // The tabs cover each other, and each must go on drawing.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
/** Chrome did not start, or fell over: nothing would answer any more. */
const fell = new Promise<never>((_, no) => {
  chrome.once("error", no);
  chrome.once("exit", (code) => no(new Error(`Chrome ended (${code})`)));
});
fell.catch(() => undefined);
const input = chrome.stdio[3] as Writable;
type Answer = {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
};
const waiting = new Map<number, (answer: Answer) => void>();
let rest = "";
(chrome.stdio[4] as Readable).setEncoding("utf8").on("data", (chunk) => {
  const parts = (rest + chunk).split("\0");
  rest = parts.pop()!;
  for (const part of parts) {
    const answer = JSON.parse(part) as Answer;
    if (answer.id) waiting.get(answer.id)?.(answer);
  }
});
let last = 0;
const send = (method: string, params: object = {}, sessionId?: string) =>
  new Promise<Record<string, unknown>>((ok, no) => {
    const id = ++last;
    const late = setTimeout(
      () => no(new Error(`${method}: Chrome did not answer`)),
      20_000,
    );
    waiting.set(id, ({ result, error }) => {
      waiting.delete(id);
      clearTimeout(late);
      if (error) no(new Error(`${method}: ${error.message}`));
      else ok(result ?? {});
    });
    input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });

interface Look {
  page: string;
  size: string;
  theme: string;
}

type Tell = (
  method: string,
  params?: object,
) => Promise<Record<string, unknown>>;
type Run = <T>(expression: string) => Promise<T>;

/** By page and element, the windows it is seen in, and how many of them: `=2`,
    or `=1-3` when two are so near their limit that another machine may see them
    or not. The menu is a page of its own. */
type Known = Record<string, Record<string, string>>;
const known: Known =
  options.known && existsSync(options.known)
    ? (JSON.parse(await readFile(options.known, "utf8")) as Known)
    : {};
interface Fault {
  where: string;
  by: number;
}
/** Seen for certain, and seen at all. */
type Count = [sure: number, all: number];
const NEAR = 4;
/** What was seen: `page\nkey\nsize`. */
const faults = new Map<string, Count>();
const NONE: Count = [0, 0];

/** The page without what is made up anew in every run. */
const pattern = (page: string) =>
  page.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id");

function countOf(list: Known, page: string, key: string, size: string): Count {
  for (const entry of list[page]?.[key]?.split(" ") ?? []) {
    const [at, count = "1"] = entry.split("=");
    const [sure, all = sure] = count.split("-").map(Number);
    if (at === size) return [sure!, all!];
  }
  return NONE;
}

/** Notes the faults of one look, and gives back those that are not on the list.
    The words and the sizes in them differ from run to run; the element does not. */
function note({ page, size }: Look, finding: string, seen: Fault[]): Fault[] {
  const groups = new Map<string, Fault[]>();
  for (const fault of seen) {
    const said = `${finding}: ${fault.where.replace(/ ".*?"(?= |$)/gs, "").replace(/ [\d.]+(px|>.*)?(, \d+ lines)?$/, "")}`;
    // Which text it lies on, or what covers it, is a matter of a few pixels.
    const key = said.replace(/ (on|by|in) .*$/, "");
    groups.set(key, [...(groups.get(key) ?? []), fault]);
  }
  return [...groups].flatMap(([said, group]) => {
    const at = said.includes(": menu ") ? "menu" : pattern(page);
    const key = said.replace(": menu ", ": ");
    const id = [at, key, size].join("\n");
    const count: Count = [
      group.filter((f) => f.by > NEAR).length,
      group.length,
    ];
    // Every page has the menu, and it is nowhere worse than on the worst.
    const was = faults.get(id) ?? NONE;
    faults.set(id, [Math.max(was[0], count[0]), Math.max(was[1], count[1])]);
    const most = countOf(known, at, key, size)[1];
    return !options.write && count[0] > most ? group : [];
  });
}

/** Known faults that this run looked for and did not see: off the list. */
async function compare(looked: Set<string>) {
  if (options.write) {
    const next = new Map<string, string>();
    for (const [page, found] of Object.entries(known))
      for (const [key, sizes] of Object.entries(found))
        for (const entry of sizes.split(" ")) {
          const size = entry.split("=")[0]!;
          if (!looked.has(`${page} ${size}`))
            next.set([page, key, size].join("\n"), entry);
        }
    for (const [id, [sure, all]] of faults) {
      const [page, , size] = id.split("\n") as [string, string, string];
      const count =
        sure === all ? (all === 1 ? "" : `=${all}`) : `=${sure}-${all}`;
      if (looked.has(`${page} ${size}`)) next.set(id, size + count);
    }
    const now: Known = {};
    for (const [id, entry] of [...next].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const [page, key] = id.split("\n") as [string, string];
      const found = (now[page] ??= {});
      found[key] = found[key] ? `${found[key]} ${entry}` : entry;
    }
    await writeFile(options.known, JSON.stringify(now, null, 2) + "\n");
    return 0;
  }
  let gone = 0;
  for (const [page, found] of Object.entries(known))
    for (const [key, sizes] of Object.entries(found))
      for (const size of sizes.split(" ").map((s) => s.split("=")[0]!)) {
        const least = countOf(known, page, key, size)[0];
        const now = faults.get([page, key, size].join("\n"))?.[1] ?? 0;
        if (!looked.has(`${page} ${size}`) || now >= least) continue;
        gone++;
        console.log(
          `✗ repaired, take it off the list: ${page} ${size} ${key} (${now} of ${least} left)`,
        );
      }
  return gone;
}

/** The guide's examples: each wrong one has its fault, each right one has none,
    and neither has the guide itself. */
async function guide(tell: Tell, run: Run, width: number) {
  await tell("Page.navigate", {
    url: pathToFileURL(resolve(options.guide)).href,
  });
  const ready = `document.readyState === "complete" && document.querySelectorAll(".ex").length > 0`;
  for (let i = 0; i < 80 && !(await run(ready)); i++) await sleep(100);
  await run(
    `Promise.all([...document.fonts].map((f) => f.load())).then(() => 1)`,
  );
  await run(probe);
  type Example = {
    finding: string;
    expect: string;
    title: string;
    found: object;
  };
  const examples = await run<Example[]>(
    `[...document.querySelectorAll(".ex")].map((e) => {
      e.scrollIntoView({ block: "center" });
      return { ...e.dataset, title: e.closest("article").querySelector("h3").textContent, found: layoutProbe(e) };
    })`,
  );
  // The page around them; and a button outside, which no example can have.
  const [self, outside] = await run<[object, object]>(
    `(() => {
      for (const e of document.querySelectorAll('[data-expect="wrong"]')) e.dataset.layoutOk = "wrong on purpose";
      scrollTo(0, 0);
      const self = layoutProbe(), b = document.createElement("button");
      b.textContent = "Make a video";
      b.style.cssText = "position:absolute;top:0;left:calc(100vw - 40px);width:120px";
      document.body.append(b);
      return [self, layoutProbe()];
    })()`,
  );
  let wrong = 0;
  for (const { finding, expect, title, found } of [
    ...examples,
    { finding: "outside", expect: "wrong", title: "outside", found: outside },
    { finding: "", expect: "right", title: "the guide", found: self },
  ]) {
    const ok =
      expect === "wrong" ? finding in found : !Object.keys(found).length;
    if (!ok) wrong++;
    console.log(
      `${ok ? "✓" : "✗"} ${width} ${expect} ${finding}: ${title}${ok ? "" : ` ${JSON.stringify(found)}`}`,
    );
  }
  return wrong;
}

/** What is still to come: a grey block, and an avatar, whose drawing is loaded
    after the page and may take longer than the page needs to rest. */
const COMING =
  ".skeleton, .sk, :is(.avatar-screen, .avatar-face, .avatar-pick):not(:has(svg))";

/** One tab: it takes the next page until none is left. */
async function look(todo: Look[]): Promise<number> {
  const { targetId } = await send("Target.createTarget", {
    url: "about:blank",
    newWindow: true,
  });
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const tell = (method: string, params: object = {}) =>
    send(method, params, sessionId as string);
  const run = async <T>(expression: string): Promise<T> => {
    const { result, exceptionDetails } = (await tell("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result: { value: T };
      exceptionDetails?: { exception?: { description?: string } };
    };
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  };
  /** Until nothing loads and the page says the same three times in a row; a
      drawing may move on. */
  const settled = async (page: string) => {
    if (options.loading) {
      const waits = `document.querySelector(".skeleton") && !document.getAnimations().some((a) => a.playState === "running" && a.effect.getTiming().iterations === 1)`;
      // A page that waits for nothing, such as More, has none.
      for (let i = 0; i < 20 && !(await run<boolean>(waits)); i++)
        await sleep(100);
      // Nobody hears the grey blocks, but here they are what one looks at.
      await run(
        `document.querySelectorAll(".skeleton [aria-hidden]").forEach((e) => e.removeAttribute("aria-hidden"))`,
      );
      return;
    }
    let before = "";
    for (let same = 0, i = 0; same < 3; i++) {
      if (i === 100) throw new Error(`${page} never came to rest`);
      await sleep(120);
      const now = await run<string>(
        `document.querySelector("h1") && !document.querySelector(${JSON.stringify(COMING)}) && !window.asking && !document.getAnimations().some((a) => a.playState === "running" && a.effect.getTiming().iterations === 1) ? document.querySelectorAll("*").length + " " + document.body.textContent.length : ""`,
      );
      same = now && now === before ? same + 1 : 0;
      before = now;
    }
  };
  await tell("Page.enable");
  await tell("Emulation.setFocusEmulationEnabled", { enabled: true });
  // Not a first visit: the welcome would cover the page. And nothing is kept of
  // the page this tab showed before.
  await tell("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("onboarded", "1"); sessionStorage.clear(); ${WATCH}`,
  });
  if (options.now)
    await tell("Emulation.setTimezoneOverride", { timezoneId: "Europe/Paris" });
  /** Makes the window so, and says whether a finger points in it. */
  const put = async (size: string) => {
    const [window = "", as] = size.split("@");
    const [width = 0, height] = window.split("x").map(Number);
    // Unless it says what it is: a window as low as this is a phone on its side.
    const phone = !as && (width < 768 || (height ?? 900) < 500);
    const touch = phone || as === "tablet";
    const high = height ?? (phone ? Number(options.height) : 900);
    await tell("Emulation.setTouchEmulationEnabled", { enabled: touch });
    await tell("Emulation.setDeviceMetricsOverride", {
      width,
      height: high,
      deviceScaleFactor: phone ? 2 : 1,
      mobile: touch,
      // The window is all of a phone's screen, and a part of any other.
      screenWidth: phone ? width : Math.max(width, touch ? 1024 : 1920),
      screenHeight: phone ? high : Math.max(high, touch ? 768 : 1080),
    });
    // On its side a phone of today has its camera left or right of the page.
    const side = phone && width >= 800 ? 47 : 0;
    await tell("Emulation.setSafeAreaInsetsOverride", {
      insets: { left: side, right: side, bottom: side && 21 },
    });
    return touch;
  };
  let problems = 0;
  /** What is wrong with what is in sight. */
  const inspect = async (at: Look, after = "") => {
    const what = `${at.page} ${at.size} ${at.theme}${after}`;
    const seen = await run<Record<string, Fault[]>>(LOOK(options.in));
    const found: Record<string, string[]> = {};
    for (const [finding, faults] of Object.entries(seen)) {
      const fresh = options.known ? note(at, finding, faults) : faults;
      if (fresh.length)
        found[finding] = [...new Set(fresh.map((f) => f.where))];
    }
    const held = options.holds ? await run<unknown>(options.holds) : true;
    if (!held || typeof held === "string")
      found.holds = [typeof held === "string" ? held : "not true here"];
    const count = Object.values(found).flat().length;
    problems += count;
    console.log(
      [
        `${count ? "✗" : "✓"} ${what}`,
        ...Object.entries(found).map(
          ([what, where]) =>
            `    ${what} (${where.length}): ${where.slice(0, 5).join("; ")}`,
        ),
      ].join("\n"),
    );
  };
  for (let next = todo.shift(); next; next = todo.shift()) {
    const { page, size, theme } = next;
    const touch = await put(size);
    // The Studio follows the system, so each tab can have its own theme.
    await tell("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: theme },
        ...(options.still
          ? [{ name: "prefers-reduced-motion", value: "reduce" }]
          : []),
      ],
    });
    if (options.guide) {
      problems += await guide(tell, run, Number(size.split("x")[0]));
      continue;
    }
    await tell("Page.navigate", { url: at + page });
    if (
      (await run<boolean>(`matchMedia("(pointer: coarse)").matches`)) !== touch
    )
      throw new Error(`${size} has the wrong pointer`);
    await settled(page);
    await run(probe);
    // The signs of keys come from the system's own fonts, each with its width.
    if (options.known)
      await run(
        `document.head.insertAdjacentHTML("beforeend", "<style>kbd { display: inline-block; contain: size; width: 28px; height: 16px }</style>")`,
      );
    for (const step of list(options.tap)) {
      const [selector, typed] = step.split(":=");
      const there = await run<boolean>(
        `(() => {
          const e = document.querySelector(${JSON.stringify(selector)}), typed = ${JSON.stringify(typed ?? null)};
          if (typed === null) e?.click();
          else if (e) {
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, typed);
            e.dispatchEvent(new Event("input", { bubbles: true }));
          }
          return Boolean(e);
        })()`,
      );
      if (!there) throw new Error(`${page} has no ${selector}`);
      await settled(page);
      if (options.each) await inspect(next, `, after ${step}`);
    }
    if (options.turn) {
      if (options.before) await run(`{ ${options.before} }; undefined`);
      await sleep(100);
      await put(options.turn);
      await settled(page);
    }
    await inspect(next, options.turn && `, turned to ${options.turn}`);
    if (options.shots) {
      const { data } = await tell("Page.captureScreenshot", { format: "png" });
      const file = `${page.replace(/[^a-z0-9]+/gi, "-").slice(1)}-${size}-${theme}.png`;
      await writeFile(
        join(options.shots, file),
        Buffer.from(data as string, "base64"),
      );
    }
  }
  return problems;
}

try {
  const pages = options.guide ? [options.guide] : list(options.pages);
  if (pages.length === 0) pages.push(...(await everyPage()));
  pages.push(...list(options.also));
  const kept = pages.filter(
    (page) => !list(options.skip).some((start) => page.startsWith(start)),
  );
  const todo = list(options.themes).flatMap((theme) =>
    list(options.sizes).flatMap((size) =>
      kept.map((page) => ({ page, size, theme })),
    ),
  );
  const looked = new Set(
    todo.flatMap((l) => [
      `${pattern(l.page)} ${l.size}`,
      // The menu's faults come from all pages together.
      ...(options.pages ? [] : [`menu ${l.size}`]),
    ]),
  );
  // Eight tabs side by side: every page, size and theme within a minute.
  const counts = await Promise.race([
    Promise.all(
      Array.from({ length: Math.min(8, todo.length) }, () => look(todo)),
    ),
    fell,
  ]);
  for (const what of refused) console.log(`✗ the Studio answered ${what}`);
  if (refused.size) process.exitCode = 1;
  const gone = options.known ? await compare(looked) : 0;
  if (gone || counts.some(Boolean)) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 2;
} finally {
  if (chrome.pid && chrome.exitCode === null) {
    const gone = new Promise((done) => chrome.once("exit", done));
    chrome.kill();
    await gone;
  }
  server.close();
  server.closeAllConnections();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
