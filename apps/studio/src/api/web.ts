import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

interface WebFile {
  body: Buffer;
  type: string;
  immutable: boolean;
}

/** Reads every file of the Vite build once, keyed by its URL path. Unknown paths never touch the disk. */
export function loadWebFiles(dir: string): Map<string, WebFile> {
  const files = new Map<string, WebFile>();
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      const url = "/" + relative(dir, path).split(sep).join("/");
      files.set(url, {
        body: readFileSync(path),
        type: TYPES[extname(name)] ?? "application/octet-stream",
        // Vite puts content-hashed bundles in assets/: safe to cache for good.
        immutable: url.startsWith("/assets/"),
      });
    }
  };
  walk(dir);
  return files;
}

/**
 * Serves the web app (TRD §2: one container for the API and the web assets).
 * Any other GET that is not an API or probe path gets index.html, so the
 * router can handle deep links such as /videos?channel=…. A path that names a
 * file (/favicon.png) is no page: without that file it is a 404.
 */
export function registerWebRoutes(app: FastifyInstance, dir: string): void {
  if (!existsSync(join(dir, "index.html")))
    throw new Error(`no web build in ${dir} (run npm run build)`);
  const files = loadWebFiles(dir);
  const index = files.get("/index.html") as WebFile;

  app.get("/*", async (request, reply) => {
    const path = request.url.split("?")[0] as string;
    if (path === "/api" || path.startsWith("/api/"))
      return reply.code(404).send({ error: "not found" });
    const page = !path.startsWith("/assets/") && !/\.\w+$/.test(path);
    const file = files.get(path) ?? (page ? index : undefined);
    if (!file) return reply.code(404).send({ error: "not found" });
    return reply
      .header("content-type", file.type)
      .header(
        "cache-control",
        file.immutable ? "public, max-age=31536000, immutable" : "no-cache",
      )
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer")
      .send(file.body);
  });
}
