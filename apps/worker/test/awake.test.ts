import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  Awake,
  AWAKE_AFTER_JOB_MS,
  caffeinate,
  MAX_AWAKE_MS,
  type Hold,
} from "../src/index.js";

// V12-65 (FR-PL-12): the worker holds off the Mac's sleep while it works, and
// while a video waits for its hour.

const HOUR = 3_600_000;

/** Counts the holds at one time, and lets a test end one from outside. */
function holds() {
  const seen = {
    now: 0,
    started: 0,
    end: (() => undefined) as (why: string) => void,
  };
  const hold: Hold = (ended) => {
    seen.now += 1;
    seen.started += 1;
    seen.end = (why) => {
      seen.now -= 1;
      ended(why);
    };
    // As a real one: that it ended is heard later.
    return { release: () => void setTimeout(() => seen.end("SIGTERM"), 1) };
  };
  return { seen, hold };
}

describe("when the Mac is kept awake", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const instant = (ms: number) => new Date(Date.now() + ms).toISOString();

  test("while a job runs, one hold for all of them, and until the next can be there", async () => {
    const { seen, hold } = holds();
    const awake = new Awake(hold, () => undefined);
    expect(seen.now).toBe(0);
    const job = (ms: number) =>
      awake.during(() => new Promise<void>((r) => setTimeout(r, ms)));
    const both = Promise.all([job(1_000), job(HOUR)]);
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(seen).toMatchObject({ now: 1, started: 1 });
    await vi.advanceTimersByTimeAsync(1);
    await both;
    await vi.advanceTimersByTimeAsync(AWAKE_AFTER_JOB_MS - 1);
    expect(seen.now).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toMatchObject({ now: 0, started: 1 });
  });

  test("a job that fails is the same, and its error is its own", async () => {
    const { seen, hold } = holds();
    const awake = new Awake(hold, () => undefined);
    await expect(
      awake.during(() => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    await vi.advanceTimersByTimeAsync(AWAKE_AFTER_JOB_MS + 10);
    expect(seen.now).toBe(0);
  });

  test("until the instant the Studio named, or until it says nothing", async () => {
    const { seen, hold } = holds();
    const awake = new Awake(hold, () => undefined);
    awake.until(null);
    awake.until("not a time");
    awake.until(instant(-1));
    expect(seen.started).toBe(0);
    // Said again with each claim: still one hold.
    const hour = instant(2 * HOUR);
    awake.until(hour);
    awake.until(hour);
    // The Studio goes away: it ends by itself.
    await vi.advanceTimersByTimeAsync(2 * HOUR - 1);
    expect(seen).toMatchObject({ now: 1, started: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.now).toBe(0);
    // The owner discards the video.
    awake.until(instant(HOUR));
    expect(seen.now).toBe(1);
    awake.until(null);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.now).toBe(0);
    // Never for longer than a night.
    awake.until(instant(1_000 * HOUR));
    await vi.advanceTimersByTimeAsync(MAX_AWAKE_MS + 10);
    expect(seen.now).toBe(0);
  });

  test("a stop ends it", async () => {
    const { seen, hold } = holds();
    const awake = new Awake(hold, () => undefined);
    awake.until(instant(HOUR));
    awake.stop();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.now).toBe(0);
  });

  test("one that ends by itself is said once, and started again after a minute", async () => {
    const { seen, hold } = holds();
    const log = vi.fn();
    const awake = new Awake(hold, log);
    const hour = instant(HOUR);
    for (let i = 1; i <= 2; i += 1) {
      awake.until(hour);
      expect(seen).toMatchObject({ now: 1, started: i });
      seen.end("exit 1");
      awake.until(hour);
      expect(seen).toMatchObject({ now: 0, started: i });
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(log).toHaveBeenCalledTimes(1);
  });

  test("a failure to start changes nothing for the job", async () => {
    const log = vi.fn();
    for (const hold of [
      () => {
        throw new Error("no process left");
      },
      (ended) => {
        ended("not found");
        return { release: () => undefined };
      },
    ] as Hold[])
      expect(await new Awake(hold, log).during(async () => "done")).toBe(
        "done",
      );
    expect(log.mock.calls.map((c) => c[2])).toEqual([
      { error: "no process left" },
      { error: "not found" },
    ]);
  });

  test("without a way to hold off sleep, as on Linux, nothing happens", async () => {
    const awake = new Awake(undefined, () => undefined);
    awake.until(instant(HOUR));
    expect(await awake.during(async () => 1)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("caffeinate", () => {
  test("a missing one is said, and does not throw", async () => {
    const why = await new Promise<string>((r) =>
      caffeinate(process.pid, "/nowhere/caffeinate")(r),
    );
    expect(why).toContain("ENOENT");
  });

  test.runIf(process.platform === "darwin")(
    "it ends when released, and with the process it watches, however that ends",
    async () => {
      const released = new Promise<string>((r) => {
        const { release } = caffeinate()(r);
        setTimeout(release, 100);
      });
      expect(await released).toBe("exit SIGTERM");
      const worker = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
      const ended = new Promise<string>((r) => caffeinate(worker.pid)(r));
      setTimeout(() => worker.kill("SIGKILL"), 200);
      expect(await ended).toBe("exit 0");
    },
  );
});
