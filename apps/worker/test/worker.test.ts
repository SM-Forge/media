import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  DEFAULT_AGENT_CHOICES,
  type ClaimedJob,
  type CompleteRequest,
  type FailRequest,
  type StepJobKind,
} from "@media/schema";
import { describe, expect, test, vi } from "vitest";
import {
  type Awake,
  JobFailure,
  Worker,
  loadConfig,
  noopHandlers,
  silentLog,
  type HandlerRegistry,
  type StudioClient,
} from "../src/index.js";

const config = {
  ...loadConfig({ STUDIO_URL: "http://studio", WORKER_TOKEN: "t" }, tmpdir()),
  heartbeatMs: 20,
};
/** The way back: WORKER_LANES=off. */
const oneLoop = { ...config, places: undefined };
const job = (kind: StepJobKind = "script"): ClaimedJob => ({
  id: "6f1c1b7e-0000-4000-8000-000000000001",
  kind,
  stepId: "6f1c1b7e-0000-4000-8000-000000000002",
  stepVersion: 1,
  attempt: 1,
  input: {},
});

function fakeStudio(
  claimed: ClaimedJob | undefined,
  heartbeat: () => Promise<boolean> = async () => true,
) {
  const calls = {
    complete: [] as CompleteRequest[],
    fail: [] as FailRequest[],
    heartbeats: 0,
  };
  const studio = {
    claim: vi.fn(async () => claimed),
    heartbeat: vi.fn(async () => {
      calls.heartbeats += 1;
      return heartbeat();
    }),
    complete: vi.fn(async (_id: string, body: CompleteRequest) =>
      calls.complete.push(body),
    ),
    fail: vi.fn(async (_id: string, body: FailRequest) =>
      calls.fail.push(body),
    ),
  };
  return { studio: studio as unknown as StudioClient, calls };
}

