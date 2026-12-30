import { expect, test } from "vitest";
import { bufferStory, MINUTE, SECOND } from "./helpers/buffer-story.js";

// #468 (FR-PO-5 to FR-PO-7): out once, whichever answer gets lost, and what the
// owner stops leaves nothing at Buffer.

const { play } = bufferStory();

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

test("a normal post costs 10 of the 1,000 requests at most", async () => {
  const played = await play({ first: NORMAL });
  outOnce(played);
  const names = played.buffer.requests.map((c) => c.name);
  expect(names.filter((n) => n !== "Post" && n !== "Film")).toEqual([
    ...["Draft", "Ready", "Edit", "Publish"],
  ]);
  expect(names.length).toBeLessThanOrEqual(10);
  // Its hour, the film on its way, and a minute at TikTok.
  expect(played.row!.link).toBe(
    `https://www.tiktok.com/@films1/video/7${played.buffer.posts[0]!.id.slice(-3)}`,
  );
  expect(played.story).toEqual(["sent", "online"]);
  // No secret and no link to the film is kept.
  expect(JSON.stringify(played.row)).not.toMatch(/key-one|files\.invalid/);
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

test("an error that may have been posted: never a second one, and the owner is asked", async () => {
  const { buffer, row } = await play({
    first: (b) => (b.networkSays = "The request timed out"),
  });
  expect(buffer.sends).toBe(1);
  expect(row).toMatchObject({ state: "ask", problem: "unsure" });
  expect(buffer.requests.length).toBeLessThan(30);
});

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
