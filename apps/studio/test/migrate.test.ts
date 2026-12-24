import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { eq, getTableName, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MIGRATIONS_FOLDER, runMigrations } from "../src/db/migrate.js";
import {
  asset,
  channel,
  libraryItem,
  settings,
  step,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import type { Database } from "../src/db/client.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

const TABLES = [
  "asset",
  "blind_test",
  "channel",
  "channel_reference",
  "event",
  "job_run",
  "library_item",
  "settings",
  "step",
  "style_run",
  "trend_scan",
  "trend_topic",
  "video",
  "video_comment",
  "voice",
  "voice_sample",
  "voice_take",
  "voice_version",
  "worker",
];

describe("V1-04 migrations", () => {
  let fresh: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    fresh = await freshDatabase();
  });
  afterAll(async () => {
    await fresh.drop();
  });

  test("apply cleanly from an empty database, then again as a no-op", async () => {
    const { db } = fresh.database;
    await runMigrations(fresh.database);
    const rows = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    expect(rows.rows.map((r) => r.table_name)).toEqual(TABLES);
    expect(await db.select().from(settings)).toMatchObject([
      { id: 1, globalAuto: false, ttl: { "14d": 14, "60d": 60 } },
    ]);

    await runMigrations(fresh.database);
    const applied = await db.execute(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(applied.rows[0]).toEqual({
      n: readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith(".sql"))
        .length,
    });
  });

  test("constraints hold: one settings row, unique step versions, library identity, keep never expires", async () => {
    const { db } = fresh.database;
    await expect(db.insert(settings).values({ id: 2 })).rejects.toThrow();

    const [ch] = await db.insert(channel).values(channelInput()).returning();
    const [v] = await db
      .insert(video)
      .values({
        channelId: ch!.id,
        title: "Git in 60 s",
        topic: { type: "text", text: "git basics" },
      })
      .returning();
    expect(v!.status).toBe("in_progress");
    await db
      .insert(step)
      .values({ videoId: v!.id, kind: "script", version: 1 });
    await expect(
      db.insert(step).values({ videoId: v!.id, kind: "script", version: 1 }),
    ).rejects.toThrow();
    await db
      .insert(step)
      .values({ videoId: v!.id, kind: "script", version: 2 });
    await expect(
      db.insert(step).values({ videoId: v!.id, kind: "script", version: 0 }),
    ).rejects.toThrow();

    const item = {
      scope: "global" as const,
      kind: "scene" as const,
      key: "title-card",
      version: 1,
      licence: "own",
      source: "studio",
    };
    await db.insert(libraryItem).values(item);
    await expect(db.insert(libraryItem).values(item)).rejects.toThrow();
    await expect(
      db.insert(libraryItem).values({ ...item, version: 2, channelId: ch!.id }),
    ).rejects.toThrow();
    await db
      .insert(libraryItem)
      .values({ ...item, scope: "channel", channelId: ch!.id });

    const a = {
      kind: "reference" as const,
      ttlClass: "keep" as const,
      bytes: 10,
      sha256: "a".repeat(64),
      mime: "image/png",
    };
    await expect(
      db
        .insert(asset)
        .values({ ...a, objectKey: "keep/x/1", expiresAt: new Date() }),
    ).rejects.toThrow();
    await expect(
      db.insert(asset).values({ ...a, objectKey: "keep/x/2", bytes: 0 }),
    ).rejects.toThrow();
    await db.insert(asset).values({ ...a, objectKey: "keep/x/3" });

    // updated_at follows every update.
    const [renamed] = await db
      .update(video)
      .set({ title: "Git in 45 s" })
      .where(eq(video.id, v!.id))
      .returning();
    expect(renamed!.updatedAt.getTime()).toBeGreaterThan(
      v!.updatedAt.getTime(),
    );
    const [ch2] = await db
      .update(channel)
      .set({ name: "Dev Shorts EN" })
      .returning();
    expect(ch2!.updatedAt.getTime()).toBeGreaterThan(ch!.updatedAt.getTime());
    const [st] = await db
      .update(step)
      .set({ status: "running" })
      .where(eq(step.version, 2))
      .returning();
    expect(st!.status).toBe("running");
    const [st2] = await db
      .update(settings)
      .set({ globalAuto: true })
      .returning();
    expect(st2!.globalAuto).toBe(true);

    // Deleting a video removes its steps (they have no meaning without it).
    await db.delete(video).where(sql`${video.id} = ${v!.id}`);
    expect(await db.select().from(step)).toEqual([]);
  });
});

