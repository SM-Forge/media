import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "../../src/db/client.js";
import { MIGRATIONS_FOLDER } from "../../src/db/migrate.js";
import { channel } from "../../src/db/schema.js";

/** A copy of the migrations folder that stops at `last`. */
export function migrationsUpTo(last: number): string {
  const tmp = mkdtempSync(join(tmpdir(), "drizzle-upto-"));
  cpSync(MIGRATIONS_FOLDER, tmp, { recursive: true });
  const journal = join(tmp, "meta/_journal.json");
  const parsed = JSON.parse(readFileSync(journal, "utf8")) as {
    entries: { idx: number }[];
  };
  parsed.entries = parsed.entries.filter((e) => e.idx <= last);
  writeFileSync(journal, JSON.stringify(parsed));
  return tmp;
}

/** The columns of `channel` that a migration added after the table. */
const ADDED: Record<string, string> = {
  voice_version_id: "uuid",
  sample: "boolean not null default false",
  drawings_per_video: "integer not null default 2",
  deleting_at: "timestamptz",
  picture_asset_id: "uuid",
  picture_source: "text",
};

/** Channels in an old database: the columns it does not have yet are there only for the insert. */
export async function oldChannels(
  db: Db,
  ...rows: (typeof channel.$inferInsert)[]
) {
  const { rows: columns } = await db.execute<{ column_name: string }>(
    sql`select column_name from information_schema.columns where table_name = 'channel' and table_schema = 'public'`,
  );
  const there = new Set(columns.map((c) => c.column_name));
  const missing = Object.keys(ADDED).filter((name) => !there.has(name));
  const alter = async (change: (name: string) => string) =>
    missing.length > 0 &&
    db.execute(
      sql.raw(`alter table channel ${missing.map(change).join(", ")}`),
    );
  await alter((name) => `add column ${name} ${ADDED[name]}`);
  const added = await db.insert(channel).values(rows).returning();
  await alter((name) => `drop column ${name}`);
  return added;
}
