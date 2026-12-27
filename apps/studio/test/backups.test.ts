import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { buildServer } from "../src/api/server.js";
import { runMigrations } from "../src/db/migrate.js";
import { backupStatus, DatabaseBackup } from "../src/storage/backups.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { freshStore } from "./helpers/storage.js";

const DAY = 24 * 60 * 60 * 1000;
const sample = new Uint8Array([1, 2, 3, 4]);
const signal = new AbortController().signal;
const log = { warn: vi.fn() };

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  store?.destroy();
  await fresh?.drop();
});

async function copies() {
  const keys: string[] = [];
  for await (const { Key } of store.list("backups/", signal)) keys.push(Key!);
  return keys;
}

test("V12-90: size-checked daily backup, catch-up, and retention go through MinIO", async () => {
  const db = fresh.database.db;
  const dump = vi.fn((file: string) => writeFile(file, sample));
  const now = Date.now();
  let at = now;
  const clock = (days: number) => {
    at = now + days * DAY;
  };
  const backup = new DatabaseBackup(
    db,
    store,
    dump,
    undefined,
    log,
    () => new Date(at),
  );
  const app = buildServer({ db, store });
  try {
    expect(await backupStatus(undefined)).toBeNull();
    expect(
      (await app.inject("/api/system?backup=1")).json().lastBackupAt,
    ).toBeNull();
    const wrongSize = `backups/${now}-${randomUUID()}-99.dump`;
    const unrelated = "backups/notes.txt";
    const outside = "keep/test-file";
    for (const key of [wrongSize, unrelated, outside])
      await store.write(key, sample, "application/octet-stream");
    expect(await backupStatus(store)).toBeNull();

    clock(0);
    await Promise.all([backup.run(signal), backup.run(signal)]);
    expect(dump).toHaveBeenCalledTimes(1);
    expect((await app.inject("/api/system?backup=1")).json().lastBackupAt).toBe(
      new Date(now).toISOString(),
    );
    const [original] = (await copies()).filter((key) =>
      key.endsWith("-4.dump"),
    );
    expect((await app.inject("/api/events")).json().events).toEqual([]);
    expect(original).toBeDefined();
    expect(await store.size(original!)).toBe(sample.length);

    clock(0.5);
    await backup.run(signal);
    expect(dump).toHaveBeenCalledTimes(1);
    clock(1);
    await backup.run(signal);
    expect(dump).toHaveBeenCalledTimes(2);
    const beforeFailure = await copies();

    clock(15);
    const put = vi
      .spyOn(store, "writeStream")
      .mockRejectedValueOnce(new Error("private diagnostic"));
    await backup.run(signal);
    expect(await copies()).toEqual(beforeFailure);
    expect(log.warn).toHaveBeenCalledWith(
      {},
      "Database backup or retention failed",
    );
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(
      "private diagnostic",
    );
    put.mockRestore();

    const size = vi.spyOn(store, "size").mockResolvedValueOnce(1);
    await backup.run(signal);
    size.mockRestore();
    expect(await store.size(original!)).toBe(sample.length);
    // Simulate an actual partial object. A later listing independently
    // verifies size, so also change the uploaded object's length in storage.
    const extra = (await copies()).find((key) => !beforeFailure.includes(key))!;
    await store.write(extra, new Uint8Array([1]), "application/octet-stream");
    expect(await backupStatus(store)).toBe(new Date(now + DAY).toISOString());

    await backup.run(signal);
    expect(await store.size(original!)).toBeUndefined();
    expect(await store.size(wrongSize)).toBeUndefined();
    expect(await store.size(outside)).toBe(sample.length);
    expect(await store.size(unrelated)).toBe(sample.length);
    expect(await backupStatus(store)).toBe(
      new Date(now + 15 * DAY).toISOString(),
    );
  } finally {
    await app.close();
  }
});

test("V12-90: alert survives restarts during a bucket outage and rearms after a good copy", async () => {
  const other = await freshDatabase();
  const bucket = await freshStore();
  try {
    await runMigrations(other.database);
    const now = Date.now();
    let at = now;
    const clock = (days: number) => {
      at = now + days * DAY;
    };
    const send = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const dump = vi.fn((file: string) => writeFile(file, sample));
    const startup = () =>
      new DatabaseBackup(
        other.database.db,
        bucket,
        dump,
        send,
        log,
        () => new Date(at),
      ).run(signal);
    const outage = vi.spyOn(bucket, "list").mockImplementation(() => {
      throw new Error("store unavailable");
    });

    clock(0);
    await startup();
    expect(await backupStatus(bucket)).toBe("unavailable");
    clock(1.99);
    await startup();
    expect(send).not.toHaveBeenCalled();
    clock(2);
    send.mockResolvedValueOnce(false);
    await startup();
    await startup();
    expect(send).toHaveBeenCalledTimes(2);
    clock(3);
    await startup();
    expect(send).toHaveBeenCalledTimes(2);

    outage.mockRestore();
    await startup();
    expect(dump).toHaveBeenCalledOnce();
    dump.mockRejectedValue(new Error("dump unavailable"));
    clock(4);
    await startup();
    expect(send).toHaveBeenCalledTimes(2);
    clock(5);
    await startup();
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    bucket.destroy();
    await other.drop();
  }
});
