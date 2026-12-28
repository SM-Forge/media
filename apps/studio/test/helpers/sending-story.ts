import type { PostingPlatform } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { ConflictError } from "../../src/errors.js";
import type { Call, SimulatedPlatform } from "../../src/posting/simulated.js";
import {
  AT,
  HOUR,
  Killed,
  MINUTE,
  postingWorld,
  RUNS,
  type PostingWorld,
} from "./posting-world.js";

// PRD FR-PO-6, FR-PO-7: never twice, never lost, and never after a Stop. The
// points where something goes wrong are not picked by hand: a clean story is
// played once, and then again with a fault at each call and at each write.

let world: PostingWorld;
beforeAll(async () => {
  world = await postingWorld();
}, 60_000);
afterAll(async () => {
  await world?.drop();
});

type Studio = ReturnType<PostingWorld["studio"]>;
type Meddle = (
  s: Studio,
  part: SimulatedPlatform,
  call?: Call,
) => Promise<unknown>;

interface Fault {
  /** At this call, counted over the whole story, before it arrives or before it answers. */
  call?: number;
  when?: "before" | "after";
  /** Before this write or read of the Studio: the process ends there. */
  kill?: number;
  /** Before this run: between two calls. */
  run?: number;
  do?: Meddle;
  /** Before every run. */
  each?: Meddle;
  /** After the process has ended and is there again. */
  then?: Meddle;
  /** How long the platform prepares a film. */
  slowMs?: number;
}

/** The whole story of one post, from 40 minutes before its hour to hours after. */
async function play(platform: PostingPlatform, fault: Fault = {}) {
  await world.begin([platform]);
  const part = world.platforms.parts[platform];
  part.slowMs = fault.slowMs ?? 0;
  let calls = 0;
  let deletes = 0;
  let steps = 0;
  let studio!: Studio;
  let run = 0;
  const writes: { step: number; run: number; what: string }[] = [];
  /** The runs that called the platform. */
  const busy = new Set<number>();
  /** A new process: it knows nothing but what is stored. */
  const start = () => {
    let dead = false;
    studio = world.studio((what) => {
      writes.push({ step: steps, run, what });
      if (!dead && steps++ === fault.kill) dead = true;
      return !dead;
    });
  };
  start();
  const states = new Set<string>();
  const changes: number[] = [];
  const counted = { mostOnline: 0 };
  part.on = async (call, when) => {
    if (when === "before") calls += 1;
    busy.add(run);
    // The Studio may never delete what the public sees.
    if (when === "before" && call === "takeBack" && part.online) deletes += 1;
    if (calls - 1 === fault.call && when === fault.when)
      await fault.do?.(studio, part, call);
  };
  for (const [i, minutes] of RUNS.entries()) {
    run = i;
    vi.setSystemTime(Math.max(Date.now(), AT + minutes * MINUTE));
    if (i === fault.run) await fault.do?.(studio, part);
    await fault.each?.(studio, part);
    try {
      await studio.sending.run();
      await world.work(studio.sending);
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      start();
      await fault.then?.(studio, part);
      // It may have come back with another key.
      start();
    }
    counted.mostOnline = Math.max(counted.mostOnline, part.online);
    const row = await world.row(platform);
    const state = [row?.state, row?.remote, row?.doing].join();
    if (!states.has(state)) changes.push(i, i + 1);
    states.add(state);
  }
  expect(deletes).toBe(0);
  return {
    part,
    calls,
    steps,
    /** Where an end leaves something else behind: a read changes nothing, and a quiet run is the same all through. */
    ends: writes
      .filter(({ what, run }, i) =>
        busy.has(run)
          ? what !== "select"
          : run <= Math.max(...busy) + 1 && writes[i - 1]?.run !== run,
      )
      .map((w) => w.step),
    row: await world.row(platform),
    changes: [...new Set(changes)].filter((i) => i < RUNS.length),
    ...counted,
  };
}
type Played = Awaited<ReturnType<typeof play>>;

