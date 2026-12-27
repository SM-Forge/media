import { tmpdir } from "node:os";
import type { ClaimedJob, JobKind, Lane } from "@media/schema";
import { describe, expect, test, vi } from "vitest";
import {
  loadConfig,
  NoLanesError,
  silentLog,
  Worker,
  type HandlerRegistry,
  type Log,
  type StudioClient,
  type WorkerConfig,
} from "../src/index.js";

// V12-61: one claim loop per place of each lane (TRD §7, ADR-M17).
const config = {
  ...loadConfig({ STUDIO_URL: "http://studio", WORKER_TOKEN: "t" }, tmpdir()),
  heartbeatMs: 5,
};
const LANES: Partial<Record<JobKind, Lane>> = {
  voice: "voice",
  final: "render",
};
const laneOf = (kind: JobKind): Lane => LANES[kind] ?? "ai";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A Studio with jobs of these kinds, and a worker whose jobs end when `finish` says so. */
function world(kinds: JobKind[], { lanes = true } = {}) {
  const waiting = kinds.map(
    (kind, i) =>
      ({
        id: `${kind}-${i}`,
        kind,
        attempt: 1,
        input: {},
      }) as unknown as ClaimedJob,
  );
  const w = {
    lanes,
    waiting,
    running: new Map<string, (error?: Error) => void>(),
    most: 0,
    ended: [] as string[],
    /** Claims that are open now. */
    open: 0,
    lost: new Set<string>(),
    finish: (kind: string, error?: Error) => {
      const id = [...w.running.keys()].find((k) => k.startsWith(kind))!;
      w.running.get(id)!(error);
    },
  };
  const end = (how: string) =>
    vi.fn(async (id: string) => void w.ended.push(`${how} ${id}`));
  const studio = {
    claim: vi.fn(
      async (stop: AbortSignal | undefined, _info: unknown, lane?: Lane) => {
        if (lane && !w.lanes) throw new NoLanesError();
        w.open += 1;
        try {
          for (let i = 0; i < 20; i += 1) {
            stop?.throwIfAborted();
            const at = waiting.findIndex(
              (j) => !lane || laneOf(j.kind) === lane,
            );
            if (at >= 0) return waiting.splice(at, 1)[0];
            await sleep(2);
          }
          return undefined;
        } finally {
          w.open -= 1;
        }
      },
    ),
    heartbeat: vi.fn(async (id: string) => !w.lost.has(id)),
    complete: end("completed"),
    fail: end("failed"),
  } as unknown as StudioClient;
  const handlers = Object.fromEntries(
    kinds.map((kind) => [
      kind,
      (job, { signal }) =>
        new Promise((resolve, reject) => {
          const stop = (error?: Error) => {
            w.running.delete(job.id);
            if (error) reject(error);
            else resolve({ output: {}, assetIds: [] });
          };
          w.running.set(job.id, stop);
          w.most = Math.max(w.most, w.running.size);
          signal.addEventListener("abort", () => stop(new Error("aborted")));
        }),
    ]),
  ) as HandlerRegistry;
  return Object.assign(w, { studio, handlers });
}
const kindsAtWork = (w: ReturnType<typeof world>) =>
  [...w.running.keys()].map((id) => id.split("-")[0]).toSorted();

function start(
  w: ReturnType<typeof world>,
  given: {
    places?: WorkerConfig["places"];
    waits?: () => Promise<boolean>;
    log?: Log;
  } = {},
) {
  const { places, waits, log } = {
    ...{ places: config.places, waits: async () => false, log: silentLog },
    ...given,
  };
  const stop = new AbortController();
  const worker = new Worker(
    { ...config, places },
    w.studio,
    w.handlers,
    log,
    waits,
  );
  return { stop, done: worker.run(stop.signal, 1) };
}

test("a voice, a render and three AI jobs at once, never more; the next starts when one ends", async () => {
  const w = world([
    "script",
    "research",
    "style",
    "preview",
    "voice",
    "voice",
    "final",
  ]);
  const { stop, done } = start(w);
  const full = ["final", "research", "script", "style", "voice"];
  await vi.waitFor(() => expect(kindsAtWork(w)).toEqual(full));
  await sleep(30);
  expect(kindsAtWork(w)).toEqual(full);
  w.finish("script");
  await vi.waitFor(() =>
    expect(kindsAtWork(w)).toEqual([
      "final",
      "preview",
      "research",
      "style",
      "voice",
    ]),
  );
  stop.abort();
  await sleep(10);
  // The jobs in progress finish first, and the second voice stays in the queue.
  for (const kind of ["final", "preview", "research", "style", "voice"])
    w.finish(kind);
  await done;
  expect(w.waiting.map((j) => j.kind)).toEqual(["voice"]);
  expect(w.ended).toHaveLength(6);
});

