import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { DEFAULT_POSTING } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ChannelDeletion } from "../src/channels/delete.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  account,
  channel,
  channelPosting,
  post,
  settings,
  video,
} from "../src/db/schema.js";
import { PostReminders } from "../src/index.js";
import { Accounts } from "../src/posting/accounts.js";
import { simulatedPlatforms } from "../src/posting/simulated.js";
import { SealError, Vault } from "../src/posting/vault.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo, oldChannels } from "./helpers/migrations.js";

// V13-1 (PRD FR-PO-1, FR-PO-2): what the database holds for posting.

/** The migration before `posting`. */
const LAST_BEFORE = 28;

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
const db = () => fresh.database.db;
const vault = () => new Vault(`1:${randomBytes(32).toString("base64")}`);
const { parts } = simulatedPlatforms(() => Date.UTC(2027, 0, 6));

beforeEach(async () => {
  fresh = await freshDatabase();
}, 60_000);
afterEach(() => fresh.drop());

/** Every row of every table, as text. */
async function copy(): Promise<string> {
  const { rows: tables } = await db().execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public'`,
  );
  let all = "";
  for (const { name } of tables) {
    const { rows } = await db().execute(
      sql`select t::text from ${sql.identifier(name)} t`,
    );
    all += JSON.stringify(rows);
  }
  return all;
}

async function withVideo(slug = "dev-shorts") {
  const [c] = await db().insert(channel).values(channelInput(slug)).returning();
  const [v] = await db()
    .insert(video)
    .values({
      channelId: c!.id,
      title: "One",
      topic: { type: "text", text: "One" },
      status: "done",
    })
    .returning();
  return { channelId: c!.id, videoId: v!.id };
}

describe("accounts", () => {
  beforeEach(() => runMigrations(fresh.database));

  test("a copy of the database shows no readable access; the Studio reads it", async () => {
    const { channelId } = await withVideo();
    const accounts = new Accounts(db(), vault());
    const given = { ...parts.instagram.newAccount(), secret: randomUUID() };
    const id = await accounts.connect(channelId, "instagram", given);
    expect(await copy()).toContain(given.name);
    expect(await copy()).not.toContain(given.secret);
    for (const encoding of ["base64", "base64url", "hex"] as const)
      expect(await copy()).not.toContain(
        Buffer.from(given.secret).toString(encoding),
      );
    expect(await accounts.who(id)).toEqual({
      externalId: given.externalId,
      secret: given.secret,
    });

    const renewed = randomUUID();
    await accounts.renewed(id, { secret: renewed, endsAt: null });
    expect((await accounts.who(id)).secret).toBe(renewed);
    expect(await copy()).not.toContain(renewed);
  });

  test("a sealed access moved to another row does not open", async () => {
    const { channelId } = await withVideo();
    const accounts = new Accounts(db(), vault());
    const ig = parts.instagram.newAccount();
    const one = await accounts.connect(channelId, "instagram", ig);
    const two = await accounts.connect(channelId, "facebook", ig);
    await db().execute(
      sql`update account set sealed = (select sealed from account where id = ${one}) where id = ${two}`,
    );
    await expect(accounts.who(two)).rejects.toThrow(SealError);
  });

  test("one account per platform: a new sign-in takes the row over", async () => {
    const { channelId } = await withVideo();
    const accounts = new Accounts(db(), vault());
    const first = await accounts.connect(
      channelId,
      "instagram",
      parts.instagram.newAccount(1),
    );
    await db().update(account).set({ state: "sign_in" });
    const next = parts.instagram.newAccount(2);
    const both = await Promise.all([
      accounts.connect(channelId, "instagram", next),
      accounts.connect(channelId, "instagram", next),
    ]);
    expect(both).toEqual([first, first]);
    expect(await db().select().from(account)).toMatchObject([
      { id: first, name: next.name, state: "connected" },
    ]);
  });

  test("without the key nothing can be connected, and it says so", async () => {
    const { channelId } = await withVideo();
    const accounts = new Accounts(db(), undefined);
    expect(accounts.canConnect).toBe(false);
    expect(new Accounts(db(), vault()).canConnect).toBe(true);
    await expect(
      accounts.connect(channelId, "instagram", parts.instagram.newAccount()),
    ).rejects.toThrow(/POSTING_TOKEN_KEY.* is not configured/);
    expect(await db().select().from(account)).toEqual([]);
  });

  test("not for a channel that is unknown, archived or of the sample workspace", async () => {
    const { channelId } = await withVideo();
    const accounts = new Accounts(db(), vault());
    const connect = (id: string) =>
      accounts.connect(id, "instagram", parts.instagram.newAccount());
    await expect(connect(randomUUID())).rejects.toThrow("unknown channel");
    await expect(accounts.who(randomUUID())).rejects.toThrow("unknown account");
    await db().update(channel).set({ archivedAt: new Date() });
    await expect(connect(channelId)).rejects.toThrow("archived");
    await db().update(channel).set({ archivedAt: null, sample: true });
    await expect(connect(channelId)).rejects.toThrow("sample");
  });

  test("deleting a video takes its posts, deleting a channel its accounts and settings", async () => {
    const { channelId, videoId } = await withVideo();
    const other = await withVideo("other");
    const accounts = new Accounts(db(), vault());
    for (const c of [channelId, other.channelId]) {
      await accounts.connect(c, "instagram", parts.instagram.newAccount());
      await db().insert(channelPosting).values({ channelId: c });
    }
    await db()
      .insert(post)
      .values({
        videoId,
        platform: "instagram",
        plannedAt: new Date(),
        state: "planned",
        story: [{ at: new Date().toISOString(), what: "planned" }],
      });
    await db().delete(video).where(eq(video.id, videoId));
    expect(await db().select().from(post)).toEqual([]);
    const { name } = channelInput();
    await new ChannelDeletion(db()).remove(channelId, { name });
    const left = [{ channelId: other.channelId }];
    expect(await db().select().from(account)).toMatchObject(left);
    expect(await db().select().from(channelPosting)).toMatchObject(left);
  });
});

