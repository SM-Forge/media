import { createHash } from "node:crypto";
import { LibraryItem, LibraryList, type LibraryItemInput } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel } from "../src/db/schema.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { soundChoice } from "./helpers/sounds.js";
import { freshStore } from "./helpers/storage.js";

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let app: FastifyInstance;
let channelId: string;
let otherChannelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  app = buildServer({
    db: fresh.database.db,
    store,
    assets: new AssetService(fresh.database.db, store),
  });
  const rows = await fresh.database.db
    .insert(channel)
    .values([
      { ...channelInput("lib-one"), topicSources: [] },
      { ...channelInput("lib-two"), topicSources: [] },
    ])
    .returning();
  channelId = rows[0]!.id;
  otherChannelId = rows[1]!.id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  store?.destroy();
  await fresh?.drop();
});

const item = (over: Partial<LibraryItemInput> = {}): LibraryItemInput => ({
  scope: "global",
  channelId: null,
  kind: "prompt",
  key: "hook",
  version: 1,
  meta: {},
  assetId: null,
  licence: "own",
  source: "owner",
  ...over,
});
const post = (body: unknown) =>
  app.inject({ method: "POST", url: "/api/library", payload: body as object });
async function create(over: Partial<LibraryItemInput>): Promise<LibraryItem> {
  const res = await post(item(over));
  expect(res.statusCode, res.body).toBe(201);
  return LibraryItem.parse(res.json());
}
async function upload(bytes: Buffer, kind = "library", put = true) {
  const res = await app.inject({
    method: "POST",
    url: "/api/assets",
    payload: {
      kind,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime: "audio/mpeg",
    },
  });
  const { assetId, uploadUrl } = res.json();
  if (put)
    await fetch(uploadUrl, {
      method: "PUT",
      body: new Uint8Array(bytes),
      headers: { "content-type": "audio/mpeg" },
    });
  return assetId as string;
}
const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  return { status: res.statusCode, body: res.json() };
};

test("a sound is banned, then allowed again (FR-SD-4)", async () => {
  const ban = (banned: boolean, over: object = {}) => {
    const { assetId, durationMs, leadMs, ...about } = soundChoice("cc0-door");
    void [assetId, durationMs, leadMs];
    return app.inject({
      method: "PUT",
      url: "/api/library/sounds/ban",
      payload: { about: { ...about, ...over }, banned },
    });
  };
  const sounds = async () => (await get("/api/library?kind=sfx")).body;
  expect((await ban(true)).statusCode).toBe(204);
  expect(await sounds()).toMatchObject([
    {
      scope: "global",
      key: "cc0-door",
      licence: "Sonniss-GDC",
      meta: { title: "Title of cc0-door", banned: true },
    },
  ]);
  expect((await ban(false)).statusCode).toBe(204);
  expect(await sounds()).toEqual([]);
  expect((await ban(true, { licence: "unknown" })).statusCode).toBe(422);
  expect((await ban(true, { sound: "Not An Id" })).statusCode).toBe(422);
});