/** Out exactly once, and the Studio knows it. */
function outOnce({ part, row, mostOnline }: Played, text = "First text") {
  expect(mostOnline).toBe(1);
  expect(part.online).toBe(1);
  expect(row).toMatchObject({ state: "handed", remote: "online", doing: null });
  expect(row!.postedAt).not.toBeNull();
  expect(JSON.stringify(part.posts[0]!.texts)).toContain(text);
}
/** Not out, and the owner was told and decides. Or out, once. */
async function neverLost(played: Played) {
  if (played.part.online === 1 && played.row?.postedAt) return outOnce(played);
  expect(played.mostOnline).toBeLessThanOrEqual(1);
  expect(["ask", "failed"]).toContain(played.row?.state);
  expect(await world.events()).toContain(
    played.row?.state === "ask" ? "post_asked" : "post_failed",
  );
}
const lost = () => {
  throw new Error("socket hang up");
};
const sleep = (ms: number) => () => {
  vi.setSystemTime(Date.now() + ms);
  return Promise.resolve();
};

const WHEN = ["before", "after"] as const;

/** The points of a clean story of this platform. */
function story(platform: PostingPlatform, slowMs = 0) {
  let clean!: Played;
  /** Every point of a clean story: each call from both sides. */
  const atCalls = () => [...calls()];
  const calls = function* () {
    for (let call = 0; call < clean.calls; call += 1)
      for (const when of WHEN) yield { call, when };
  };
  /** Around each change of its state, between two runs. */
  const atRuns = function* () {
    for (const run of clean.changes) yield { run };
  };
  beforeAll(async () => {
    clean = await play(platform, { slowMs });
  });

  return { clean: () => clean, atCalls, atRuns };
}

/** The machine and the network go wrong. */
export const itsFaults = (platform: PostingPlatform) =>
  describe(platform, () => {
    const { clean: played, atCalls } = story(platform);
    test("a clean story", () => {
      outOnce(played());
      expect(played().part.posts[0]!.since).toBe(AT);
      // Else the points below would not be all of them.
      expect(played().calls).toBeGreaterThanOrEqual(4);
      expect(played().changes.length).toBeGreaterThanOrEqual(4);
    });

    test("no answer, at each call", { timeout: 120_000 }, async () => {
      for (const point of atCalls()) {
        outOnce(
          await play(platform, {
            ...point,
            do: () => Promise.resolve(lost()),
          }),
        );
      }
    });

    test(
      "the process ends before each write",
      { timeout: 300_000 },
      async () => {
        // From the first run on; one more than there are proves the end.
        for (let kill = 0; kill < played().steps; kill += 1)
          outOnce(await play(platform, { kill }));
      },
    );

    test("the Mac sleeps at each call", { timeout: 300_000 }, async () => {
      for (const point of atCalls())
        for (const ms of [5 * MINUTE, HOUR, 6 * HOUR])
          await neverLost(await play(platform, { ...point, do: sleep(ms) }));
    });

    test(
      "each bad answer, once and again and again",
      { timeout: 120_000 },
      async () => {
        for (const point of atCalls().filter((p) => p.when === "before"))
          for (const fault of ["refused", "limit", "no_answer"] as const)
            for (const times of [1, 2, 30])
              await neverLost(
                await play(platform, {
                  ...point,
                  do: (_, part, call) => {
                    for (let i = 0; i < times; i += 1) part.next(call!, fault);
                    return Promise.resolve();
                  },
                }),
              );
      },
    );

    test(
      "it cannot tell, or has lost the video, at each call",
      { timeout: 120_000 },
      async () => {
        for (const point of atCalls()) {
          await neverLost(
            await play(platform, {
              ...point,
              do: (_, part) => {
                for (let i = 0; i < 30; i += 1) part.next("look", "unknown");
                return Promise.resolve();
              },
            }),
          );
          const gone = await play(platform, {
            ...point,
            do: async (_, part) => {
              const ref = (await world.row(platform))?.remoteRef;
              if (ref && part.online === 0) part.lose(ref);
            },
          });
          await neverLost(gone);
        }
      },
    );

    test("two runs at once, at each call", { timeout: 120_000 }, async () => {
      for (const point of atCalls()) {
        const both = await play(platform, {
          ...point,
          do: async () => {
            const other = world.studio();
            await Promise.all([other.sending.run(), other.sending.run()]);
          },
        });
        outOnce(both);
        // Not even a hidden copy, or a call, too many.
        expect(both.part.items).toHaveLength(1);
        expect(both.part.calls).toEqual(played().part.calls);
      }
    });

    test(
      "a run that slept while another one took over",
      { timeout: 120_000 },
      async () => {
        for (const point of atCalls())
          await neverLost(
            await play(platform, {
              ...point,
              do: async () => {
                // The other one gets as far as it can, with a copy of its own.
                for (let i = 0; i < 3; i += 1) {
                  vi.setSystemTime(Date.now() + 3 * MINUTE);
                  const other = world.studio();
                  await other.sending.run();
                  await world.work(other.sending);
                  await other.sending.run();
                }
              },
            }),
          );
      },
    );
  });

