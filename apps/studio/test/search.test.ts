import {
  fold,
  SearchResults,
  SystemInfo,
  VideoList,
  type TrendScanInput,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { asset, step, trendScan, trendTopic } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { seedCatalog } from "./helpers/catalog.js";
import { freshDatabase } from "./helpers/db.js";
import { freshStore } from "./helpers/storage.js";

// V12-08a: search in the content (FR-UI-6), and what the lists and the
// Settings page read.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let app: FastifyInstance;
let seed: Awaited<ReturnType<typeof seedCatalog>>;

const script = (...lines: string[]) => ({
  hooks: [
    { text: "One", why: "w" },
    { text: "Two", why: "w" },
  ],
  chosenHook: 0,
  rationale: "r",
  sections: lines.map((text, i) => ({
    kind: i === 0 ? "hook" : "point",
    text,
  })),
});
const topic = (title: string, score: number, rank = 1) => ({
  rank,
  title,
  url: "https://example.org/a",
  source: { type: "hacker_news" as const },
  signal: "10 points",
  score,
  why: "Fits the terminal crowd.",
  angle: "Show the layout file.",
  keys: [title],
});

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const { db } = fresh.database;
  seed = await seedCatalog(db);
  const [rebase, francais] = seed.videos;
  await db.insert(step).values([
    { videoId: rebase!.id, kind: "topic", version: 1, status: "approved" },
    {
      videoId: rebase!.id,
      kind: "script",
      version: 1,
      status: "approved",
      output: script("The old opening line"),
    },
    {
      videoId: rebase!.id,
      kind: "script",
      version: 2,
      status: "waiting_owner",
      output: script("Stop merging blindly", "Rebase keeps 100% of history"),
    },
    {
      videoId: francais!.id,
      kind: "script",
      version: 1,
      status: "approved",
      output: script("L’été, on nettoie l’historique"),
    },
    {
      videoId: francais!.id,
      kind: "voice",
      version: 1,
      status: "approved",
      output: { durationMs: 41_000 },
    },
    // Still written: it has no lines yet.
    {
      videoId: seed.videos[3]!.id,
      kind: "script",
      version: 1,
      status: "running",
    },
  ]);
  const scan = async (createdAt: string) =>
    (
      await db
        .insert(trendScan)
        .values({
          channelId: seed.devShorts.id,
          date: createdAt.slice(0, 10),
          status: "done",
          input: {} as TrendScanInput,
          createdAt: new Date(createdAt),
        })
        .returning()
    )[0]!.id;
  const old = await scan("2026-12-20T05:30:00Z");
  const latest = await scan("2026-12-21T05:30:00Z");
  const of = (scanId: string) => ({ scanId, channelId: seed.devShorts.id });
  await db.insert(trendTopic).values([
    { ...topic("Zellij last week", 90), ...of(old) },
    {
      ...topic("Zellij long ago", 99, 3),
      ...of(old),
      createdAt: new Date("2020-01-01"),
    },
    { ...topic("Zellij layouts", 70), ...of(latest) },
    { ...topic("Zellij plugins", 80, 2), ...of(latest) },
  ]);
  app = buildServer({ db, assets: new AssetService(db, store) });
}, 60_000);
afterAll(async () => {
  await app?.close();
  store?.destroy();
  await fresh?.drop();
});

const get = async (url: string) => (await app.inject(url)).json();
const search = async (q: string) =>
  SearchResults.parse(await get(`/api/search?q=${encodeURIComponent(q)}`));

