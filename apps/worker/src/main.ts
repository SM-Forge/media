import { tmpdir } from "node:os";
import { ClaudeCliRunner, CodexCliRunner } from "@media/agents";
import { loadConfig } from "./config.js";
import { noopHandlers } from "./handlers.js";
import { jsonLog } from "./log.js";
import { createHandlers } from "./registry.js";
import { StudioClient } from "./studio-client.js";
import { Worker } from "./worker.js";

const config = loadConfig(process.env, tmpdir());
const studio = new StudioClient(config.studioUrl, config.workerToken);
const worker = new Worker(
  config,
  studio,
  config.handlers === "noop"
    ? noopHandlers
    : createHandlers({
        "claude-cli": new ClaudeCliRunner(),
        "codex-cli": new CodexCliRunner(),
      }),
  jsonLog,
);

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => stop.abort());
await worker.run(stop.signal);
