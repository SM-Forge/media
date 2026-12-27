// @vitest-environment jsdom
import type { StorageOverview, VideoFiles } from "@media/schema";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { channel, step, video } from "../../src/db/schema.js";
import { PHONE } from "../../src/web/phone.js";
import { size } from "../../src/web/storage-parts.js";
import { channelInput } from "../helpers/fixtures.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
  cleanup,
  click,
  dialog,
  heading,
  link,
  location,
  render,
  text,
  until,
} from "./harness.js";

// V12-94: the storage page, and a video whose files are gone.

let lab: Awaited<ReturnType<typeof startLab>>;
let channelId: string;
beforeAll(async () => {
  lab = await startLab();
  const [ch] = await lab.db.insert(channel).values(channelInput()).returning();
  channelId = ch!.id;
}, 60_000);
afterEach(cleanup);
afterAll(async () => lab?.stop());

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const soon = new Date(Date.now() + 40 * 86_400_000).toISOString();
const part = (videoId: string | null, bytes: number, kind = "final") => ({
  videoId,
  channelId: videoId && id(9),
  kind: kind as "final",
  files: 1,
  bytes,
  firstExpiry: videoId && soon,
  lastExpiry: videoId && soon,
});
const space: StorageOverview = {
  bytes: 9e9,
  limitBytes: 10e9,
  alertBytes: 8e9,
  heading: { days: 14, bytes: 11e9 },
  parts: [
    part(id(1), 1e9),
    part(id(2), 4e9),
    part(id(3), 1e9, "visual"),
    part(id(4), 1e9),
    part(id(5), 1e9),
    part(null, 1e9, "library"),
  ],
  videos: [
    { id: id(1), title: "Free one", status: "done" },
    { id: id(2), title: "Planned one", status: "done", planned: true },
    { id: id(3), title: "Dropped one", status: "rejected" },
    { id: id(4), title: "Running one", status: "in_progress" },
    { id: id(5), title: "Kept one", status: "done", kept: true },
  ].map((v) => ({ planned: false, kept: false, ...v })) as never,
  channels: [{ id: id(9), name: "Made up channel" }],
};
const card = (name: string) =>
  document.querySelector(`.card[aria-label="${name}"]`)?.textContent ?? "";
const box = (title: string) =>
  document.querySelector<HTMLInputElement>(
    `input[aria-label="Choose “${title}”"]`,
  )!;

test("says what takes the space, and frees and keeps", async () => {
  const freed: string[][] = [];
  const kept: [string, boolean][] = [];
  const files: VideoFiles = {
    bytes: 1,
    gone: false,
    film: { bytes: 1, kept: false, expiresAt: soon },
  };
  await render(
    {
      ...lab.api,
      storage: async () => space,
      checkFree: async () => ({ bytes: 3e8, sharedBytes: 2e6 }),
      freeFiles: async (ids) => {
        freed.push(ids);
        return { bytes: 3e8, sharedBytes: 2e6 };
      },
      keepFilm: async (video, on) => {
        kept.push([video, on]);
        if (freed.length) throw new Error("no copy");
        return on
          ? { ...files, film: { bytes: 1, kept: true, expiresAt: null } }
          : files;
      },
    },
    "/settings/storage",
  );
  await until(() => expect(heading()).toBe("Storage"));
  await until(() => expect(card("Total")).toContain("9 GB of 10 GB"));
  expect(card("Total")).toContain("Almost full");
  expect(card("Total")).toContain("settles near 11 GB");
  expect(card("Total")).toContain("more than the free 10 GB");
  expect(card("Total")).toContain("copies of the database are stored apart");
  expect(card("By channel")).toMatch(
    /Made up channel8 GB.*Shared by all channels1 GB/,
  );
  expect(card("By kind")).toMatch(/Films7 GB.*Expires/);
  expect(card("By kind")).toContain("Stays until you delete it");
  // The largest first.
  expect(document.querySelector(".space-title")?.textContent).toBe(
    "Planned one",
  );
  for (const title of ["Planned one", "Running one", "Kept one"])
    expect(box(title).disabled, title).toBe(true);
  expect(card("By video")).toContain("In the calendar");
  expect(card("By video")).toContain("1 GB more belong to no video");

  await click(box("Free one"));
  expect(text()).toContain("1 video chosen, 1 GB");
  await click(button("Delete its files"));
  await until(() => expect(dialog()?.textContent).toContain("300 MB back"));
  expect(dialog()?.textContent).toContain("2 MB stay");
  await click(button("Cancel"));
  expect(freed).toEqual([]);
  await until(() =>
    expect(button("Free the discarded ones (1 GB)")?.disabled).toBe(false),
  );
  await click(button("Free the discarded ones (1 GB)"));
  await until(() =>
    expect(dialog()?.textContent).toContain("1 discarded video"),
  );
  await click(button("Keep the film of “Free one”"));
  await until(() => expect(kept).toEqual([[id(1), true]]));
  await until(() => expect(text()).toContain("kept until you let it go"));
  await click(button("Stop keeping the film of “Kept one”"));
  await until(() => expect(text()).toContain("not kept any more"));
  await click(button("Delete the files"));
  await until(() => expect(freed).toEqual([[id(3)]]));
  await until(() => expect(text()).toContain("300 MB freed"));
  await click(button("Keep the film of “Free one”"));
  await until(() => expect(text()).toContain("no copy"));
});

