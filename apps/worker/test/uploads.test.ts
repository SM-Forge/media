import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { UploadClaim } from "@media/schema";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { StudioClient } from "../src/index.js";
import { Uploads } from "../src/uploads.js";

// PRD FR-PO-6: the film goes to the address of a platform, from where it was
// cut, and never when nobody wants it. A real server plays both ends.

const FILM = Buffer.from(Array.from({ length: 50_000 }, (_, i) => i % 251));
const SECRET = "upload-place";
let server: Server;
let base: string;
/** What the platform has got. */
let got: Buffer;
let puts: string[];
/** What it does with the next bytes: cuts after so many, or answers this. */
let next: ({ cut: number } | { status: number })[];
let ranges = true;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/film") {
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1]);
      const part = ranges && from ? FILM.subarray(from) : FILM;
      res.writeHead(ranges && from ? 206 : 200).end(part);
      return;
    }
    const range = String(req.headers["content-range"]);
    puts.push(range);
    const progress = () => {
      if (got.length === FILM.length) return res.writeHead(201).end();
      return res
        .writeHead(
          308,
          got.length ? { range: `bytes=0-${got.length - 1}` } : {},
        )
        .end();
    };
    if (range.startsWith("bytes */")) return void progress();
    const what = next.shift();
    if (what && "status" in what) {
      req.resume();
      return void res.writeHead(what.status).end();
    }
    let left = what ? what.cut : Infinity;
    req.on("data", (chunk: Buffer) => {
      got = Buffer.concat([got, chunk.subarray(0, left)]);
      left -= chunk.length;
      if (left <= 0) req.destroy();
    });
    req.on("end", progress);
    req.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  got = Buffer.alloc(0);
  puts = [];
  next = [];
  ranges = true;
});

/** One file is there; the worker stops once the Studio has heard the end of it. */
async function run({
  wanted = true,
  studio = {},
}: {
  wanted?: boolean;
  studio?: object;
} = {}) {
  const stop = new AbortController();
  const news: string[] = [];
  const logs: string[] = [];
  let claims = 0;
  const claim: UploadClaim = {
    id: "6f1c1b7e-0000-4000-8000-000000000001",
    from: `${base}/film`,
    to: `${base}/${SECRET}`,
    bytes: FILM.length,
    mime: "video/mp4",
  };
  await new Uploads(
    {
      claimUpload: () => {
        claims += 1;
        if (claims > 1) stop.abort();
        return Promise.resolve(claims > 1 ? undefined : claim);
      },
      uploadNews: (_, state) => {
        news.push(state);
        return Promise.resolve(wanted);
      },
      ...studio,
    },
    (level, msg, fields) =>
      logs.push(JSON.stringify({ level, msg, ...fields })),
    fetch,
    { pollMs: 1, olderMs: 1, newsMs: wanted ? 10_000 : 1 },
  ).run(stop.signal);
  // An address is a secret.
  expect(logs.join()).not.toContain(SECRET);
  expect(logs.join()).not.toContain(base);
  return { news, logs: logs.join() };
}

test("a film arrives whole, and the Studio hears it", async () => {
  expect((await run()).news).toEqual(["sent"]);
  expect(got.equals(FILM)).toBe(true);
});

test("cut on the way, it goes on from there", async () => {
  next = [{ cut: 20_000 }, { cut: 1_000 }];
  expect((await run()).news).toEqual(["sent"]);
  expect(got.equals(FILM)).toBe(true);
  expect(puts).toContain(`bytes 20000-49999/50000`);
});

test("everything had arrived, and only the answer was lost: nothing is sent", async () => {
  got = FILM;
  expect((await run()).news).toEqual(["sent"]);
  expect(puts).toEqual(["bytes */50000"]);
});

test("refused, or never finished: the Studio decides", async () => {
  next = [{ status: 403 }];
  const refused = await run();
  expect(refused.news).toEqual(["failed"]);
  expect(refused.logs).toContain("HTTP 403");
  next = Array.from({ length: 4 }, () => ({ status: 503 }));
  expect((await run()).news).toEqual(["failed"]);
  next = Array.from({ length: 4 }, () => ({ status: 308 }));
  expect((await run()).news).toEqual(["failed"]);
});

test("a store that cannot go on from the middle does not spoil the film", async () => {
  ranges = false;
  next = [{ cut: 20_000 }];
  expect((await run()).news).toEqual(["failed"]);
  expect(got.length).toBe(20_000);
});

test("not wanted any more: it stops, and says nothing", async () => {
  // It would never end by itself.
  const slow = (async (_: string, { signal }: RequestInit) =>
    new Promise((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(new Error("aborted"))),
    )) as unknown as typeof fetch;
  const stop = new AbortController();
  const news: string[] = [];
  let claims = 0;
  await new Uploads(
    {
      claimUpload: () => {
        if (claims++) stop.abort();
        return Promise.resolve(
          claims > 1
            ? undefined
            : {
                id: "1",
                from: base,
                to: base,
                bytes: 1,
                mime: "video/mp4",
              },
        );
      },
      uploadNews: (_, state) => {
        news.push(state);
        return Promise.resolve(false);
      },
    },
    () => undefined,
    slow,
    { pollMs: 1, olderMs: 1, newsMs: 5 },
  ).run(stop.signal);
  expect(new Set(news)).toEqual(new Set(["sending"]));
});

test("an older Studio, and one that does not answer, are asked again", async () => {
  const stop = new AbortController();
  const answers = [
    () => Promise.resolve(null),
    () => Promise.reject(new Error(`cannot reach ${SECRET}`)),
    () => {
      stop.abort();
      return Promise.resolve(undefined);
    },
  ];
  const logs: string[] = [];
  await new Uploads(
    {
      claimUpload: () => answers.shift()!(),
      uploadNews: () => Promise.resolve(true),
    },
    (_, msg, fields) => logs.push(JSON.stringify({ msg, ...fields })),
    fetch,
    { pollMs: 1, olderMs: 1, newsMs: 1_000 },
  ).run(stop.signal);
  expect(answers).toEqual([]);
  expect(logs).toEqual(['{"msg":"no upload claimed","reason":"no answer"}']);
});

test("the client: nothing, a file, an older Studio, and nobody wants it", async () => {
  const client = (status: number, body?: unknown) =>
    new StudioClient(
      "http://studio",
      "t",
      (async () =>
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
        })) as unknown as typeof fetch,
    );
  expect(await client(204).claimUpload()).toBeUndefined();
  expect(await client(404).claimUpload()).toBeNull();
  const claim = {
    id: "6f1c1b7e-0000-4000-8000-000000000001",
    from: "https://a.invalid/1",
    to: "https://b.invalid/1",
    bytes: 5,
    mime: "video/mp4",
  };
  expect(await client(200, claim).claimUpload()).toEqual(claim);
  expect(await client(200, { status: "ok" }).uploadNews("1", "sent")).toBe(
    true,
  );
  expect(await client(409).uploadNews("1", "sent")).toBe(false);
  await expect(client(500).claimUpload()).rejects.toThrow("HTTP 500");
});
