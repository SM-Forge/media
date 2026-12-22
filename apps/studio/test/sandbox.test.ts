import { ChannelInput } from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ensureSandbox, SANDBOX_CHANNEL } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel } from "../src/db/schema.js";
import { freshDatabase } from "./helpers/db.js";

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
}, 60_000);
afterAll(async () => fresh?.drop());

test("the sandbox channel is a valid channel with a placeholder brand and a stock voice", () => {
  expect(ChannelInput.parse(SANDBOX_CHANNEL)).toEqual(SANDBOX_CHANNEL);
  expect(SANDBOX_CHANNEL.voice).toEqual({
    source: "library",
    engine: "kokoro",
    voice: "af_heart",
  });
  expect(SANDBOX_CHANNEL.brandKit.logoAssetId).toBeNull();
  expect(SANDBOX_CHANNEL.styleMd).toContain("## Never do");
});

test("ensureSandbox creates it once and keeps owner edits", async () => {
  const db = fresh.database.db;
  const id = await ensureSandbox(db);
  await db.update(channel).set({ name: "Edited" }).where(eq(channel.id, id));
  expect(await ensureSandbox(db)).toBe(id);
  const rows = await db.select().from(channel);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ slug: "sandbox", name: "Edited" });
});
