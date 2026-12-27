import { createHash, randomUUID } from "node:crypto";
import {
  ChannelReferences,
  ClaimedJob,
  EventPage,
  Notifications,
  renderStyleMd,
  STYLE_LIMITS,
  StudioStatus,
  type EventType,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import {
  asset,
  channel,
  channelReference,
  styleRun,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { StyleService } from "../src/styles/service.js";
import { freshDatabase } from "./helpers/db.js";
import { deleteChannel } from "./helpers/channels.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";
import { styleGuide, styleOutput } from "./helpers/style.js";

// V12-08c Done when (PRD FR-CH-5): 3 to 5 reference videos, private and with
// an expiry; a worker job writes the STYLE.md; the channel uses it only once
// the owner has reviewed it.

const TOKEN = "test-worker-token";
const DAY = 86_400_000;
let clock = new Date();

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let styles: StyleService;
let app: FastifyInstance;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 0,
  });
  const assets = new AssetService(db(), store, () => clock);
  styles = new StyleService(db(), queue, { assets, store }, () => clock);
  const jobs = new JobService(
    db(),
    queue,
    assets,
    undefined,
    undefined,
    styles,
  );
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    styles,
    assets,
    store,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 50,
  });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

const db = () => fresh.database.db;
const call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
    ...(payload && { payload }),
  });
const post = (url: string, payload: object = {}) => call("POST", url, payload);

async function newChannel(
  slug: string,
  over: Partial<typeof channel.$inferInsert> = {},
) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), ...over })
    .returning();
  return c!.id;
}
/** What the browser does before it adds a reference. */
async function upload(
  name: string,
  over: { mime?: string; kind?: string; bytes?: number } = {},
) {
  const body = new TextEncoder().encode(name);
  const mime = over.mime ?? "video/mp4";
  const r = await post("/api/assets", {
    kind: over.kind ?? "reference",
    bytes: over.bytes ?? body.length,
    sha256: createHash("sha256").update(body).digest("hex"),
    mime,
  });
  const { assetId, uploadUrl } = r.json();
  if (!over.bytes)
    await fetch(uploadUrl, {
      method: "PUT",
      body,
      headers: { "content-type": mime },
    });
  return { assetId: assetId as string, uploadUrl: uploadUrl as string };
}
async function addReference(channelId: string, name: string) {
  clock = new Date(clock.getTime() + 1);
  const { assetId } = await upload(name);
  const r = await post(`/api/channels/${channelId}/references`, {
    assetId,
    name,
  });
  expect(r.statusCode, r.body).toBe(201);
  return assetId;
}
async function withReferences(
  slug: string,
  n = 3,
  over: Partial<typeof channel.$inferInsert> = {},
) {
  const channelId = await newChannel(slug, over);
  const ids: string[] = [];
  for (let i = 1; i <= n; i += 1)
    ids.push(await addReference(channelId, `${slug} ${i}.mp4`));
  return { channelId, ids };
}
const known = async (channelId: string) =>
  ChannelReferences.parse(
    (await call("GET", `/api/channels/${channelId}/references`)).json(),
  );
