import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/index.js";

describe("loadConfig", () => {
  test("defaults", () => {
    expect(loadConfig({})).toEqual({
      port: 8080,
      host: "0.0.0.0",
      databaseUrl: undefined,
      logLevel: "info",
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
      }),
    ).toEqual({
      port: 3000,
      host: "127.0.0.1",
      databaseUrl: "postgres://db/x",
      logLevel: "debug",
      workerToken: "t",
      storage: undefined,
      webDir: "/srv/web",
    });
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
  test("rejects a bad port", () => {
    expect(() => loadConfig({ PORT: "eighty" })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT/);
  });
});
