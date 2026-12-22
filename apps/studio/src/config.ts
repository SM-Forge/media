// Runtime configuration from the environment. Secrets never have defaults
// here: locally, compose.yaml passes non-secret dev values; from CP-1 they
// come from Infisical (`infisical run --env=dev`), never from a .env file.
export interface Config {
  port: number;
  host: string;
  databaseUrl: string | undefined;
  logLevel: string;
  /** Bearer token the worker presents (TRD §4.2); from Infisical after CP-1. */
  workerToken: string | undefined;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error("PORT must be a TCP port");
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    databaseUrl: env.DATABASE_URL || undefined,
    logLevel: env.LOG_LEVEL ?? "info",
    workerToken: env.WORKER_TOKEN || undefined,
  };
}
