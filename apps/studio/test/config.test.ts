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
      }),
    ).toEqual({
      port: 3000,
      host: "127.0.0.1",
      databaseUrl: "postgres://db/x",
      logLevel: "debug",
      workerToken: "t",
    });
  });
  test("rejects a bad port", () => {
    expect(() => loadConfig({ PORT: "eighty" })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT/);
  });
});
