import { afterAll, beforeAll, vi } from "vitest";
import { realPlatforms } from "../../src/posting/real/index.js";
import { BUFFER_ACCOUNT, FakeBuffer, FakeBufferServer } from "./fake-buffer.js";
import {
  AT,
  HOUR,
  Killed,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./posting-world.js";

// The whole way of one TikTok post, with the real part and a local Buffer
// (#468): from before its hour until after the limit for a late one.

const SECOND = 1000;
/** Every 20 seconds at first, as `later` does; then the runs of the clock. */
const RUNS = [
  ...[-2 * MINUTE, -MINUTE],
  ...Array.from({ length: 16 }, (_, i) => i * 20 * SECOND),
  ...[6, 8, 11, 15, 22, 40, 60, 90, 150, 182, 215].map((m) => m * MINUTE),
];

export type Studio = ReturnType<PostingWorld["studio"]>;
export interface Fault {
  /** At this call to Buffer, counted from 0. */
  call?: number;
  when?: "before" | "after";
  do?: (s: Studio) => Promise<unknown>;
  /** The answer to that call does not arrive, or the call does not. */
  loses?: "lose" | "cut";
  /** The process ends before this write or read. */
  kill?: number;
  /** After it is there again. */
  then?: (s: Studio) => Promise<unknown>;
  /** Between two runs, this long after the hour. */
  each?: (s: Studio, ms: number) => Promise<unknown>;
  /** The runs go on until so many hours after its own. */
  hours?: number;
  /** Before the first run. */
  first?: (buffer: FakeBuffer) => void;
}

export function bufferStory() {
  const server = new FakeBufferServer();
  let world!: PostingWorld;
  beforeAll(async () => {
    await server.start();
    world = await postingWorld({
      make: () => {
        const buffer = (server.world = new FakeBuffer());
        Object.defineProperty(buffer, "now", { get: Date.now });
        return realPlatforms({ buffer: true }, { fetchImpl: server.fetch })!;
      },
      account: () => BUFFER_ACCOUNT,
    });
  }, 60_000);
  afterAll(async () => {
    await world?.drop();
    await server.stop();
  });

  async function play(fault: Fault = {}) {
    await world.begin(["tiktok"]);
    const buffer = server.world;
    fault.first?.(buffer);
    let studio!: Studio;
    let steps = 0;
    /** The writes: an end before a read leaves what the end before leaves. */
    const writes: { step: number; doing: boolean }[] = [];
    let done = false;
    const start = () => {
      let dead = false;
      studio = world.studio((what) => {
        // Nothing before the hour can leave anything behind.
        if (Date.now() < AT) return !dead;
        if (what !== "select") writes.push({ step: steps, doing: done });
        if (steps++ === fault.kill) dead = true;
        return !dead;
      });
    };
    start();
    let calls = 0;
    let at = 0;
    buffer.on = async (call, when) => {
      if (when === "before") {
        calls += 1;
        if (calls - 1 === fault.call && fault.loses)
          buffer.next(call.name, fault.loses);
      }
      if (calls - 1 === fault.call && when === (fault.when ?? "before")) {
        at = Date.now();
        // The owner's own act: it is not cut off with the runs.
        await fault.do?.(world.studio());
        done = true;
      }
    };
    let mostOnline = 0;
    const last = RUNS.at(-1)!;
    const more = Math.max(0, (fault.hours ?? 0) * HOUR - last) / (5 * MINUTE);
    const runs = [
      ...RUNS,
      ...Array.from({ length: more }, (_, i) => last + (i + 1) * 5 * MINUTE),
    ];
    for (const ms of runs) {
      // A fault can have let time pass.
      vi.setSystemTime(Math.max(Date.now(), AT + ms));
      await fault.each?.(studio, ms);
      try {
        await studio.sending.run();
      } catch (error) {
        if (!(error instanceof Killed)) throw error;
        start();
        await fault.then?.(studio);
        await studio.sending.run().catch((e: unknown) => {
          if (!(e instanceof Killed)) throw e;
        });
      }
      await studio.sending.drain();
      mostOnline = Math.max(mostOnline, buffer.online.length);
    }
    buffer.on = null;
    return {
      buffer,
      calls,
      ends: writes.map((w) => w.step),
      /** Those after the owner did something. */
      endsAfter: writes.filter((w) => w.doing).map((w) => w.step),
      mostOnline,
      /** When the fault was. */
      at,
      drafts: buffer.posts.filter((p) => p.status === "draft").length,
      row: await world.row("tiktok"),
      story: ((await world.row("tiktok"))?.story ?? []).map((l) => l.what),
      events: await world.events(),
    };
  }
  return {
    play,
    get world() {
      return world;
    },
    /** The one of the story that is played. */
    get buffer() {
      return server.world;
    },
  };
}
export { AT, HOUR, MINUTE, SECOND };
