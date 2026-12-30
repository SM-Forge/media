import { ChannelDiscovery, DEFAULT_DISCOVERY } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, channelDiscovery, channelPosting } from "../src/db/schema.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V15-01 Done when: a channel's discovery and retention preferences are stored,
// validated and shown; without them it keeps the Studio's daily schedule.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: fresh.database.db, trendScanCron: "30 5 * * *" });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});

const db = () => fresh.database.db;
const newChannel = async (slug: string) =>
  (await db().insert(channel).values(channelInput(slug)).returning())[0]!.id;
const url = (id: string) => `/api/channels/${id}/discovery`;
const read = async (id: string) =>
  ChannelDiscovery.parse((await app.inject(url(id))).json());
const put = (id: string, payload: object) =>
  app.inject({ method: "PUT", url: url(id), payload });
const chosen = {
  ...DEFAULT_DISCOVERY,
  dailyScan: false,
  scanTime: "18:45",
  resultLimit: 3,
  waitForSearch: true,
};

describe("discovery preferences", () => {
  test("a channel without them follows the Studio's schedule, on the posting zone's clock", async () => {
    const id = await newChannel("legacy");
    expect(await read(id)).toEqual({
      channelId: id,
      configured: false,
      timeZone: "UTC",
      legacyCron: "30 5 * * *",
      preferences: {
        ...DEFAULT_DISCOVERY,
        dailyScan: true,
        scanTime: "05:30",
        studioSchedule: true,
      },
      nextScan: { state: "no_sources", at: null },
      lastScan: null,
    });
    // Tokyo has no summer time.
    await db()
      .insert(channelPosting)
      .values({ channelId: id, timeZone: "Asia/Tokyo" });
    expect(await read(id)).toMatchObject({
      timeZone: "Asia/Tokyo",
      preferences: { scanTime: "14:30" },
    });
    expect(await db().select().from(channelDiscovery)).toEqual([]);
  });

  test("saved ones are read back, changed, and keep their clock time", async () => {
    const id = await newChannel("own");
    const res = await put(id, chosen);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ configured: true, preferences: chosen });
    await put(id, { ...chosen, olderFallback: false });
    await db()
      .insert(channelPosting)
      .values({ channelId: id, timeZone: "Asia/Tokyo" });
    expect((await read(id)).preferences).toEqual({
      ...chosen,
      olderFallback: false,
    });
  });

  test.each([
    { scanTime: "24:00" },
    { resultLimit: 0 },
    { resultLimit: 11 },
    { eligibleDays: 0 },
    { retentionDays: 366 },
    { eligibleDays: 31 },
    { dailyScan: "yes" },
    { extra: true },
  ])("refuses %o", async (wrong) => {
    const id = await newChannel(`bad-${randomUUID().slice(0, 8)}`);
    expect((await put(id, { ...chosen, ...wrong })).statusCode).toBe(422);
    expect((await read(id)).configured).toBe(false);
  });

  test("unknown and sample channels are refused", async () => {
    const unknown = randomUUID();
    expect((await app.inject(url(unknown))).statusCode).toBe(404);
    expect((await put(unknown, chosen)).statusCode).toBe(404);
    const id = await newChannel("sample");
    await db().update(channel).set({ sample: true }).where(eq(channel.id, id));
    expect((await put(id, chosen)).statusCode).toBe(409);
  });
});