describe("GET /api/search", () => {
  test("finds titles and topics, whatever the case, the accents and the order", async () => {
    const titles = async (q: string) =>
      (await search(q)).videos.map((v) => v.title);
    expect(await titles("REBASE git")).toEqual([
      "Smoke",
      "Git bisect",
      "Git en français",
      "Git rebase",
    ]);
    expect(await titles("francais")).toEqual(["Git en français"]);
    expect(await titles("FRANÇAIS")).toEqual(["Git en français"]);
    expect(await titles("nothing here")).toEqual([]);
  });

  test("finds the lines of the latest script only, with their place", async () => {
    expect((await search("keeps history")).lines).toEqual([
      {
        videoId: seed.videos[0]!.id,
        channelId: seed.devShorts.id,
        videoTitle: "Git rebase",
        index: 1,
        kind: "point",
        text: "Rebase keeps 100% of history",
      },
    ]);
    expect((await search("old opening")).lines).toEqual([]);
    expect((await search("l'ete")).lines.map((l) => l.text)).toEqual([
      "L’été, on nettoie l’historique",
    ]);
  });

  test("a sign with a meaning in the database is only a sign", async () => {
    expect((await search("100%")).lines).toHaveLength(1);
    expect((await search("%%")).lines).toEqual([]);
    expect((await search("__")).videos).toEqual([]);
    expect((await search("\\\\")).videos).toEqual([]);
  });

  test("finds every retained topic, of earlier searches too, by its why and angle as well", async () => {
    const titles = async (q: string) =>
      (await search(q)).topics.map((t) => t.title);
    expect(await titles("zellij")).toEqual([
      "Zellij last week",
      "Zellij plugins",
      "Zellij layouts",
    ]);
    expect(await titles("layout file crowd")).toHaveLength(3);
  });

  test("refuses a query that is too short or unknown", async () => {
    for (const url of ["/api/search", "/api/search?q=%20a", "/api/search?x=1"])
      expect((await app.inject(url)).statusCode, url).toBe(422);
  });

  test("fold is what the database does", () => {
    expect(fold("L’Été À Noël: ÇA")).toBe("l'ete a noel: ca");
  });
});

describe("GET /api/videos", () => {
  test("says where each step is, the length, and the cover while it exists", async () => {
    const { db } = fresh.database;
    const francais = seed.videos[1]!.id;
    const [cover] = await db
      .insert(asset)
      .values({
        kind: "publish_pack",
        objectKey: "ttl-60d/chaine-fr/cover",
        ttlClass: "60d",
        bytes: 1000,
        sha256: "a".repeat(64),
        mime: "image/png",
        verifiedAt: new Date(),
      })
      .returning();
    await db.insert(step).values({
      videoId: francais,
      kind: "publish_pack",
      version: 1,
      status: "approved",
      output: { coverAssetId: cover!.id },
    });
    const list = async () => VideoList.parse(await get("/api/videos"));
    const row = async (id: string) => (await list()).find((v) => v.id === id)!;
    expect(await row(francais)).toMatchObject({
      durationMs: 41_000,
      coverAssetId: cover!.id,
      steps: [
        { kind: "script", status: "approved" },
        { kind: "voice", status: "approved" },
        { kind: "publish_pack", status: "approved" },
      ],
    });
    expect(await row(seed.videos[0]!.id)).toMatchObject({
      durationMs: null,
      coverAssetId: null,
      step: { kind: "script", version: 2, status: "waiting_owner" },
      steps: [
        { kind: "topic", status: "approved" },
        { kind: "script", status: "waiting_owner" },
      ],
    });
    await db.insert(step).values({
      videoId: francais,
      kind: "final",
      version: 1,
      status: "approved",
      output: { durationMs: 41_500 },
    });
    await db.delete(asset).where(eq(asset.id, cover!.id));
    expect(await row(francais)).toMatchObject({
      durationMs: 41_500,
      coverAssetId: null,
    });
  });
});

describe("GET /api/system", () => {
  test("says what is stored, per class, and whether Telegram is set up", async () => {
    const { db } = fresh.database;
    const file = (
      n: number,
      ttlClass: "keep" | "14d",
      verifiedAt: Date | null,
    ) => ({
      kind: "library" as const,
      objectKey: `${ttlClass}/${n}`,
      ttlClass,
      bytes: n,
      sha256: "b".repeat(64),
      mime: "audio/mpeg",
      verifiedAt,
    });
    await db
      .insert(asset)
      .values([
        file(300, "keep", new Date()),
        file(200, "keep", new Date()),
        file(70, "14d", new Date()),
        file(9, "14d", null),
      ]);
    const info = SystemInfo.parse(await get("/api/system"));
    expect(info.telegram).toBe(false);
    expect(info.storage).toEqual({
      bytes: { keep: 500, "14d": 70, "60d": 0 },
      limitBytes: 10_000_000_000,
      alertBytes: 8_000_000_000,
    });
  });

  test("without object storage there is nothing to count", async () => {
    const bare = buildServer({ telegram: true });
    expect((await bare.inject("/api/system")).json()).toEqual({
      telegram: true,
      storage: null,
    });
    await bare.close();
  });
});
