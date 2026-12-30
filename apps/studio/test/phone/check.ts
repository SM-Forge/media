// The Studio at phone sizes (PRD FR-UI-12): opens pages in a headless Chrome
// and lists what scrolls sideways, targets under 44 px, fields under 16 px and
// text under 12 px. It serves the built pages (npm run build) and passes only
// GET requests on to a running Studio, so nothing there can change.
//
//   npm run build && npm run check:phone -w @media/studio -- \
//     --chrome <path to Chrome> [--api http://127.0.0.1:8080]
//     [--pages /inbox,/videos] [--sizes 360,390,430] [--themes dark,light]
//     [--height 420: what an open keyboard leaves]
//     [--tap ".phone-bar .new,#other"] [--in ".phone-top,.phone-bar"]
//     [--each] [--skip /calendar,/videos/] [--only sideways,squeezed,small,zooms,tiny]
//     [--shots <folder outside the repo>] [--web <another dist/web>]
//
// Without --pages it opens every page: each tab of a channel, a voice of each
// kind, an avatar and the newest video too, as the Studio it reads has them.
// --tap clicks each selector in turn before it looks, and `selector:=text`
// types; --each looks after each of them too. --skip leaves out the pages that
// begin so. --in looks only inside those; --only counts only those faults. Chrome
// can also come from CHROME; `npx remotion browser ensure` gets one.
//
// It ends with 0 when all is well, 1 when it found something, and 2 when it
// could not look. pages.test.ts runs it in CI, on made-up content.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { Readable, type Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    api: { type: "string", default: "http://127.0.0.1:8080" },
    chrome: { type: "string", default: process.env.CHROME ?? "" },
    pages: { type: "string", default: "" },
    sizes: { type: "string", default: "360,390,430" },
    themes: { type: "string", default: "dark,light" },
    height: { type: "string", default: "844" },
    tap: { type: "string", default: "" },
    in: { type: "string", default: "" },
    only: { type: "string", default: "" },
    skip: { type: "string", default: "" },
    each: { type: "boolean", default: false },
    shots: { type: "string", default: "" },
    web: {
      type: "string",
      default: fileURLToPath(new URL("../../dist/web", import.meta.url)),
    },
  },
});
const list = (value: string) => value.split(",").filter(Boolean);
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
const server = createServer(async (request, answer) => {
  try {
    if (request.method !== "GET") {
      answer.writeHead(405).end();
      return;
    }
    const path = new URL(request.url!, "http://here").pathname;
    if (path.startsWith("/api/")) {
      const got = await fetch(options.api + request.url);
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
    if (!answer.headersSent) answer.writeHead(404);
    answer.end();
  }
});

/** Runs in the page. `.segmented` may scroll inside itself: that is its design.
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
  const name = (e) => {
    const c = typeof e.className === "string" ? e.className.trim().split(/\\s+/).slice(0, 2).join(".") : "";
    const w = (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 24);
    return e.tagName.toLowerCase() + (c && "." + c) + (w ? ' "' + w + '"' : "");
  };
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
      ...all.filter((e) => scrolls(e) && !e.matches(".segmented")).map((e) => name(e) + " " + e.scrollWidth + ">" + e.clientWidth),
      ...all.filter((e) => off(e) && !off(e.parentElement) && !e.closest(".segmented, .screen, .scene-still") && !unscaledAvatar(e)).map((e) => "outside: " + name(e)),
    ],
    // Topics (#462): a list, a title or a tab that no longer shows what it is.
    squeezed: all.filter((e) => e.matches(".topic h3, .topic-library select") ? e.getBoundingClientRect().width < 120 : e.matches(".topic-tabs button") && (e.getBoundingClientRect().right > e.parentElement.getBoundingClientRect().right + 1 || e.getBoundingClientRect().left < e.parentElement.getBoundingClientRect().left - 1)).map((e) => name(e) + " " + px(e)),
    small: targets.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((e) => name(e) + " " + px(e)),
    zooms: all.filter((e) => e.matches("select, textarea, input:not([type=checkbox], [type=radio], [type=range])") && font(e) < 16).map(name),
    tiny: all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && font(e) < 12).map((e) => name(e) + " " + font(e)),
  };
  const only = ${JSON.stringify(list(options.only))};
  return Object.fromEntries(Object.entries(found).filter(([k]) => !only.length || only.includes(k)).map(([k, v]) => [k, [...new Set(v)]]).filter(([, v]) => v.length));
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
  width: number;
  theme: string;
}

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
  const settled = async () => {
    let before = "";
    for (let same = 0, i = 0; same < 3 && i < 60; i++) {
      await sleep(120);
      const now = await run<string>(
        `document.querySelector("h1") && !document.querySelector(".skeleton") && !document.getAnimations().some((a) => a.playState === "running" && a.effect.getTiming().iterations === 1) ? document.querySelectorAll("*").length + " " + document.body.textContent.length : ""`,
      );
      same = now && now === before ? same + 1 : 0;
      before = now;
    }
  };
  await tell("Page.enable");
  await tell("Emulation.setFocusEmulationEnabled", { enabled: true });
  // Not a first visit: the welcome would cover the page.
  await tell("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("onboarded", "1")`,
  });
  let problems = 0;
  /** What is wrong with what is in sight. */
  const inspect = async (what: string) => {
    const found = await run<Record<string, string[]>>(LOOK(options.in));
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
    const { page, width, theme } = next;
    const mobile = width < 768;
    await tell("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await tell("Emulation.setDeviceMetricsOverride", {
      width,
      height: mobile ? Number(options.height) : 900,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
    // The Studio follows the system, so each tab can have its own theme.
    await tell("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: theme }],
    });
    await tell("Page.navigate", { url: at + page });
    await settled();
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
      await settled();
      if (options.each)
        await inspect(`${page} ${width} ${theme}, after ${step}`);
    }
    await inspect(`${page} ${width} ${theme}`);
    if (options.shots) {
      const { data } = await tell("Page.captureScreenshot", { format: "png" });
      const file = `${page.replace(/[^a-z0-9]+/gi, "-").slice(1)}-${width}-${theme}.png`;
      await writeFile(
        join(options.shots, file),
        Buffer.from(data as string, "base64"),
      );
    }
  }
  return problems;
}

try {
  const pages = list(options.pages);
  if (pages.length === 0) pages.push(...(await everyPage()));
  const kept = pages.filter(
    (page) => !list(options.skip).some((start) => page.startsWith(start)),
  );
  const todo = list(options.themes).flatMap((theme) =>
    list(options.sizes).flatMap((width) =>
      kept.map((page) => ({ page, width: Number(width), theme })),
    ),
  );
  // Eight tabs side by side: every page, size and theme within a minute.
  const counts = await Promise.race([
    Promise.all(
      Array.from({ length: Math.min(8, todo.length) }, () => look(todo)),
    ),
    fell,
  ]);
  if (counts.some(Boolean)) process.exitCode = 1;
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
