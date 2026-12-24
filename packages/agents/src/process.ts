import { spawn } from "node:child_process";

export interface ProcessRequest {
  command: string;
  args: string[];
  stdin: string;
  cwd: string;
  timeoutMs: number;
  env: Record<string, string>;
  /** Aborted: the command and everything it started are killed. */
  signal?: AbortSignal | undefined;
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

/** How adapters start a CLI. Tests replace it with recorded outputs, so CI never calls a real CLI (TS-4). */
export type Exec = (request: ProcessRequest) => Promise<ProcessResult>;

/** Captured output is capped so a runaway CLI cannot exhaust memory. */
const MAX_OUTPUT = 16 * 1024 * 1024;

/** The same runner, with every command killed once `signal` aborts. */
export const withSignal =
  (exec: Exec, signal: AbortSignal): Exec =>
  (request) =>
    exec({ ...request, signal });

/** Runs a command in its own process group; on timeout or abort the whole group is killed. */
export const execProcess: Exec = (request) =>
  new Promise((resolve, reject) => {
    if (request.signal?.aborted) {
      reject(new Error("cancelled before it started"));
      return;
    }
    const started = Date.now();
    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      env: request.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const kill = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, request.timeoutMs);
    request.signal?.addEventListener("abort", kill, { once: true });
    const settled = () => {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", kill);
    };
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString();
    });
    child.on("error", (error) => {
      settled();
      reject(error);
    });
    child.on("close", (code) => {
      settled();
      resolve({
        code,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
    child.stdin.on("error", () => {}); // a CLI may exit before reading its prompt
    child.stdin.end(request.stdin);
  });

/**
 * The environment a CLI gets: only what it needs to find itself and its own
 * login (HOME), plus `extra` names a caller adds for its own CLI. Never the
 * Studio's or the worker's secrets (TRD §4.1).
 */
export function cliEnv(
  source: NodeJS.ProcessEnv = process.env,
  extra: readonly string[] = [],
): Record<string, string> {
  const keep = [
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TERM",
    "CODEX_HOME",
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: "0", NO_COLOR: "1" };
  for (const key of [...keep, ...extra])
    if (source[key]) env[key] = source[key];
  return env;
}
