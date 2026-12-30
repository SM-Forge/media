import { expect, test, vi } from "vitest";
import { bufferStory, MINUTE, SECOND } from "./helpers/buffer-story.js";

// #468 (FR-PO-5 to FR-PO-7): out once, whichever answer gets lost, and what the
// owner stops leaves nothing at Buffer.

const story = bufferStory();
const { play } = story;

const NORMAL = (b: { storeMs: number; sendMs: number }) => {
  b.storeMs = 20 * SECOND;
  b.sendMs = MINUTE;
};
type Played = Awaited<ReturnType<typeof play>>;
function outOnce({ buffer, row, mostOnline, drafts }: Played) {
  expect(mostOnline).toBe(1);
  expect(buffer.sends).toBe(1);
  expect(buffer.online[0]!.text).toContain("First text");
  expect(row).toMatchObject({ state: "handed", remote: "online", doing: null });
  expect(row!.postedAt).not.toBeNull();
  expect(drafts).toBe(0);
}

test("a normal post costs 8 of the 1,000 requests, and a slow one 11", async () => {
  const played = await play({ first: NORMAL });
  outOnce(played);
  const names = played.buffer.requests.map((c) => c.name);
  expect(names.filter((n) => n !== "Post" && n !== "Film")).toEqual([
    ...["Draft", "Ready", "Edit", "Publish"],
  ]);
  expect(names.length).toBe(8);
  // Its hour, the film on its way, and a minute at TikTok.
  expect(played.row!.link).toBe(
    `https://www.tiktok.com/@films1/video/7${played.buffer.posts[0]!.id.slice(-3)}`,
  );
  expect(played.story).toEqual(["sent", "online"]);
  // No secret and no link to the film is kept.
  expect(JSON.stringify(played.row)).not.toMatch(/key-one|files\.invalid/);

  const slow = await play({
    first: (b) => {
      b.storeMs = 90 * SECOND;
      b.sendMs = 3 * MINUTE;
    },
  });
  outOnce(slow);
  expect(slow.buffer.requests).toHaveLength(11);
});

test("a film or a post that hangs for hours does not use the allowance up", async () => {
  for (const what of ["storeMs", "sendMs"] as const) {
    const { buffer, row, mostOnline } = await play({
      first: (b) => (b[what] = 24 * 60 * MINUTE),
    });
    expect(mostOnline).toBe(0);
    expect(buffer.sends).toBe(what === "sendMs" ? 1 : 0);
    expect(row).toMatchObject({
      state: "ask",
      problem: what === "sendMs" ? "unsure" : "late",
    });
    expect(buffer.requests.length).toBeLessThan(30);
  }
});

test(
  "whichever call or answer gets lost: one post, and no draft is left",
  { timeout: 120_000 },
  async () => {
    const { calls } = await play();
    expect(calls).toBeGreaterThanOrEqual(7);
    for (const loses of ["lose", "cut"] as const)
      for (let call = 0; call < calls; call += 1)
        await play({ call, loses })
          .then(outOnce)
          .catch((cause: unknown) => {
            throw new Error(`${loses}, call ${call}`, { cause });
          });
  },
);

test("a refusal by TikTok: once more, and then the owner is told", async () => {
  const { buffer, row, events } = await play({
    first: (b) => (b.networkSays = "This video format is not supported"),
  });
  expect(buffer.sends).toBe(2);
  expect(row).toMatchObject({ state: "failed", problem: "film_refused" });
  expect(events).toContain("post_failed");
});

test.each(["The request timed out", "Something else", ""])(
  "an error we do not know (%s), and the video is public: never a second one, and the owner is asked",
  async (says) => {
    const { buffer, row } = await play({
      first: (b) => (b.networkSays = says || " "),
      hours: 24,
    });
    expect(buffer.sends).toBe(1);
    expect(buffer.posts).toHaveLength(1);
    expect(row).toMatchObject({ state: "ask", problem: "unsure" });
    expect(buffer.requests.length).toBeLessThan(45);
  },
);

test("the owner says that a failed one is not there: the same post goes out, no new one", async () => {
  const { buffer, mostOnline, row } = await play({
    first: (b) => (b.networkSays = "Something else"),
    each: async (s, ms) => {
      if (ms !== 60 * MINUTE) return;
      story.buffer.networkSays = null;
      await s.calendar.act(story.world.videoId, {
        action: "not_there",
        platforms: ["tiktok"],
      });
    },
  });
  expect(mostOnline).toBe(1);
  expect(buffer.posts).toHaveLength(1);
  expect(buffer.sends).toBe(2);
  expect(row).toMatchObject({ remote: "online", doing: null });
});

test("Buffer says yes and the post stays a draft: two tries, then the owner is asked, for 24 hours", async () => {
  const { buffer, row, events } = await play({
    first: (b) => (b.ignores = true),
    hours: 24,
  });
  expect(buffer.sends).toBe(2);
  expect(row).toMatchObject({ state: "ask", problem: "unsure" });
  expect(events).toContain("post_asked");
  expect(buffer.requests.length).toBeLessThanOrEqual(15);
});

test("the owner planned the draft in Buffer: it is not published, and they are asked", async () => {
  for (const status of ["scheduled", "needs_approval"] as const) {
    const { buffer, row } = await play({
      call: 2,
      when: "after",
      do: () => Promise.resolve((story.buffer.posts[0]!.status = status)),
    });
    expect(buffer.sends).toBe(0);
    expect(buffer.deleted).toEqual([]);
    expect(buffer.posts).toHaveLength(1);
    expect(row).toMatchObject({ state: "ask", problem: "unsure" });
  }
});

test(
  "two runs at once, and one that slept until another took over: one post",
  { timeout: 120_000 },
  async () => {
    const { calls } = await play();
    for (const later of [0, 3 * MINUTE])
      for (let call = 0; call < calls; call += 1)
        for (const when of ["before", "after"] as const) {
          let inside = false;
          const {
            mostOnline,
            buffer,
            drafts,
            story: said,
            row,
          } = await play({
            call,
            when,
            do: async () => {
              if (inside) return;
              inside = true;
              vi.setSystemTime(Date.now() + later);
              const other = story.world.studio().sending;
              await Promise.all([other.run(), other.run()]);
            },
          });
          const its = `${when} call ${call}, ${later} ms later`;
          expect(mostOnline, its).toBe(1);
          expect(buffer.online, its).toHaveLength(1);
          expect(row, its).toMatchObject({ remote: "online", doing: null });
          if (drafts > 0) expect(said, its).toContain("draft_left");
        }
  },
);

test("over the limit of the day: it waits, the owner is asked, and the draft goes", async () => {
  const { buffer, row, drafts, story } = await play({
    first: (b) => (b.atLimit = true),
  });
  expect(buffer.sends).toBe(0);
  expect(row).toMatchObject({ state: "ask", problem: "late", remote: null });
  expect(drafts).toBe(0);
  expect(story).not.toContain("draft_left");
  expect(buffer.requests.length).toBeLessThanOrEqual(10);
});

test("a used-up allowance after the post went out: nothing is sent again", async () => {
  const { buffer, row } = await play({
    first: (b) => {
      const { handle } = b;
      b.handle = function (call) {
        return this.sends > 0 && call.name === "Post"
          ? { status: 429, headers: { ratelimit: '"30d"; r=0; t=864000' } }
          : handle.call(this, call);
      };
    },
  });
  expect(buffer.sends).toBe(1);
  expect(row).toMatchObject({ state: "ask", problem: "unsure" });
});
