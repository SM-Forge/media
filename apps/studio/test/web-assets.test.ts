import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from "@media/schema";
import { buildServer } from "../src/index.js";
import { loadWebFiles } from "../src/api/web.js";

const INDEX = "<!doctype html><title>Media Studio</title>";
let dir: string;
let app: FastifyInstance;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "media-web-"));
  mkdirSync(join(dir, "assets", "fonts"), { recursive: true });
  writeFileSync(join(dir, "index.html"), INDEX);
  writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(dir, "assets", "fonts", "inter.woff2"), "font");
  writeFileSync(join(dir, "robots.txt"), "User-agent: *\nDisallow: /\n");
  writeFileSync(join(dir, "data.bin"), "bytes");
  app = buildServer({ webDir: dir });
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the web app", () => {
  test("is served at / and for any page path, so deep links work", async () => {
    for (const url of ["/", "/channels", "/videos?channel=abc", "/a/b"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toBe(INDEX);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["cache-control"]).toBe("no-cache");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
    }
  });

  test("serves hashed bundles with a long cache, other files without", async () => {
    const js = await app.inject({ url: "/assets/index-abc123.js" });
    expect(js.statusCode).toBe(200);
    expect(js.body).toBe("console.log(1)");
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(js.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    const font = await app.inject({ url: "/assets/fonts/inter.woff2" });
    expect(font.headers["content-type"]).toBe("font/woff2");
    const robots = await app.inject({ url: "/robots.txt" });
    expect(robots.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(robots.headers["cache-control"]).toBe("no-cache");
    const other = await app.inject({ url: "/data.bin" });
    expect(other.headers["content-type"]).toBe("application/octet-stream");
  });

  test("answers 404 for a missing bundle and an unknown API path, never index.html", async () => {
    for (const url of ["/assets/gone.js", "/api/nope", "/api/channels/x/y"]) {
      const res = await app.inject({ url });
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toEqual({ error: "not found" });
    }
  });

  test("a file that does not exist is a 404, not a page", async () => {
    for (const url of ["/favicon.png", "/.env", "/wp-login.php?a=b"])
      expect((await app.inject({ url })).statusCode, url).toBe(404);
  });

  test("every answer keeps the Studio out of search engines", async () => {
    for (const url of ["/", "/videos", "/data.bin", "/health", "/api/nope"])
      expect((await app.inject({ url })).headers["x-robots-tag"], url).toBe(
        "noindex, nofollow",
      );
  });

  test("never reads outside the build folder", async () => {
    for (const url of [
      "/../package.json",
      "/assets/../../etc/passwd",
      "/%2e%2e/%2e%2e/etc/passwd",
    ]) {
      const res = await app.inject({ url });
      expect([200, 404], url).toContain(res.statusCode);
      if (res.statusCode === 200) expect(res.body).toBe(INDEX);
    }
  });

  test("leaves the API and the probes alone", async () => {
    expect((await app.inject({ url: "/health" })).json()).toEqual({
      status: "ok",
    });
    expect((await app.inject({ url: "/api" })).statusCode).toBe(200);
  });

  test("keys files by URL path", () => {
    expect([...loadWebFiles(dir).keys()].sort()).toEqual([
      "/assets/fonts/inter.woff2",
      "/assets/index-abc123.js",
      "/data.bin",
      "/index.html",
      "/robots.txt",
    ]);
  });
});

test("the build has the icons, the manifest and the texts a browser asks for", async () => {
  const out = mkdtempSync(join(tmpdir(), "media-web-build-"));
  try {
    await build({
      root: join(import.meta.dirname, ".."),
      logLevel: "silent",
      build: { outDir: out, minify: false },
    });
    const files = loadWebFiles(out);
    const html = files.get("/index.html")!.body.toString();
    expect(html).not.toContain("%");
    expect(html).toContain(`<title>${PRODUCT_NAME}</title>`);
    expect(html).toContain(PRODUCT_DESCRIPTION);
    const linked = [...html.matchAll(/<link [^>]*href="([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    expect(linked).toContain("/favicon.svg");
    expect(linked).toContain("/site.webmanifest");
    for (const path of [...linked, "/favicon.ico", "/robots.txt"])
      expect(files.has(path), path).toBe(true);
    const manifest = files.get("/site.webmanifest")!;
    expect(manifest.type).toBe("application/manifest+json; charset=utf-8");
    const { name, icons } = JSON.parse(manifest.body.toString()) as {
      name: string;
      icons: { src: string }[];
    };
    expect(name).toBe(PRODUCT_NAME);
    expect(icons).toHaveLength(4);
    for (const { src } of icons) expect(files.has(src), src).toBe(true);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);

test("a web folder without a build is a startup error", () => {
  const empty = mkdtempSync(join(tmpdir(), "media-web-"));
  try {
    expect(() => buildServer({ webDir: empty })).toThrow(/no web build/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