test("an empty store, a long list, and what nothing would free", async () => {
  const many = Array.from(
    { length: 21 },
    (_, i) => `${id(1).slice(0, -2)}${i + 10}`,
  );
  const all: StorageOverview = {
    ...space,
    bytes: 21e3,
    heading: null,
    parts: many.map((v) => part(v, 1e3)),
    videos: many.map((v) => ({
      id: v,
      title: `Video ${v.slice(-2)}`,
      status: "done",
      planned: false,
      kept: false,
    })),
  };
  let now: StorageOverview = { ...all, bytes: 0, parts: [], videos: [] };
  const api = {
    ...lab.api,
    storage: async () => now,
    checkFree: async (ids: string[]) => {
      if (ids.length > 1) throw new Error("planned since");
      return { bytes: 0, sharedBytes: 5 };
    },
  };
  await render(api, "/settings/storage");
  await until(() => expect(text()).toContain("No video has files"));
  expect(text()).toContain("too early to say");
  await cleanup();
  now = all;
  await render(api, "/settings/storage");
  await until(() => expect(button("Show all 21 videos")).toBeTruthy());
  await click(button("Show all 21 videos"));
  expect(document.querySelectorAll(".space-video")).toHaveLength(21);
  await click(box("Video 10"));
  await click(button("Delete its files"));
  await until(() => expect(text()).toContain("other things use these files"));
  await click(box("Video 11"));
  await until(() => expect(button("Delete their files")?.disabled).toBe(false));
  await click(button("Delete their files"));
  await until(() => expect(text()).toContain("planned since"));
  await click(box("Video 11"));
  expect(text()).toContain("1 video chosen");
});

/** A finished or discarded video; its film is stored for real. */
async function made(title: string, status: "done" | "rejected") {
  const { db, assets } = lab;
  const [v] = await db
    .insert(video)
    .values({
      channelId,
      title,
      status,
      topic: { type: "text", text: "A topic" },
    })
    .returning();
  const { assetId, uploadUrl } = await assets.create(
    { kind: "final", bytes: 1, sha256: "a".repeat(64), mime: "video/mp4" },
    { videoId: v!.id },
  );
  await fetch(uploadUrl, {
    method: "PUT",
    body: "x",
    headers: { "content-type": "video/mp4" },
  });
  await assets.verify([assetId]);
  await db.insert(step).values({
    videoId: v!.id,
    kind: "final",
    version: 1,
    status: status === "done" ? "approved" : "waiting_owner",
    output: {
      videoAssetId: assetId,
      durationMs: 45_000,
      integratedLufs: -14,
      truePeakDb: -2,
    },
  });
  return v!.id;
}

test("a video says that its files are gone, and what is left to do", async () => {
  const v = await made("A made up film", "done");
  await render(lab.api, `/videos/${v}`);
  await until(() => expect(text()).toContain("The film is deleted on"));
  await click(button("Keep the film"));
  await until(() => expect(text()).toContain("You keep the film."));
  expect(button("Delete the files")).toBeUndefined();
  await click(button("Stop keeping the film"));
  await until(() => expect(button("Delete the files")).toBeTruthy());
  await until(() => expect(button("Delete the files")?.disabled).toBe(false));
  await click(button("Delete the files"));
  await until(() => expect(dialog()?.textContent).toContain("A made up film"));
  await click(
    [...dialog()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Delete the files",
    ),
  );
  await until(() =>
    expect(text()).toContain("The files of this video are deleted."),
  );
  expect(text()).toContain("make a new video on the same topic");
  // In the place of the player, with no code of a file.
  await until(() =>
    expect(text()).toContain("This file is not stored any more."),
  );
  expect(text()).toContain("Nothing stored");
  await click(link("All the storage"));
  await until(() => expect(location()).toBe("/settings/storage"));
});

test("a kept film outlives its pack: only what is there is offered", async () => {
  const v = await made("Pack gone", "done");
  await lab.db.insert(step).values({
    videoId: v,
    kind: "publish_pack",
    version: 1,
    status: "approved",
    output: {
      coverTitle: "Pack gone",
      posts: {
        instagram: { caption: "A made up caption." },
        tiktok: null,
        youtube_shorts: null,
      },
      hashtags: ["#one", "#two", "#three"],
      ctaKeyword: null,
      coverAssetId: id(7),
      zipAssetId: id(8),
    },
  });
  await render(lab.api, `/videos/${v}?step=publish_pack`);
  await until(() => expect(link("Download the MP4")).toBeTruthy());
  expect(text()).toContain("Not stored any more: the cover, the pack.");
  expect(link("Download the pack")).toBeUndefined();
  expect(link("plan it in the calendar")).toBeTruthy();
  await cleanup();
  await lab.api.freeFiles([v]);
  await render(lab.api, `/videos/${v}?step=publish_pack`);
  await until(() => expect(text()).toContain("the film, the cover, the pack"));
  expect(text()).toContain("A made up caption.");
  expect(link("plan it in the calendar")).toBeUndefined();
  await cleanup();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
  }));
  await render(lab.api, `/videos/${v}?step=publish_pack`);
  await until(() => expect(text()).toContain("Its files are deleted."));
  await until(() => expect(text()).toContain("the film, the cover, the pack"));
  expect(link("Plan it in the calendar")).toBeUndefined();
  vi.unstubAllGlobals();
});

test("a discarded video whose files are gone says so too", async () => {
  const v = await made("Dropped", "rejected");
  await lab.api.freeFiles([v]);
  await render(lab.api, `/videos/${v}`);
  await until(() => expect(text()).toContain("cannot be played any more."));
});

test("sizes", () => {
  expect([0, 1, 4.9e7, 1.236e9].map(size)).toEqual([
    "0 KB",
    "1 KB",
    "49 MB",
    "1.24 GB",
  ]);
});
