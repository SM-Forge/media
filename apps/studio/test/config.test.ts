import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/index.js";

describe("loadConfig", () => {
  test("defaults", () => {
    expect(loadConfig({})).toEqual({
      port: 8080,
      host: "0.0.0.0",
      databaseUrl: undefined,
      logLevel: "info",
      publicUrl: "http://localhost:8080",
      signInUrl: "http://localhost:8080",
      trendScanCron: "30 5 * * *",
    });
  });
  test("reads the environment", () => {
    expect(
      loadConfig({
        PORT: "3000",
        HOST: "127.0.0.1",
        DATABASE_URL: "postgres://db/x",
        LOG_LEVEL: "debug",
        WORKER_TOKEN: "t",
        WEB_DIR: "/srv/web",
        TREND_SCAN_CRON: "0 6 * * 1-5",
      }),
    ).toEqual({
      port: 3000,
      host: "127.0.0.1",
      databaseUrl: "postgres://db/x",
      logLevel: "debug",
      workerToken: "t",
      storage: undefined,
      webDir: "/srv/web",
      publicUrl: "http://localhost:3000",
      signInUrl: "http://localhost:3000",
      trendScanCron: "0 6 * * 1-5",
    });
  });
  test("daily trend scans (FR-TP-2): a 5-field cron, or off", () => {
    expect(
      loadConfig({ TREND_SCAN_CRON: "off" }).trendScanCron,
    ).toBeUndefined();
    expect(loadConfig({ TREND_SCAN_CRON: " " }).trendScanCron).toBe(
      "30 5 * * *",
    );
    expect(() => loadConfig({ TREND_SCAN_CRON: "every day" })).toThrow(
      /5-field cron/,
    );
  });
  test("Telegram (FR-NT-1): both values or none; a numeric chat id; the public link", () => {
    expect(loadConfig({}).telegram).toBeUndefined();
    expect(
      loadConfig({ TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-42" })
        .telegram,
    ).toEqual({ botToken: "123:abc", chatId: "-42" });
    expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: "123:abc" })).toThrow(
      /set together/,
    );
    expect(() =>
      loadConfig({ TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "@me" }),
    ).toThrow(/numeric chat id/);
    expect(
      loadConfig({ STUDIO_PUBLIC_URL: "http://studio.local:8080/" }).publicUrl,
    ).toBe("http://studio.local:8080");
    expect(() => loadConfig({ STUDIO_PUBLIC_URL: "studio" })).toThrow(
      /STUDIO_PUBLIC_URL/,
    );
  });
  test("storage from the R2_* variables (MinIO before CP-1)", () => {
    const env = {
      R2_ENDPOINT: "http://minio:9000",
      R2_BUCKET: "media-local",
      R2_ACCESS_KEY_ID: "a",
      R2_SECRET_ACCESS_KEY: "b",
    };
    expect(loadConfig(env).storage).toEqual({
      endpoint: "http://minio:9000",
      publicEndpoint: undefined,
      bucket: "media-local",
      accessKeyId: "a",
      secretAccessKey: "b",
    });
    expect(
      loadConfig({ ...env, R2_PUBLIC_ENDPOINT: "http://127.0.0.1:9000" })
        .storage?.publicEndpoint,
    ).toBe("http://127.0.0.1:9000");
    expect(() => loadConfig({ R2_ENDPOINT: "http://minio:9000" })).toThrow(
      /R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY missing/,
    );
  });
  test("the key for accounts: without it there is no vault, a wrong one is refused", () => {
    expect(loadConfig({}).vault).toBeUndefined();
    const key = randomBytes(32).toString("base64");
    expect(loadConfig({ POSTING_TOKEN_KEY: `1:${key}` }).vault).toBeDefined();
    expect(() => loadConfig({ POSTING_TOKEN_KEY: "short" })).toThrow(
      /POSTING_TOKEN_KEY must be/,
    );
  });
  test("simulated platforms are asked for by name, and never in the live Studio (FR-PO-8)", () => {
    const on = { POSTING_PLATFORMS: "simulated" };
    const storage = (endpoint: string) => ({
      R2_ENDPOINT: endpoint,
      R2_BUCKET: "media-local",
      R2_ACCESS_KEY_ID: "a",
      R2_SECRET_ACCESS_KEY: "b",
    });
    expect(loadConfig({}).postingPlatforms).toBeUndefined();
    expect(loadConfig(on).postingPlatforms).toBe("simulated");
    expect(
      loadConfig({ ...on, ...storage("http://minio:9000") }).postingPlatforms,
    ).toBe("simulated");
    for (const live of [
      storage("https://account.r2.cloudflarestorage.com"),
      { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "1" },
    ])
      expect(() => loadConfig({ ...on, ...live })).toThrow(/for development/);
    expect(() => loadConfig({ POSTING_PLATFORMS: "real" })).toThrow(
      /must be simulated/,
    );
  });
  test("each company switches on with its own keys, never with half of them or beside the simulator (#373)", () => {
    const meta = { META_APP_ID: "1", META_APP_SECRET: "made-up" };
    const google = {
      GOOGLE_CLIENT_ID: "made-up",
      GOOGLE_CLIENT_SECRET: "made-up",
    };
    // As compose.r2.yaml passes what is not set.
    expect(
      loadConfig({ META_APP_ID: "", META_APP_SECRET: "", GOOGLE_CLIENT_ID: "" })
        .postingPlatforms,
    ).toBeUndefined();
    expect(loadConfig(meta).postingPlatforms).toEqual({
      meta: { appId: "1", appSecret: "made-up" },
    });
    expect(
      loadConfig({ ...meta, ...google, META_LOGIN_CONFIG_ID: "7" })
        .postingPlatforms,
    ).toEqual({
      meta: { appId: "1", appSecret: "made-up", configId: "7" },
      google: { clientId: "made-up", clientSecret: "made-up" },
    });
    expect(() => loadConfig({ META_APP_ID: "1" })).toThrow(/set together/);
    expect(() => loadConfig({ GOOGLE_CLIENT_SECRET: "x" })).toThrow(
      /set together/,
    );
    expect(() =>
      loadConfig({ ...google, POSTING_PLATFORMS: "simulated" }),
    ).toThrow(/not set together with the keys/);
  });
  test("the way back from a sign-in is this computer, or an https address", () => {
    const at = (POSTING_SIGN_IN_URL: string) =>
      loadConfig({ POSTING_SIGN_IN_URL }).signInUrl;
    expect(at("https://studio.example/")).toBe("https://studio.example");
    expect(at("http://localhost:9090")).toBe("http://localhost:9090");
    for (const bad of [
      "http://studio.example",
      "studio",
      "https://studio.example/path",
      "ftp://localhost",
    ])
      expect(() => at(bad)).toThrow(/POSTING_SIGN_IN_URL/);
  });
  test("rejects a bad port", () => {
    expect(() => loadConfig({ PORT: "eighty" })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT/);
  });
});

test("FR-PO-1: Buffer is opt-in in production alone, never beside the simulator", () => {
  const enabled = { TIKTOK_BUFFER: "on", DEPLOY_ENVIRONMENT: "prod" };
  expect(loadConfig(enabled).postingPlatforms).toEqual({ buffer: true });
  expect(
    loadConfig({ DEPLOY_ENVIRONMENT: "prod" }).postingPlatforms,
  ).toBeUndefined();
  for (const DEPLOY_ENVIRONMENT of ["staging", "development", undefined])
    expect(
      loadConfig({ ...enabled, DEPLOY_ENVIRONMENT }).postingPlatforms,
    ).toBeUndefined();
  expect(() =>
    loadConfig({ ...enabled, POSTING_PLATFORMS: "simulated" }),
  ).toThrow("simulated");
});
