import type { JobProgress } from "@media/schema";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Pulse } from "../src/pulse.js";

// FR-PL-10: the Studio shows what a job is doing, without a call per frame.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a slow heartbeat never overlaps the next, and the latest news wins", async () => {
  const sent: (JobProgress | undefined)[] = [];
  let release = () => {};
  const pulse = new Pulse(10_000, async (p) => {
    sent.push(p);
    await new Promise<void>((r) => (release = r));
  });
  pulse.report({ phase: "speaking" });
  pulse.report({ phase: "polishing" });
  pulse.report({ phase: "timing" });
  expect(sent).toEqual([{ phase: "speaking" }]);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toEqual([{ phase: "speaking" }, { phase: "timing" }]);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent).toHaveLength(2);
  pulse.stop();
});

test("a new percentage goes out every 2 s; without news every interval", async () => {
  const sent: (JobProgress | undefined)[] = [];
  const pulse = new Pulse(10_000, async (p) => {
    sent.push(p);
  });
  pulse.report({ phase: "rendering", percent: 0 });
  for (let percent = 1; percent <= 40; percent += 1) {
    await vi.advanceTimersByTimeAsync(100);
    pulse.report({ phase: "rendering", percent });
  }
  expect(sent.map((p) => p!.percent)).toEqual([0, 20, 40]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent).toHaveLength(5);
  pulse.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toHaveLength(5);
});

test("another page goes out at once", async () => {
  const sent: (JobProgress | undefined)[] = [];
  const pulse = new Pulse(10_000, async (p) => {
    sent.push(p);
  });
  for (const [site, pages] of [
    ["git-scm.com", 1],
    ["kernel.org", 2],
    ["kernel.org", 2],
    ["kernel.org", 3],
  ] as const) {
    pulse.report({ phase: "reading", site, pages });
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(sent.map((p) => [p!.site, p!.pages])).toEqual([
    ["git-scm.com", 1],
    ["kernel.org", 2],
    ["kernel.org", 3],
  ]);
  pulse.stop();
});
