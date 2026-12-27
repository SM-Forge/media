import { ChannelList, VideoList } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedCatalog } from "./helpers/catalog.js";
import { freshDatabase } from "./helpers/db.js";

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let seed: Awaited<ReturnType<typeof seedCatalog>>;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  seed = await seedCatalog(fresh.database.db);
  app = buildServer({ db: fresh.database.db });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});

describe("GET /api/channels", () => {
  test("lists live channels by name, in the shared schema's shape", async () => {
    const res = await app.inject({ method: "GET", url: "/api/channels" });
    expect(res.statusCode).toBe(200);
    const body = ChannelList.parse(res.json());
    expect(body.map((c) => c.slug)).toEqual(["chaine-fr", "dev-shorts"]);
    expect(body[0]).toEqual({
      id: seed.chaine.id,
      slug: "chaine-fr",
      name: "Chaîne FR",
      language: "fr",
      platforms: ["youtube_shorts"],
      ctaKeyword: seed.chaine.ctaKeyword,
      archivedAt: null,
      deletingAt: null,
      voiceVersionId: null,
      agentOrder: seed.chaine.agentOrder,
      styleToReview: false,
      sample: false,
      palette: seed.chaine.brandKit.palette,
    });
  });

  test("includes archived channels on request", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/channels?archived=true",
    });
    const body = ChannelList.parse(res.json());
    expect(body.map((c) => c.slug)).toEqual([
      "chaine-fr",
      "dev-shorts",
      "smoke-test",
    ]);
    expect(body[2]!.archivedAt).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("GET /api/videos", () => {
  test("lists every video, newest first", async () => {
    const res = await app.inject({ method: "GET", url: "/api/videos" });
    expect(res.statusCode).toBe(200);
    const body = VideoList.parse(res.json());
    expect(body.map((v) => v.title)).toEqual([
      "Smoke",
      "Git bisect",
      "Git en français",
      "Git rebase",
    ]);
    expect(body[1]).toMatchObject({
      channelId: seed.devShorts.id,
      status: "rejected",
      createdAt: "2026-12-20T10:03:00.000Z",
      topic: { type: "text", text: "Git rebase in 60 seconds" },
    });
  });

  test("filters by channel", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/videos?channelId=${seed.devShorts.id}`,
    });
    expect(VideoList.parse(res.json()).map((v) => v.title)).toEqual([
      "Git bisect",
      "Git rebase",
    ]);
  });

  test("rejects a malformed query", async () => {
    for (const url of ["/api/videos?channelId=nope", "/api/videos?page=2"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(422);
      expect(res.json().error).toBe("invalid query");
    }
  });
});

test("the lists answer 503 when the Studio runs without a database", async () => {
  const bare = buildServer();
  for (const url of ["/api/channels", "/api/videos"]) {
    const res = await bare.inject({ method: "GET", url });
    expect(res.statusCode, url).toBe(503);
    expect(res.json()).toEqual({ error: "the database is not configured" });
  }
  await bare.close();
});
