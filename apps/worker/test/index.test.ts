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
      places: { ai: 2, voice: 1, render: 1 },
      handlers: "default",
      drawingCorrection: "whole",
      storyboardWay: "whole",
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
  test("the places of the lanes are a setting, and one switch goes back to one job at a time", () => {
    const places = (env: Record<string, string | undefined>) =>
      loadConfig({ ...base, ...env }, "/tmp").places;
    expect(places({ WORKER_AI_PLACES: "1" })).toEqual({
      ai: 1,
      voice: 1,
      render: 1,
    });
    expect(
      places({ WORKER_AI_PLACES: "3", WORKER_RENDER_PLACES: "0" }),
    ).toEqual({ ai: 3, voice: 1, render: 0 });
    expect(places({ WORKER_LANES: "off" })).toBeUndefined();
    for (const env of [
      { WORKER_LANES: "no" },
      { WORKER_AI_PLACES: "5" },
      { WORKER_AI_PLACES: "two" },
      { WORKER_VOICE_PLACES: "2" },
      { WORKER_RENDER_PLACES: "-1" },
      {
        WORKER_AI_PLACES: "0",
        WORKER_VOICE_PLACES: "0",
        WORKER_RENDER_PLACES: "0",
      },
    ])
      expect(() => places(env)).toThrow(/WORKER_|lane/);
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

test("a storyboard is written as today unless set (V12-68)", () => {
  const env = { STUDIO_URL: "http://studio", WORKER_TOKEN: "t" };
  const read = (way?: string, effort?: string) => {
    const c = loadConfig(
      {
        ...env,
        WORKER_STORYBOARD: way,
        WORKER_STORYBOARD_CORRECTION_EFFORT: effort,
      },
      "/tmp",
    );
    return [c.storyboardWay, c.storyboardCorrectionEffort];
  };
  expect(read()).toEqual(["whole", undefined]);
  expect(read("", "")).toEqual(["whole", undefined]);
  expect(read("parts", "medium")).toEqual(["parts", "medium"]);
  expect(() => read("half")).toThrow("WORKER_STORYBOARD must");
  expect(() => read("parts", "hard")).toThrow(
    "WORKER_STORYBOARD_CORRECTION_EFFORT",
  );
});

test("the way a drawing is corrected is today's unless set (V12-67)", () => {
  const env = { STUDIO_URL: "http://studio", WORKER_TOKEN: "t" };
  const way = (value?: string) =>
    loadConfig({ ...env, WORKER_DRAWING_CORRECTION: value }, "/tmp")
      .drawingCorrection;
  expect([way(), way(""), way("changes")]).toEqual([
    "whole",
    "whole",
    "changes",
  ]);
  expect(() => way("both")).toThrow("WORKER_DRAWING_CORRECTION");
});
