import { describe, expect, test } from "vitest";
import { defaultAgentOrder, loadConfig, resolveRuntime } from "../src/index.js";

test("runtime defaults to linux-cpu and accepts macos-gpu", () => {
  expect(resolveRuntime({})).toBe("linux-cpu");
  expect(resolveRuntime({ WORKER_RUNTIME: "macos-gpu" })).toBe("macos-gpu");
});

test("an unknown runtime is rejected", () => {
  expect(() => resolveRuntime({ WORKER_RUNTIME: "windows" })).toThrow(
    /WORKER_RUNTIME/,
  );
});

test("the worker reads the agent order from @media/agents", () => {
  expect(defaultAgentOrder()[0]).toBe("claude-cli");
});

describe("loadConfig", () => {
  const base = { STUDIO_URL: "http://studio:8080/", WORKER_TOKEN: "t" };
  test("defaults", () => {
    expect(loadConfig(base, "/tmp")).toEqual({
      studioUrl: "http://studio:8080",
      workerToken: "t",
      runtime: "linux-cpu",
      workdirRoot: "/tmp",
      heartbeatMs: 10_000,
      handlers: "default",
      whisperModel: undefined,
    });
  });
  test("reads the environment", () => {
    const c = loadConfig(
      {
        ...base,
        WORKER_RUNTIME: "macos-gpu",
        WORKDIR_ROOT: "/work",
        HEARTBEAT_MS: "1000",
        WORKER_HANDLERS: "noop",
        WHISPER_MODEL: "/models/ggml-small.bin",
      },
      "/tmp",
    );
    expect(c).toMatchObject({
      runtime: "macos-gpu",
      workdirRoot: "/work",
      heartbeatMs: 1000,
      handlers: "noop",
      whisperModel: "/models/ggml-small.bin",
    });
  });
  test("refuses missing or bad values", () => {
    expect(() => loadConfig({ WORKER_TOKEN: "t" }, "/tmp")).toThrow(
      /STUDIO_URL/,
    );
    expect(() => loadConfig({ STUDIO_URL: "http://s" }, "/tmp")).toThrow(
      /WORKER_TOKEN/,
    );
    expect(() =>
      loadConfig({ ...base, WORKER_HANDLERS: "all" }, "/tmp"),
    ).toThrow(/WORKER_HANDLERS/);
    expect(() => loadConfig({ ...base, HEARTBEAT_MS: "5" }, "/tmp")).toThrow(
      /HEARTBEAT_MS/,
    );
  });
});
