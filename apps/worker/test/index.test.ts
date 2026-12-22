import { expect, test } from "vitest";
import { defaultAgentOrder, resolveRuntime } from "../src/index.js";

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
