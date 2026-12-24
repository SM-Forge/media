import { readFileSync, writeFileSync } from "node:fs";
import type { Exec, ProcessRequest, ProcessResult } from "../src/index.js";

interface Fixture extends ProcessResult {
  lastMessage?: string | null;
}

export function fixture(path: string): Fixture {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8"),
  ) as Fixture;
}

/** An Exec that replays a recorded CLI run (and writes codex's last-message file); `calls` keeps the requests. */
export function replay(
  path: string | Fixture,
): Exec & { calls: ProcessRequest[] } {
  const f = typeof path === "string" ? fixture(path) : path;
  const calls: ProcessRequest[] = [];
  const exec = async (request: ProcessRequest) => {
    calls.push(request);
    for (const line of f.stdout.split("\n")) request.onLine?.(line);
    const o = request.args.indexOf("-o");
    if (o >= 0 && f.lastMessage)
      writeFileSync(request.args[o + 1]!, f.lastMessage);
    return {
      code: f.code,
      stdout: f.stdout,
      stderr: f.stderr,
      timedOut: f.timedOut,
      durationMs: f.durationMs,
    };
  };
  return Object.assign(exec, { calls });
}
