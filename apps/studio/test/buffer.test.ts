import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { buildServer } from "../src/api/server.js";
import { runMigrations } from "../src/db/migrate.js";
import { account, channel, post, video, event } from "../src/db/schema.js";
import { Accounts, place } from "../src/posting/accounts.js";
import { Connections } from "../src/posting/connections.js";
import { realPlatforms } from "../src/posting/real/index.js";
import { monthlyAllowance } from "../src/posting/real/buffer.js";
import { SignIns } from "../src/posting/sign-ins.js";
import { Vault } from "../src/posting/vault.js";
import { createApi } from "../src/web/api.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// FR-PO-1, FR-PO-2, NFR-5. Only the transport address changes.
const marker = randomBytes(24).toString("hex");
const vault = new Vault(`1:${randomBytes(32).toString("base64")}`);
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
const db = () => fresh.database.db;
let base: string;
let mode = "";
const calls: string[] = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += String(chunk);
  const { query } = JSON.parse(body) as { query: string };
  calls.push(query);
  const send = (data: unknown) => res.end(JSON.stringify({ data }));
  const fail = (code: string) =>
    res.end(
      JSON.stringify({ errors: [{ message: marker, extensions: { code } }] }),
    );
  res.setHeader("ratelimit", ['"15m"; r=100; t=60', '"30d"; r=0; t=600']);
  if (mode === "redirect") {
    res.writeHead(307, { location: base + "/elsewhere" });
    return res.end();
  }
  if (mode === "limit") {
    res.writeHead(429, { "retry-after": "77" });
    return res.end(marker);
  }
  if (mode === "revoked") {
    res.writeHead(401);
    return res.end(marker);
  }
  if (mode === "bad") return fail("UNAUTHORIZED");
  if (mode === "quota") return fail("RATE_LIMIT_EXCEEDED");
  if (query.includes("Organizations"))
    return send({ account: { organizations: [{ id: "org" }] } });
  if (query.includes("Channels")) {
    if (mode === "forbidden") return fail("FORBIDDEN");
    if (mode === "scope") return fail("INSUFFICIENT_SCOPE");
    const ids =
      mode === "missing"
        ? []
        : req.headers.authorization === "Bearer replacement"
          ? ["first"]
          : ["first", "second"];
    return send({
      channels: [...ids, "other"].map((id) => ({
        id,
        name: mode === "echo" ? marker : id,
        avatar: "https://example.invalid/avatar",
        service: id === "other" ? "facebook" : "tiktok",
        isDisconnected: mode === "lost",
        isLocked: mode === "locked",
      })),
    });
  }
  if (query.includes("Metrics")) {
    if (
      mode === "metrics" ||
      (mode === "empty-denied" && query.includes("aggregatedPostMetrics"))
    )
      return fail("INSUFFICIENT_SCOPE");
    if (mode.startsWith("empty"))
      return send({
        aggregatedPostMetrics: { metrics: [] },
        posts: { edges: [] },
      });
    return send({
      aggregatedPostMetrics: { metrics: [] },
      posts: { edges: [{ node: { metrics: [], assets: [{ id: "file" }] } }] },
    });
  }
  if (mode === "assets") return fail("INSUFFICIENT_SCOPE");
  return send({ assets: { edges: [] } });
});
const platforms = realPlatforms(
  { buffer: true },
  {
    now: () => 0,
    fetchImpl: (url, init) => {
      expect(String(url)).toBe("https://api.buffer.com");
      expect(init?.redirect).toBe("manual");
      return fetch(base, init);
    },
  },
)!;
let service: Connections;
let app: ReturnType<typeof buildServer>;
let api: ReturnType<typeof createApi>;
const answers: string[] = [];
async function start(log = false) {
  await app?.close();
  service = new Connections(db(), vault, platforms);
  app = buildServer({
    db: db(),
    connections: service,
    ...(log && { logLevel: "info" }),
  });
  api = createApi(await app.listen({ port: 0 }), async (url, init) => {
    const response = await fetch(url, init);
    answers.push(await response.clone().text());
    return response;
  });
}
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  await start();
});
beforeEach(() => {
  mode = "";
  calls.length = 0;
});
afterAll(async () => {
  server.close();
  await app.close();
  await fresh.drop();
});
async function make(name: string) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(name), name, platforms: ["instagram"] })
    .returning();
  return c!.id;
}
const connect = (id: string, signIn: string, choice = 0) =>
  api.changeAccounts(id, {
    action: "connect",
    choice,
    signIn,
    pictures: {},
    add: ["tiktok"],
  });
const row = async (id: string) =>
  (await db().select().from(account).where(eq(account.channelId, id)))[0]!;
