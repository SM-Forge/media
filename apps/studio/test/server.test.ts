import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, test } from "vitest";
import { buildServer, type AuthHook } from "../src/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("V12-75: Studio server shutdown", () => {
  test("closes unused sockets immediately, including one accepted during preClose", async () => {
    const app = buildServer();
    const openSocket = () => {
      const socket = connect(address.port, address.address);
      socket.setTimeout(1_500, () => socket.destroy());
      return socket;
    };
    let lateClosed: ReturnType<typeof once> | undefined;
    app.addHook("preClose", async () => {
      const late = openSocket();
      lateClosed = once(late, "close");
      await once(app.server, "connection");
    });
    await app.listen({ port: 0 });
    const address = app.server.address() as AddressInfo;
    const accepted = once(app.server, "connection");
    const earlyClosed = once(openSocket(), "close");
    await accepted;

    const started = performance.now();
    await app.close();
    await earlyClosed;
    expect(lateClosed).toBeDefined();
    await lateClosed;
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("lets an in-flight response finish and closes its keep-alive socket", async () => {
    const app = buildServer();
    const body = new PassThrough();
    app.get("/stream", async () => body);
    const draining = deferred();
    app.addHook("preClose", async () => draining.resolve());
    const url = await app.listen({ port: 0 });

    body.write("first ");
    const response = await fetch(`${url}/stream`);
    const closed = app.close();
    await draining.promise;
    body.end("last");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("first last");
    const started = performance.now();
    await closed;
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("cuts a response still pending at the two-second shutdown deadline", async () => {
    const entered = deferred();
    const pending = deferred();
    const app = buildServer({
      ping: () => {
        entered.resolve();
        return pending.promise;
      },
    });
    const url = await app.listen({ port: 0 });
    const interrupted = expect(fetch(`${url}/ready`)).rejects.toThrow();
    await entered.promise;

    const started = performance.now();
    await app.close();
    const elapsed = performance.now() - started;
    await interrupted;
    pending.resolve();
    expect(elapsed).toBeGreaterThanOrEqual(1_900);
    expect(elapsed).toBeLessThan(3_500);
  });
});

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