describe("Worker.runOnce", () => {
  test("idle when there is no job", async () => {
    const { studio } = fakeStudio(undefined);
    expect(await new Worker(config, studio, {}, silentLog).runOnce()).toBe(
      "idle",
    );
  });

  test("runs the handler in a private workdir, heartbeats, completes, and cleans up", async () => {
    const agents = DEFAULT_AGENT_CHOICES;
    const { studio, calls } = fakeStudio({ ...job(), agents });
    let seen = "";
    const handlers: HandlerRegistry = {
      script: async (_job, ctx) => {
        seen = ctx.workdir;
        expect(statSync(ctx.workdir).mode & 0o777).toBe(0o700);
        expect(ctx.runtime).toBe("linux-cpu");
        expect(ctx.agents).toEqual(agents);
        await new Promise((r) => setTimeout(r, 70));
        return { output: { ok: true }, assetIds: [] };
      },
    };
    expect(
      await new Worker(config, studio, handlers, silentLog).runOnce(),
    ).toBe("completed");
    expect(calls.complete).toEqual([{ output: { ok: true }, assetIds: [] }]);
    expect(calls.heartbeats).toBeGreaterThanOrEqual(2);
    expect(existsSync(seen)).toBe(false);
  });

  test("the Mac is kept awake around a job, not around an empty claim (FR-PL-12)", async () => {
    const during = vi.fn((work: () => Promise<unknown>) => work());
    const awake = { during } as unknown as Awake;
    for (const [claimed, times] of [
      [undefined, 0],
      [job(), 1],
    ] as const) {
      const { studio } = fakeStudio(claimed);
      await new Worker(
        config,
        studio,
        noopHandlers,
        silentLog,
        async () => false,
        awake,
      ).runOnce();
      expect(during).toHaveBeenCalledTimes(times);
    }
  });

  test("each report names the attempt it was given", async () => {
    const attempt = 2;
    for (const fails of [false, true]) {
      const { studio } = fakeStudio({ ...job(), attempt });
      const worker = new Worker(
        config,
        studio,
        {
          script: async (_job, ctx) => {
            ctx.report({ phase: "writing" });
            if (fails) throw new Error("boom");
            return { output: {}, assetIds: [] };
          },
        },
        () => undefined,
      );
      await worker.runOnce();
      const report = vi.mocked(fails ? studio.fail : studio.complete);
      expect(report.mock.calls[0]![2]).toBe(attempt);
      expect(vi.mocked(studio.heartbeat).mock.calls[0]![2]).toBe(attempt);
    }
  });

  test("says what it is when it claims, and each phase at once", async () => {
    const { studio } = fakeStudio(job());
    const handlers: HandlerRegistry = {
      script: async (_job, ctx) => {
        ctx.report({ phase: "working", agent: "claude-cli" });
        await new Promise((r) => setTimeout(r, 5));
        // Same phase: the frames of a render do not each send a heartbeat.
        for (let percent = 0; percent < 50; percent += 1)
          ctx.report({ phase: "rendering", percent });
        await new Promise((r) => setTimeout(r, 5));
        return { output: {}, assetIds: [] };
      },
    };
    await new Worker(
      { ...config, heartbeatMs: 60_000, commit: "fdffb16" },
      studio,
      handlers,
      silentLog,
    ).runOnce();
    const info = {
      runtime: "linux-cpu",
      commit: "fdffb16",
      keepsDrawings: true,
      keepsSounds: true,
      takesRedraw: true,
      takesCover: true,
      measures: true,
    };
    expect(studio.claim).toHaveBeenCalledWith(undefined, info);
    expect(vi.mocked(studio.heartbeat).mock.calls.map((c) => c[1])).toEqual([
      { phase: "working", agent: "claude-cli" },
      { phase: "rendering", percent: 0 },
    ]);
    // Only one that draws says that it takes drawings as jobs (V12-62).
    await new Worker(
      { ...config, commit: "fdffb16" },
      studio,
      {
        ...handlers,
        drawing: async () => ({ output: {}, assetIds: [] }),
        pictures: async () => ({ output: {}, assetIds: [] }),
        thumbnail: async () => ({ output: {}, assetIds: [] }),
      },
      silentLog,
    ).runOnce();
    expect(studio.claim).toHaveBeenLastCalledWith(undefined, {
      ...info,
      drawsApart: true,
      drawsAhead: true,
      makesThumbnails: true,
    });
  });

  test("a job kind without a handler is failed with a reason", async () => {
    const { studio, calls } = fakeStudio(job("final"));
    expect(
      await new Worker(config, studio, noopHandlers, silentLog).runOnce(),
    ).toBe("failed");
    expect(calls.fail).toEqual([
      {
        reason: "error",
        detail: "this worker has no handler for final jobs",
        cause: "worker_setup",
      },
    ]);
  });

  test.each([
    [
      new JobFailure("invalid_output", "bad storyboard"),
      { reason: "invalid_output", detail: "bad storyboard" },
    ],
    [
      new JobFailure("timeout", "render stalled"),
      { reason: "timeout", detail: "render stalled" },
    ],
    [
      new JobFailure(
        "usage_limit",
        "all agents limited",
        "2027-01-01T12:00:00.000Z",
      ),
      {
        reason: "usage_limit",
        detail: "all agents limited",
        retryAt: "2027-01-01T12:00:00.000Z",
      },
    ],
    [
      new Error("ffmpeg exited 1"),
      { reason: "error", detail: "ffmpeg exited 1" },
    ],
  ])("failure %#", async (thrown, expected) => {
    const { studio, calls } = fakeStudio(job());
    await new Worker(
      config,
      studio,
      { script: async () => Promise.reject(thrown) },
      silentLog,
    ).runOnce();
    expect(calls.fail).toEqual([expected]);
  });

  test("a usage limit without a reset time pauses for 30 min", async () => {
    const { studio, calls } = fakeStudio(job());
    const before = Date.now();
    await new Worker(
      config,
      studio,
      {
        script: async () =>
          Promise.reject(new JobFailure("usage_limit", "limited")),
      },
      silentLog,
    ).runOnce();
    const retryAt = Date.parse((calls.fail[0] as { retryAt: string }).retryAt);
    expect(retryAt - before).toBeGreaterThanOrEqual(30 * 60 * 1000);
  });

  test("when the Studio takes the job back (409), the worker stops and reports nothing", async () => {
    const { studio, calls } = fakeStudio(job(), async () => false);
    const handlers: HandlerRegistry = {
      script: (_job, ctx) =>
        new Promise((resolve, reject) => {
          ctx.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
          setTimeout(() => resolve({ output: {}, assetIds: [] }), 500);
        }),
    };
    expect(
      await new Worker(config, studio, handlers, silentLog).runOnce(),
    ).toBe("abandoned");
    expect(calls.complete).toEqual([]);
    expect(calls.fail).toEqual([]);
  });

  test("a handler that ignores the abort is still not reported", async () => {
    const { studio, calls } = fakeStudio(job(), async () => false);
    const handlers: HandlerRegistry = {
      script: async () =>
        new Promise((r) =>
          setTimeout(() => r({ output: {}, assetIds: [] }), 80),
        ),
    };
    expect(
      await new Worker(config, studio, handlers, silentLog).runOnce(),
    ).toBe("abandoned");
    expect(calls.complete).toEqual([]);
  });

  test("a failing heartbeat is logged and the job goes on", async () => {
    const { studio, calls } = fakeStudio(job(), async () =>
      Promise.reject(new Error("network down")),
    );
    const log = vi.fn();
    const handlers: HandlerRegistry = {
      script: async () =>
        new Promise((r) =>
          setTimeout(() => r({ output: {}, assetIds: [] }), 60),
        ),
    };
    expect(await new Worker(config, studio, handlers, log).runOnce()).toBe(
      "completed",
    );
    expect(calls.complete).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(
      "warn",
      "heartbeat failed",
      expect.objectContaining({ error: "network down" }),
    );
  });
});

describe("Worker.run", () => {
  test("keeps polling after errors and stops on the signal", async () => {
    const stop = new AbortController();
    let n = 0;
    const studio = {
      claim: vi.fn(async () => {
        n += 1;
        if (n === 1) throw new Error("connection refused");
        if (n >= 3) stop.abort();
        return undefined;
      }),
    } as unknown as StudioClient;
    const log = vi.fn();
    await new Worker(oneLoop, studio, {}, log).run(stop.signal, 1);
    expect(n).toBe(3);
    expect(log).toHaveBeenCalledWith("warn", "claim loop error", {
      error: "connection refused",
    });
    expect(log).toHaveBeenLastCalledWith("info", "worker stopped");
  });
});

test("stopping during a long-poll exits at once, without an error", async () => {
  const stop = new AbortController();
  const studio = {
    claim: vi.fn(async () => {
      stop.abort();
      throw new Error("This operation was aborted");
    }),
  } as unknown as StudioClient;
  const log = vi.fn();
  await new Worker(oneLoop, studio, {}, log).run(stop.signal, 60_000);
  expect(log).not.toHaveBeenCalledWith(
    "warn",
    expect.anything(),
    expect.anything(),
  );
  expect(log).toHaveBeenLastCalledWith("info", "worker stopped");
});

describe("no-op handlers", () => {
  test("produce schema-valid outputs for research and script", async () => {
    const { STEP_OUTPUTS } = await import("@media/schema");
    for (const kind of ["research", "script"] as const) {
      const result = await noopHandlers[kind]!(job(kind), {} as never);
      expect(STEP_OUTPUTS[kind].safeParse(result.output).success).toBe(true);
    }
  });
});