/** Online only if it was so when the owner said no, or in that same call. And then they know. */
async function notAfter({ part, row }: Played, at: number) {
  for (const p of part.posts) expect(p.since).toBeLessThanOrEqual(at);
  if (part.online === 0) return expect(row?.postedAt ?? null).toBeNull();
  expect(row!.postedAt).not.toBeNull();
  expect(await world.events()).toContain("post_published");
}

/** The owner changes something. */
export const itsOwner = (platform: PostingPlatform) =>
  describe(platform, () => {
    const { atCalls, atRuns } = story(platform);
    /** What the owner does, at each call and between the runs; with a lost answer, too. */
    async function meddled(
      change: Meddle,
      check: (
        played: Played,
        at: number,
        refused: boolean,
      ) => void | Promise<void>,
      losing = true,
    ) {
      for (const loses of losing ? [false, true] : [false])
        for (const point of [...atCalls(), ...(loses ? [] : atRuns())]) {
          let at = 0;
          let refused = false;
          const played = await play(platform, {
            ...point,
            do: async (s, part) => {
              at = Date.now();
              await change(s, part).catch((error: unknown) => {
                // It may say no.
                if (!(error instanceof ConflictError)) throw error;
                refused = true;
              });
              if (loses) lost();
            },
          });
          expect(played.mostOnline).toBeLessThanOrEqual(1);
          await (async () => check(played, at, refused))().catch(
            (e: unknown) => {
              throw new Error(`at ${JSON.stringify(point)}, lost: ${loses}`, {
                cause: e,
              });
            },
          );
        }
    }
    test("Stop everything", { timeout: 300_000 }, () =>
      meddled((s) => s.posting.stop(true), notAfter),
    );
    test("this one is stopped", { timeout: 300_000 }, () =>
      meddled(
        (s) =>
          s.calendar.act(world.videoId, {
            action: "stop",
            platforms: [platform],
          }),
        notAfter,
      ),
    );
    test("the channel is paused", { timeout: 300_000 }, () =>
      meddled(
        (s) => s.posting.change(world.channelId, { paused: true }),
        notAfter,
      ),
    );
    test("it is taken off the calendar", { timeout: 300_000 }, () =>
      meddled(
        (s) =>
          s.calendar.plan(world.videoId, {
            platforms: [platform],
            plannedAt: null,
          }),
        notAfter,
      ),
    );
    test("the rule is now: wait for my yes", { timeout: 300_000 }, () =>
      meddled(
        (s) =>
          s.posting.change(world.channelId, {
            hours: [],
            timeZone: "Europe/Paris",
            before: "yes",
            noticeHours: 4,
            lateHours: 3,
          }),
        notAfter,
      ),
    );
    test("the owner posted it themselves", { timeout: 300_000 }, () =>
      meddled(
        (s) => s.calendar.update(world.videoId, platform, { posted: true }),
        ({ part, row }, at) => {
          for (const p of part.posts) expect(p.since).toBeLessThanOrEqual(at);
          expect(row!.postedAt).not.toBeNull();
        },
      ),
    );

    test("it moves two hours on", { timeout: 300_000 }, () =>
      meddled(
        (s) =>
          s.calendar.plan(world.videoId, {
            platforms: [platform],
            plannedAt: new Date(AT + 2 * HOUR).toISOString(),
          }),
        (played, at, refused) => {
          outOnce(played);
          const { since } = played.part.posts[0]!;
          // While it is being published it cannot move, and the owner is told.
          expect(refused || since <= at || since >= AT + 2 * HOUR).toBe(true);
        },
      ),
    );
    test("its texts change", { timeout: 300_000 }, () =>
      meddled(
        async (s) => {
          await world.rewrite("Second text");
          await s.sending.settle({ videoId: world.videoId });
        },
        (played, at) =>
          outOnce(
            played,
            played.part.posts[0]!.since <= at ? "" : "Second text",
          ),
      ),
    );
    test("post it now", { timeout: 300_000 }, () =>
      meddled(
        (s) =>
          s.calendar.act(world.videoId, {
            action: "now",
            platforms: [platform],
          }),
        (played) => outOnce(played),
      ),
    );
    test("stopped, and then it may go after all", { timeout: 300_000 }, () =>
      meddled(
        async (s) => {
          await s.posting.stop(true);
          await s.posting.stop(false);
        },
        (played) => outOnce(played),
      ),
    );
  });

