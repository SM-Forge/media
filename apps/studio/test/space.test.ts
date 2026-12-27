import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  asset,
  channel,
  event,
  libraryItem,
  objectDeletion,
  post,
  step,
  video,
} from "../src/db/schema.js";
import { AssetService, UNVERIFIED_GRACE_MS } from "../src/storage/assets.js";
import { SpaceService } from "../src/storage/space.js";
import { channelInput } from "./helpers/fixtures.js";
import { startLab } from "./helpers/lab.js";

// V12-94: what takes the space, freeing it, and keeping a film past its days.

const DAY = 24 * 60 * 60 * 1000;
let lab: Awaited<ReturnType<typeof startLab>>;
let channelId: string;
beforeAll(async () => {
  lab = await startLab();
  const [ch] = await lab.db.insert(channel).values(channelInput()).returning();
  channelId = ch!.id;
}, 60_000);
afterAll(async () => lab?.stop());

type Kind = "final" | "publish_pack" | "visual" | "voice_take" | "library";
async function store(kind: Kind, body: string, videoId?: string) {
  const { assetId, uploadUrl } = await lab.assets.create(
    { kind, bytes: body.length, sha256: "a".repeat(64), mime: "video/mp4" },
    { videoId, channelId, channelSlug: "dev" },
  );
  const put = await fetch(uploadUrl, {
    method: "PUT",
    body,
    headers: { "content-type": "video/mp4" },
  });
  expect(put.ok).toBe(true);
  await lab.assets.verify([assetId]);
  return assetId;
}
const rowOf = async (id: string) =>
  (await lab.db.select().from(asset).where(eq(asset.id, id)))[0];

/** A finished video with a film, a picture and its texts. */
async function finished(
  title = "Made up",
  status: "done" | "rejected" | "in_progress" = "done",
) {
  const [v] = await lab.db
    .insert(video)
    .values({
      channelId,
      title,
      status,
      topic: { type: "text", text: "A topic" },
    })
    .returning();
  const id = v!.id;
  const film = await store("final", "the film", id);
  const picture = await store("visual", "pic", id);
  await lab.db.insert(step).values([
    {
      videoId: id,
      kind: "research",
      version: 1,
      status: "approved",
      output: { visuals: [{ assetId: picture }] },
    },
    {
      videoId: id,
      kind: "final",
      version: 1,
      status: status === "done" ? "approved" : "waiting_owner",
      output: { videoAssetId: film },
    },
  ]);
  return { id, film, picture };
}
const plan = (id: string) =>
  lab.api.planPosts(id, {
    platforms: ["instagram"],
    plannedAt: new Date().toISOString(),
  });
const later = (ms: number) =>
  new AssetService(lab.db, lab.store, () => new Date(Date.now() + ms));
const queued = () => lab.db.select().from(objectDeletion);
const keptObjects = async (id: string) => {
  const keys: string[] = [];
  for (const prefix of ["keep/", "ttl-60d/"])
    for await (const o of lab.store.list(prefix, AbortSignal.timeout(5_000)))
      if (o.Key?.includes(id)) keys.push(o.Key);
  return keys;
};
const read = async (id: string) =>
  (await fetch(await lab.api.assetUrl(id))).text();

test("the total is the sum of its parts and the figure in Settings", async () => {
  const a = await finished("First");
  await store("library", "a sound");
  // Never uploaded: it is counted nowhere.
  await lab.assets.create(
    { kind: "final", bytes: 99, sha256: "a".repeat(64), mime: "video/mp4" },
    { videoId: a.id },
  );
  await plan(a.id);
  const space = await lab.api.storage();
  const bytes = Object.values((await lab.api.system()).storage!.bytes);
  expect(space.bytes).toBe(18);
  expect(space.parts.reduce((n, p) => n + p.bytes, 0)).toBe(space.bytes);
  expect(bytes.reduce((n, b) => n + b, 0)).toBe(space.bytes);
  expect(space.videos).toEqual([
    { id: a.id, title: "First", status: "done", planned: true, kept: false },
  ]);
  const film = space.parts.find((p) => p.kind === "final")!;
  expect(film).toMatchObject({ videoId: a.id, channelId, files: 1, bytes: 8 });
  expect(film.firstExpiry).toBe(
    (await rowOf(a.film))!.expiresAt!.toISOString(),
  );
  // Of no video, and it never expires.
  expect(space.parts).toContainEqual(
    expect.objectContaining({
      videoId: null,
      kind: "library",
      lastExpiry: null,
    }),
  );
  expect(space.heading).toBeNull();
  // Two weeks of videos: 11 bytes in 14 days, of which each stays 60.
  await lab.db
    .update(video)
    .set({ createdAt: new Date(Date.now() - 20 * DAY) })
    .where(eq(video.id, a.id));
  expect((await lab.api.storage()).heading).toEqual({
    days: 14,
    bytes: Math.round(7 + (11 * 60) / 14),
  });
});

