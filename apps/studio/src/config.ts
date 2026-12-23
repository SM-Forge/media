import type { TelegramConfig } from "./notify/notifications.js";
import type { StorageConfig } from "./storage/object-store.js";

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
  /** S3-API object storage: R2 from CP-1, MinIO before (TRD §9). Unset without R2_ENDPOINT. */
  storage: StorageConfig | undefined;
  /** Folder of the built web app; unset means the one next to dist/main.js, if built. */
  webDir: string | undefined;
  /** FR-NT-1: unset until the owner creates the bot; notifications are then off. */
  telegram: TelegramConfig | undefined;
  /** The Studio address the owner opens; links in notifications point here. */
  publicUrl: string;
  /** Daily trend scans (FR-TP-2), a UTC cron; undefined when off. */
  trendScanCron: string | undefined;
}

function telegramConfig(
  env: Record<string, string | undefined>,
): TelegramConfig | undefined {
  const botToken = env.TELEGRAM_BOT_TOKEN || undefined;
  const chatId = env.TELEGRAM_CHAT_ID || undefined;
  if (!botToken && !chatId) return undefined;
  if (!botToken || !chatId)
    throw new Error(
      "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set together or not at all",
    );
  if (!/^-?\d+$/.test(chatId))
    throw new Error("TELEGRAM_CHAT_ID must be a numeric chat id");
  return { botToken, chatId };
}

function storageConfig(
  env: Record<string, string | undefined>,
): StorageConfig | undefined {
  if (!env.R2_ENDPOINT) return undefined;
  const missing = [
    "R2_BUCKET",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
  ].filter((k) => !env[k]);
  if (missing.length > 0)
    throw new Error(`R2_ENDPOINT is set but ${missing.join(", ")} missing`);
  return {
    endpoint: env.R2_ENDPOINT,
    publicEndpoint: env.R2_PUBLIC_ENDPOINT || undefined,
    bucket: env.R2_BUCKET!,
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
  };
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
    storage: storageConfig(env),
    webDir: env.WEB_DIR || undefined,
    telegram: telegramConfig(env),
    publicUrl: publicUrl(env.STUDIO_PUBLIC_URL, port),
    trendScanCron: trendScanCron(env.TREND_SCAN_CRON),
  };
}

/** TREND_SCAN_CRON (UTC): when the daily trend scans start; `off` disables them. Default 05:30. */
function trendScanCron(value: string | undefined): string | undefined {
  if (value === "off") return undefined;
  const cron = value?.trim() || "30 5 * * *";
  if (cron.split(/\s+/).length !== 5)
    throw new Error("TREND_SCAN_CRON must be a 5-field cron expression or off");
  return cron;
}

function publicUrl(value: string | undefined, port: number): string {
  if (!value) return `http://localhost:${port}`;
  if (!/^https?:\/\/[^\s/]+(\/\S*)?$/.test(value))
    throw new Error("STUDIO_PUBLIC_URL must be an http(s) URL");
  return value.replace(/\/+$/, "");
}