describe("licence rule (FR-LIB-3)", () => {
  test.each([
    ["music", "CC-BY-NC-4.0"],
    ["sfx", "personal-use-only"],
    ["font", "unknown"],
    ["music", "Some Custom License"],
  ] as const)("rejects a %s item under %s", async (kind, licence) => {
    const res = await post(item({ kind, key: `rejected-${kind}`, licence }));
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe(
      `a ${kind} item needs a licence that allows commercial use; ${licence} does not`,
    );
  });

  test("accepts music, sfx and fonts under a commercial licence, with their file", async () => {
    const track = await upload(Buffer.from("mp3-bytes"));
    const music = await create({
      kind: "music",
      key: "lofi-loop",
      licence: "CC0-1.0",
      source: "https://example.org/lofi-loop",
      assetId: track,
      meta: { bpm: 90, durationMs: 30000 },
    });
    expect(music).toMatchObject({
      kind: "music",
      assetId: track,
      meta: { bpm: 90, durationMs: 30000 },
    });
    const [row] = await fresh.database.db
      .select()
      .from(asset)
      .where(eq(asset.id, track));
    expect(row!.verifiedAt).not.toBeNull();
    await create({ kind: "font", key: "inter", licence: "OFL-1.1" });
    await create({ kind: "sfx", key: "whoosh", licence: "Pixabay" });
  });

  test("other kinds only record their licence", async () => {
    await create({ kind: "icon", key: "nc-icon", licence: "CC-BY-NC-4.0" });
  });

  test("source and licence are required", async () => {
    const res = await post({ ...item(), source: "", licence: "" });
    expect(res.statusCode).toBe(422);
    expect(res.json().issues.map((i: { path: string[] }) => i.path[0])).toEqual(
      ["licence", "source"],
    );
  });
});

