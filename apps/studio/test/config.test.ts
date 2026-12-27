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
  test("rejects a bad port", () => {
    expect(() => loadConfig({ PORT: "eighty" })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT/);
  });
});
