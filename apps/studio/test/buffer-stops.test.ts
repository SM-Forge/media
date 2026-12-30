import { and, eq, sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { account, step } from "../src/db/schema.js";
import { ConflictError } from "../src/errors.js";
import { place } from "../src/posting/accounts.js";
import {
  AT,
  bufferStory,
  HOUR,
  MINUTE,
  type Studio,
} from "./helpers/buffer-story.js";
import { BUFFER_ACCOUNT } from "./helpers/fake-buffer.js";

// #468 (FR-PO-5): the owner changes something at each call, and after a restart.

const story = bufferStory();
const { play } = story;
const its = { platforms: ["tiktok" as const] };
const stop = (s: Studio) =>
  s.calendar.act(story.world.videoId, { action: "stop", ...its });

/** Not after the owner's no: only what was being sent already. */
function stopped(
  { buffer, row, mostOnline, drafts }: Awaited<ReturnType<typeof play>>,
  sending: boolean,
) {
  if (!sending) expect(mostOnline).toBe(0);
  expect(mostOnline).toBeLessThanOrEqual(1);
  expect(row!.postedAt !== null).toBe(buffer.online.length === 1);
  expect(drafts).toBe(0);
  expect(row).toMatchObject({ doing: null });
}

test(
  "a no at each call: nothing goes online unless publishPostNow has begun, and no draft is left",
  { timeout: 120_000 },
  async () => {
    const names = (await play()).buffer.calls.map((c) => c.name);
    const from = names.indexOf("Publish");
    expect(from).toBe(5);
    const { world } = story;
    const nos: [string, (s: Studio) => Promise<unknown>][] = [
      ["a Stop", stop],
      ["Stop everything", (s) => s.posting.stop(true)],
      ["a pause", (s) => s.posting.change(world.channelId, { paused: true })],
      [
        "another hour",
        (s) =>
          s.calendar.plan(world.videoId, {
            ...its,
            plannedAt: new Date(AT + 24 * HOUR).toISOString(),
          }),
      ],
    ];
    for (const [no, act] of nos)
      for (let call = 0; call <= from; call += 1)
        for (const when of ["before", "after"] as const) {
          let refused = false;
          await play({
            call,
            when,
            do: (s) =>
              act(s).catch((error: unknown) => {
                if (!(error instanceof ConflictError)) throw error;
                refused = true;
              }),
          })
            .then((p) => (refused ? undefined : stopped(p, call === from)))
            .catch((cause: unknown) => {
              throw new Error(`${no} ${when} ${names[call]}`, { cause });
            });
          // Not while it is being published. Before that is its last word.
          if (no !== "another hour") expect(refused).toBe(false);
        }
  },
);

test(
  "other words, another key or another account while it is being published",
  { timeout: 120_000 },
  async () => {
    const { world } = story;
    for (const call of [3, 4])
      for (const when of ["before", "after"] as const) {
        const words = await play({
          call,
          when,
          do: () => world.rewrite("Second text"),
        });
        expect(words.mostOnline).toBe(1);
        expect(words.buffer.online[0]!.text).toContain("Second text");
        expect(words.drafts).toBe(0);
        const signedOut = await play({
          call,
          when,
          do: () => world.db.update(account).set({ state: "sign_in" }),
        });
        expect(signedOut.mostOnline).toBe(0);
        // The key was sealed anew: this run is not the one for it.
        const other = await play({
          call,
          when,
          do: async () => {
            const [a] = await world.db.select().from(account);
            await world.db.update(account).set({
              sealed: world.vault.seal(BUFFER_ACCOUNT.secret, place(a!.id)),
            });
          },
        });
        expect(other.mostOnline).toBe(1);
        expect(other.buffer.calls.filter((c) => c.name === "Edit").length).toBe(
          2,
        );
      }
  },
);

test("a draft was tried, its answer got lost, and the list does not show it: the story says so", async () => {
  const played = await play({
    call: 2,
    loses: "lose",
    when: "after",
    do: stop,
    first: (b) => (b.listBehind = true),
  });
  expect(played.mostOnline).toBe(0);
  expect(played.story).toContain("draft_left");
  expect(played.row).toMatchObject({ state: "stopped", remote: null });
});

test("a Stop, and the owner had already planned the draft in Buffer: it stays, and they are told", async () => {
  const played = await play({
    call: 2,
    when: "after",
    do: async (s) => {
      story.buffer.posts[0]!.status = "scheduled";
      await stop(s);
    },
  });
  expect(played.buffer.deleted).toEqual([]);
  expect(played.events).toContain("post_stuck");
  expect(played.row).toMatchObject({ state: "stopped", postedAt: null });
});

test("a Stop, and the answer to the draft gets lost: the draft is found and deleted", async () => {
  const played = await play({
    call: 2,
    loses: "lose",
    when: "after",
    do: stop,
  });
  expect(played.buffer.calls[2]!.name).toBe("Draft");
  stopped(played, false);
  expect(played.buffer.calls.at(-1)!.name).toBe("Delete");
});

test("Buffer does not delete the draft: the story says so, and it never goes out", async () => {
  const played = await play({
    call: 2,
    when: "after",
    do: stop,
    first: (b) => b.next("Delete", "cut"),
  });
  expect(played.drafts).toBe(1);
  expect(played.mostOnline).toBe(0);
  expect(played.story).toContain("draft_left");
  expect(played.row).toMatchObject({ state: "stopped", remote: null });
});

test(
  "cut off while it deletes: it is deleted after the restart",
  { timeout: 120_000 },
  async () => {
    const doing = { call: 2, when: "after" as const, do: stop };
    const { endsAfter } = await play(doing);
    expect(endsAfter.length).toBeGreaterThan(5);
    // The later runs are quiet.
    for (const kill of endsAfter.slice(0, 12)) {
      const played = await play({ ...doing, kill });
      expect(played.row!.state).toBe("stopped");
      stopped(played, false);
    }
  },
);

test(
  "moved, rewritten, let go again or paused with a draft there: one post, as the owner has it now",
  { timeout: 120_000 },
  async () => {
    const { world } = story;
    const moved = await play({
      call: 2,
      when: "after",
      do: (s) =>
        s.calendar.plan(world.videoId, {
          ...its,
          plannedAt: new Date(AT + HOUR).toISOString(),
        }),
    });
    expect(moved.mostOnline).toBe(1);
    expect(moved.buffer.online[0]!.sentAt).toBeGreaterThanOrEqual(AT + HOUR);
    expect(moved.drafts).toBe(0);

    const other = await play({
      call: 2,
      when: "after",
      do: () => world.rewrite("Second text"),
    });
    expect(other.mostOnline).toBe(1);
    expect(other.buffer.online[0]!.text).toContain("Second text");
    expect(other.drafts).toBe(0);

    const again = await play({
      call: 2,
      when: "after",
      do: stop,
      each: async (s, ms) => {
        if (ms === 2 * MINUTE)
          await s.calendar.act(world.videoId, { action: "now", ...its });
      },
    });
    expect(again.mostOnline).toBe(1);
    expect(again.buffer.sends).toBe(1);
    expect(again.drafts).toBe(0);

    const paused = await play({
      call: 2,
      when: "after",
      do: (s) => s.posting.change(world.channelId, { paused: true }),
    });
    stopped(paused, false);
  },
);

test("a film found broken with a draft there: it goes nowhere, and the draft goes", async () => {
  const { world } = story;
  const { mostOnline, drafts, row } = await play({
    call: 2,
    when: "after",
    do: () =>
      world.db
        .update(step)
        .set({
          output: sql`${step.output} || ${JSON.stringify({ broken: [{ what: "black", atMs: 0 }] })}::jsonb`,
        })
        .where(and(eq(step.videoId, world.videoId), eq(step.kind, "final"))),
  });
  expect([mostOnline, drafts]).toEqual([0, 0]);
  expect(row).toMatchObject({ state: "failed", problem: "broken_film" });
});