const saved = async (id: string) =>
  new Accounts(db(), vault).bufferKey((await row(id)).id);

test("one key and one account on several channels, replacement keeps and names unreachable channels", async () => {
  const a = await make("north"),
    b = await make("south"),
    c = await make("east");
  const ready = await api.bufferSignIn({ key: " old-key " });
  expect(ready.options.map((o) => o.name)).toEqual(["first", "second"]);
  expect(calls).toHaveLength(4);
  expect(calls.every((q) => q.startsWith("query"))).toBe(true);
  expect(calls[2]).toContain("metrics { type }");
  await connect(a, ready.id);
  await expect(connect(b, ready.id)).rejects.toThrow("over");
  const source = (await api.accounts(b)).bufferKeys!.find(
    (k) => k.channel === "north",
  )!;
  for (const [id, index] of [
    [b, 0],
    [c, 1],
  ] as const)
    await connect(
      id,
      (await api.bufferSignIn({ accountId: source.accountId })).id,
      index,
    );
  expect(await saved(b)).toBe("old-key");
  const next = await api.bufferSignIn({ key: "replacement" });
  const stale = await api.bufferSignIn({ accountId: source.accountId });
  expect((await connect(a, next.id)).unchanged).toEqual(["east"]);
  await expect(connect(a, stale.id)).rejects.toThrow("over");
  expect(await saved(a)).toBe("replacement");
  expect(await saved(b)).toBe("replacement");
  expect(await saved(c)).toBe("old-key");
});

test("daily check distinguishes lost accounts and revoked keys, and ignores limits", async () => {
  const id = await make("daily");
  await connect(id, (await api.bufferSignIn({ key: marker })).id);
  for (const [fault, state] of [
    ["limit", "connected"],
    ["lost", "refused"],
    ["locked", "refused"],
    ["missing", "refused"],
    ["bad", "sign_in"],
    ["revoked", "sign_in"],
    ["scope", "sign_in"],
    ["forbidden", "sign_in"],
    ["", "connected"],
  ] as const) {
    await db()
      .update(account)
      .set({ checkedAt: new Date(0), state: "connected" })
      .where(eq(account.channelId, id));
    mode = fault;
    await service.renewDue();
    expect((await row(id)).state).toBe(state);
  }
  const who = new Accounts(db(), vault).open(await row(id));
  expect(await platforms.parts.tiktok.renew(who)).toEqual({
    secret: who.secret,
    endsAt: null,
  });
});

test("fixed errors, no redirects, rate windows and Retry-After", async () => {
  expect(
    monthlyAllowance(
      new Headers({ ratelimit: '"24h"; r=2; t=90, "30d"; r=1; t=900' }),
      0,
    ),
  ).toEqual({ left: 1, reset: new Date(900000) });
  for (const [fault, seconds] of [
    ["limit", 77],
    ["quota", 600],
  ] as const) {
    mode = fault;
    await expect(
      platforms.bufferChoices!(marker, new AbortController().signal),
    ).rejects.toMatchObject({
      problem: "limit",
      retryAt: new Date(seconds * 1000),
    });
  }
  for (const [fault, what] of [
    ["redirect", "Could not check"],
    ["echo", "Could not check"],
    ["missing", "No available"],
    ["bad", "refused"],
    ["forbidden", "insightsRead"],
    ["metrics", "insightsRead"],
    ["assets", "assets:read"],
    ["limit", "allowance"],
  ] as const) {
    mode = fault;
    await expect(api.bufferSignIn({ key: marker })).rejects.toThrow(what);
  }
});

test("off, spoofed protocol and expired attempts cannot connect", async () => {
  const off = buildServer({
    db: db(),
    connections: new Connections(db(), vault),
  });
  const request = {
    method: "POST",
    url: "/api/accounts/buffer",
    payload: { key: marker },
  } as const;
  expect((await off.inject(request)).statusCode).toBe(409);
  await off.close();
  expect(
    (
      await app.inject({
        ...request,
        remoteAddress: "untrusted-peer",
        headers: { "x-forwarded-proto": "https" },
      })
    ).body,
  ).toContain("HTTPS");
  expect(calls).toHaveLength(0);
  let now = 0;
  const attempts = new SignIns(platforms, base, () => now);
  const ready = await attempts.fromKey(marker);
  now = 15 * 60000;
  expect(() => attempts.take(ready.id)).toThrow("over");
});

