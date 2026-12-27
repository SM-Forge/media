import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  Channel,
  CHANNEL_EXPORT_FORMAT,
  ChannelExport,
  generateLook,
  type ChannelInput,
} from "@media/schema";
import { eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { ChannelService } from "../src/channels/service.js";
import { writeTar, type TarFile } from "../src/channels/tar.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel, libraryItem, video } from "../src/db/schema.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

type Fresh = Awaited<ReturnType<typeof freshDatabase>>;
interface Studio {
  fresh: Fresh;
  store: ObjectStore;
  app: FastifyInstance;
}
const studios: Studio[] = [];
const tmp = mkdtempSync(join(tmpdir(), "media-channels-"));

async function studio(): Promise<Studio> {
  const fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const store = await freshStore();
  const assets = new AssetService(fresh.database.db, store);
  const app = buildServer({ db: fresh.database.db, assets, store });
  const s = { fresh, store, app };
  studios.push(s);
  return s;
}

let a: Studio;
beforeAll(async () => {
  a = await studio();
}, 60_000);
afterAll(async () => {
  for (const s of studios) {
    await s.app.close();
    s.store.destroy();
    await s.fresh.drop();
  }
  rmSync(tmp, { recursive: true, force: true });
});

const input = (
  slug: string,
  over: Partial<ChannelInput> = {},
): ChannelInput => ({
  ...(channelInput(slug) as ChannelInput),
  topicSources: [{ type: "hacker_news" }],
  ...over,
});
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function create(s: Studio, body: ChannelInput): Promise<Channel> {
  const res = await s.app.inject({
    method: "POST",
    url: "/api/channels",
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return Channel.parse(res.json());
}

/** Owner upload: asset row, then the PUT to the presigned URL. */
async function upload(
  s: Studio,
  kind: "brand" | "voice_sample" | "reference" | "final",
  bytes: Buffer,
  channelId?: string,
  put = true,
): Promise<string> {
  const res = await s.app.inject({
    method: "POST",
    url: "/api/assets",
    payload: {
      kind,
      bytes: bytes.length,
      sha256: sha(bytes),
      mime: kind === "brand" ? "image/png" : "audio/wav",
      ...(channelId ? { channelId } : {}),
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  const { assetId, uploadUrl } = res.json();
  if (put) {
    const ok = await fetch(uploadUrl, {
      method: "PUT",
      body: new Uint8Array(bytes),
      headers: { "content-type": kind === "brand" ? "image/png" : "audio/wav" },
    });
    expect(ok.status).toBe(200);
  }
  return assetId;
}

async function exportOf(s: Studio, id: string): Promise<Buffer> {
  const res = await s.app.inject({
    method: "GET",
    url: `/api/channels/${id}/export`,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.rawPayload;
}
const importInto = (s: Studio, archive: Buffer, type = "application/gzip") =>
  s.app.inject({
    method: "POST",
    url: "/api/channels/import",
    headers: { "content-type": type },
    payload: archive,
  });

async function archiveAndDelete(s: Studio, id: string): Promise<void> {
  expect(
    (await s.app.inject({ method: "POST", url: `/api/channels/${id}/archive` }))
      .statusCode,
  ).toBe(200);
  const res = await s.app.inject({
    method: "DELETE",
    url: `/api/channels/${id}`,
  });
  expect(res.statusCode, res.body).toBe(204);
}

async function downloaded(s: Studio, assetId: string): Promise<Buffer> {
  const res = await s.app.inject({
    method: "GET",
    url: `/api/assets/${assetId}/url`,
  });
  return Buffer.from(await (await fetch(res.json().url)).arrayBuffer());
}

/** Everything the archive must restore, ids included; timestamps left out. */
async function snapshot(s: Studio, channelId: string) {
  const db = s.fresh.database.db;
  const ch = await s.app.inject({
    method: "GET",
    url: `/api/channels/${channelId}`,
  });
  const items = await db
    .select()
    .from(libraryItem)
    .where(eq(libraryItem.channelId, channelId))
    .orderBy(libraryItem.key);
  const c = Channel.parse(ch.json());
  const ids = [
    c.brandKit.logoAssetId!,
    ...(c.voice.source === "clone" ? c.voice.sampleAssetIds : []),
    ...items.flatMap((i) => (i.assetId ? [i.assetId] : [])),
  ];
  const assets = [];
  for (const id of ids) {
    const [row] = await db.select().from(asset).where(eq(asset.id, id));
    assets.push({
      id: row!.id,
      kind: row!.kind,
      bytes: row!.bytes,
      sha256: row!.sha256,
      mime: row!.mime,
      content: (await downloaded(s, id)).toString("base64"),
    });
  }
  return {
    channel: c,
    items: items.map((i) => ({ ...i, createdAt: undefined })),
    assets,
  };
}

const LOGO = Buffer.from("logo-png-bytes");
const SAMPLE_1 = Buffer.alloc(3000, 1);
const SAMPLE_2 = Buffer.alloc(700, 2);
const TRACK = Buffer.alloc(1500, 3);

/** A channel using every kind of reference: logo, clone voice (one sample shared, one its own), library items. */
async function fullChannel(s: Studio, slug: string): Promise<Channel> {
  const plain = await create(s, input(slug));
  const logo = await upload(s, "brand", LOGO, plain.id);
  const shared = await upload(s, "voice_sample", SAMPLE_1);
  const own = await upload(s, "voice_sample", SAMPLE_2, plain.id);
  const track = await upload(s, "brand", TRACK, plain.id);
  const res = await s.app.inject({
    method: "PUT",
    url: `/api/channels/${plain.id}`,
    payload: input(slug, {
      name: "Full channel",
      styleMd: "# STYLE.md\n- cut every 2 s\n",
      brandKit: { ...input(slug).brandKit, logoAssetId: logo },
      voice: {
        source: "clone",
        engine: "chatterbox",
        sampleAssetIds: [shared, own],
      },
      defaultModes: { script: "auto" },
    }),
  });
  expect(res.statusCode, res.body).toBe(200);
  const db = s.fresh.database.db;
  await db
    .update(asset)
    .set({ verifiedAt: new Date() })
    .where(eq(asset.id, track));
  await db.insert(libraryItem).values([
    {
      scope: "channel",
      channelId: plain.id,
      kind: "music",
      key: "intro-loop",
      version: 1,
      assetId: track,
      licence: "CC0",
      source: "https://example.org/intro-loop",
      meta: { bpm: 120 },
    },
    {
      scope: "channel",
      channelId: plain.id,
      kind: "prompt",
      key: "hook",
      version: 2,
      licence: "own",
      source: "owner",
    },
  ]);
  return Channel.parse(res.json());
}

describe("channel CRUD (FR-CH-1)", () => {
  test("create, read, update", async () => {
    const c = await create(a.fresh ? a : a, input("crud-one"));
    expect(c).toMatchObject({
      slug: "crud-one",
      archivedAt: null,
      avatar: null,
    });
    const got = await a.app.inject({
      method: "GET",
      url: `/api/channels/${c.id}`,
    });
    expect(got.json()).toEqual(c);
    const res = await a.app.inject({
      method: "PUT",
      url: `/api/channels/${c.id}`,
      payload: input("crud-one", {
        name: "Renamed",
        language: "fr",
        voice: { source: "library", engine: "kokoro", voice: "ff_siwis" },
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: c.id,
      name: "Renamed",
      language: "fr",
    });
  });

  test("refuses a taken slug, a slug change and invalid settings", async () => {
    await create(a, input("crud-two"));
    const dup = await a.app.inject({
      method: "POST",
      url: "/api/channels",
      payload: input("crud-two"),
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe("a channel with the slug crud-two exists");
    const c = await create(a, input("crud-three"));
    const moved = await a.app.inject({
      method: "PUT",
      url: `/api/channels/${c.id}`,
      payload: input("crud-other"),
    });
    expect(moved.statusCode).toBe(422);
    expect(moved.json().error).toBe("the slug of a channel cannot change");
    const bad = await a.app.inject({
      method: "POST",
      url: "/api/channels",
      payload: { ...input("crud-four"), ctaKeyword: "lowercase" },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toBe("invalid channel");
  });

  test("the topic brief (FR-TP-2): stored, empty when left out, at most 1,000 characters", async () => {
    const withBrief = await create(
      a,
      input("brief-one", { topicBrief: "Terminal tips for developers." }),
    );
    expect(withBrief.topicBrief).toBe("Terminal tips for developers.");
    const older: Partial<ChannelInput> = input("brief-two");
    delete older.topicBrief; // a client, or an archive, from before V11-01
    const without = await create(a, older as ChannelInput);
    expect(without.topicBrief).toBe("");
    const tooLong = await a.app.inject({
      method: "POST",
      url: "/api/channels",
      payload: input("brief-three", { topicBrief: "x".repeat(1001) }),
    });
    expect(tooLong.statusCode).toBe(422);
  });

  test("drawings per video (V12-29): two when left out, none to two", async () => {
    const older: Partial<ChannelInput> = input("drawings-one");
    delete older.drawingsPerVideo;
    const made = await create(a, older as ChannelInput);
    expect(made.drawingsPerVideo).toBe(2);
    const put = (drawingsPerVideo: number) =>
      a.app.inject({
        method: "PUT",
        url: `/api/channels/${made.id}`,
        payload: input("drawings-one", { drawingsPerVideo }),
      });
    expect((await put(0)).json()).toMatchObject({ drawingsPerVideo: 0 });
    expect((await put(3)).statusCode).toBe(422);
    expect((await put(1.5)).statusCode).toBe(422);
  });

  test("unknown and malformed ids answer 404", async () => {
    for (const url of [
      "/api/channels/00000000-0000-4000-8000-000000000000",
      "/api/channels/nope",
    ]) {
      const res = await a.app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
    }
  });

  test("archive and restore", async () => {
    const c = await create(a, input("crud-archive"));
    const archived = await a.app.inject({
      method: "POST",
      url: `/api/channels/${c.id}/archive`,
    });
    expect(archived.json().archivedAt).toEqual(expect.any(String));
    const list = await a.app.inject({ method: "GET", url: "/api/channels" });
    expect(list.json().map((x: Channel) => x.slug)).not.toContain(
      "crud-archive",
    );
    const restored = await a.app.inject({
      method: "POST",
      url: `/api/channels/${c.id}/restore`,
    });
    expect(restored.json().archivedAt).toBeNull();
  });

  test("the logo and voice samples must be uploaded assets of the right kind", async () => {
    const c = await create(a, input("crud-assets"));
    const logo = await upload(a, "brand", LOGO, c.id);
    const sample = await upload(a, "voice_sample", SAMPLE_2, c.id);
    const notUploaded = await upload(a, "brand", LOGO, c.id, false);
    const put = (over: Partial<ChannelInput>) =>
      a.app.inject({
        method: "PUT",
        url: `/api/channels/${c.id}`,
        payload: input("crud-assets", over),
      });
    const brand = input("crud-assets").brandKit;
    const cases: [Partial<ChannelInput>, number, string?][] = [
      [
        { brandKit: { ...brand, logoAssetId: sample } },
        422,
        "logoAssetId must be an uploaded brand asset",
      ],
      [
        {
          brandKit: {
            ...brand,
            logoAssetId: "00000000-0000-4000-8000-000000000000",
          },
        },
        422,
      ],
      [
        {
          voice: {
            source: "clone",
            engine: "chatterbox",
            sampleAssetIds: [logo],
          },
        },
        422,
        "sampleAssetIds must be uploaded voice_sample assets",
      ],
      [
        { brandKit: { ...brand, logoAssetId: notUploaded } },
        422,
        `asset ${notUploaded} was not uploaded`,
      ],
      [{ brandKit: { ...brand, logoAssetId: logo } }, 200],
    ];
    for (const [over, status, error] of cases) {
      const res = await put(over);
      expect(res.statusCode, res.body).toBe(status);
      if (error) expect(res.json().error).toBe(error);
    }
    const [row] = await a.fresh.database.db
      .select()
      .from(asset)
      .where(eq(asset.id, logo));
    expect(row!.verifiedAt).not.toBeNull();
  });

  test("delete: only archived channels without videos", async () => {
    const c = await create(a, input("crud-delete"));
    const live = await a.app.inject({
      method: "DELETE",
      url: `/api/channels/${c.id}`,
    });
    expect(live.statusCode).toBe(409);
    expect(live.json().error).toBe("archive the channel before deleting it");
    await a.app.inject({
      method: "POST",
      url: `/api/channels/${c.id}/archive`,
    });
    await a.fresh.database.db.insert(video).values({
      channelId: c.id,
      title: "v",
      topic: { type: "text", text: "git" },
    });
    const used = await a.app.inject({
      method: "DELETE",
      url: `/api/channels/${c.id}`,
    });
    expect(used.statusCode).toBe(409);
    expect(used.json().error).toBe("the channel has videos: keep it archived");
  });
});

describe("export → delete → import (FR-CH-2)", () => {
  test("gives an identical channel", async () => {
    const c = await fullChannel(a, "backup-me");
    const before = await snapshot(a, c.id);
    const archive = await exportOf(a, c.id);

    const res = await a.app.inject({
      method: "GET",
      url: `/api/channels/${c.id}/export`,
    });
    expect(res.headers["content-type"]).toBe("application/gzip");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="backup-me.media-channel.tar.gz"',
    );
    const file = join(tmp, "backup.tar.gz");
    writeFileSync(file, archive);
    expect(
      execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).split("\n")[0],
    ).toBe("manifest.json");

    await archiveAndDelete(a, c.id);
    expect(
      (await a.app.inject({ method: "GET", url: `/api/channels/${c.id}` }))
        .statusCode,
    ).toBe(404);
    // The channel's own objects are gone; the shared voice sample stays.
    const own = before.assets.find(
      (x) => x.content === SAMPLE_2.toString("base64"),
    )!;
    const ownRow = await a.fresh.database.db
      .select()
      .from(asset)
      .where(eq(asset.id, own.id));
    expect(ownRow).toEqual([]);

    const imported = await importInto(a, archive);
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json().id).toBe(c.id);
    expect(await snapshot(a, c.id)).toEqual(before);

    // A second export carries the same manifest (only the export time differs).
    const again = await exportOf(a, c.id);
    const manifest = (b: Buffer) => {
      const f = join(tmp, "m.tar.gz");
      writeFileSync(f, b);
      const m = ChannelExport.parse(
        JSON.parse(
          execFileSync("tar", ["-xzOf", f, "manifest.json"], {
            encoding: "utf8",
          }),
        ),
      );
      return { ...m, exportedAt: "" };
    };
    expect(manifest(again)).toEqual(manifest(archive));
  });

  test("restores into another Studio, with the same ids", async () => {
    const c = await fullChannel(a, "move-me");
    const before = await snapshot(a, c.id);
    const b = await studio();
    const imported = await importInto(b, await exportOf(a, c.id));
    expect(imported.statusCode, imported.body).toBe(201);
    expect(await snapshot(b, c.id)).toEqual(before);
  });

  test("a taken slug is a conflict", async () => {
    const c = await fullChannel(a, "twice");
    const res = await importInto(a, await exportOf(a, c.id));
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("a channel with the slug twice exists");
  });

  test("ids taken by other data get new ones, and references follow", async () => {
    const b = await studio();
    const c = await fullChannel(a, "clash");
    const archive = await exportOf(a, c.id);
    const before = await snapshot(a, c.id);
    // In Studio b, the channel id and the logo id already exist with other content.
    const db = b.fresh.database.db;
    await db.insert(channel).values({ ...input("other-owner"), id: c.id });
    await db.insert(asset).values({
      id: c.brandKit.logoAssetId!,
      kind: "brand",
      objectKey: "keep/other/x",
      ttlClass: "keep",
      bytes: 3,
      sha256: sha(Buffer.from("abc")),
      mime: "image/png",
    });
    const res = await importInto(b, archive);
    expect(res.statusCode, res.body).toBe(201);
    const restored = Channel.parse(res.json());
    expect(restored.id).not.toBe(c.id);
    expect(restored.brandKit.logoAssetId).not.toBe(c.brandKit.logoAssetId);
    const after = await snapshot(b, restored.id);
    expect(after.assets.map((x) => x.content)).toEqual(
      before.assets.map((x) => x.content),
    );
    expect(after.channel).toEqual({
      ...before.channel,
      id: restored.id,
      brandKit: {
        ...before.channel.brandKit,
        logoAssetId: restored.brandKit.logoAssetId,
      },
    });
  });

  test("a channel without assets exports and imports without object storage", async () => {
    const fresh = await freshDatabase();
    await runMigrations(fresh.database);
    const bare = buildServer({ db: fresh.database.db });
    try {
      const res = await bare.inject({
        method: "POST",
        url: "/api/channels",
        payload: input("bare"),
      });
      const c = Channel.parse(res.json());
      const archive = (
        await bare.inject({
          method: "GET",
          url: `/api/channels/${c.id}/export`,
        })
      ).rawPayload;
      await bare.inject({
        method: "POST",
        url: `/api/channels/${c.id}/archive`,
      });
      expect(
        (await bare.inject({ method: "DELETE", url: `/api/channels/${c.id}` }))
          .statusCode,
      ).toBe(204);
      const back = await bare.inject({
        method: "POST",
        url: "/api/channels/import",
        headers: { "content-type": "application/gzip" },
        payload: archive,
      });
      expect(back.statusCode, back.body).toBe(201);
      expect(back.json()).toEqual(c);
    } finally {
      await bare.close();
      await fresh.drop();
    }
  });

  test("the avatar (FR-AV-1, V11-02c): set from the settings, kept by export and import", async () => {
    const fresh = await freshDatabase();
    await runMigrations(fresh.database);
    const bare = buildServer({ db: fresh.database.db });
    const avatar = {
      seed: "presenter",
      look: generateLook("presenter", { accent: "#7ee787", fg: "#f5f7fa" }),
      presence: "scenes" as const,
    };
    try {
      const made = await bare.inject({
        method: "POST",
        url: "/api/channels",
        payload: input("with-avatar", { avatar }),
      });
      expect(made.statusCode, made.body).toBe(201);
      const c = Channel.parse(made.json());
      expect(c.avatar).toEqual(avatar);
      const head = {
        ...avatar,
        look: { ...avatar.look, framing: "head" as const },
      };
      const put = await bare.inject({
        method: "PUT",
        url: `/api/channels/${c.id}`,
        payload: input("with-avatar", { avatar: head }),
      });
      expect(put.json()).toMatchObject({ avatar: head });
      const bad = await bare.inject({
        method: "PUT",
        url: `/api/channels/${c.id}`,
        payload: input("with-avatar", {
          avatar: { ...avatar, seed: "" },
        }),
      });
      expect(bad.statusCode).toBe(422);
      const archive = (
        await bare.inject({
          method: "GET",
          url: `/api/channels/${c.id}/export`,
        })
      ).rawPayload;
      await bare.inject({
        method: "POST",
        url: `/api/channels/${c.id}/archive`,
      });
      await bare.inject({ method: "DELETE", url: `/api/channels/${c.id}` });
      const back = await bare.inject({
        method: "POST",
        url: "/api/channels/import",
        headers: { "content-type": "application/gzip" },
        payload: archive,
      });
      expect(back.statusCode, back.body).toBe(201);
      expect(back.json()).toMatchObject({ id: c.id, avatar: head });
    } finally {
      await bare.close();
      await fresh.drop();
    }
  });
});

describe("export refuses", () => {
  test("a channel whose objects are gone", async () => {
    const c = await fullChannel(a, "lost-object");
    const [row] = await a.fresh.database.db
      .select()
      .from(asset)
      .where(eq(asset.id, c.brandKit.logoAssetId!));
    await a.store.remove([row!.objectKey]);
    const res = await a.app.inject({
      method: "GET",
      url: `/api/channels/${c.id}/export`,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(`the object of asset ${row!.id} is missing`);
  });

  test("a channel pointing at deleted assets", async () => {
    const c = await create(a, input("dangling"));
    const ghost = "00000000-0000-4000-8000-00000000abcd";
    await a.fresh.database.db
      .update(channel)
      .set({
        voice: {
          source: "clone",
          engine: "chatterbox",
          sampleAssetIds: [ghost],
        },
      })
      .where(eq(channel.id, c.id));
    const res = await a.app.inject({
      method: "GET",
      url: `/api/channels/${c.id}/export`,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain(ghost);
  });
});

describe("import refuses, and leaves nothing behind", () => {
  let good: ChannelExport;
  let goodAssets: Map<string, Buffer>;
  beforeAll(async () => {
    const c = await fullChannel(a, "template");
    const svc = new ChannelService(a.fresh.database.db);
    good = (await svc.manifest(c.id)).manifest;
    good = {
      ...good,
      channel: {
        ...good.channel,
        slug: "imported-x",
        id: "00000000-0000-4000-8000-0000000000ff",
      },
    };
    goodAssets = new Map();
    for (const x of good.assets)
      goodAssets.set(x.id, await downloaded(a, x.id));
    // Drop the template, so every asset of the archive must be uploaded again.
    const db = a.fresh.database.db;
    await db.delete(libraryItem).where(eq(libraryItem.channelId, c.id));
    await db.delete(channel).where(eq(channel.id, c.id));
    await db.delete(asset).where(
      inArray(
        asset.id,
        good.assets.map((x) => x.id),
      ),
    );
  });

  const pack = async (files: TarFile[]) => {
    const chunks: Buffer[] = [];
    for await (const c of writeTar(files)) chunks.push(Buffer.from(c));
    return gzipSync(Buffer.concat(chunks));
  };
  const json = (m: unknown): TarFile => {
    const body = Buffer.from(JSON.stringify(m));
    return { name: "manifest.json", size: body.length, body };
  };
  const files = (
    m: ChannelExport,
    over: Record<string, Buffer> = {},
  ): TarFile[] =>
    m.assets.map((x) => {
      const body = over[x.id] ?? goodAssets.get(x.id)!;
      return { name: `assets/${x.id}`, size: body.length, body };
    });
  const fails = async (
    archive: Buffer,
    status: number,
    error: string | RegExp,
    type?: string,
  ) => {
    const res = await importInto(a, archive, type);
    expect(res.statusCode, res.body).toBe(status);
    expect(res.json().error).toMatch(error);
    const left = await a.fresh.database.db
      .select()
      .from(channel)
      .where(eq(channel.slug, "imported-x"));
    expect(left).toEqual([]);
  };

  test("a valid archive works (the baseline for the cases below)", async () => {
    const res = await importInto(a, await pack([json(good), ...files(good)]));
    expect(res.statusCode, res.body).toBe(201);
    await archiveAndDelete(a, res.json().id);
  });

  test("the wrong content type, not gzip, not tar", async () => {
    await fails(
      await pack([json(good)]),
      422,
      /send the archive as application\/gzip/,
      "text/plain",
    );
    await fails(
      Buffer.from("plain text"),
      422,
      "not a channel archive: not gzip data, or cut short",
    );
    await fails(
      gzipSync(Buffer.alloc(1024, 65)),
      422,
      /not a channel archive: not a tar archive/,
    );
    const whole = await pack([json(good), ...files(good)]);
    await fails(
      whole.subarray(0, whole.length - 30),
      422,
      /not gzip data, or cut short|ends/,
    );
  });

  test("a manifest that is missing, not first, not JSON or invalid", async () => {
    await fails(
      await pack(files(good)),
      422,
      "not a channel archive: manifest.json must come first",
    );
    await fails(
      gzipSync(Buffer.alloc(1024)),
      422,
      "not a channel archive: manifest.json must come first",
    );
    const notJson = Buffer.from("{oops");
    await fails(
      await pack([
        { name: "manifest.json", size: notJson.length, body: notJson },
      ]),
      422,
      "not a channel archive: manifest.json is not JSON",
    );
    await fails(
      await pack([json({ ...good, format: "zip" })]),
      422,
      "invalid channel archive",
    );
    expect(CHANNEL_EXPORT_FORMAT).toBe("media-channel-export");
  });

  test("assets that are listed twice, missing, unexpected, altered or short-lived", async () => {
    const dup = { ...good, assets: [...good.assets, good.assets[0]!] };
    await fails(
      await pack([json(dup), ...files(good)]),
      422,
      "the archive lists an asset twice",
    );
    const unlisted = { ...good, assets: good.assets.slice(1) };
    await fails(
      await pack([json(unlisted)]),
      422,
      /the archive misses the asset/,
    );
    await fails(
      await pack([json(good), ...files(good).slice(1)]),
      422,
      /the archive misses assets\//,
    );
    const extra = {
      name: "assets/../../etc/passwd",
      size: 1,
      body: Buffer.from("x"),
    };
    await fails(
      await pack([json(good), ...files(good), extra]),
      422,
      "unexpected file in the archive: assets/../../etc/passwd",
    );
    const twice = files(good);
    await fails(
      await pack([json(good), ...twice, twice[0]!]),
      422,
      /unexpected file in the archive/,
    );
    const first = good.assets[0]!;
    await fails(
      await pack([
        json(good),
        ...files(good, { [first.id]: Buffer.alloc(first.bytes, 9) }),
      ]),
      422,
      `assets/${first.id} does not match the manifest`,
    );
    const temp = {
      ...good,
      assets: good.assets.map((x, i) =>
        i === 0 ? { ...x, kind: "final" as const } : x,
      ),
    };
    await fails(
      await pack([json(temp), ...files(good)]),
      422,
      "a final asset cannot be restored",
    );
  });

  test("objects uploaded before a failure are removed", async () => {
    const last = good.assets.at(-1)!;
    const before = await a.fresh.database.db
      .select({ id: asset.id })
      .from(asset);
    await fails(
      await pack([
        json(good),
        ...files(good, { [last.id]: Buffer.alloc(last.bytes, 9) }),
      ]),
      422,
      /does not match the manifest/,
    );
    const after = await a.fresh.database.db
      .select({ id: asset.id })
      .from(asset);
    expect(after.length).toBe(before.length);
    for (const x of good.assets.slice(0, -1))
      expect(await a.store.size(`keep/imported-x/${x.id}`)).toBeUndefined();
  });
});

describe("without object storage", () => {
  test("asset-bearing operations answer 503", async () => {
    const c = await fullChannel(a, "no-store");
    const bare = buildServer({ db: a.fresh.database.db });
    try {
      const put = await bare.inject({
        method: "PUT",
        url: `/api/channels/${c.id}`,
        payload: {
          ...c,
          id: undefined,
          archivedAt: undefined,
          voiceVersionId: undefined,
        },
      });
      expect(put.statusCode).toBe(503);
      const exp = await bare.inject({
        method: "GET",
        url: `/api/channels/${c.id}/export`,
      });
      expect(exp.statusCode).toBe(503);
      await bare.inject({
        method: "POST",
        url: `/api/channels/${c.id}/archive`,
      });
      const del = await bare.inject({
        method: "DELETE",
        url: `/api/channels/${c.id}`,
      });
      expect(del.statusCode).toBe(503);
      const imp = await bare.inject({
        method: "POST",
        url: "/api/channels/import",
        headers: { "content-type": "application/gzip" },
        payload: await exportOf(a, c.id).then(async (x) => {
          await archiveAndDelete(a, c.id);
          return x;
        }),
      });
      expect(imp.statusCode).toBe(503);
    } finally {
      await bare.close();
    }
    expect(
      (await buildServer().inject({ method: "GET", url: "/api/channels/x" }))
        .statusCode,
    ).toBe(404);
  });

  test("without a database every channel route answers 503", async () => {
    const bare = buildServer();
    const res = await bare.inject({
      method: "POST",
      url: "/api/channels",
      payload: input("x"),
    });
    expect(res.statusCode).toBe(503);
    await bare.close();
  });
});