describe("creating items", () => {
  test("scope and channelId must agree, and the channel must exist", async () => {
    for (const body of [
      item({ scope: "channel", channelId: null }),
      item({ scope: "global", channelId }),
    ]) {
      const res = await post(body);
      expect(res.statusCode).toBe(422);
      expect(res.json().issues[0].message).toBe(
        "channelId is set for channel items, and only for them",
      );
    }
    const res = await post(
      item({
        scope: "channel",
        channelId: "00000000-0000-4000-8000-000000000000",
      }),
    );
    expect(res.json().error).toBe("unknown channelId");
  });

  test("the file must be an uploaded library asset", async () => {
    const wrongKind = await upload(Buffer.from("png"), "brand");
    const missing = await upload(Buffer.from("never sent"), "library", false);
    for (const [assetId, error] of [
      [wrongKind, "assetId must be an uploaded library asset"],
      [
        "00000000-0000-4000-8000-000000000000",
        "assetId must be an uploaded library asset",
      ],
      [missing, `asset ${missing} was not uploaded`],
    ]) {
      const res = await post(item({ key: "with-file", kind: "icon", assetId }));
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe(error);
    }
  });

  test("an existing (kind, key, version) in the same scope is a conflict", async () => {
    await create({ key: "dup" });
    const res = await post(item({ key: "dup" }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(
      "prompt dup@1 already exists in this scope; add a new version",
    );
    // The same name in a channel is an override, not a conflict.
    await create({ key: "dup", scope: "channel", channelId });
  });
});

describe("resolution (FR-LIB-1, FR-LIB-4)", () => {
  beforeAll(async () => {
    await create({ kind: "caption_style", key: "pop", version: 1 });
    await create({ kind: "caption_style", key: "pop", version: 2 });
    await create({
      kind: "caption_style",
      key: "pop",
      version: 1,
      scope: "channel",
      channelId,
      meta: { by: "channel" },
    });
    await create({
      kind: "caption_style",
      key: "box",
      version: 1,
      scope: "channel",
      channelId: otherChannelId,
    });
  });

  test("a channel item overrides the global one; others see the global", async () => {
    const mine = await get(
      `/api/library/resolve?channelId=${channelId}&kind=caption_style&key=pop`,
    );
    expect(mine.body).toMatchObject({
      scope: "channel",
      version: 1,
      meta: { by: "channel" },
    });
    const theirs = await get(
      `/api/library/resolve?channelId=${otherChannelId}&kind=caption_style&key=pop`,
    );
    expect(theirs.body).toMatchObject({ scope: "global", version: 2 });
    const global = await get("/api/library/resolve?kind=caption_style&key=pop");
    expect(global.body).toMatchObject({ scope: "global", version: 2 });
  });

  test("a pinned version is found where it exists", async () => {
    const pinned = await get(
      `/api/library/resolve?channelId=${channelId}&kind=caption_style&key=pop&version=2`,
    );
    expect(pinned.body).toMatchObject({ scope: "global", version: 2 });
  });

  test("another channel's items stay out of sight", async () => {
    const res = await get(
      `/api/library/resolve?channelId=${channelId}&kind=caption_style&key=box`,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("no caption_style item box");
    const pinned = await get(
      "/api/library/resolve?kind=caption_style&key=pop&version=7",
    );
    expect(pinned.body.error).toBe("no caption_style item pop@7");
  });

  test("lists: every version, or what a channel sees", async () => {
    const all = LibraryList.parse(
      (await get(`/api/library?channelId=${channelId}&kind=caption_style`))
        .body,
    );
    expect(all.map((i) => `${i.scope}:${i.key}@${i.version}`)).toEqual([
      "channel:pop@1",
      "global:pop@2",
      "global:pop@1",
    ]);
    const seen = LibraryList.parse(
      (
        await get(
          `/api/library/resolved?channelId=${otherChannelId}&kind=caption_style`,
        )
      ).body,
    );
    expect(seen.map((i) => `${i.scope}:${i.key}@${i.version}`)).toEqual([
      "channel:box@1",
      "global:pop@2",
    ]);
    const global = LibraryList.parse((await get("/api/library")).body);
    expect(global.every((i) => i.scope === "global")).toBe(true);
  });

  test("a malformed query is refused", async () => {
    for (const url of [
      "/api/library?kind=nope",
      "/api/library/resolve?kind=music",
      "/api/library/resolved?channelId=x",
    ])
      expect((await get(url)).status, url).toBe(422);
  });
});

describe("deleting items", () => {
  test("removes the item and its file, unless another item uses it", async () => {
    const shared = await upload(Buffer.from("shared-track"));
    const a = await create({
      kind: "music",
      key: "shared",
      licence: "MIT",
      assetId: shared,
    });
    const b = await create({
      kind: "music",
      key: "shared",
      version: 2,
      licence: "MIT",
      assetId: shared,
    });
    const [row] = await fresh.database.db
      .select()
      .from(asset)
      .where(eq(asset.id, shared));

    expect(
      (await app.inject({ method: "DELETE", url: `/api/library/${a.id}` }))
        .statusCode,
    ).toBe(204);
    expect(await store.size(row!.objectKey)).toBeGreaterThan(0);

    expect(
      (await app.inject({ method: "DELETE", url: `/api/library/${b.id}` }))
        .statusCode,
    ).toBe(204);
    expect(await store.size(row!.objectKey)).toBeUndefined();
    expect(
      await fresh.database.db.select().from(asset).where(eq(asset.id, shared)),
    ).toEqual([]);
  });

  test("an item without a file, an unknown item", async () => {
    const plain = await create({ key: "plain" });
    expect(
      (await app.inject({ method: "DELETE", url: `/api/library/${plain.id}` }))
        .statusCode,
    ).toBe(204);
    for (const id of [plain.id, "nope"])
      expect(
        (await app.inject({ method: "DELETE", url: `/api/library/${id}` }))
          .statusCode,
      ).toBe(404);
  });
});

describe("without storage or database", () => {
  test("file operations answer 503", async () => {
    const track = await upload(Buffer.from("t"));
    const withFile = await create({
      kind: "icon",
      key: "file-icon",
      assetId: track,
    });
    const bare = buildServer({ db: fresh.database.db });
    try {
      const res = await bare.inject({
        method: "POST",
        url: "/api/library",
        payload: item({ kind: "icon", key: "other-icon", assetId: track }),
      });
      expect(res.statusCode).toBe(503);
      const del = await bare.inject({
        method: "DELETE",
        url: `/api/library/${withFile.id}`,
      });
      expect(del.statusCode).toBe(503);
    } finally {
      await bare.close();
    }
    const none = buildServer();
    expect(
      (await none.inject({ method: "GET", url: "/api/library" })).statusCode,
    ).toBe(503);
    await none.close();
  });
});