test("frees the files, keeps the video and what something else uses", async () => {
  const { api, db } = lab;
  const a = await finished("Freed");
  const other = await finished("Other");
  const used = await store("visual", "shared", a.id);
  const sound = await store("library", "sound", a.id);
  await db
    .update(step)
    .set({ input: { props: JSON.stringify({ picture: used }) } })
    .where(eq(step.videoId, other.id));
  await db.insert(libraryItem).values({
    scope: "global",
    kind: "sfx",
    key: "tap",
    version: 1,
    licence: "CC0",
    source: "owner",
    assetId: sound,
  });
  expect(await api.videoFiles(a.id)).toMatchObject({ bytes: 22, gone: false });
  const keys = [(await rowOf(a.film))!, (await rowOf(a.picture))!];
  expect(await api.checkFree([a.id])).toEqual({ bytes: 11, sharedBytes: 11 });
  // Asking changed nothing.
  expect(await rowOf(a.film)).toBeDefined();
  expect(await api.freeFiles([a.id])).toEqual({ bytes: 11, sharedBytes: 11 });
  for (const { objectKey } of keys)
    expect(await lab.store.size(objectKey)).toBeUndefined();
  expect(await read(used)).toBe("shared");
  expect(await read(sound)).toBe("sound");
  const v = await api.video(a.id);
  expect(v).toMatchObject({ title: "Freed", status: "done" });
  expect(v.steps).toHaveLength(2);
  expect((await api.videos()).map((s) => s.id)).toContain(a.id);
  expect(await api.videoFiles(a.id)).toEqual({
    bytes: 11,
    gone: true,
    film: null,
  });
  await expect(api.assetUrl(a.film)).rejects.toMatchObject({
    status: 404,
    message: "This file is not stored any more.",
  });
  await expect(plan(a.id)).rejects.toThrow("cannot be planned");
  await expect(api.keepFilm(a.id, true)).rejects.toMatchObject({ status: 409 });
  expect(
    await db.select().from(event).where(eq(event.videoId, a.id)),
  ).toContainEqual(
    expect.objectContaining({ type: "video_files_deleted", actor: "owner" }),
  );
});

test("frees discarded videos together, and refuses a list as a whole", async () => {
  const { api, db } = lab;
  const one = await finished("One", "rejected");
  const two = await finished("Two", "rejected");
  const making = await finished("Making", "in_progress");
  await expect(api.freeFiles([one.id, making.id])).rejects.toThrow(
    "“Making” is still being made",
  );
  const planned = await finished("Planned");
  await plan(planned.id);
  await expect(api.checkFree([planned.id])).rejects.toThrow("in the calendar");
  await expect(api.freeFiles([one.id, planned.id])).rejects.toMatchObject({
    status: 409,
  });
  await expect(api.freeFiles([one.id, randomUUID()])).rejects.toMatchObject({
    status: 404,
  });
  expect(await rowOf(one.film)).toBeDefined();
  expect(await api.videoFiles(one.id)).toMatchObject({ gone: false });
  expect(await api.freeFiles([one.id, two.id])).toEqual({
    bytes: 22,
    sharedBytes: 0,
  });
  expect(await api.videoFiles(one.id)).toMatchObject({ gone: true });
  // Once it is out everywhere, its files may go.
  await db
    .update(post)
    .set({ postedAt: new Date() })
    .where(eq(post.videoId, planned.id));
  expect((await api.freeFiles([planned.id])).bytes).toBe(11);
  const [sample] = await db
    .insert(channel)
    .values({ ...channelInput(), slug: "sample-one", sample: true })
    .returning();
  const [shown] = await db
    .insert(video)
    .values({
      channelId: sample!.id,
      title: "S",
      status: "done",
      topic: { type: "text", text: "A topic" },
    })
    .returning();
  await expect(api.freeFiles([shown!.id])).rejects.toThrow("sample");
});

