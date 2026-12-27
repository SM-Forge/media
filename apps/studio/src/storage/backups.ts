import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { watchBackup } from "../notify/backup.js";
import type { NotifyLog, Sender } from "../notify/notifications.js";
import type { ObjectStore } from "./object-store.js";
import { inBackupDirectory } from "./postgres-tools.js";

const PREFIX = "backups/";
const NAME =
  /^backups\/(\d{13})-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}-(\d{1,12})\.dump$/;
const DAY = 24 * 60 * 60 * 1000;
const READ_TIMEOUT = 15_000;
const BACKUP_TIMEOUT = 4 * 60 * 1000;
export const BACKUP_CRON = "*/5 * * * *";

type BackupStore = Pick<
  ObjectStore,
  "list" | "writeStream" | "size" | "remove"
>;

async function listBackups(
  store: BackupStore,
  signal: AbortSignal,
  now = new Date(),
) {
  let latest: Date | undefined;
  const expired: string[] = [];
  const cutoff = now.getTime() - 14 * DAY;
  for await (const { Key, Size, LastModified } of store.list(PREFIX, signal)) {
    if (!Key || !LastModified) continue;
    const match = NAME.exec(Key);
    if (!match) continue;
    if (LastModified.getTime() < cutoff) expired.push(Key);
    const at = new Date(Number(match[1]));
    if (Size === Number(match[2]) && Size > 0 && (!latest || latest < at))
      latest = at;
  }
  return { latest, expired };
}

/** A listing also checks the object's size against the original file size in its key. */
export async function backupStatus(store: BackupStore | undefined) {
  if (!store) return null;
  try {
    const { latest } = await listBackups(
      store,
      AbortSignal.timeout(READ_TIMEOUT),
    );
    return latest?.toISOString() ?? null;
  } catch {
    return "unavailable";
  }
}

export class DatabaseBackup {
  constructor(
    private readonly db: Db,
    private readonly store: BackupStore,
    private readonly dump: (file: string, signal: AbortSignal) => Promise<void>,
    private readonly send: Sender | undefined,
    private readonly log: NotifyLog,
    private readonly now = () => new Date(),
  ) {}

  async run(stop: AbortSignal): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        // Startup and the cron worker share the same lock, even across Studio pods.
        const { rows } = await tx.execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(344, 0) as locked`,
        );
        if (!rows[0]?.locked || stop.aborted) return;
        const latest = await this.saveIfDue(stop);
        if (!stop.aborted)
          await watchBackup(tx, latest, this.send, this.log, this.now());
      });
    } catch {
      this.log.warn({}, "Database backup check failed");
    }
  }

  private async saveIfDue(stop: AbortSignal) {
    let latest: Date | undefined;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(BACKUP_TIMEOUT)]);
    try {
      const now = this.now();
      const backups = await listBackups(
        this.store,
        AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT)]),
        now,
      );
      latest = backups.latest;
      if (latest && now.getTime() - latest.getTime() < DAY) return latest;
      latest = await this.save(signal);
      // A replacement is in the bucket and its size matches before any deletion.
      await this.store.remove(backups.expired, signal);
    } catch {
      if (!stop.aborted)
        this.log.warn({}, "Database backup or retention failed");
    }
    return latest;
  }

  private async save(signal: AbortSignal): Promise<Date> {
    return inBackupDirectory(async (directory) => {
      const file = join(directory, "database.dump");
      const madeAt = this.now();
      await this.dump(file, signal);
      const { size } = await stat(file);
      if (size === 0) throw new Error("Database dump was empty");
      const key = `${PREFIX}${madeAt.getTime()}-${randomUUID()}-${size}.dump`;
      const body = createReadStream(file);
      try {
        await this.store.writeStream(key, body, size, signal);
      } finally {
        body.destroy();
      }
      if ((await this.store.size(key, signal)) !== size)
        throw new Error("Database backup size did not match");
      return madeAt;
    });
  }
}
