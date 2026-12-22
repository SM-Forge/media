import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { checkStorage, lifecycleProblems } from "../src/storage/check.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshStore } from "./helpers/storage.js";

// V1-28 (TRD §9): the check the owner runs on R2 `media-dev` at the end of
// v1, proven here on MinIO: upload → verify → download through presigned
// URLs, CORS from the Studio's origin, and the TTL lifecycle rules.

const ORIGIN = "http://localhost:8080";
let store: ObjectStore;
beforeAll(async () => {
  store = await freshStore();
}, 60_000);
afterAll(() => store?.destroy());

/** Records the presigned URLs used, and can rewrite responses. */
function spy(
  rewrite: (req: Request, res: Response) => Response = (_q, r) => r,
) {
  const urls: { method: string; url: string }[] = [];
  const impl: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    urls.push({ method: req.method, url: req.url });
    return rewrite(req, await fetch(req));
  };
  return { impl, urls };
}

describe("checkStorage", () => {
  test("a configured bucket passes, and the test object is deleted", async () => {
    const { impl, urls } = spy();
    const report = await checkStorage(store, ORIGIN, impl);
    expect(report).toEqual({
      ok: true,
      bucket: store.config.bucket,
      roundTrip: "ok",
      cors: "ok",
      lifecycle: "ok",
    });
    expect(urls.map((u) => u.method)).toEqual(["OPTIONS", "PUT", "GET"]);
    const key = decodeURIComponent(
      new URL(urls[1]!.url).pathname.split(`/${store.config.bucket}/`)[1]!,
    );
    expect(key).toMatch(/^ttl-14d\/_storage-check\/[0-9a-f-]+\.txt$/);
    expect(await store.size(key)).toBeUndefined();
  });

  test("a refused preflight is a CORS problem", async () => {
    const { impl } = spy((req, res) =>
      req.method === "OPTIONS" ? new Response(null, { status: 403 }) : res,
    );
    const report = await checkStorage(store, ORIGIN, impl);
    expect(report.ok).toBe(false);
    expect(report.roundTrip).toBe("ok");
    expect(report.cors).toBe(
      `the upload preflight from ${ORIGIN} is refused (HTTP 403)`,
    );
  });

  test("a download without the CORS header is a CORS problem", async () => {
    const { impl } = spy((req, res) =>
      req.method === "GET" ? new Response(res.body, { status: 200 }) : res,
    );
    const report = await checkStorage(store, ORIGIN, impl);
    expect(report.cors).toBe(
      `downloads are not readable from ${ORIGIN} (no CORS header)`,
    );
  });

  test("a failed upload or a changed download fails the round trip", async () => {
    const refused = spy((req, res) =>
      req.method === "PUT" ? new Response(null, { status: 403 }) : res,
    );
    expect((await checkStorage(store, ORIGIN, refused.impl)).roundTrip).toBe(
      "upload: HTTP 403",
    );
    const changed = spy((req, res) =>
      req.method === "GET"
        ? new Response("other", { status: 200, headers: res.headers })
        : res,
    );
    expect((await checkStorage(store, ORIGIN, changed.impl)).roundTrip).toBe(
      "download: the bytes differ",
    );
    const missing = spy((req, res) =>
      req.method === "GET" ? new Response(null, { status: 404 }) : res,
    );
    expect((await checkStorage(store, ORIGIN, missing.impl)).roundTrip).toBe(
      "download: HTTP 404",
    );
  });

  test("rules a scoped token cannot read are a warning; wrong rules fail", async () => {
    const scoped = Object.assign(Object.create(store) as ObjectStore, {
      lifecycle: async () => "unreadable" as const,
    });
    expect(await checkStorage(scoped, ORIGIN)).toMatchObject({
      ok: true,
      lifecycle: "unreadable",
    });
    const none = Object.assign(Object.create(store) as ObjectStore, {
      lifecycle: async () => [],
    });
    expect(await checkStorage(none, ORIGIN)).toMatchObject({
      ok: false,
      lifecycle: [
        "no enabled rule deletes ttl-14d/",
        "no enabled rule deletes ttl-60d/",
      ],
    });
  });
});

describe("lifecycleProblems (TRD §9)", () => {
  const good = [
    { prefix: "ttl-14d/", enabled: true, days: 14 },
    { prefix: "ttl-60d/", enabled: true, days: 60 },
  ];
  test("the two TTL rules, and nothing else, pass", () => {
    expect(lifecycleProblems(good)).toEqual([]);
    // A rule that deletes nothing (e.g. R2's multipart abort rule) is fine.
    expect(
      lifecycleProblems([
        ...good,
        { prefix: "", enabled: true, days: undefined },
      ]),
    ).toEqual([]);
  });
  test("a wrong number of days, a disabled rule, or a rule reaching keep/", () => {
    expect(
      lifecycleProblems([
        { prefix: "ttl-14d/", enabled: true, days: 30 },
        { prefix: "ttl-60d/", enabled: false, days: 60 },
        { prefix: "", enabled: true, days: 90 },
      ]),
    ).toEqual([
      "ttl-14d/ expires after 30 days, not 14",
      "no enabled rule deletes ttl-60d/",
      'a rule on "" would delete keep/ objects after 90 days',
    ]);
    expect(
      lifecycleProblems([...good, { prefix: "keep/", enabled: true, days: 1 }]),
    ).toEqual(['a rule on "keep/" would delete keep/ objects after 1 days']);
  });
});