async function start(channelId: string): Promise<string> {
  const r = await post(`/api/channels/${channelId}/style-runs`);
  expect(r.statusCode, r.body).toBe(202);
  return r.json().id;
}
async function claim(styleRunId: string) {
  for (let i = 0; i < 20; i += 1) {
    const r = await post("/api/worker/jobs/claim", {
      worker: { runtime: "macos-gpu" },
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (job.kind === "style" && job.styleRunId === styleRunId) return job;
    await post(`/api/worker/jobs/${job.id}/complete`, {
      output: {},
      assetIds: [],
    });
  }
  throw new Error(`no job for the run ${styleRunId}`);
}
const complete = (jobId: string, output: object = styleOutput()) =>
  post(`/api/worker/jobs/${jobId}/complete`, { output, assetIds: [] });
const fail = (jobId: string, body: object) =>
  post(`/api/worker/jobs/${jobId}/fail`, body);
/** A finished guide that waits for the owner. */
async function written(slug: string, styleMd = "") {
  const made = await withReferences(slug, 3, { styleMd });
  const runId = await start(made.channelId);
  const job = await claim(runId);
  const r = await complete(job.id);
  expect(r.json()).toEqual({ status: "completed", styleStatus: "done" });
  return { ...made, runId };
}
const styleOf = async (id: string) =>
  (await call("GET", `/api/channels/${id}`)).json().styleMd as string;
const eventsOf = async (channelId: string) =>
  EventPage.parse(
    (await call("GET", `/api/events?channelId=${channelId}`)).json(),
  ).events;
const typesOf = async (channelId: string): Promise<EventType[]> =>
  (await eventsOf(channelId)).map((e) => e.type);
const unread = async (channelId: string) =>
  Notifications.parse(
    (await call("GET", "/api/notifications")).json(),
  ).events.filter((e) => e.channelId === channelId && !e.read).length;
const toReview = async (channelId: string) =>
  (await call("GET", "/api/channels"))
    .json()
    .find((c: { id: string }) => c.id === channelId).styleToReview as boolean;

describe("the reference videos", () => {
  test("are kept in private storage for 14 days, then forgotten", async () => {
    const channelId = await newChannel("refs-expire");
    const { assetId, uploadUrl } = await upload("one.mp4");
    expect(uploadUrl).toContain("/ttl-14d/");
    await post(`/api/channels/${channelId}/references`, {
      assetId,
      name: " one.mp4 ",
    });
    const [r] = (await known(channelId)).references;
    expect(r).toEqual({
      id: assetId,
      name: "one.mp4",
      bytes: 7,
      measures: null,
      expiresAt: new Date(clock.getTime() + 14 * DAY).toISOString(),
    });
    // The bucket is private: only a signed address opens it.
    const plain = uploadUrl.split("?")[0]!;
    expect((await fetch(plain)).status).toBe(403);
    // Adding it again changes nothing.
    await post(`/api/channels/${channelId}/references`, {
      assetId,
      name: "again",
    });
    expect((await known(channelId)).references.map((x) => x.name)).toEqual([
      "one.mp4",
    ]);

    const before = clock;
    clock = new Date(clock.getTime() + 15 * DAY);
    try {
      expect((await known(channelId)).references).toEqual([]);
      await new AssetService(db(), store, () => clock).sweep();
      expect(
        await db()
          .select()
          .from(channelReference)
          .where(eq(channelReference.channelId, channelId)),
      ).toEqual([]);
    } finally {
      clock = before;
    }
  });

  test("only videos of a sensible size, five at most, and of one channel", async () => {
    const { channelId, ids } = await withReferences("refs-limits", 5);
    const add = async (assetId: string, to = channelId) => {
      const r = await post(`/api/channels/${to}/references`, {
        assetId,
        name: "x",
      });
      return [r.statusCode, r.json().error as string] as const;
    };
    const { assetId: sixth } = await upload("six.mp4");
    expect(await add(sixth)).toEqual([
      409,
      "the channel has 5 reference videos already: remove one first",
    ]);
    const other = await newChannel("refs-limits-other");
    expect((await add(ids[0]!, other))[1]).toBe(
      "the video belongs to another channel",
    );
    const wrong = "assetId must be an uploaded reference video";
    const { assetId: image } = await upload("a.png", { mime: "image/png" });
    const { assetId: final } = await upload("b.mp4", { kind: "brand" });
    for (const id of [image, final, randomUUID()])
      expect(await add(id, other)).toEqual([422, wrong]);
    const { assetId: big } = await upload("big.mp4", {
      bytes: STYLE_LIMITS.referenceBytes + 1,
    });
    expect((await add(big, other))[1]).toBe(
      "a reference video is 200 MB at most",
    );
    const { assetId: missing } = await upload("never sent", { bytes: 10 });
    expect((await add(missing, other))[1]).toContain("was not uploaded");
    expect((await add(sixth, randomUUID()))[0]).toBe(404);
    expect(
      (await call("GET", `/api/channels/${randomUUID()}/references`))
        .statusCode,
    ).toBe(404);
  });

  test("the owner removes one, its video included, but not during a job", async () => {
    const { channelId, ids } = await withReferences("refs-remove", 4);
    const runId = await start(channelId);
    const url = `/api/references/${ids[0]}`;
    const refused = await call("DELETE", url);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toContain("stop it first");
    await post(`/api/style-runs/${runId}/cancel`);
    const [row] = await db().select().from(asset).where(eq(asset.id, ids[0]!));
    expect(await store.size(row!.objectKey)).toBeGreaterThan(0);
    expect((await call("DELETE", url)).statusCode).toBe(204);
    expect(await store.size(row!.objectKey)).toBeUndefined();
    expect((await known(channelId)).references.map((r) => r.id)).toEqual(
      ids.slice(1),
    );
    expect((await call("DELETE", url)).statusCode).toBe(404);
  });

  test("a deleted channel takes them along", async () => {
    const { channelId, ids } = await withReferences("refs-channel", 1);
    const [row] = await db().select().from(asset).where(eq(asset.id, ids[0]!));
    await post(`/api/channels/${channelId}/archive`);
    expect((await deleteChannel(app, channelId)).statusCode).toBe(204);
    expect(await store.size(row!.objectKey)).toBeUndefined();
  });
});

describe("the style job", () => {
  test("needs three videos and a live channel, one at a time", async () => {
    const { channelId } = await withReferences("style-few", 2);
    const ask = () => post(`/api/channels/${channelId}/style-runs`);
    expect((await ask()).json().error).toBe(
      "STYLE.md needs at least 3 reference videos; the channel has 2",
    );
    await addReference(channelId, "third.mp4");
    const runId = await start(channelId);
    expect((await ask()).json().error).toBe(
      "a STYLE.md is already being written",
    );
    await post(`/api/style-runs/${runId}/cancel`);
    await post(`/api/channels/${channelId}/archive`);
    expect((await ask()).json().error).toContain("archived");
    expect(
      (await post(`/api/channels/${randomUUID()}/style-runs`)).statusCode,
    ).toBe(404);
  });

  test("the worker gets the videos, and its guide waits for the owner", async () => {
    const { channelId, ids } = await withReferences("style-job", 3, {
      styleMd: "My rules",
      agentOrder: ["codex-cli"],
    });
    const runId = await start(channelId);
    const job = await claim(runId);
    expect(job).toMatchObject({
      attempt: 1,
      input: { referenceAssetIds: ids, agentOrder: ["codex-cli"] },
    });
    // It can download them, and nothing asks it to upload.
    expect(
      (await call("GET", `/api/worker/assets/${ids[0]}/url`)).statusCode,
    ).toBe(200);
    const meta = {
      kind: "frames",
      bytes: 4,
      sha256: "a".repeat(64),
      mime: "image/png",
      jobId: job.id,
    };
    expect((await post("/api/worker/assets", meta)).statusCode).toBe(422);
    await post(`/api/worker/jobs/${job.id}/heartbeat`, {
      progress: { phase: "measuring", percent: 33 },
    });
    const status = StudioStatus.parse(
      (await call("GET", "/api/status")).json(),
    );
    expect(status.jobs.find((j) => j.styleRunId === runId)).toMatchObject({
      kind: "style",
      channelId,
      state: "running",
      phase: "measuring",
      percent: 33,
      stepId: null,
    });
    await post(`/api/worker/jobs/${job.id}/heartbeat`, {
      progress: { phase: "working", agent: "codex-cli" },
    });

    // An answer that is not a guide of these videos is refused.
    expect((await complete(job.id, { guide: {} })).statusCode).toBe(422);
    expect((await complete(job.id, styleOutput(4))).json().error).toBe(
      "the output measures 4 references of 3",
    );
    expect(
      (
        await post(`/api/worker/jobs/${job.id}/complete`, {
          output: styleOutput(),
          assetIds: [ids[0]],
        })
      ).statusCode,
    ).toBe(422);
    expect((await complete(job.id)).statusCode).toBe(200);
    // The same report again changes nothing.
    expect(await styles.complete(runId, styleOutput())).toEqual({
      status: "ignored",
    });

    const { references, run } = await known(channelId);
    expect(references.map((r) => r.measures?.wordsPerMinute)).toEqual([
      200, 201, 202,
    ]);
    expect(run).toMatchObject({
      id: runId,
      status: "done",
      referenceIds: ids,
      guide: styleGuide(),
      decision: null,
    });
    // Reviewed first: the channel still has its own rules.
    expect(await styleOf(channelId)).toBe("My rules");
    expect(await toReview(channelId)).toBe(true);
    expect(await unread(channelId)).toBe(1);
    const [ready] = await eventsOf(channelId);
    expect(ready).toMatchObject({
      type: "style_ready",
      actor: "agent",
      agent: "codex-cli",
    });
  });

  test("a failure is tried again with the reason, then it is over", async () => {
    const { channelId } = await withReferences("style-fails");
    const runId = await start(channelId);
    for (const attempt of [1, 2, 3]) {
      const job = await claim(runId);
      expect(job.attempt).toBe(attempt);
      expect(job.lastFailure).toBe(attempt > 1 ? "too vague" : undefined);
      const r = await fail(job.id, {
        reason: "invalid_output",
        detail: "too vague",
      });
      expect(r.json()).toEqual({
        status: "recorded",
        styleStatus: attempt < 3 ? "queued" : "failed",
      });
    }
    expect((await known(channelId)).run).toMatchObject({
      status: "failed",
      failure: { reason: "invalid_output", detail: "too vague" },
    });
    expect(await typesOf(channelId)).toEqual([
      "style_failed",
      "style_attempt_failed",
      "style_attempt_failed",
      "style_started",
    ]);
    expect(await unread(channelId)).toBe(1);
    // A new try makes the failure old news.
    await post(`/api/style-runs/${await start(channelId)}/cancel`);
    expect(await unread(channelId)).toBe(0);
  });

  test("a usage limit pauses it until the reset, with no retry used", async () => {
    const { channelId } = await withReferences("style-limit");
    const runId = await start(channelId);
    const job = await claim(runId);
    const r = await fail(job.id, {
      reason: "usage_limit",
      detail: "every agent",
      retryAt: new Date(Date.now() + 1_000).toISOString(),
    });
    expect(r.json().styleStatus).toBe("paused_usage_limit");
    const status = StudioStatus.parse(
      (await call("GET", "/api/status")).json(),
    );
    expect(status.jobs.find((j) => j.styleRunId === runId)?.state).toBe(
      "paused",
    );
    const again = await claim(runId);
    expect(again.attempt).toBe(1);
    expect((await complete(again.id)).statusCode).toBe(200);
  });

  test("a worker that never reports ends it as failed", async () => {
    const { channelId } = await withReferences("style-lost");
    const runId = await start(channelId);
    await claim(runId);
    const jobs = new JobService(
      db(),
      queue,
      undefined,
      undefined,
      undefined,
      styles,
    );
    await jobs.retriesExhausted({ styleRunId: runId });
    expect((await known(channelId)).run).toMatchObject({
      status: "failed",
      failure: { reason: "timeout" },
    });
    await post(`/api/channels/${channelId}/archive`);
  });

  test("the owner stops it: the worker hears it, and a new one can start", async () => {
    const { channelId } = await withReferences("style-stop");
    const runId = await start(channelId);
    const job = await claim(runId);
    const r = await post(`/api/style-runs/${runId}/cancel`);
    expect(r.json()).toMatchObject({
      status: "failed",
      failure: { reason: "cancelled" },
    });
    expect(
      (await post(`/api/worker/jobs/${job.id}/heartbeat`, {})).statusCode,
    ).toBe(409);
    expect((await complete(job.id)).json()).toEqual({ status: "ignored" });
    expect((await post(`/api/style-runs/${runId}/cancel`)).statusCode).toBe(
      409,
    );
    expect(
      (await post(`/api/style-runs/${randomUUID()}/cancel`)).statusCode,
    ).toBe(404);
    const next = await start(channelId);
    expect((await post(`/api/style-runs/${next}/cancel`)).statusCode).toBe(200);
  });

  test("a queue that is down leaves no run behind", async () => {
    const { channelId } = await withReferences("style-queue");
    const broken = new StyleService(db(), {
      send: () => Promise.reject(new Error("queue down")),
      cancel: async () => undefined,
    });
    await expect(broken.start(channelId)).rejects.toThrow("queue down");
    expect((await known(channelId)).run).toBeNull();
  });

  test("a Studio without the service says so", async () => {
    const bare = buildServer({});
    const r = await bare.inject({
      method: "GET",
      url: `/api/channels/${randomUUID()}/references`,
    });
    expect(r.statusCode).toBe(503);
    await bare.close();
  });
});

describe("the review (FR-CH-5)", () => {
  test("used: it becomes the channel's STYLE.md, once", async () => {
    const { channelId, runId } = await written("review-use", "Old rules");
    const r = await post(`/api/style-runs/${runId}/use`);
    expect(r.json().styleMd).toBe(renderStyleMd(styleGuide(), 3));
    expect(await styleOf(channelId)).toContain(
      "Measured from 3 reference videos",
    );
    expect((await known(channelId)).run?.decision).toBe("used");
    expect(await toReview(channelId)).toBe(false);
    expect(await unread(channelId)).toBe(0);
    expect((await typesOf(channelId))[0]).toBe("style_used");
    for (const action of ["use", "dismiss"]) {
      const again = await post(`/api/style-runs/${runId}/${action}`);
      expect(again.statusCode).toBe(409);
      expect(again.json().error).toBe("this STYLE.md is already used");
    }
  });

  test("discarded: the channel keeps what it has", async () => {
    const { channelId, runId } = await written("review-discard", "Old rules");
    const r = await post(`/api/style-runs/${runId}/dismiss`);
    expect(r.json().decision).toBe("dismissed");
    expect(await styleOf(channelId)).toBe("Old rules");
    expect(await toReview(channelId)).toBe(false);
    expect(await unread(channelId)).toBe(0);
  });

  test("a new run takes the place of one that waits; an unfinished one cannot be used", async () => {
    const { channelId, runId } = await written("review-again");
    const next = await start(channelId);
    const [old] = await db()
      .select()
      .from(styleRun)
      .where(eq(styleRun.id, runId));
    expect(old!.decision).toBe("dismissed");
    expect(await toReview(channelId)).toBe(false);
    const r = await post(`/api/style-runs/${next}/use`);
    expect(r.json().error).toBe("this STYLE.md is not finished");
    await post(`/api/style-runs/${next}/cancel`);
  });
});
