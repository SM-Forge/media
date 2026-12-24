export const WORKER_RUNTIMES = ["macos-gpu", "linux-cpu"] as const;
export type WorkerRuntime = (typeof WORKER_RUNTIMES)[number];

/** Reads WORKER_RUNTIME; the container image defaults to linux-cpu (TRD §10.1). */
export function resolveRuntime(
  env: Record<string, string | undefined>,
): WorkerRuntime {
  const value = env.WORKER_RUNTIME ?? "linux-cpu";
  if (!(WORKER_RUNTIMES as readonly string[]).includes(value)) {
    throw new Error(
      `WORKER_RUNTIME must be one of ${WORKER_RUNTIMES.join(", ")}`,
    );
  }
  return value as WorkerRuntime;
}

export interface WorkerConfig {
  /** The Studio's base URL; the worker only ever talks to it (pull-only, ADR-0002). */
  studioUrl: string;
  /** WORKER_TOKEN, sent as a bearer token; never logged, never given to an agent. */
  workerToken: string;
  runtime: WorkerRuntime;
  /** Each job gets a private temporary folder under it, deleted afterwards (TRD §7). */
  workdirRoot: string;
  /** TRD §4.2: a heartbeat every 10 s, so a cancelled job stops soon. */
  heartbeatMs: number;
  /** `noop` answers jobs with fixed outputs, for smoke tests; `default` runs the real handlers. */
  handlers: "default" | "noop";
  /** WHISPER_MODEL: the whisper.cpp model file the voice job needs (FR-VO-5). */
  whisperModel: string | undefined;
  /** YOUTUBE_API_KEY: YouTube Data API key for the `youtube_search` trend source; never logged. */
  youtubeApiKey: string | undefined;
  /** The commit it was started on, for the log; only known under launchd (V12-12). */
  commit?: string;
}

export function loadConfig(
  env: Record<string, string | undefined>,
  tmp: string,
): WorkerConfig {
  if (!env.STUDIO_URL) throw new Error("STUDIO_URL is required");
  if (!env.WORKER_TOKEN) throw new Error("WORKER_TOKEN is required");
  const handlers = env.WORKER_HANDLERS ?? "default";
  if (handlers !== "default" && handlers !== "noop")
    throw new Error("WORKER_HANDLERS must be default or noop");
  const heartbeatMs = Number(env.HEARTBEAT_MS ?? 10_000);
  if (!Number.isInteger(heartbeatMs) || heartbeatMs < 100)
    throw new Error("HEARTBEAT_MS must be an integer ≥ 100");
  return {
    studioUrl: env.STUDIO_URL.replace(/\/+$/, ""),
    workerToken: env.WORKER_TOKEN,
    runtime: resolveRuntime(env),
    workdirRoot: env.WORKDIR_ROOT || tmp,
    heartbeatMs,
    handlers,
    whisperModel: env.WHISPER_MODEL || undefined,
    youtubeApiKey: env.YOUTUBE_API_KEY || undefined,
  };
}