test("a failure and a job taken back in one lane leave the others alone", async () => {
  const w = world(["script", "voice", "final"]);
  const { stop, done } = start(w);
  await vi.waitFor(() => expect(w.running.size).toBe(3));
  w.finish("final", new Error("ffmpeg exited 1"));
  w.lost.add("voice-1");
  await vi.waitFor(() => expect(kindsAtWork(w)).toEqual(["script"]));
  expect(w.ended).toEqual(["failed final-2"]);
  w.finish("script");
  await vi.waitFor(() => expect(w.ended).toHaveLength(2));
  stop.abort();
  await done;
});

describe("an update (V12-12)", () => {
  test("with three jobs at work: no new one starts, and the worker ends when the last one does", async () => {
    const w = world(["script", "voice", "final"]);
    let update = false;
    const log = vi.fn();
    const { done } = start(w, { waits: async () => update, log });
    let ended = false;
    void done.then(() => (ended = true));
    await vi.waitFor(() => expect(w.running.size).toBe(3));
    update = true;
    // The free AI place sees it, though the other lanes are busy.
    await vi.waitFor(() => expect(w.open).toBe(0));
    w.waiting.push(...world(["research", "voice", "final"]).waiting);
    w.finish("voice");
    w.finish("final");
    await sleep(30);
    expect(kindsAtWork(w)).toEqual(["script"]);
    expect(ended).toBe(false);
    w.finish("script");
    await done;
    expect(w.waiting).toHaveLength(3);
    expect(w.ended).toHaveLength(3);
    expect(
      log.mock.calls.filter(([, msg]) => String(msg).includes("new version")),
    ).toHaveLength(1);
  });

  test("the loop that sees it ends the long-polls of the others at once", async () => {
    const w = world(["voice"]);
    // One asks at the start, and again only after its job.
    let update = false;
    w.studio.claim = vi.fn(
      (stop: AbortSignal | undefined, _info: unknown, lane?: Lane) =>
        lane === "voice" && w.waiting.length > 0
          ? Promise.resolve(w.waiting.pop())
          : new Promise((_, reject) =>
              stop!.addEventListener("abort", () => reject(new Error("cut"))),
            ),
    ) as never;
    const { done } = start(w, { waits: async () => update });
    await vi.waitFor(() => expect(w.running.size).toBe(1));
    update = true;
    w.finish("voice");
    await done;
    expect(w.ended).toEqual(["completed voice-0"]);
  });
});

describe("an older Studio, which has no lanes", () => {
  test("one job at a time, of any kind, until it knows them", async () => {
    const kinds: JobKind[] = ["script", "voice", "final"];
    const w = world([...kinds, "research", "voice"], { lanes: false });
    const { stop, done } = start(w);
    for (const kind of kinds) {
      await vi.waitFor(() => expect(kindsAtWork(w)).toEqual([kind]));
      await sleep(10);
      expect(w.running.size).toBe(1);
      if (kind === "final") w.lanes = true;
      w.finish(kind);
    }
    expect(w.most).toBe(1);
    await vi.waitFor(() =>
      expect(kindsAtWork(w)).toEqual(["research", "voice"]),
    );
    stop.abort();
    w.finish("research");
    w.finish("voice");
    await done;
  });

  test("a Studio rolled back while jobs run: nothing starts beside them", async () => {
    const w = world(["script", "final"]);
    const { stop, done } = start(w);
    await vi.waitFor(() => expect(w.running.size).toBe(2));
    w.lanes = false;
    w.waiting.push(...world(["voice"]).waiting);
    w.finish("script");
    await vi.waitFor(() => expect(w.open).toBe(0));
    await sleep(60);
    expect(kindsAtWork(w)).toEqual(["final"]);
    w.finish("final");
    w.handlers.voice = async () => {
      expect(w.running.size).toBe(0);
      return { output: {}, assetIds: [] };
    };
    await vi.waitFor(() => expect(w.ended).toHaveLength(3));
    stop.abort();
    await done;
  });
});

test("WORKER_LANES=off: one loop that names no lane, as before", async () => {
  const w = world(["script", "voice"]);
  const { stop, done } = start(w, { places: undefined });
  await vi.waitFor(() => expect(w.running.size).toBe(1));
  await sleep(20);
  expect(w.running.size).toBe(1);
  w.finish("script");
  await vi.waitFor(() => expect(kindsAtWork(w)).toEqual(["voice"]));
  stop.abort();
  w.finish("voice");
  await done;
  for (const [, , lane] of vi.mocked(w.studio.claim).mock.calls)
    expect(lane).toBeUndefined();
});
