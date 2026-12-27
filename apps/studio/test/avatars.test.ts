import { rmSync } from "node:fs";
import {
  AvatarHistory,
  AvatarHistoryList,
  Channel,
  EventPage,
  generateLook,
  type AvatarLook,
  type ChannelAvatar,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { avatarVersion } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { freshDatabase } from "./helpers/db.js";
import { deleteChannel } from "./helpers/channels.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo, oldChannels } from "./helpers/migrations.js";

// V12-09 (PRD FR-AV-3): versions of a channel's avatar that never change, and
// the one the owner approved for its new videos.

const avatar = (
  look: Partial<AvatarLook> = {},
  over: Partial<ChannelAvatar> = {},
): ChannelAvatar => ({
  seed: "sam",
  look: {
    ...generateLook("sam", { accent: "#7ee787", fg: "#f5f7fa" }),
    ...look,
  },
  presence: "scenes",
  ...over,
});

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: ReturnType<typeof buildServer>;
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: fresh.database.db });
}, 60_000);
afterAll(async () => {
  await app.close();
  await fresh.drop();
});

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = async (method: Method, url: string, payload?: object) => {
  const r = await app.inject({ method, url, ...(payload && { payload }) });
  return {
    status: r.statusCode,
    body: r.body ? (r.json() as unknown) : undefined,
  };
};
const create = async (slug: string, set: ChannelAvatar | null = null) => {
  const r = await call("POST", "/api/channels", {
    ...channelInput(slug),
    topicSources: [],
    avatar: set,
  });
  expect(r.status).toBe(201);
  return Channel.parse(r.body);
};
const read = async (id: string) =>
  Channel.parse((await call("GET", `/api/channels/${id}`)).body);
const put = (c: Channel, over: Partial<Channel>) => {
  const settings: Partial<Channel> = { ...c, ...over };
  delete settings.id;
  delete settings.archivedAt;
  delete settings.deletingAt;
  delete settings.voiceVersionId;
  return call("PUT", `/api/channels/${c.id}`, settings);
};
const history = async (id: string) =>
  AvatarHistoryList.parse((await call("GET", "/api/avatars")).body).find(
    (h) => h.channelId === id,
  )!;
/** `3 2* 1`: the versions, newest first; `*` the one in use, `?` never approved. */
const shape = (h: AvatarHistory) =>
  h.versions
    .map(
      (v) =>
        `${v.version}${v.version === h.inUse ? "*" : ""}${v.approvedAt ? "" : "?"}`,
    )
    .join(" ");
const save = async (id: string, a: ChannelAvatar) =>
  AvatarHistory.parse(
    (await call("POST", `/api/channels/${id}/avatars`, a)).body,
  );
const approve = async (id: string, version: number) =>
  AvatarHistory.parse(
    (await call("PUT", `/api/channels/${id}/avatar`, { version })).body,
  );

describe("the designer", () => {
  test("a version waits for the owner's approval; the channel keeps the one it has", async () => {
    const c = await create("designed");
    expect(await history(c.id)).toEqual({
      channelId: c.id,
      inUse: null,
      versions: [],
    });
    expect(shape(await save(c.id, avatar()))).toBe("1?");
    expect((await read(c.id)).avatar).toBeNull();

    expect(shape(await approve(c.id, 1))).toBe("1*");
    expect((await read(c.id)).avatar).toEqual(avatar());

    const hoodie = avatar({ outfit: "hoodie" }, { presence: "always" });
    expect(shape(await save(c.id, hoodie))).toBe("2? 1*");
    expect((await read(c.id)).avatar).toEqual(avatar());
    expect(shape(await approve(c.id, 2))).toBe("2* 1");
    expect((await read(c.id)).avatar).toEqual(hoodie);

    // An earlier version again; approving the one in use changes nothing.
    const back = await approve(c.id, 1);
    expect(shape(back)).toBe("2 1*");
    expect(await approve(c.id, 1)).toEqual(back);
    expect((await read(c.id)).avatar).toEqual(avatar());
    // What a version looks like never changed.
    expect((await history(c.id)).versions.map((v) => v.avatar)).toEqual([
      hoodie,
      avatar(),
    ]);

    const { events } = EventPage.parse(
      (await call("GET", `/api/events?channelId=${c.id}`)).body,
    );
    expect(events.map((e) => `${e.type} ${e.data.version ?? ""}`)).toEqual([
      "avatar_approved 1",
      "avatar_approved 2",
      "avatar_saved 2",
      "avatar_approved 1",
      "avatar_saved 1",
      "channel_created ",
    ]);
  });

  test("refuses a version that changes nothing, an unknown one, and a look that is not valid", async () => {
    const c = await create("refused", avatar());
    const saved = (a: object) =>
      call("POST", `/api/channels/${c.id}/avatars`, a);
    // The same drawing, spelled out.
    expect(await saved(avatar({ outfit: "shirt", movement: 100 }))).toEqual({
      status: 409,
      body: { error: "nothing changed since version 1" },
    });
    expect((await saved(avatar({ skin: "pink" }))).status).toBe(422);
    expect(
      await call("PUT", `/api/channels/${c.id}/avatar`, { version: 7 }),
    ).toEqual({
      status: 404,
      body: { error: `${c.name} has no avatar version 7` },
    });
    for (const version of [0, 1.5, "1", 2 ** 31])
      expect(
        (await call("PUT", `/api/channels/${c.id}/avatar`, { version })).status,
      ).toBe(422);
    const nobody = "/api/channels/00000000-0000-4000-8000-000000000000";
    expect((await call("POST", `${nobody}/avatars`, avatar())).status).toBe(
      404,
    );
    expect(shape(await history(c.id))).toBe("1*");
  });

  test("two versions saved at once get two numbers", async () => {
    const c = await create("at-once");
    await Promise.all([
      save(c.id, avatar({ outfit: "hoodie" })),
      save(c.id, avatar({ outfit: "blazer" })),
    ]);
    expect(shape(await history(c.id))).toBe("2? 1?");
  });
});

