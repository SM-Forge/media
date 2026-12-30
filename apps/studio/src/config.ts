import type { TelegramConfig } from "./notify/notifications.js";
import type { RealKeys } from "./posting/real/index.js";
import { isLocal } from "./posting/sign-ins.js";
import { Vault } from "./posting/vault.js";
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
  /** Seals the access of accounts (FR-PO-2); without it none can be connected. */
  vault: Vault | undefined;
  /** What the Studio posts to. Undefined: nowhere, and nothing is called. */
  postingPlatforms: "simulated" | RealKeys | undefined;
  /** This Studio as Meta and Google know it: they send the owner back here (ADR-M23). */
  signInUrl: string;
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
  const ownerId =
    env.TELEGRAM_USER_ID || (chatId.startsWith("-") ? undefined : chatId);
  if (ownerId && !/^\d+$/.test(ownerId))
    throw new Error("TELEGRAM_USER_ID must be a numeric user id");
  return { botToken, chatId, ownerId };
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
  const storage = storageConfig(env);
  const telegram = telegramConfig(env);
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error("PORT must be a TCP port");
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    databaseUrl: env.DATABASE_URL || undefined,
    logLevel: env.LOG_LEVEL ?? "info",
    workerToken: env.WORKER_TOKEN || undefined,
    storage,
    webDir: env.WEB_DIR || undefined,
    telegram,
    publicUrl: publicUrl(env.STUDIO_PUBLIC_URL, port),
    trendScanCron: trendScanCron(env.TREND_SCAN_CRON),
    vault: env.POSTING_TOKEN_KEY ? new Vault(env.POSTING_TOKEN_KEY) : undefined,
    postingPlatforms: postingPlatforms(
      env.POSTING_PLATFORMS,
      realKeys(env),
      telegram !== undefined ||
        (storage !== undefined && !onThisMachine(storage)),
    ),
    signInUrl: signInUrl(env.POSTING_SIGN_IN_URL, port),
  };
}

/**
 * The Studio's app at each company (V13-9). Each one switches on by itself,
 * and half of it is a mistake that is better seen at the start.
 */
function realKeys(
  env: Record<string, string | undefined>,
): RealKeys | undefined {
  const pair = (id: string, secret: string) => {
    if (!env[id] && !env[secret]) return undefined;
    if (!env[id] || !env[secret])
      throw new Error(`${id} and ${secret} are set together or not at all`);
    return [env[id], env[secret]] as const;
  };
  const meta = pair("META_APP_ID", "META_APP_SECRET");
  const google = pair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
  const buffer =
    env.DEPLOY_ENVIRONMENT === "prod" && env.TIKTOK_BUFFER === "on";
  if (!meta && !google && !buffer) return undefined;
  return {
    ...(buffer && { buffer }),
    ...(meta && {
      meta: {
        appId: meta[0],
        appSecret: meta[1],
        configId: env.META_LOGIN_CONFIG_ID || undefined,
      },
    }),
    ...(google && { google: { clientId: google[0], clientSecret: google[1] } }),
  };
}

/** Both companies take plain http only for this computer itself. */
function signInUrl(value: string | undefined, port: number): string {
  if (!value) return `http://localhost:${port}`;
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    url.origin !== value.replace(/\/$/, "") ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLocal(url.hostname))
    )
  )
    throw new Error(
      "POSTING_SIGN_IN_URL must be https://<name> or http://localhost:<port>",
    );
  return url.origin;
}

/** MinIO, of Compose or of a test. Every other address holds real films. */
const onThisMachine = ({ endpoint }: StorageConfig): boolean =>
  ["minio", "localhost", "127.0.0.1"].includes(new URL(endpoint).hostname);

/**
 * FR-PO-8: the simulated platforms are asked for by name, and never beside
 * what only the live Studio has. It would say "posted" about videos that are
 * nowhere, so it does not start.
 */
function postingPlatforms(
  value: string | undefined,
  keys: RealKeys | undefined,
  live: boolean,
): Config["postingPlatforms"] {
  if (!value) return keys;
  if (value !== "simulated")
    throw new Error("POSTING_PLATFORMS must be simulated or not set");
  if (keys)
    throw new Error(
      "POSTING_PLATFORMS=simulated is not set together with the keys of Meta or Google or with Buffer",
    );
  if (live)
    throw new Error(
      "POSTING_PLATFORMS=simulated is for development: not with Telegram or real storage",
    );
  return value;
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
