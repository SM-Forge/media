import { cliEnv, type Exec } from "@media/agents";
import { JobFailure, LastingFailure } from "../handlers.js";

/** Variables the audio tools may need besides cliEnv's: model and package caches. Never a secret. */
const TOOL_ENV = [
  "HF_HOME",
  "HF_HUB_OFFLINE",
  "SOUND_LIBRARY",
  "UV_CACHE_DIR",
  "UV_NO_SYNC",
  "UV_OFFLINE",
  "UV_PROJECT_ENVIRONMENT",
  "UV_PYTHON_INSTALL_DIR",
  "XDG_CACHE_HOME",
];

/** The environment of FFmpeg, whisper.cpp and the TTS engine: no Studio or worker secret (TRD §4.1). */
export function toolEnv(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env = cliEnv(source);
  for (const key of TOOL_ENV) if (source[key]) env[key] = source[key];
  return env;
}

/** The last lines of a tool's stderr, enough to tell the owner what went wrong. */
function tail(text: string, lines = 8): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

/** Runs one tool; a non-zero exit or a timeout fails the job with the tool's own words. */
export async function runTool(
  exec: Exec,
  command: string,
  args: string[],
  {
    cwd,
    timeoutMs,
    notInstalled,
  }: {
    cwd: string;
    timeoutMs: number;
    /** The exit code that says the tool misses a part: trying again cannot help. */
    notInstalled?: number;
  },
): Promise<{ stdout: string; stderr: string }> {
  const result = await exec({
    command,
    args,
    stdin: "",
    cwd,
    timeoutMs,
    env: toolEnv(),
  });
  if (result.timedOut)
    throw new JobFailure(
      "timeout",
      `${command} took longer than ${Math.round(timeoutMs / 1000)} s`,
    );
  if (notInstalled !== undefined && result.code === notInstalled)
    throw new LastingFailure("worker_setup", tail(result.stderr, 1));
  if (result.code !== 0)
    throw new JobFailure(
      "error",
      `${command} exited with ${result.code}: ${tail(result.stderr)}`,
    );
  return { stdout: result.stdout, stderr: result.stderr };
}
