import { createHash, randomUUID } from "node:crypto";
import {
  GetBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel, objectDeletion } from "../src/db/schema.js";
import { NotFoundError, RejectedError } from "../src/errors.js";
import {
  AssetService,
  CAPACITY_ALERT_BYTES,
  queueDeletion,
} from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { S3_TEST_CREDENTIALS } from "./setup/services.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

const DAY = 24 * 60 * 60 * 1000;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let clock = new Date("2027-01-10T12:00:00Z");
let assets: AssetService;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  assets = new AssetService(fresh.database.db, store, () => clock);
  const [ch] = await fresh.database.db
    .insert(channel)
    .values(channelInput())
    .returning();
  channelId = ch!.id;
});
afterAll(async () => {
  store?.destroy();
  await fresh?.drop();
});

const row = async (id: string) =>
  (await fresh.database.db.select().from(asset).where(eq(asset.id, id)))[0];
async function upload(url: string, body: Buffer, mime: string) {
  const r = await fetch(url, {
    method: "PUT",
    body: new Uint8Array(body),
    headers: { "content-type": mime },
  });
  expect(r.status).toBe(200);
}

describe("bucket setup (TRD §9)", () => {
  test("creates the bucket with the TTL lifecycle rules, and is idempotent", async () => {
    await store.setup();
    const s3 = new S3Client({
      endpoint: inject("s3Endpoint"),
      region: "auto",
      forcePathStyle: true,
      credentials: S3_TEST_CREDENTIALS,
    });
    const rules = await s3.send(
      new GetBucketLifecycleConfigurationCommand({
        Bucket: store.config.bucket,
      }),
    );
    expect(
      rules.Rules?.map((r) => [r.Filter?.Prefix, r.Expiration?.Days]).sort(),
    ).toEqual([
      ["ttl-14d/", 14],
      ["ttl-60d/", 60],
    ]);
    s3.destroy();
  });
});