test("the marker never enters logs, raw answers, validation, events, post stories or any database column", async () => {
  const logs: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((value) => {
    logs.push(String(value));
    return true;
  });
  try {
    await start(true);
    const id = await make("private");
    const ready = await api.bufferSignIn({ key: marker });
    await api.signInNow(ready.id);
    await connect(id, ready.id);
    expect((await saved(id)) === marker).toBe(true);
    mode = "bad";
    await expect(api.bufferSignIn({ key: marker })).rejects.toThrow("refused");
    for (const payload of [
      JSON.stringify({ [marker]: true }),
      JSON.stringify({ key: marker.repeat(50) }),
      `{"key":${marker}}`,
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/accounts/buffer",
        headers: { "content-type": "application/json" },
        payload,
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      answers.push(res.body);
    }
    const [v] = await db()
      .insert(video)
      .values({
        channelId: id,
        title: "Ready",
        topic: { type: "text", text: "Ready" },
        status: "done",
      })
      .returning();
    await db().insert(post).values({
      videoId: v!.id,
      platform: "tiktok",
      plannedAt: new Date(),
      state: "planned",
    });
    const pool = fresh.database.pool;
    const tables = await pool.query<{ name: string }>(
      "select quote_ident(tablename) as name from pg_tables where schemaname='public'",
    );
    for (const { name } of tables.rows) {
      const result = await pool.query(`select to_jsonb(t) from ${name} t`);
      expect(JSON.stringify(result.rows).includes(marker)).toBe(false);
    }
    await api.changeAccounts(id, {
      action: "disconnect",
      platform: "tiktok",
      planned: 1,
      keep: true,
    });
    expect(await row(id)).toBeUndefined();
    const events = await db().select().from(event);
    const stories = await db().select({ story: post.story }).from(post);
    expect(events.length).toBeGreaterThan(0);
    expect(stories[0]?.story).toHaveLength(1);
    expect(logs.join()).toContain("/accounts");
    expect(
      JSON.stringify({ logs, answers, events, stories }).includes(marker),
    ).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await start();
  }
});

test("an empty channel still needs permission to read aggregates", async () => {
  mode = "empty";
  expect((await api.bufferSignIn({ key: marker })).state).toBe("ready");
  expect(calls[2]).toContain("aggregatedPostMetrics(input:$window)");
  expect(calls).toHaveLength(3);
  mode = "empty-denied";
  await expect(api.bufferSignIn({ key: marker })).rejects.toThrow(
    "insightsRead",
  );
});

test("changing account rotates shared keys only after the previous account has no film", async () => {
  const a = await make("change"),
    b = await make("shared");
  for (const id of [a, b])
    await connect(id, (await api.bufferSignIn({ key: "previous" })).id);
  const [v] = await db()
    .insert(video)
    .values({
      channelId: a,
      title: "Waiting",
      topic: { type: "text", text: "Waiting" },
      status: "done",
    })
    .returning();
  await db().insert(post).values({
    videoId: v!.id,
    platform: "tiktok",
    plannedAt: new Date(),
    state: "planned",
    remote: "film",
  });
  const next = await api.bufferSignIn({ key: "changed" });
  await expect(connect(a, next.id, 1)).rejects.toThrow("Waiting");
  expect(await saved(b)).toBe("previous");
  await db().delete(post).where(eq(post.videoId, v!.id));
  await connect(a, next.id, 1);
  expect((await row(a)).externalId).toBe("second");
  expect((await row(b)).externalId).toBe("first");
  expect(await saved(b)).toBe("changed");
});

test("a lost Vault key or invalid access cannot block a fresh connection", async () => {
  const a = await make("lost"),
    b = await make("invalid"),
    c = await make("valid");
  for (const id of [a, b, c])
    await connect(id, (await api.bufferSignIn({ key: "before" })).id);
  const other = new Vault(`1:${randomBytes(32).toString("base64")}`);
  for (const [id, seal] of [
    [a, other],
    [b, vault],
  ] as const) {
    const old = await row(id);
    await db()
      .update(account)
      .set({ sealed: seal.seal("invalid", place(old.id)) })
      .where(eq(account.id, old.id));
  }
  for (const id of [c, a, b]) {
    await connect(id, (await api.bufferSignIn({ key: "after" })).id);
    expect(await saved(id)).toBe("after");
  }
});

test("archived and deleting channels cannot lend their key even by row id", async () => {
  const a = await make("hidden"),
    b = await make("borrow");
  await connect(a, (await api.bufferSignIn({ key: marker })).id);
  const accountId = (await row(a)).id;
  for (const state of [
    { archivedAt: new Date() },
    { archivedAt: null, deletingAt: new Date() },
  ]) {
    await db().update(channel).set(state).where(eq(channel.id, a));
    expect(
      (await api.accounts(b)).bufferKeys?.some(
        (k) => k.accountId === accountId,
      ),
    ).toBe(false);
    await expect(api.bufferSignIn({ accountId })).rejects.toThrow(
      "Choose a connected",
    );
  }
});
