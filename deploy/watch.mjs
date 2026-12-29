/* global process, console, fetch, AbortSignal, setTimeout */
// Runs beside the Studio in production (compose.yaml, `watch`). Every two
// minutes it looks whether all is well, and only then calls WATCH_URL. The
// service behind that address, outside the house, tells the owner when the
// calls stop: so a machine without power is noticed too.
import { statfs } from "node:fs/promises";
import { connect } from "node:tls";

const { STUDIO_URL, HTTPS_AT, HTTPS_NAME, WATCH_URL } = process.env;
const EVERY_MS = Number(process.env.WATCH_EVERY_MS ?? 120_000);
const DAYS_LEFT = 14;
const DISK_FREE = 0.1;

const get = (url) => fetch(url, { signal: AbortSignal.timeout(10_000) });

async function studio() {
  const answer = await get(`${STUDIO_URL}/ready`);
  if (!answer.ok) return "the Studio is not ready";
  const { workers } = await (await get(`${STUDIO_URL}/api/status`)).json();
  if (!workers.some((w) => w.state !== "offline"))
    return "no worker is connected";
}

function certificate() {
  const [host, port] = HTTPS_AT.split(":");
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port: Number(port),
      servername: HTTPS_NAME,
    });
    socket.setTimeout(10_000, () => socket.destroy(new Error("no answer")));
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      const days =
        (Date.parse(socket.getPeerCertificate().valid_to) - Date.now()) / 864e5;
      socket.end();
      resolve(
        days < DAYS_LEFT
          ? `the certificate ends in ${Math.floor(days)} days`
          : undefined,
      );
    });
  });
}

// The container's own files lie on the disk that Docker fills.
async function disk() {
  const { bavail, blocks } = await statfs("/");
  if (bavail / blocks < DISK_FREE) return "the disk is nearly full";
}

let last;
async function look() {
  const problems = [];
  for (const check of [studio, certificate, disk])
    try {
      const problem = await check();
      if (problem) problems.push(problem);
    } catch (error) {
      problems.push(`${check.name}: ${error.code ?? error.message}`);
    }
  if (problems.length === 0 && WATCH_URL)
    // Its address is a secret: never in the log.
    await get(WATCH_URL).then(
      (answer) =>
        answer.ok || problems.push(`the watch service says ${answer.status}`),
      () => problems.push("the watch service does not answer"),
    );
  const news = problems.join("; ") || "all is well";
  if (news !== last)
    console.log(
      JSON.stringify({ level: problems.length ? 40 : 30, msg: news }),
    );
  last = news;
}

process.on("SIGTERM", () => process.exit(0));
for (;;) {
  await look();
  await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
}