describe("the channel's own settings", () => {
  test("an avatar set there is a version too, approved; off keeps the versions", async () => {
    const c = await create("settings", avatar());
    expect(shape(await history(c.id))).toBe("1*");
    // Other settings leave the avatar alone, however its look is spelled.
    await put(c, { name: "Another name" });
    await put(c, { avatar: avatar({ style: "flat" }) });
    expect(shape(await history(c.id))).toBe("1*");

    await save(c.id, avatar({ glasses: true, beard: true }));
    expect((await put(c, { avatar: null })).status).toBe(200);
    expect(shape(await history(c.id))).toBe("2? 1");
    // On again: the version that looks like it, not a new one.
    await put(c, { avatar: avatar() });
    expect(shape(await history(c.id))).toBe("2? 1*");
    await put(c, { avatar: avatar({}, { presence: "always" }) });
    expect(shape(await history(c.id))).toBe("3* 2? 1");
    // Approving turns an avatar on that was off.
    await put(c, { avatar: null });
    expect(shape(await approve(c.id, 3))).toBe("3* 2? 1");
    expect((await read(c.id)).avatar?.presence).toBe("always");
  });

  test("the versions go with a deleted channel; an imported one starts at version 1", async () => {
    const c = await create("travels", avatar());
    await save(c.id, avatar({ outfit: "blazer" }));
    await approve(c.id, 2);
    const { rawPayload } = await app.inject({
      method: "GET",
      url: `/api/channels/${c.id}/export`,
    });
    await call("POST", `/api/channels/${c.id}/archive`);
    expect((await deleteChannel(app, c.id)).statusCode).toBe(204);
    const { db } = fresh.database;
    const left = () =>
      db.select().from(avatarVersion).where(eq(avatarVersion.channelId, c.id));
    expect(await left()).toEqual([]);

    const back = await app.inject({
      method: "POST",
      url: "/api/channels/import",
      headers: { "content-type": "application/gzip" },
      payload: rawPayload,
    });
    expect(back.statusCode, back.body).toBe(201);
    const now = await history(c.id);
    expect(shape(now)).toBe("1*");
    expect(now.versions[0]!.avatar.look.outfit).toBe("blazer");
  });
});

test("migration 0013: an avatar from before is version 1, approved", async () => {
  const old = await freshDatabase();
  const tmp = migrationsUpTo(12);
  const before = buildServer({ db: old.database.db });
  try {
    const { db } = old.database;
    await runMigrations(old.database, tmp);
    // As V11-02c stored it: no presence.
    const { seed, look } = avatar();
    const [drawn] = await oldChannels(
      db,
      { ...channelInput("drawn"), avatar: { seed, look } as ChannelAvatar },
      channelInput("plain"),
    );
    await runMigrations(old.database);
    const rows = AvatarHistoryList.parse(
      (await before.inject({ method: "GET", url: "/api/avatars" })).json(),
    );
    expect(rows.map(shape).sort()).toEqual(["", "1*"]);
    const one = rows.find((r) => r.channelId === drawn!.id)!;
    expect(one.versions[0]!.avatar).toEqual(avatar());
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    await before.close();
    await old.drop();
  }
});