/** Does it, unless the Studio says no. */
const mayRefuse = (work: Promise<unknown>) =>
  work.then(
    () => false,
    (error: unknown) => {
      if (error instanceof ConflictError) return true;
      throw error;
    },
  );

/**
 * The access is lost at every point, the owner disconnects anyway, an account
 * comes back, and the owner answers what they are asked. They always tell the
 * truth: they look at the platform, and say what is there at that moment.
 */
export const itsLeft = (platform: PostingPlatform) =>
  describe(platform, () => {
    const { atCalls, atRuns } = story(platform);
    const its = { platforms: [platform] };
    type Owner = (
      s: Studio,
      part: SimulatedPlatform,
      row: NonNullable<Played["row"]>,
    ) => Promise<unknown>;
    const soon = (s: Studio) =>
      s.calendar.plan(world.videoId, {
        ...its,
        plannedAt: new Date(Date.now() + 10 * MINUTE).toISOString(),
      });
    /** Goes on from where the question is closed. */
    const again: Owner = async (s, _, row) => {
      if (row.state === "stopped" && (await mayRefuse(resume(s))))
        await mayRefuse(soon(s));
      const now = await world.row(platform);
      if (now?.state === "ask" && now.problem === "late")
        await s.calendar.act(world.videoId, { action: "now", ...its });
    };
    const resume = (s: Studio) =>
      s.calendar.act(world.videoId, { action: "resume", ...its });
    const answers: [string, Owner][] = [
      [
        "says whether it is there",
        async (s, part, row) => {
          await again(s, part, row);
          if ((await world.row(platform))?.problem !== "unsure") return;
          if (part.online > 0)
            await s.calendar.update(world.videoId, platform, { posted: true });
          else
            await mayRefuse(
              s.calendar.act(world.videoId, { action: "not_there", ...its }),
            );
        },
      ],
      [
        "removes it there, and says so",
        async (s, part, row) => {
          if (row.problem !== "unsure") return again(s, part, row);
          for (const ref of refs(part)) part.lose(ref);
          await mayRefuse(
            s.calendar.act(world.videoId, { action: "taken_back", ...its }),
          );
        },
      ],
      [
        "tries every other way first",
        async (s, part, row) => {
          for (const action of ["resume", "next", "now", "retry"] as const)
            await mayRefuse(s.calendar.act(world.videoId, { action, ...its }));
          await mayRefuse(soon(s));
          const now = await world.row(platform);
          if (now?.problem === "unsure" && !now.postedAt) {
            // Not even without it in the calendar, and planned anew.
            await mayRefuse(
              s.calendar.plan(world.videoId, { ...its, plannedAt: null }),
            );
            if (part.online > 0)
              await s.calendar.update(world.videoId, platform, {
                posted: true,
              });
          } else await again(s, part, row);
        },
      ],
    ];
    /** What the platform has, seen or not. */
    const refs = (part: SimulatedPlatform) =>
      part.items.map((_, i) => `simulated-post-${i + 1}`);
    describe.each([
      ["", false],
      ["stopped first, ", true],
    ])("%s", (_, stops) => {
      test.each(
        answers.flatMap(([name, answer]) =>
          [1, 2].map((n) => [name, n, answer] as const),
        ),
      )(
        "the owner %s; account %d comes back",
        { timeout: 300_000 },
        async (_, n, answer) => {
          for (const point of [...atCalls(), ...atRuns()]) {
            let lostIt = false;
            let step = 0;
            const played = await play(platform, {
              ...point,
              do: (_, part) => {
                part.signOut();
                lostIt = true;
                return Promise.resolve();
              },
              each: async (s, part) => {
                if (!lostIt) return;
                const row = await world.row(platform);
                if (step === 0) {
                  if (stops && row && !row.postedAt && row.state !== "stopped")
                    await mayRefuse(
                      s.calendar.act(world.videoId, {
                        action: "stop",
                        ...its,
                      }),
                    );
                  const a = (
                    await s.connections.list(world.channelId)
                  ).accounts.find((x) => x.platform === platform)!;
                  const refused = await mayRefuse(
                    s.connections.change(world.channelId, {
                      action: "disconnect",
                      platform,
                      planned: a.planned,
                      keep: false,
                      anyway: a.left.map((l) => l.videoId),
                    }),
                  );
                  if (!refused) step = 1;
                  return;
                }
                if (step === 1) {
                  step = 2;
                  await s.accounts.connect(
                    world.channelId,
                    platform,
                    part.newAccount(n),
                  );
                }
                // Nothing was there: the owner plans it again.
                if (!row) return void (await soon(s));
                if (!row.postedAt) await answer(s, part, row);
              },
            });
            await (async () => {
              expect(step).toBe(2);
              expect(played.mostOnline).toBeLessThanOrEqual(1);
              // And it is not lost: what they were asked had an answer.
              expect(played.part.online).toBe(1);
              expect(played.row!.postedAt).not.toBeNull();
            })().catch((e: unknown) => {
              throw new Error(
                `at ${JSON.stringify(point)}: ${JSON.stringify(played.row)}`,
                { cause: e },
              );
            });
          }
        },
      );
    });
  });

