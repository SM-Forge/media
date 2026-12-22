import { describe, expect, test } from "vitest";
import { buildServer, type AuthHook } from "../src/index.js";

describe("probes", () => {
  test("/health answers without a database", async () => {
    const r = await buildServer().inject("/health");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "ok" });
  });

  test("/ready reports the database", async () => {
    expect((await buildServer().inject("/ready")).json()).toEqual({
      status: "ok",
      db: "absent",
    });
    expect(
      (await buildServer({ ping: async () => {} }).inject("/ready")).json(),
    ).toEqual({ status: "ok", db: "ok" });
    const down = await buildServer({
      ping: () => Promise.reject(new Error("down")),
    }).inject("/ready");
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ status: "unavailable", db: "error" });
  });

  test("/metrics counts requests in the Prometheus text format", async () => {
    const app = buildServer();
    await app.inject("/health");
    const r = await app.inject("/metrics");
    expect(r.headers["content-type"]).toMatch(/^text\/plain/);
    expect(r.body).toMatch(/^http_requests_total 2$/m);
  });

  test("unknown paths are 404 with the JSON logger on", async () => {
    expect(
      (await buildServer({ logLevel: "silent" }).inject("/nope")).statusCode,
    ).toBe(404);
  });
});

describe("NFR-6: one auth hook covers every /api route", () => {
  const deny: AuthHook = async (_req, reply) => {
    await reply.code(401).send({ error: "unauthorized" });
  };

  test("a denying hook answers 401 on every registered /api route, and the probes stay open", async () => {
    const app = buildServer({ auth: deny });
    await app.ready();
    expect(app.apiRoutes.length).toBeGreaterThan(0);
    for (const route of app.apiRoutes) {
      const url = route.url.replace(/:\w+/g, "x").replace("*", "x");
      const res = await app.inject({ method: route.method as "GET", url });
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(401);
    }
    expect((await app.inject("/api/unknown?x=1")).statusCode).toBe(401);
    expect((await app.inject("/health")).statusCode).toBe(200);
    expect((await app.inject("/apiary")).statusCode).toBe(404);
  });

  test("the default hook lets requests through (no login in v1)", async () => {
    expect((await buildServer().inject("/api")).json()).toEqual({
      service: "media-studio",
    });
  });
});

describe("error mapping", () => {
  test("malformed JSON is a 400; an unexpected error is a 500 without details", async () => {
    const app = buildServer();
    app.get("/api/boom", async () => {
      throw new Error("secret detail");
    });
    const bad = await app.inject({
      method: "POST",
      url: "/api/assets",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(bad.statusCode).toBe(400);
    const boom = await app.inject("/api/boom");
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ error: "internal error" });
  });
});
