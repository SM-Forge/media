// The Studio at phone sizes (PRD FR-UI-12): opens pages in a headless Chrome
// and lists what scrolls sideways, targets under 44 px, fields under 16 px and
// text under 12 px. It serves the built pages (npm run build) and passes only
// GET requests on to a running Studio, so nothing there can change.
//
//   node --experimental-strip-types apps/studio/test/phone/check.ts \
//     --chrome <path to Chrome> [--api http://127.0.0.1:8080]
//     [--pages /inbox,/videos] [--sizes 360,390,430] [--themes dark,light]
//     [--height 420: what an open keyboard leaves]
//     [--tap ".phone-bar .new,#other"] [--in ".phone-top,.phone-bar"]
//     [--shots <folder outside the repo>] [--web <another dist/web>]
//
// --tap clicks each selector in turn before it looks; --in looks only inside
// those. Chrome can also come from CHROME; `npx remotion browser ensure` gets
// one. It ends with 1 when it found something.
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
    pages: {
      type: "string",
      default:
        "/inbox,/videos,/calendar,/more,/topics,/voices,/avatars,/library,/channels,/activity,/settings,/help",
    },
    sizes: { type: "string", default: "360,390,430" },
    themes: { type: "string", default: "dark,light" },
    height: { type: "string", default: "844" },
    tap: { type: "string", default: "" },
    in: { type: "string", default: "" },
    shots: { type: "string", default: "" },
    web: {
      type: "string",
      default: fileURLToPath(new URL("../../dist/web", import.meta.url)),
    },
  },
});
const list = (value: string) => value.split(",").filter(Boolean);
if (!options.chrome) throw new Error("Say where Chrome is: --chrome <path>");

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

/** Runs in the page. `.segmented` may scroll inside itself: that is its design. A film cuts its own scenes at the edge of its `.screen`. */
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
  const targets = all.filter((e) => e.matches("button, a[href], select, textarea, input, summary, [role=slider]") && !inText(e)).map(target);
  const found = {
    sideways: [
      ...(document.scrollingElement.scrollWidth > wide ? ["the page, " + document.scrollingElement.scrollWidth] : []),
      ...all.filter((e) => scrolls(e) && !e.matches(".segmented")).map((e) => name(e) + " " + e.scrollWidth + ">" + e.clientWidth),
      ...all.filter((e) => off(e) && !off(e.parentElement) && !e.closest(".segmented, .screen")).map((e) => "outside: " + name(e)),
    ],
    small: targets.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((e) => name(e) + " " + px(e)),
    zooms: all.filter((e) => e.matches("select, textarea, input:not([type=checkbox], [type=radio], [type=range])") && font(e) < 16).map(name),
    tiny: all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && font(e) < 12).map((e) => name(e) + " " + font(e)),
  };
  return Object.fromEntries(Object.entries(found).map(([k, v]) => [k, [...new Set(v)]]).filter(([, v]) => v.length));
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
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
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
    waiting.set(id, ({ result, error }) =>
      error ? no(new Error(`${method}: ${error.message}`)) : ok(result ?? {}),
    );
    input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });

/** One tab per size and theme, side by side: the whole look takes seconds. */
async function look(width: number, theme: string): Promise<number> {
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
  /** Until nothing loads and the page looks the same three times in a row. */
  const settled = async () => {
    let before = "";
    for (let same = 0, i = 0; same < 3 && i < 60; i++) {
      await sleep(120);
      const now = await run<string>(
        `document.querySelector("h1") && !document.querySelector(".skeleton") && !document.getAnimations().some((a) => a.playState === "running" && a.effect.getTiming().iterations === 1) ? String(document.body.innerHTML.length) : ""`,
      );
      same = now && now === before ? same + 1 : 0;
      before = now;
    }
  };
  const mobile = width < 768;
  await tell("Page.enable");
  await tell("Emulation.setFocusEmulationEnabled", { enabled: true });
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
  // Not a first visit: the welcome would cover the page.
  await tell("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("onboarded", "1")`,
  });
  let problems = 0;
  for (const page of list(options.pages)) {
    await tell("Page.navigate", { url: at + page });
    await settled();
    for (const selector of list(options.tap)) {
      const there = await run<boolean>(
        `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.click(); return Boolean(e); })()`,
      );
      if (!there) throw new Error(`${page} has no ${selector}`);
      await settled();
    }
    const found = await run<Record<string, string[]>>(LOOK(options.in));
    const count = Object.values(found).flat().length;
    problems += count;
    console.log(
      [
        `${count ? "✗" : "✓"} ${page} ${width} ${theme}`,
        ...Object.entries(found).map(
          ([what, where]) =>
            `    ${what} (${where.length}): ${where.slice(0, 5).join("; ")}`,
        ),
      ].join("\n"),
    );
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
  const counts = await Promise.all(
    list(options.themes).flatMap((theme) =>
      list(options.sizes).map((width) => look(Number(width), theme)),
    ),
  );
  if (counts.some(Boolean)) process.exitCode = 1;
} finally {
  const gone = new Promise((done) => chrome.once("exit", done));
  chrome.kill();
  await gone;
  server.close();
  server.closeAllConnections();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