test("a channel's settings start as the schema says, and nothing is stopped", async () => {
  await runMigrations(fresh.database);
  const { channelId } = await withVideo();
  const [row] = await db()
    .insert(channelPosting)
    .values({ channelId })
    .returning();
  expect(row).toEqual({
    channelId,
    ...DEFAULT_POSTING,
    stoppedAt: null,
    pausedAlone: false,
    wentOnAt: null,
  });
  const [all] = await db().select().from(settings);
  expect(all).toMatchObject({ postingStopped: false, stoppedAt: null });
});

test("the reminders to post by hand leave the Studio's own posts alone", async () => {
  await runMigrations(fresh.database);
  const { videoId } = await withVideo();
  const plannedAt = new Date(Date.now() - 60_000);
  await db()
    .insert(post)
    .values([
      { videoId, platform: "tiktok", plannedAt },
      { videoId, platform: "instagram", plannedAt, state: "planned" },
    ]);
  await new PostReminders(db(), undefined, "http://localhost", {
    warn: () => undefined,
  }).run();
  const rows = await db().select().from(post).orderBy(post.platform);
  expect(rows.map((r) => [r.platform, r.noticedAt !== null])).toEqual([
    ["instagram", false],
    ["tiktok", true],
  ]);
});

test("posts planned before keep their date, tick and link, and the version before can go on", async () => {
  const before = migrationsUpTo(LAST_BEFORE);
  try {
    await runMigrations(fresh.database, before);
    const [c] = await oldChannels(db(), channelInput());
    const { rows } = await db().execute<{ id: string }>(
      sql`insert into video (channel_id, title, topic) values (${c!.id}, 'One', '{"type":"text","text":"One"}') returning id`,
    );
    const id = rows[0]!.id;
    const all = () =>
      db().execute(
        sql`select video_id, platform, planned_at, noticed_at, reminded_at, posted_at, link, created_at, updated_at from post order by platform`,
      );
    // As the version before writes them: without the new columns.
    const plan = (platform: string, posted: string | null) =>
      db().execute(
        sql`insert into post (video_id, platform, planned_at, posted_at, link) values (${id}, ${platform}, '2027-01-06T18:00:00Z', ${posted}, ${posted && "https://example.org/1"})`,
      );
    await plan("instagram", "2027-01-06T18:09:00Z");
    await plan("tiktok", null);
    const old = (await all()).rows;

    await runMigrations(fresh.database);
    expect((await all()).rows).toEqual(old);
    // The version before starts: it knows fewer migrations, and changes nothing.
    await runMigrations(fresh.database, before);
    await plan("youtube_shorts", null);
    const posts = await db().select().from(post);
    expect(posts).toHaveLength(3);
    for (const p of posts)
      expect(p).toMatchObject({ state: "hand", tries: 0, story: [] });
  } finally {
    rmSync(before, { recursive: true, force: true });
  }
});
