import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  asset,
  channel,
  event,
  jobRun,
  libraryItem,
  objectDeletion,
  post,
  step,
  video,
  videoComment,
} from "../src/db/schema.js";
import { AssetService, UNVERIFIED_GRACE_MS } from "../src/storage/assets.js";
import { PipelineService } from "../src/pipeline/service.js";
import { VideoService } from "../src/videos/service.js";
import { soundMemory } from "../src/pipeline/sounds.js";
import { startLab } from "./helpers/lab.js";
import { channelInput } from "./helpers/fixtures.js";

let lab: Awaited<ReturnType<typeof startLab>>;
let channelId: string;
beforeAll(async () => {
  lab = await startLab();
  const [ch] = await lab.db.insert(channel).values(channelInput()).returning();
  channelId = ch!.id;
}, 60000);
afterAll(async () => lab?.stop());

const make = () =>
  lab.api.createVideo({
    title: "Secret title",
    topic: { type: "text", text: "A topic" },
    channelId,
  });
const claim = async () => {
  const job = await lab.jobs.claim({ waitMs: 1000, pollMs: 10 });
  if (job?.kind !== "research") throw new Error("expected research");
  return job;
};
const answer = {
  output: {
    topic: "A topic",
    angle: "An angle",
    facts: [{ claim: "A claim", source: "https://example.org/a" }],
    avoid: [],
  },
  assetIds: [],
};
const upload = {
  kind: "library",
  bytes: 1,
  sha256: "a".repeat(64),
  mime: "audio/wav",
} as const;
async function put(url: string) {
  const response = await fetch(url, {
    method: "PUT",
    body: "x",
    headers: { "content-type": upload.mime },
  });
  expect(response.ok).toBe(true);
}
test("FR-PL-10: stop active, drawing and pictures jobs, cascade comments and activity, refuse late work", async () => {
  const { db, api, jobs, queue } = lab;
  const v = await make();
  const job = await claim();
  const drawing = await queue.send(
    { stepId: job.stepId, stepVersion: 1, sceneId: "intro" },
    "drawing",
  );
  const pictures = await queue.send(
    { picturesFor: v.id, voiceId: job.stepId, previewId: job.stepId },
    "pictures",
  );
  await db.insert(videoComment).values({
    videoId: v.id,
    stepId: job.stepId,
    atMs: 0,
    text: "Private",
    context: { scene: null, words: "" },
  });
  const owner = await jobs.owner(job.id);
  const late = await lab.assets.create(upload, owner);
  await api.deleteVideo(v.id);
  for (const id of [drawing, pictures, job.id])
    expect((await queue.getJob(id))?.state).toBe("cancelled");
  expect(
    (await lab.post(`/api/worker/jobs/${job.id}/heartbeat`, { attempt: 1 }))
      .statusCode,
  ).toBe(409);
  expect(
    (await lab.post("/api/worker/assets", { ...upload, jobId: job.id }))
      .statusCode,
  ).toBe(404);
  await expect(lab.assets.create(upload, owner)).rejects.toThrow("deleted");
  expect(
    await jobs.complete(job.id, { ...answer, assetIds: [late.assetId] }),
  ).toEqual({ status: "ignored" });
  expect(await jobs.fail(job.id, { reason: "error", detail: "late" })).toEqual({
    status: "ignored",
  });
  for (const table of [video, step, videoComment, jobRun, asset])
    expect(await db.select().from(table)).toEqual([]);
  expect(await db.select().from(event)).toEqual([
    expect.objectContaining({
      actor: "owner",
      channelId,
      type: "video_deleted",
      data: {},
      videoId: null,
    }),
  ]);
  await put(late.uploadUrl);
  await sweep();
  expect(
    await lab.store.size(`keep/dev-shorts/${late.assetId}`),
  ).toBeUndefined();
});
const sweep = () =>
  new AssetService(
    lab.db,
    lab.store,
    () => new Date(Date.now() + UNVERIFIED_GRACE_MS + 1000),
  ).sweep();