/** A copy of the migrations folder that stops at `last`. */
function migrationsUpTo(last: number): string {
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

/** Channels in a database from before migration 0009, which has no column for a saved voice. */
async function oldChannels(
  db: Database["db"],
  ...rows: (typeof channel.$inferInsert)[]
) {
  await db.execute(sql`alter table channel add column voice_version_id uuid`);
  const added = await db.insert(channel).values(rows).returning();
  await db.execute(sql`alter table channel drop column voice_version_id`);
  return added;
}

describe("V12-06a migration 0007: a step's own mode moves to its video (#153)", () => {
  test("the latest version's mode is kept, a mode that was cleared is not", async () => {
    const fresh = await freshDatabase();
    const tmp = migrationsUpTo(6);
    try {
      const { db } = fresh.database;
      await runMigrations(fresh.database, tmp);
      const [c] = await oldChannels(db, channelInput());
      const id = async (title: string) =>
        (
          await db.execute<{ id: string }>(
            sql`insert into video (channel_id, title, topic) values (${c!.id}, ${title}, '{"type":"text","text":"git"}') returning id`,
          )
        ).rows[0]!.id;
      const [own, plain] = [await id("Own modes"), await id("No own mode")];
      await db.execute(sql`insert into step (video_id, kind, version, mode_override) values
        (${own}, 'research', 1, 'auto'), (${own}, 'research', 2, 'manual'),
        (${own}, 'script', 1, 'auto'),
        (${own}, 'storyboard', 1, 'auto'), (${own}, 'storyboard', 2, null),
        (${plain}, 'research', 1, null)`);

      await runMigrations(fresh.database);
      const rows = await db
        .select({ title: video.title, modes: video.modes })
        .from(video)
        .orderBy(video.title);
      expect(rows).toEqual([
        { title: "No own mode", modes: {} },
        { title: "Own modes", modes: { research: "manual", script: "auto" } },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      await fresh.drop();
    }
  });
});

describe("V11-01d migration 0005: subreddits dropped (#103)", () => {
  let fresh: Awaited<ReturnType<typeof freshDatabase>>;
  let tmp: string;
  beforeAll(async () => {
    fresh = await freshDatabase();
    tmp = migrationsUpTo(4); // as a database from before V11-01d has them
  });
  afterAll(async () => {
    rmSync(tmp, { recursive: true, force: true });
    await fresh.drop();
  });

  test("channels, scans and suggestions lose their Reddit entries; a scan left with no source fails", async () => {
    const { db } = fresh.database;
    await runMigrations(fresh.database, tmp);

    const hn = { type: "hacker_news" };
    const reddit = { type: "subreddit", name: "commandline" };
    const [mixed, only] = await oldChannels(
      db,
      { ...channelInput(), topicSources: [hn, reddit] as never },
      { ...channelInput("reddit-only"), topicSources: [reddit] as never },
    );
    const [done] = await db
      .insert(trendScan)
      .values({
        channelId: mixed!.id,
        date: "2026-12-22",
        status: "done",
        input: { sources: [hn, reddit] } as never,
        candidates: 2,
        sources: [
          { source: hn, status: "ok", candidates: 1 },
          { source: reddit, status: "failed", candidates: 0 },
        ] as never,
      })
      .returning();
    const [queued] = await db
      .insert(trendScan)
      .values({
        channelId: only!.id,
        date: "2026-12-23",
        input: { sources: [reddit] } as never,
      })
      .returning();
    const topic = (rank: number, source: object) => ({
      scanId: done!.id,
      channelId: mixed!.id,
      rank,
      title: `Topic ${rank}`,
      url: `https://example.org/${rank}`,
      source: source as never,
      signal: "1 point",
      score: 50,
      why: "fits",
      angle: "angle",
      keys: [`u:example.org/${rank}`],
    });
    await db.insert(trendTopic).values([topic(1, hn), topic(2, reddit)]);

    await runMigrations(fresh.database);

    const channels = await db
      .select({ slug: channel.slug, sources: channel.topicSources })
      .from(channel)
      .orderBy(channel.slug);
    expect(channels).toEqual([
      { slug: "dev-shorts", sources: [hn] },
      { slug: "reddit-only", sources: [] },
    ]);
    const [d] = await db
      .select()
      .from(trendScan)
      .where(eq(trendScan.id, done!.id));
    expect(d).toMatchObject({
      status: "done",
      input: { sources: [hn] },
      sources: [{ source: hn, status: "ok", candidates: 1 }],
    });
    const [q] = await db
      .select()
      .from(trendScan)
      .where(eq(trendScan.id, queued!.id));
    expect(q!.status).toBe("failed");
    expect(q!.failure).toEqual({
      reason: "error",
      detail:
        "its only sources were subreddits, which are no longer supported (V11-01d)",
    });
    expect(q!.completedAt).toBeInstanceOf(Date);
    const topics = await db.select().from(trendTopic);
    expect(topics.map((t) => t.rank)).toEqual([1]);
  });
});

describe("foreign keys (TRD §5)", () => {
  test("each table references what the data model says", () => {
    const refs = (t: Parameters<typeof getTableConfig>[0]) =>
      getTableConfig(t)
        .foreignKeys.map((fk) => {
          const r = fk.reference();
          return `${r.columns[0]!.name}->${getTableName(r.foreignTable)}`;
        })
        .sort();
    expect(refs(asset)).toEqual(["channel_id->channel", "video_id->video"]);
    expect(refs(libraryItem)).toEqual([
      "asset_id->asset",
      "channel_id->channel",
    ]);
    expect(refs(video)).toEqual(["channel_id->channel"]);
    expect(refs(step)).toEqual(["video_id->video"]);
  });
});

describe("schema and migrations stay in sync", () => {
  test("drizzle-kit generate finds no change to src/db/schema.ts", () => {
    const root = resolve(import.meta.dirname, "..");
    const tmp = mkdtempSync(join(tmpdir(), "drizzle-check-"));
    try {
      execFileSync("npm", ["run", "build", "-w", "@media/schema"], {
        cwd: resolve(root, "../.."),
        stdio: "ignore",
      });
      cpSync(MIGRATIONS_FOLDER, join(tmp, "drizzle"), { recursive: true });
      const config = join(tmp, "drizzle.config.json");
      // drizzle-kit reads `out` relative to the working directory, and exits 0 even on errors.
      const out = relative(root, join(tmp, "drizzle"));
      writeFileSync(
        config,
        JSON.stringify({
          dialect: "postgresql",
          schema: "./src/db/schema.ts",
          out,
        }),
      );
      const before = readdirSync(join(tmp, "drizzle")).sort();
      const run = spawnSync(
        join(root, "../../node_modules/.bin/drizzle-kit"),
        ["generate", "--config", config],
        {
          cwd: root,
          encoding: "utf8",
        },
      );
      expect(`${run.stdout}${run.stderr}`).toMatch(/No schema changes/);
      // A schema change without its migration would make drizzle-kit write a new SQL file.
      expect(readdirSync(join(tmp, "drizzle")).sort()).toEqual(before);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});
