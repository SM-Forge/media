import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "../../src/db/client.js";
import { MIGRATIONS_FOLDER } from "../../src/db/migrate.js";
import { asset, channel, video } from "../../src/db/schema.js";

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

/** The columns that a migration added after their table. */
const ADDED = {
  channel: {
    voice_version_id: "uuid",
    sample: "boolean not null default false",
    drawings_per_video: "integer not null default 2",
    deleting_at: "timestamptz",
    picture_asset_id: "uuid",
    picture_source: "text",
  },
  asset: { kept_for_post: "boolean not null default false" },
  video: { by_hand_at: "timestamptz" },
} satisfies Record<string, Record<string, string>>;

/** In an old database, the columns it does not have yet are there only for this insert. */
async function withColumns<T>(
  db: Db,
  table: keyof typeof ADDED,
  insert: () => Promise<T>,
): Promise<T> {
  const { rows } = await db.execute<{ column_name: string }>(
    sql`select column_name from information_schema.columns where table_name = ${table} and table_schema = 'public'`,
  );
  const there = new Set(rows.map((c) => c.column_name));
  const missing = Object.entries(ADDED[table]).filter(([c]) => !there.has(c));
  const alter = async (change: (name: string, type: string) => string) => {
    if (missing.length > 0)
      await db.execute(
        sql.raw(
          `alter table ${table} ${missing.map(([c, t]) => change(c, t)).join(", ")}`,
        ),
      );
  };
  await alter((name, type) => `add column ${name} ${type}`);
  const added = await insert();
  await alter((name) => `drop column ${name}`);
  return added;
}

/** Channels in an old database. */
export const oldChannels = (db: Db, ...rows: (typeof channel.$inferInsert)[]) =>
  withColumns(db, "channel", () => db.insert(channel).values(rows).returning());

/** Files in an old database. */
export const oldAssets = (db: Db, ...rows: (typeof asset.$inferInsert)[]) =>
  withColumns(db, "asset", () => db.insert(asset).values(rows).returning());

/** Videos in an old database. */
export const oldVideos = (db: Db, ...rows: (typeof video.$inferInsert)[]) =>
  withColumns(db, "video", () => db.insert(video).values(rows).returning());
