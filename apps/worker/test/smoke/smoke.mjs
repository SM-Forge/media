// The smoke test of the worker image (POC-5): no AI, no network, no Studio.
// Run it in the image with the settings of production (see README.md): there
// it stands in smoke/, beside dist/, so `../dist` is not a path of this
// checkout. Each check prints one line; the first that fails ends it with a
// non-zero status.
/* global process, console, URL, AbortSignal */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEnv, execProcess } from "@media/agents";
import { DEFAULT_BRAND_KIT, EXAMPLE_DRAWING } from "@media/scenes";
import { safeZoneFor } from "@media/schema";
import { runTool } from "../dist/audio/tools.js";
import { chromePath, remotionStills } from "../dist/render.js";
import { openStore } from "../dist/render-store.js";
import { soundLibrary } from "../dist/sounds/library.js";
import { withChrome } from "../dist/visuals/browser.js";

// `claude` is installed by the deployment, not part of the image: without
// --require-claude, as in CI, its absence is only said.
const requireClaude = process.argv.includes("--require-claude");
// Run inside a deployed worker, this has its secrets; the browsers need none.
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;

const work = await mkdtemp(join(tmpdir(), "smoke-"));
const run = (command, args, env = cliEnv()) =>
  execProcess({ command, args, stdin: "", cwd: work, timeoutMs: 600_000, env });
const tool = (command, args) =>
  runTool(execProcess, command, args, { cwd: work, timeoutMs: 600_000 });
const ok = (what, detail = "") => console.log(`ok   ${what} ${detail}`.trim());

const python = (project, script, ...args) =>
  tool("uv", [
    ...["run", "--frozen", "--no-build", "--quiet", "--project", project],
    ...["python", script, ...args],
  ]);
const here = (path) => new URL(`../${path}`, import.meta.url).pathname;

// Each program answers with its version.
const pinned = async (folder) =>
  JSON.parse(await readFile(`/opt/${folder}/package.json`, "utf8"))
    .dependencies;
const claude = (await pinned("claude-lock"))["@anthropic-ai/claude-code"];
for (const [command, args, wanted] of [
  ...(requireClaude || existsSync("/opt/cli/bin/claude")
    ? [["claude", ["--version"], claude]]
    : []),
  ["codex", ["--version"], (await pinned("cli"))["@openai/codex"]],
  ["ffmpeg", ["-version"]],
  ["ffprobe", ["-version"]],
  ["rhubarb", ["--version"]],
  ["uv", ["--version"]],
]) {
  const r = await run(command, args);
  assert.equal(r.code, 0, `${command}: ${r.stderr}`);
  const said = r.stdout.trim().split("\n")[0];
  if (wanted) assert.ok(said.includes(wanted), `${command} says ${said}`);
  ok(command, said);
}

if (!existsSync("/opt/cli/bin/claude"))
  console.log("note claude is not installed here: the deployment installs it");

// The store of drawn scenes is one the render accepts (private, its own).
assert.ok(
  await openStore(join(tmpdir(), `media-parts-${process.getuid()}`)),
  "the store of drawn scenes is refused",
);
ok("the store of drawn scenes opens");

// Models load: Kokoro speaks, whisper.cpp hears it.
await writeFile(join(work, "say.txt"), "Git keeps snapshots.");
await python(
  here("voice/"),
  here("voice/kokoro_tts.py"),
  "say.txt",
  "af_heart",
  "say.wav",
);
ok("Kokoro speaks");
await tool("ffmpeg", [
  "-v",
  "error",
  "-i",
  "say.wav",
  "-ar",
  "16000",
  "16k.wav",
]);
const heard = await tool("whisper-cli", [
  ...["-m", process.env.WHISPER_MODEL, "-f", "16k.wav", "-nt", "-l", "en"],
]);
assert.match(heard.stdout, /snapshots/i);
ok("whisper.cpp hears it");
await python(here("voice/"), "-c", "import scipy.signal");
ok("the directed voice's measures load (scipy)");

