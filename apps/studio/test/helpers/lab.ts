import { createHash } from "node:crypto";
import { ClaimedJob, VoiceTestInput } from "@media/schema";
import { expect } from "vitest";
import type { Db } from "../../src/db/client.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildServer } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { AssetService } from "../../src/storage/assets.js";
import { VoiceService } from "../../src/voices/service.js";
import { TrendService } from "../../src/trends/service.js";
import { StyleService } from "../../src/styles/service.js";
import { createApi } from "../../src/web/api.js";
import { freshDatabase } from "./db.js";
import { freshStore } from "./storage.js";

const TOKEN = "lab-token";

/** A real Studio with its Voice Lab, on its own database, queue and store. */
export async function startLab(
  more: (db: Db) => Partial<Parameters<typeof buildServer>[0]> = () => ({}),
) {
  const fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const store = await freshStore();
  const { db } = fresh.database;
  const assets = new AssetService(db, store);
  const queue = new JobQueue(fresh.url);
  const voices = new VoiceService(db, queue, assets);
  const styles = new StyleService(db, queue, { assets, store });
  const trends = new TrendService(db, queue);
  const jobs = new JobService(db, queue, assets, trends, voices, styles);
  await jobs.start();
  const app = buildServer({
    db,
    jobs,
    voices,
    trends,
    styles,
    assets,
    store,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 50,
    ...more(db),
  });
  const api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));

  const post = (url: string, payload: object) =>
    app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });
  /** Plays the worker: speaks the next take, and answers what it was asked. */
  async function speak(): Promise<VoiceTestInput> {
    for (let i = 0; i < 20; i += 1) {
      const r = await post("/api/worker/jobs/claim", {});
      if (r.statusCode !== 200) continue;
      const job = ClaimedJob.parse(r.json().job);
      const bytes = new TextEncoder().encode(job.id);
      const asset = await post("/api/worker/assets", {
        kind: "voice_take",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        mime: "audio/wav",
        jobId: job.id,
      });
      const { assetId, uploadUrl } = asset.json();
      await fetch(uploadUrl, {
        method: "PUT",
        body: bytes,
        headers: { "content-type": "audio/wav" },
      });
      const done = await post(`/api/worker/jobs/${job.id}/complete`, {
        output: {
          audioAssetId: assetId,
          speechAssetId: assetId,
          durationMs: 3_200,
          integratedLufs: -14,
          longestGapMs: 200,
          wordsPerMinute: 180,
        },
        assetIds: [assetId],
      });
      expect(done.statusCode, done.body).toBe(200);
      return VoiceTestInput.parse(job.input);
    }
    throw new Error("no take was asked for");
  }
  return {
    app,
    api,
    db,
    speak,
    store,
    assets,
    queue,
    jobs,
    trends,
    styles,
    voices,
    post,
    stop: async () => {
      await app.close();
      await queue.stop();
      store.destroy();
      await fresh.drop();
    },
  };
}
