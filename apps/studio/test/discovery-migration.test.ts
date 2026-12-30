import { DEFAULT_DISCOVERY, DiscoveryPreferences } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import { rmSync } from "node:fs";
import { expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { channel, channelDiscovery } from "../src/db/schema.js";
import { DiscoveryService } from "../src/trends/preferences.js";
import { rulesOf } from "../src/trends/schedule.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo } from "./helpers/migrations.js";

// #454: the Studio's schedule is a flag, and scan_time is always a time.

test("0047 turns the old marker into the flag; the version before reads every time", async () => {
  const fresh = await freshDatabase();
  const old = migrationsUpTo(46);
  try {
    const { db } = fresh.database;
    await runMigrations(fresh.database, old);
    const ids = [];
    for (const [slug, time] of [
      ["followed", "studio"],
      ["own", "18:45"],
    ] as const) {
      const [c] = await db
        .insert(channel)
        .values(channelInput(slug))
        .returning();
      ids.push(c!.id);
      // Raw: the flag is not there yet.
      await db.execute(sql`insert into channel_discovery (channel_id, daily_scan,
          scan_time, result_limit, eligible_days, retention_days,
          wait_for_search, older_fallback, lock_confirmed)
        values (${c!.id}, false, ${time}, 3, 4, 20, true, false, false)`);
    }
    const [followed, own] = ids as [string, string];
    /** As the versions before select it: without the flag. */
    const asBefore = async () =>
      (
        await db.execute<{ channel_id: string; row: object }>(
          sql`select channel_id, to_jsonb(d) - 'studio_schedule' as row from channel_discovery d order by scan_time`,
        )
      ).rows;
    const [ownWas, followedWas] = (await asBefore()).sort((a) =>
      a.channel_id === own ? -1 : 1,
    );

    await runMigrations(fresh.database);
    const after = await asBefore();
    expect(after).toEqual([
      { ...followedWas, row: { ...followedWas!.row, scan_time: "05:30" } },
      ownWas,
    ]);
    const rows = await db.select().from(channelDiscovery);
    for (const row of rows)
      expect(
        DiscoveryPreferences.shape.scanTime.safeParse(row.scanTime).success,
      ).toBe(true);
    const of = (id: string) => rows.find((r) => r.channelId === id)!;
    expect(rulesOf(of(followed), "UTC").follows).toBe("studio");
    expect(rulesOf(of(own), "UTC")).toMatchObject({
      follows: "channel",
      time: "18:45",
    });
    // The version before starts on this database and changes nothing.
    await runMigrations(fresh.database, old);
    expect(await asBefore()).toEqual(after);
  } finally {
    rmSync(old, { recursive: true, force: true });
    await fresh.drop();
  }
});

test("switching schedules keeps the channel's own time; the flag stays inside", async () => {
  const fresh = await freshDatabase();
  try {
    const { db } = fresh.database;
    await runMigrations(fresh.database);
    const [c] = await db.insert(channel).values(channelInput()).returning();
    const service = new DiscoveryService(db, "30 5 * * *");
    const own = {
      ...DEFAULT_DISCOVERY,
      dailyScan: false,
      scanTime: "18:45",
    };
    const stored = async () =>
      (
        await db
          .select()
          .from(channelDiscovery)
          .where(eq(channelDiscovery.channelId, c!.id))
      )[0];

    expect((await service.save(c!.id, own)).preferences).toEqual(own);
    const followed = await service.save(c!.id, {
      ...own,
      studioSchedule: true,
      dailyScan: true,
      scanTime: "05:30",
      resultLimit: 4,
    });
    expect(followed.preferences).toMatchObject({
      studioSchedule: true,
      dailyScan: true,
      scanTime: "05:30",
      resultLimit: 4,
    });
    expect(followed.own).toEqual({ dailyScan: false, scanTime: "18:45" });
    expect(await stored()).toMatchObject({
      studioSchedule: true,
      dailyScan: false,
      scanTime: "18:45",
      resultLimit: 4,
    });

    // The version before, after a rollback, writes its marker again.
    await db
      .update(channelDiscovery)
      .set({ studioSchedule: false, scanTime: "studio" });
    expect((await service.get(c!.id)).preferences).toMatchObject({
      studioSchedule: true,
      scanTime: "05:30",
    });
    // The marker is no time of the channel's own, and saving replaces it.
    expect((await service.get(c!.id)).own).toBeUndefined();
    await service.save(c!.id, {
      ...own,
      studioSchedule: true,
      scanTime: "05:30",
    });
    expect(await stored()).toMatchObject({ scanTime: "05:30" });

    expect((await service.save(c!.id, own)).preferences).toEqual(own);
    expect(await stored()).toMatchObject({ studioSchedule: false, ...own });
  } finally {
    await fresh.drop();
  }
});