test("FR-UI-8: keep library, ban, logo and other step references, retry a partial bucket failure", async () => {
  const { db, api, assets, store } = lab;
  const v = await make();
  const other = await make();
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    const file = await assets.create(upload, { videoId: v.id, channelId });
    await put(file.uploadUrl);
    ids.push(file.assetId);
  }
  await assets.verify(ids);
  const item = {
    scope: "global",
    version: 1,
    licence: "CC0",
    source: "owner",
  } as const;
  const meta = {
    title: "Tap",
    collection: "A set",
    credit: null,
    page: null,
    heardAs: ["a tap"],
    banned: false,
  };
  await db.insert(libraryItem).values([
    { ...item, kind: "sfx", key: "tap", meta, assetId: ids[0]! },
    { ...item, kind: "drawing", key: "sun", meta: { nested: [ids[1]] } },
    { ...item, kind: "sfx", key: "ban", meta: { ...meta, banned: true } },
  ]);
  await db
    .update(channel)
    .set({ brandKit: { ...channelInput().brandKit, logoAssetId: ids[2]! } });
  await db
    .update(step)
    .set({
      input: { sounds: [{ assetId: ids[3] }] },
      output: { props: JSON.stringify({ picture: ids[4] }) },
    })
    .where(eq(step.videoId, other.id));
  const remove = store.remove.bind(store);
  const spy = vi.spyOn(store, "remove").mockImplementationOnce(async (keys) => {
    await remove(keys.slice(0, 1));
    throw new Error("bucket unavailable");
  });
  await api.deleteVideo(v.id);
  expect(spy).toHaveBeenCalledOnce();
  spy.mockRestore();
  expect(await db.select().from(objectDeletion)).toHaveLength(2);
  expect(await db.select().from(libraryItem)).toHaveLength(3);
  expect(await db.select().from(asset)).toHaveLength(5);
  await sweep();
  expect(await db.select().from(objectDeletion)).toHaveLength(0);
  for (const [i, id] of ids.entries())
    expect(await store.size(`keep/global/${id}`)).toBe(i < 5 ? 1 : undefined);
  expect(await db.transaction((tx) => soundMemory(tx, []))).toMatchObject({
    kept: [{ sound: "tap", heardAs: "a tap" }],
    banned: ["ban"],
  });
  for (const id of ids.slice(0, 2)) {
    const { url } = await assets.downloadUrl(id);
    expect(await (await fetch(url)).text()).toBe("x");
  }
  await api.deleteVideo(other.id);
});
test.each(["waiting", "failed", "done", "rejected"] as const)(
  "delete %s",
  async (status) => {
    const v = await make();
    if (status === "done" || status === "rejected")
      await lab.db.update(video).set({ status }).where(eq(video.id, v.id));
    if (status === "failed")
      await lab.db.update(step).set({ status }).where(eq(step.videoId, v.id));
    await lab.api.deleteVideo(v.id);
    await expect(lab.api.video(v.id)).rejects.toMatchObject({ status: 404 });
  },
);
test.each(["complete", "approve"] as const)(
  "delete against %s under the video lock",
  async (action) => {
    const v = await make();
    const job = await claim();
    if (action === "approve")
      expect(await lab.jobs.complete(job.id, answer)).toMatchObject({
        status: "completed",
      });
    const change =
      action === "approve"
        ? lab.api.gate(job.stepId, { action: "approve" })
        : lab.jobs.complete(job.id, answer);
    const [result] = await Promise.all([
      change.catch((e: Error & { status: number }) => e.status),
      lab.api.deleteVideo(v.id),
    ]);
    if (typeof result === "number") expect([404, 409, 422]).toContain(result);
    else expect(result).toBeDefined();
    expect(
      await lab.db.select().from(step).where(eq(step.videoId, v.id)),
    ).toHaveLength(0);
    expect(
      (
        await lab.db.execute(
          sql`select id from pgboss.job where state in ('created','active','retry')`,
        )
      ).rows,
    ).toHaveLength(0);
  },
);
test("FR-CA-1: planning serializes with deletion, posted takes precedence", async () => {
  const { db, api } = lab;
  const v = await make();
  await db.update(video).set({ status: "done" }).where(eq(video.id, v.id));
  const plan = () =>
    api.planPosts(v.id, {
      platforms: ["instagram"],
      plannedAt: new Date().toISOString(),
    });
  await plan();
  await expect(api.deleteVideo(v.id)).rejects.toThrow("calendar");
  await db.update(post).set({ postedAt: new Date() });
  await expect(api.deleteVideo(v.id)).rejects.toThrow("posted");
  await db.delete(post);
  const [planned, removed] = await Promise.allSettled([
    plan(),
    api.deleteVideo(v.id),
  ]);
  if (planned.status === "fulfilled") {
    expect(removed).toMatchObject({
      status: "rejected",
      reason: { status: 409 },
    });
    expect(await api.video(v.id)).toMatchObject({ id: v.id });
    await api.planPosts(v.id, { platforms: ["instagram"], plannedAt: null });
    await api.deleteVideo(v.id);
  } else {
    expect(planned.reason).toMatchObject({ status: 404 });
    expect(removed.status).toBe("fulfilled");
  }
});

test("the caller can roll back a batch, including queue cancellation and pending keys", async () => {
  const { jobs, db, assets, store } = lab;
  const service = new VideoService(db, new PipelineService(db, jobs), assets);
  const a = await make();
  const b = await make();
  const file = await assets.create(upload, { videoId: a.id });
  await put(file.uploadUrl);
  await db
    .update(step)
    .set({ input: { picture: file.assetId } })
    .where(eq(step.videoId, b.id));
  const batch = (tx: Parameters<VideoService["deleteMany"]>[0]) =>
    service.deleteMany(tx, [b.id, a.id]);
  await expect(
    db.transaction(async (tx) => {
      await batch(tx);
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  const key = `keep/global/${file.assetId}`;
  expect(await store.size(key)).toBe(1);
  expect(
    await db
      .select()
      .from(objectDeletion)
      .where(eq(objectDeletion.objectKey, key)),
  ).toHaveLength(0);
  await claim();
  const keys = await db.transaction(batch);
  expect(keys).toEqual([key]);
  expect(await store.size(key)).toBe(1);
  await assets.removeCommitted(keys);
  expect(await store.size(key)).toBeUndefined();
});