// The sound library's model hears, and a sound is found and cut.
const made = join(work, "library");
await python(here("sounds/"), here("smoke/make_library.py"), made);
const find = async (folder) => {
  const job = await mkdtemp(join(work, "job-"));
  const library = soundLibrary({ exec: execProcess, folder }, job);
  // `library.py` reads SOUND_LIBRARY from the environment the tool gets.
  process.env.SOUND_LIBRARY = folder;
  await library.ready();
  const found = await library.find(
    [{ id: "m1", hear: "a short electronic beep", names: ["beep"] }],
    { without: [], kept: [] },
  );
  const [first] = found.m1;
  assert.ok(first, "no sound found");
  await library.cut([
    { file: "cut.flac", sound: first.sound, at: 0, shape: "hit", maxMs: 500 },
  ]);
  library.done();
  assert.ok((await stat(join(job, "cut.flac"))).size > 1000);
  return first.sound;
};
const mounted = process.env.SOUND_LIBRARY;
ok("the sound model hears, a sound is cut", await find(made));
if (existsSync(join(mounted, "sounds.json")))
  ok(`the sound library at ${mounted} is found`, await find(mounted));
else console.log(`note no sound library at ${mounted}: films get no effects`);

// The browser of the research starts with its own sandbox on.
const inside = async () => {
  const ours = await readlink("/proc/self/ns/user");
  const found = [];
  for (const pid of (await readdir("/proc")).filter((n) => /^\d+$/.test(n))) {
    const line = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
    if (!line.includes("--type=renderer")) continue;
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    // Its namespace may not even be readable from outside it: that is one too.
    const ns = await readlink(`/proc/${pid}/ns/user`).catch(() => "closed");
    found.push({ line, status, own: ns !== ours });
  }
  return found;
};
await withChrome(chromePath)(
  {
    cwd: await mkdtemp(join(work, "profile-")),
    proxy: "http://127.0.0.1:9",
    signal: AbortSignal.timeout(60_000),
  },
  async (page) => {
    const loaded = new Promise((done) =>
      page.on("Page.loadEventFired", () => done()),
    );
    await page.send("Page.enable");
    await page.send("Page.navigate", { url: "data:text/html,<h1>smoke</h1>" });
    await loaded;
    const { data } = await page.send("Page.captureScreenshot");
    assert.ok(String(data).length > 1000);
    const renderers = await inside();
    assert.ok(renderers.length > 0, "no renderer process seen");
    for (const r of renderers) {
      assert.ok(!r.line.includes("--no-sandbox"), "started without sandbox");
      assert.match(r.status, /^Seccomp:\s+2$/m, "renderer without seccomp");
      assert.ok(r.own, "renderer in the worker's user namespace");
    }
  },
);
ok("the research browser photographs, its renderer sandboxed");

// The render's browser draws frames from the prebuilt bundle.
const stills = join(work, "stills");
await remotionStills({
  inputProps: {
    storyboard: {
      schemaVersion: 1,
      channelId: "smoke",
      language: "en",
      width: 1080,
      height: 1920,
      fps: 30,
      look: "night",
      audio: { assetId: "none", durationMs: 4000 },
      captions: {
        style: "pop",
        words: [{ text: "now", startMs: 0, endMs: 400, highlight: false }],
      },
      scenes: [
        {
          id: "a",
          scene: "drawing@1",
          startMs: 0,
          endMs: 4000,
          side: "dark",
          props: {
            brief: EXAMPLE_DRAWING.idea,
            instead: null,
            drawing: EXAMPLE_DRAWING,
          },
        },
      ],
    },
    brandKit: DEFAULT_BRAND_KIT,
    zone: safeZoneFor([]),
    audioSrc: null,
  },
  frames: [40],
  scale: 0.36,
  dir: stills,
});
assert.ok((await stat(join(stills, "00.jpg"))).size > 5_000);
ok("the render browser draws a frame");

await rm(work, { recursive: true, force: true });
console.log("smoke: all good");
