import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const voiceOutput = (audioAssetId: string) => ({
  audioAssetId,
  words: [{ text: "Git", startMs: 0, endMs: 300, highlight: false }],
  durationMs: 300,
  integratedLufs: -14.2,
  longestGapMs: 0,
});

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let jobs: JobService;
let app: FastifyInstance;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const assets = new AssetService(fresh.database.db, store);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  jobs = new JobService(fresh.database.db, queue, assets);
  await jobs.start();
  app = buildServer({
    jobs,
    assets,
    db: fresh.database.db,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 100,
  });
  const [ch] = await fresh.database.db
    .insert(channel)
    .values(channelInput())
    .returning();
  channelId = ch!.id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

describe("worker assets (TRD §4.2)", () => {
  test("a voice job uploads its audio with a presigned PUT and completes after the HEAD check", async () => {
    const [v] = await fresh.database.db
      .insert(video)
      .values({
        channelId,
        title: "t",
        topic: { type: "text", text: "git undo" },
      })
      .returning();
    const [s] = await fresh.database.db
      .insert(step)
      .values({ videoId: v!.id, kind: "voice", version: 1 })
      .returning();
    await jobs.enqueueStep(s!.id);
    const claimed = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    const job = claimed.json().job;

    const audio = Buffer.from("RIFF....WAVEfmt fake");
    const meta = {
      kind: "voice_take",
      bytes: audio.length,
      sha256: createHash("sha256").update(audio).digest("hex"),
      mime: "audio/wav",
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/worker/assets",
          headers: auth,
          payload: meta,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/worker/assets",
          headers: auth,
          payload: { ...meta, bytes: -1, jobId: job.id },
        })
      ).statusCode,
    ).toBe(422);
    const created = await app.inject({
      method: "POST",
      url: "/api/worker/assets",
      headers: auth,
      payload: { ...meta, jobId: job.id },
    });
    expect(created.statusCode).toBe(200);
    const { assetId, uploadUrl } = created.json();
    expect(uploadUrl).toContain(`ttl-14d/dev-shorts/${assetId}`);

    // Completing before the upload is refused: the object is not there yet.
    const early = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output: voiceOutput(assetId), assetIds: [assetId] },
    });
    expect(early.statusCode).toBe(422);
    expect(early.json().error).toMatch(/not uploaded/);

    expect(
      (
        await fetch(uploadUrl, {
          method: "PUT",
          body: new Uint8Array(audio),
          headers: { "content-type": "audio/wav" },
        })
      ).status,
    ).toBe(200);
    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output: voiceOutput(assetId), assetIds: [assetId] },
    });
    expect(done.json()).toEqual({
      status: "completed",
      stepStatus: "waiting_owner",
    });

    const url = await app.inject({
      method: "GET",
      url: `/api/worker/assets/${assetId}/url`,
      headers: auth,
    });
    expect(
      Buffer.from(await (await fetch(url.json().url)).arrayBuffer()),
    ).toEqual(audio);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/worker/assets/${randomUUID()}/url`,
          headers: auth,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/worker/assets",
          headers: auth,
          payload: { ...meta, jobId: randomUUID() },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe("owner assets (browser)", () => {
  const meta = {
    kind: "reference",
    bytes: 4,
    sha256: "e".repeat(64),
    mime: "video/mp4",
  };
  test("uploads into the channel's keep/ prefix, or global", async () => {
    const r = await app.inject({
      method: "POST",
      url: "/api/assets",
      payload: { ...meta, channelId },
    });
    expect(r.json().uploadUrl).toContain("keep/dev-shorts/");
    const g = await app.inject({
      method: "POST",
      url: "/api/assets",
      payload: meta,
    });
    expect(g.json().uploadUrl).toContain("keep/global/");
    const url = await app.inject({
      method: "GET",
      url: `/api/assets/${g.json().assetId}/url`,
    });
    expect(url.json().url).toContain(g.json().assetId);
    // FR-PP-1: a download is saved under the name asked for.
    const named = await app.inject({
      method: "GET",
      url: `/api/assets/${g.json().assetId}/url?download=git-aliases-final.mp4`,
    });
    expect(
      new URL(named.json().url).searchParams.get(
        "response-content-disposition",
      ),
    ).toBe('attachment; filename="git-aliases-final.mp4"');
    for (const bad of ["../x", "a b.zip", 'a"b.zip', ".hidden", ""]) {
      const r = await app.inject({
        method: "GET",
        url: `/api/assets/${g.json().assetId}/url?download=${encodeURIComponent(bad)}`,
      });
      expect(r.statusCode, bad).toBe(422);
    }
  });
  test("refuses bad requests", async () => {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/assets",
          payload: { ...meta, channelId: randomUUID() },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/assets",
          payload: { ...meta, jobId: randomUUID() },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/assets",
          payload: { kind: "nope" },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await app.inject({ method: "GET", url: "/api/assets/nope/url" }))
        .statusCode,
    ).toBe(404);
  });
  test("without storage or a database the asset routes answer 503", async () => {
    const bare = buildServer();
    expect(
      (await bare.inject({ method: "POST", url: "/api/assets", payload: meta }))
        .statusCode,
    ).toBe(503);
    expect(
      (
        await bare.inject({
          method: "POST",
          url: "/api/assets",
          payload: { ...meta, channelId },
        })
      ).statusCode,
    ).toBe(503);
  });
});

describe("maintenance schedule", () => {
  test("registers a cron job in pg-boss", async () => {
    await queue.schedule("asset-sweep", "17 3 * * *", async () => {});
    const schedules = await queue.boss.getSchedules();
    expect(schedules.map((s) => [s.name, s.cron])).toContainEqual([
      "asset-sweep",
      "17 3 * * *",
    ]);
  });
});