/**
 * The process ends at each point, and before it goes on the owner does
 * something: what was cut off meets another plan than the one it was for.
 */
export const itsCrashes = (platform: PostingPlatform, slowMs: number) =>
  describe(`${platform}, a film takes ${slowMs / MINUTE} minutes`, () => {
    const { clean } = story(platform, slowMs);
    const another = (s: Studio, part: SimulatedPlatform, n = 2) =>
      s.accounts.connect(world.channelId, platform, part.newAccount(n));
    const stop = (s: Studio) =>
      s.calendar.act(world.videoId, { action: "stop", platforms: [platform] });
    const stopped = async (played: Played, at: number) => {
      await notAfter(played, at);
      // Nothing hangs: it can leave the calendar, and its account can go.
      expect(played.row).toMatchObject({ doing: null });
      expect([null, "online"]).toContain(played.row!.remote);
    };
    let wasOut = false;
    const acts: [
      string,
      Meddle,
      (played: Played, at: number, refused: boolean) => void | Promise<void>,
    ][] = [
      ["this one is stopped", stop, stopped],
      [
        "it moves two hours on",
        (s) =>
          s.calendar.plan(world.videoId, {
            platforms: [platform],
            plannedAt: new Date(AT + 2 * HOUR).toISOString(),
          }),
        (played, at, refused) => {
          outOnce(played);
          const { since } = played.part.posts[0]!;
          expect(refused || since <= at || since >= AT + 2 * HOUR).toBe(true);
        },
      ],
      [
        "the owner posted it themselves",
        (s) => s.calendar.update(world.videoId, platform, { posted: true }),
        ({ part, row }, at) => {
          for (const p of part.posts) expect(p.since).toBeLessThanOrEqual(at);
          expect(row!.postedAt).not.toBeNull();
          expect(row!.doing).toBeNull();
        },
      ],
      [
        "another account signs in",
        (s, part) => another(s, part),
        (played) => outOnce(played),
      ],
      [
        "another account signs in, and then it is stopped",
        async (s, part) => {
          await mayRefuse(another(s, part));
          await stop(s);
        },
        stopped,
      ],
      [
        "the AI label goes off",
        (s, part) => {
          wasOut = part.online > 0;
          return s.connections.change(world.channelId, {
            action: "ai_label",
            on: false,
          });
        },
        (played) => {
          outOnce(played);
          // The new copy can go out in the same instant.
          expect(played.part.posts[0]!.aiLabel).toBe(wasOut);
        },
      ],
      [
        "there is another key, and the owner signs in again",
        async (_, part) => {
          world.rekey();
          await another(world.studio(), part, 1);
        },
        (played) => outOnce(played),
      ],
    ];
    test("a clean story", () => {
      outOnce(clean());
      expect(clean().ends.length).toBeGreaterThanOrEqual(20);
    });
    test.each(acts)("%s", { timeout: 300_000 }, async (_, act, check) => {
      for (const kill of clean().ends) {
        let at = 0;
        let refused = false;
        const played = await play(platform, {
          kill,
          slowMs,
          then: async (s, part) => {
            at = Date.now();
            refused = await mayRefuse(act(s, part));
          },
        });
        expect(played.mostOnline).toBeLessThanOrEqual(1);
        await (async () => check(played, at, refused))().catch((e: unknown) => {
          throw new Error(
            `ended before step ${kill}, ${(at - AT) / MINUTE} minutes from the hour: ${(e as Error).message}`,
            { cause: e },
          );
        });
      }
    });
  });