describe("upload → verify → expire against MinIO (V1-07)", () => {
  test("a 14-day asset goes through the whole flow", async () => {
    const body = Buffer.from("RIFF fake voice take");
    const { assetId, uploadUrl } = await assets.create(
      {
        kind: "voice_take",
        bytes: body.length,
        sha256: sha(body),
        mime: "audio/wav",
      },
      { channelId, channelSlug: "dev-shorts" },
    );
    expect(uploadUrl).toContain(`ttl-14d/dev-shorts/${assetId}`);
    expect(uploadUrl).toMatch(/X-Amz-Expires=900/);
    const created = await row(assetId);
    expect(created).toMatchObject({
      ttlClass: "14d",
      verifiedAt: null,
      bytes: body.length,
    });
    expect(created!.expiresAt!.getTime() - clock.getTime()).toBe(14 * DAY);

    await expect(assets.verify([assetId])).rejects.toThrow(/was not uploaded/);
    await upload(uploadUrl, body, "audio/wav");
    await assets.verify([assetId, assetId]);
    expect((await row(assetId))!.verifiedAt).toEqual(clock);
    expect(await assets.capacity()).toEqual({
      bytes: body.length,
      alert: false,
    });

    const { url, expiresAt } = await assets.downloadUrl(assetId);
    expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(body);
    expect(new Date(expiresAt).getTime() - clock.getTime()).toBe(
      15 * 60 * 1000,
    );
    const saved = await fetch(
      (await assets.downloadUrl(assetId, "take.wav")).url,
    );
    expect(saved.headers.get("content-disposition")).toBe(
      'attachment; filename="take.wav"',
    );
    expect(Buffer.from(await saved.arrayBuffer())).toEqual(body);

    // Day 13: still there. Day 15: the daily sweep removes the row (the lifecycle rule removes the object).
    clock = new Date(clock.getTime() + 13 * DAY);
    expect(await assets.sweep()).toBe(0);
    clock = new Date(clock.getTime() + 2 * DAY);
    expect(await assets.sweep()).toBe(1);
    expect(await row(assetId)).toBeUndefined();
  });

  test("keep assets never expire; global ones use the global prefix", async () => {
    const body = Buffer.from("reference clip");
    const { assetId, uploadUrl } = await assets.create(
      {
        kind: "voice_sample",
        bytes: body.length,
        sha256: sha(body),
        mime: "video/mp4",
      },
      {},
    );
    expect(uploadUrl).toContain(`keep/global/${assetId}`);
    await upload(uploadUrl, body, "video/mp4");
    await assets.verify([assetId]);
    clock = new Date(clock.getTime() + 400 * DAY);
    expect(await assets.sweep()).toBe(0);
    expect((await row(assetId))!.expiresAt).toBeNull();
  });

  test("the channel's TTL setting decides the expiry of 60-day assets", async () => {
    const { assetId } = await assets.create(
      { kind: "final", bytes: 10, sha256: "a".repeat(64), mime: "video/mp4" },
      { channelSlug: "dev-shorts" },
    );
    expect((await row(assetId))!.expiresAt!.getTime() - clock.getTime()).toBe(
      60 * DAY,
    );
  });

  test("verification rejects unknown assets and size mismatches", async () => {
    await expect(assets.verify([randomUUID()])).rejects.toThrow(RejectedError);
    const { assetId } = await assets.create(
      { kind: "frames", bytes: 100, sha256: "b".repeat(64), mime: "image/png" },
      { channelSlug: "dev-shorts" },
    );
    const key = (await row(assetId))!.objectKey;
    const s3 = new S3Client({
      endpoint: inject("s3Endpoint"),
      region: "auto",
      forcePathStyle: true,
      credentials: S3_TEST_CREDENTIALS,
    });
    await s3.send(
      new PutObjectCommand({
        Bucket: store.config.bucket,
        Key: key,
        Body: Buffer.from("short"),
      }),
    );
    s3.destroy();
    await expect(assets.verify([assetId])).rejects.toThrow(
      /5 bytes, 100 declared/,
    );
    await assets.verify([]);
  });

  test("unknown downloads are 404s", async () => {
    await expect(assets.downloadUrl(randomUUID())).rejects.toThrow(
      NotFoundError,
    );
  });

  test("uploads never verified are swept after a day", async () => {
    const { assetId } = await assets.create(
      {
        kind: "reference",
        bytes: 5,
        sha256: "c".repeat(64),
        mime: "image/png",
      },
      {},
    );
    clock = new Date(clock.getTime() + 23 * 60 * 60 * 1000);
    await assets.sweep();
    expect(await row(assetId)).toBeDefined();
    clock = new Date(clock.getTime() + 2 * 60 * 60 * 1000);
    await assets.sweep();
    expect(await row(assetId)).toBeUndefined();
  });

  test("capacity alerts at 8 GB of verified assets", async () => {
    await fresh.database.db.insert(asset).values({
      kind: "reference",
      objectKey: `keep/global/${randomUUID()}`,
      ttlClass: "keep",
      bytes: CAPACITY_ALERT_BYTES,
      sha256: "d".repeat(64),
      mime: "video/mp4",
      verifiedAt: clock,
    });
    expect((await assets.capacity()).alert).toBe(true);
  });
});

test("FR-BK-1: asset deletion cannot enqueue or sweep a backup, even with a stray pending row", async () => {
  const { db } = fresh.database;
  const objectKey = "backups/retained.dump";
  await store.write(objectKey, new Uint8Array([1]), "application/octet-stream");
  expect(
    await db.transaction((tx) =>
      queueDeletion(tx, [{ objectKey, createdAt: new Date(0) }]),
    ),
  ).toEqual([]);
  await db
    .insert(objectDeletion)
    .values({ objectKey, finishAfter: new Date(0) });
  await assets.sweep();
  expect(await store.size(objectKey)).toBe(1);
});