test("planning and freeing at once: one of them is refused", async () => {
  for (let i = 0; i < 8; i++) {
    const v = await finished(`Race ${i}`);
    const work = [() => plan(v.id), () => lab.api.freeFiles([v.id])];
    if (i % 2) work.reverse();
    const results = await Promise.allSettled(work.map((run) => run()));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const posts = await lab.db
      .select()
      .from(post)
      .where(eq(post.videoId, v.id));
    // Never in the calendar without its film.
    expect(posts.length === 1).toBe((await rowOf(v.film)) !== undefined);
  }
  // The post is written but not committed yet when the files are asked for.
  const v = await finished("Held");
  let freeing: Promise<unknown>;
  await lab.db.transaction(async (tx) => {
    await tx.select().from(video).where(eq(video.id, v.id)).for("update");
    await tx.insert(post).values({
      videoId: v.id,
      platform: "tiktok",
      plannedAt: new Date(),
    });
    freeing = lab.api.freeFiles([v.id]).catch((e: Error) => e.message);
    await new Promise((done) => setTimeout(done, 150));
  });
  expect(await freeing!).toContain("in the calendar");
  expect(await rowOf(v.film)).toBeDefined();
});

test("a kept film outlives its first copy, and can be let go", async () => {
  const { api, assets, store: bucket } = lab;
  const v = await finished("Kept");
  const first = (await rowOf(v.film))!;
  const write = vi.spyOn(bucket, "read");
  expect(await api.keepFilm(v.id, true)).toMatchObject({
    film: { kept: true, expiresAt: null, bytes: 8 },
  });
  const kept = (await rowOf(v.film))!;
  expect(kept.objectKey).toMatch(/^keep\/dev\//);
  // The first copy went at once; its expiry would find nothing.
  expect(await keptObjects(v.film)).toEqual([kept.objectKey]);
  await bucket.remove([first.objectKey]);
  // Twice is once.
  await api.keepFilm(v.id, true);
  expect(await rowOf(v.film)).toEqual(kept);
  await expect(api.freeFiles([v.id])).rejects.toThrow("Let it go first");
  expect((await api.storage()).videos).toContainEqual(
    expect.objectContaining({ id: v.id, kept: true }),
  );
  await api.keepFilm(v.id, false);
  const loose = (await rowOf(v.film))!;
  expect(loose).toMatchObject({ ttlClass: "60d", createdAt: kept.createdAt });
  expect(loose.objectKey).toMatch(/^ttl-60d\/dev\//);
  const days = (loose.expiresAt!.getTime() - Date.now()) / DAY;
  expect(days).toBeGreaterThan(59.9);
  expect(days).toBeLessThanOrEqual(60);
  expect(await keptObjects(v.film)).toEqual([loose.objectKey]);
  expect(await read(v.film)).toBe("the film");
  await api.keepFilm(v.id, true);
  // Past the 60 days: the daily job forgets the picture, never the film.
  await later(61 * DAY).sweep();
  expect(await rowOf(v.picture)).toBeUndefined();
  expect(await read(v.film)).toBe("the film");
  expect(write).not.toHaveBeenCalled();
  write.mockRestore();
  await assets.sweep();
  await expect(
    api.keepFilm((await finished("No", "rejected")).id, true),
  ).rejects.toThrow("finished");
});

test("a stop at any moment of the copy leaves one film and no orphan", async () => {
  const { store: bucket, assets } = lab;
  const v = await finished("Stopped");
  const first = (await rowOf(v.film))!.objectKey;
  const never = async () => {
    throw new Error("stopped");
  };
  const copy = bucket.copy.bind(bucket);
  const stops = {
    "before the copy": () =>
      vi.spyOn(bucket, "copy").mockImplementationOnce(never),
    "after the copy": () =>
      vi.spyOn(bucket, "copy").mockImplementationOnce(async (...args) => {
        await copy(...args);
        await never();
      }),
  };
  // The Studio dies: it cleans nothing up itself either.
  const dead = () => vi.spyOn(bucket, "remove").mockImplementation(never);
  for (const [when, stop] of Object.entries(stops)) {
    const spies = [stop(), dead()];
    await expect(assets.reclass(v.film, "keep", never), when).rejects.toThrow();
    for (const s of spies) s.mockRestore();
    expect((await rowOf(v.film))!.objectKey).toBe(first);
    expect(await read(v.film)).toBe("the film");
    expect(await queued()).toHaveLength(1);
    await later(UNVERIFIED_GRACE_MS + 1_000).sweep();
    expect(await queued()).toHaveLength(0);
    expect(await keptObjects(v.film)).toEqual([first]);
  }
  // In the commit itself.
  const spy = dead();
  await expect(assets.reclass(v.film, "keep", never)).rejects.toThrow(
    "stopped",
  );
  spy.mockRestore();
  expect((await rowOf(v.film))!.objectKey).toBe(first);
  expect(await queued()).toHaveLength(1);
  // After the commit, before the first copy is removed.
  const last = dead();
  await assets.reclass(v.film, "keep", async () => undefined);
  last.mockRestore();
  const kept = (await rowOf(v.film))!.objectKey;
  expect(await keptObjects(v.film)).toHaveLength(3);
  await later(UNVERIFIED_GRACE_MS + 1_000).sweep();
  expect(await keptObjects(v.film)).toEqual([kept]);
  expect(await queued()).toHaveLength(0);
  expect(await read(v.film)).toBe("the film");
  // A copy that is not whole is never used.
  const size = vi.spyOn(bucket, "size");
  size.mockResolvedValueOnce(8).mockResolvedValueOnce(3);
  await expect(
    assets.reclass(v.film, "60d", async () => undefined),
  ).rejects.toThrow("not complete");
  size.mockRestore();
  expect((await rowOf(v.film))!.objectKey).toBe(kept);
});

test("the daily job, a deletion and an expiry while the copy is made", async () => {
  const { store: bucket, assets, api, db } = lab;
  const copy = bucket.copy.bind(bucket);
  const during = (what: () => Promise<unknown>) =>
    vi.spyOn(bucket, "copy").mockImplementationOnce(async (...args) => {
      await copy(...args);
      await what();
    });
  const swept = await finished("Swept");
  during(() => assets.sweep());
  await api.keepFilm(swept.id, true);
  expect(await read(swept.film)).toBe("the film");

  for (const [what, act] of [
    ["freed", (id: string) => api.freeFiles([id])],
    ["deleted", (id: string) => api.deleteVideo(id)],
    [
      "expired",
      async (id: string) => {
        await db
          .update(asset)
          .set({ expiresAt: new Date(0) })
          .where(eq(asset.videoId, id));
        await assets.sweep();
      },
    ],
  ] as const) {
    const v = await finished(what);
    during(() => act(v.id));
    await expect(api.keepFilm(v.id, true), what).rejects.toMatchObject({
      status: 409,
    });
    expect(await rowOf(v.film), what).toBeUndefined();
    await later(UNVERIFIED_GRACE_MS + 1_000).sweep();
    // The bucket's own rule deletes what expired under its prefix.
    expect(
      (await keptObjects(v.film)).filter((k) => k.startsWith("keep/")),
      what,
    ).toEqual([]);
  }
  // The object is gone before its row: nothing is kept.
  const lost = await finished("Lost");
  await bucket.remove([(await rowOf(lost.film))!.objectKey]);
  await expect(api.keepFilm(lost.id, true)).rejects.toThrow("not stored");
});

test("nothing here ever deletes a backup", async () => {
  const { store: bucket, db, assets } = lab;
  const key = "backups/1-a-1.dump";
  await bucket.write(key, new Uint8Array([1]), "application/octet-stream");
  const v = await finished("Beside a backup");
  await db
    .insert(objectDeletion)
    .values({ objectKey: key, finishAfter: new Date(0) });
  await lab.api.freeFiles([v.id]);
  await assets.sweep();
  expect(await bucket.size(key)).toBe(1);
  await db
    .delete(objectDeletion)
    .where(like(objectDeletion.objectKey, "back%"));
});

test("without object storage, and with wrong requests", async () => {
  const space = new SpaceService(lab.db, lab.assets);
  await expect(space.files(randomUUID())).rejects.toThrow("unknown video");
  await expect(space.keep(randomUUID(), true)).rejects.toThrow("unknown video");
  for (const [method, url] of [
    ["POST", "/api/storage/free"],
    ["PUT", `/api/videos/${randomUUID()}/keep`],
  ] as const)
    expect(
      (await lab.app.inject({ method, url, payload: { videoIds: [] } }))
        .statusCode,
    ).toBe(422);
});
