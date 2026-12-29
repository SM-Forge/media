import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliRunner, CodexCliRunner, execProcess } from "@media/agents";
import { gpuCheck } from "./audio/gpu.js";
import { measured } from "./agent.js";
import { Awake, caffeinate } from "./awake.js";
import { loadConfig } from "./config.js";
import { noopHandlers } from "./handlers.js";
import { jsonLog } from "./log.js";
import { Logins } from "./logins.js";
import { createHandlers } from "./registry.js";
import {
  chromePath,
  remotionRender,
  remotionStill,
  remotionStills,
  remotionThumbnails,
} from "./render.js";
import { selfUpdate } from "./self-update.js";
import { parseStyleArgs, runStyleCommand } from "./style/command.js";
import { StudioClient } from "./studio-client.js";
import { Uploads } from "./uploads.js";
import { withChrome } from "./visuals/browser.js";
import { photographer } from "./visuals/page.js";
import { PublicWeb } from "./visuals/web.js";
import { Worker } from "./worker.js";

// Only `claude` gets its token (TRD §4.1): what else this process starts, such
// as Remotion's browser, inherits its environment, so the token leaves it here.
const claude = new ClaudeCliRunner(execProcess, "claude", { ...process.env });
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
const cli = {
  "claude-cli": claude,
  "codex-cli": new CodexCliRunner(),
};
const runners = measured(cli, ({ usage, ...run }) =>
  jsonLog("info", "agent run", { ...run, ...usage }),
);

// `style`: STYLE.md from local reference videos (FR-CH-3), then exit.
if (process.argv[2] === "style") {
  const summary = await runStyleCommand(
    parseStyleArgs(process.argv.slice(3)),
    {
      exec: execProcess,
      runners,
      whisperModel: process.env.WHISPER_MODEL || undefined,
    },
    tmpdir(),
  );
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exit(0);
}

// `gpu-check`: can this process compute on the Mac's GPU (T6, V1-26b)?
if (process.argv[2] === "gpu-check") {
  const report = await gpuCheck(execProcess, tmpdir());
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exit(report.device === "mps" ? 0 : 1);
}

const config = loadConfig(process.env, tmpdir());
delete process.env.MODAL_VOICE_KEY;
// The image holds no sounds: their folder is mounted (POC-5).
if (config.runtime === "linux-cpu" && config.handlers === "default") {
  const folder = process.env.SOUND_LIBRARY || join(homedir(), "media-sounds");
  if (!existsSync(join(folder, "sounds.json")))
    jsonLog("warn", "sound library missing: films get no sound effects", {
      folder,
    });
}
// Under launchd, start.sh keeps the checkout on `main` (V12-12, ADR-M13).
const update =
  process.env.WORKER_SELF_UPDATE === "on"
    ? await selfUpdate(execProcess, process.cwd(), homedir())
    : undefined;
const awake = new Awake(
  process.platform === "darwin" ? caffeinate() : undefined,
  jsonLog,
);
// A worker reads the AI limits because it has the logins, wherever it runs
// (POC-7): the Studio asks by what the claim says. Smoke-test handlers never do.
const real = config.handlers === "default";
const logins = real
  ? new Logins(
      {
        "claude-cli": () => cli["claude-cli"].loggedIn(tmpdir()),
        "codex-cli": () => cli["codex-cli"].loggedIn(tmpdir()),
      },
      jsonLog,
    )
  : undefined;
await logins?.check();
const stopWatching = logins?.watch();
const studio = new StudioClient(
  config.studioUrl,
  config.workerToken,
  fetch,
  awake.until,
  real ? () => cli["codex-cli"].readLimits(tmpdir()) : undefined,
  real ? () => cli["claude-cli"].probe(tmpdir()) : undefined,
  logins?.now,
);
if (real)
  cli["claude-cli"].onLimits = (reading) => {
    jsonLog("info", "Claude limits read", { found: !!reading });
    studio.reportClaude(reading);
  };
const worker = new Worker(
  { ...config, commit: update?.commit },
  studio,
  config.handlers === "noop"
    ? noopHandlers
    : createHandlers(
        runners,
        {
          exec: execProcess,
          whisperModel: config.whisperModel,
          modalVoice: config.modalVoice,
        },
        {
          exec: execProcess,
          render: remotionRender,
          whisperModel: config.whisperModel,
          say: (report) => jsonLog("info", "final times", { ...report }),
        },
        remotionStill,
        { fetch: globalThis.fetch, youtubeApiKey: config.youtubeApiKey },
        {
          exec: execProcess,
          web: new PublicWeb(),
          photograph: photographer(withChrome(chromePath)),
        },
        {
          exec: execProcess,
          stills: remotionStills,
          correction: config.drawingCorrection,
          say: (report) =>
            jsonLog(report.drawn ? "info" : "warn", "drawing", { ...report }),
          sum: (count) =>
            jsonLog("info", "drawings of the storyboard", { ...count }),
        },
        {
          exec: execProcess,
          say: (report) => jsonLog("warn", "no sound effects", { ...report }),
          sum: (count) =>
            jsonLog("info", "sounds of the preview", { ...count }),
          online: {
            web: new PublicWeb(),
            say: (report) => jsonLog("info", "sounds online", { ...report }),
          },
        },
        {
          exec: execProcess,
          thumbnails: remotionThumbnails,
          say: (report) => jsonLog("info", "thumbnails", { ...report }),
        },
      ),
  jsonLog,
  update?.waits,
  awake,
);

// On the Mac, say once whether the voice engine reaches the GPU: under
// launchd this is the T6 proof (V1-26b). A CPU fallback still works, slower.
if (config.runtime === "macos-gpu" && config.handlers !== "noop")
  gpuCheck(execProcess, tmpdir()).then(
    (report) =>
      jsonLog(report.device === "mps" ? "info" : "warn", "gpu", { ...report }),
    (error: unknown) =>
      jsonLog("warn", "gpu check failed", { error: (error as Error).message }),
  );

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => stop.abort());
await Promise.all([
  // It also ends by itself, for an update (V12-12): then the uploads end too,
  // or this process stays and launchd never starts the new version.
  worker.run(stop.signal).finally(() => stop.abort()),
  new Uploads(studio, jsonLog).run(stop.signal),
]);
stopWatching?.();
awake.stop();
