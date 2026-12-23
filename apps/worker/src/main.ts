import { tmpdir } from "node:os";
import { ClaudeCliRunner, CodexCliRunner, execProcess } from "@media/agents";
import { loadConfig } from "./config.js";
import { noopHandlers } from "./handlers.js";
import { jsonLog } from "./log.js";
import { createHandlers } from "./registry.js";
import { remotionRender, remotionStill } from "./render.js";
import { parseStyleArgs, runStyleCommand } from "./style/command.js";
import { StudioClient } from "./studio-client.js";
import { Worker } from "./worker.js";

const runners = {
  "claude-cli": new ClaudeCliRunner(),
  "codex-cli": new CodexCliRunner(),
};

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

const config = loadConfig(process.env, tmpdir());
const studio = new StudioClient(config.studioUrl, config.workerToken);
const worker = new Worker(
  config,
  studio,
  config.handlers === "noop"
    ? noopHandlers
    : createHandlers(
        runners,
        { exec: execProcess, whisperModel: config.whisperModel },
        { exec: execProcess, render: remotionRender },
        remotionStill,
        { fetch: globalThis.fetch, youtubeApiKey: config.youtubeApiKey },
      ),
  jsonLog,
);

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => stop.abort());
await worker.run(stop.signal);
