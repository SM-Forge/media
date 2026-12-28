import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { buildServer } from "../src/api/server.js";
import { runMigrations } from "../src/db/migrate.js";
import { account, channel, event } from "../src/db/schema.js";
import { place } from "../src/posting/accounts.js";
import { Connections } from "../src/posting/connections.js";
import { realPlatforms } from "../src/posting/real/index.js";
import { Vault } from "../src/posting/vault.js";
import { createApi } from "../src/web/api.js";
import { freshDatabase } from "./helpers/db.js";
import {
  APP,
  CLIENT,
  FakeServer,
  type FakePlatforms,
} from "./helpers/fake-platforms.js";
import { channelInput } from "./helpers/fixtures.js";

// V13-9 (#373, FR-PO-1, FR-PO-2): a sign-in from the button to the account,
// through the routes, with the companies on a local server.

const server = new FakeServer();
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let world: FakePlatforms;
let app: ReturnType<typeof buildServer>;
let api: ReturnType<typeof createApi>;
let id: string;
const vault = new Vault(`1:${randomBytes(32).toString("base64")}`);
const db = () => fresh.database.db;
let n = 0;

async function studio(
  keys: Parameters<typeof realPlatforms>[0] = { meta: APP, google: CLIENT },
  more: { address?: string; logLevel?: string } = {},
) {
  await app?.close();
  world = server.world();
  const platforms = realPlatforms(keys, {
    fetchImpl: server.fetch(world),
    now: () => world.now,
  });
  app = buildServer({
    db: db(),
    connections: new Connections(
      db(),
      vault,
      platforms,
      undefined,
      undefined,
      more.address,
    ),
    ...(more.logLevel && { logLevel: more.logLevel }),
  });
  api = createApi(await app.listen({ port: 0 }));
}
beforeAll(async () => {
  await server.start();
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
});
beforeEach(async () => {
  await studio();
  const [c] = await db()
    .insert(channel)
    .values(channelInput(`signin${(n += 1)}`))
    .returning();
  id = c!.id;
});
afterAll(async () => {
  await app.close();
  await fresh.drop();
  await server.stop();
});

/** The browser follows the company back to the Studio. */
const back = (url: URL) => app.inject({ url: `${url.pathname}${url.search}` });
const connect = (signIn: string, choice = 0) =>
  api.changeAccounts(id, { action: "connect", signIn, choice, pictures: {} });

test("YouTube: state and PKCE, one use of the code, and the lasting access is sealed", async () => {
  const begun = await api.signIn("youtube_shorts", false);
  expect(begun).toMatchObject({
    state: "waiting",
    backHere: true,
    options: [],
  });
  const url = new URL(begun.url!);
  expect(url.origin + url.pathname).toBe(
    "https://accounts.google.com/o/oauth2/v2/auth",
  );
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    redirect_uri: "http://localhost:8080/api/accounts/back",
    response_type: "code",
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent select_account",
  });
  const way = world.allow(begun.url!);
  const answer = await back(way);
  expect(answer.statusCode).toBe(303);
  expect(answer.headers).toMatchObject({
    location: "/api/accounts/back",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  // Again, by a reload: nothing happens, and nobody is asked.
  const calls = world.calls.length;
  expect((await back(way)).headers.location).toBe("/api/accounts/back?over=1");
  expect(world.calls.length).toBe(calls);
  expect(world.made(/oauth2/)[0]!.form.get("code_verifier")).toHaveLength(43);

  const ready = await api.signInNow(begun.id);
  expect(ready).toEqual({
    id: begun.id,
    state: "ready",
    url: null,
    backHere: true,
    options: [
      {
        name: "Films one",
        profiles: [
          {
            platform: "youtube_shorts",
            name: "Films one",
            picture: "https://pictures.example/yt.jpg",
          },
        ],
        missing: {},
      },
    ],
    without: [],
  });
  const { accounts, kind, on } = await connect(begun.id);
  expect({ kind, on }).toEqual({
    kind: "real",
    on: ["instagram", "facebook", "youtube_shorts"],
  });
  expect(accounts).toMatchObject([
    {
      platform: "youtube_shorts",
      name: "Films one",
      state: "connected",
      left: [],
    },
  ]);
  const [row] = await db()
    .select()
    .from(account)
    .where(eq(account.channelId, id));
  expect(row!.externalId).toBe("UC-one");
  expect(row!.sealed).not.toContain("refresh");
  expect(vault.open(row!.sealed, place(row!.id))).toBe("refresh-UC-one");
  // A sign-in is good for one connection.
  await expect(connect(begun.id)).rejects.toThrow("is over");
});

test("Meta: every Page to choose from, each with its own lasting access", async () => {
  world.pages[1]!.instagram = null;
  const begun = await api.signIn("instagram", false);
  const url = new URL(begun.url!);
  expect(url.origin + url.pathname).toBe(
    "https://www.facebook.com/v27.0/dialog/oauth",
  );
  expect(
    url.searchParams
      .get("scope")!
      .split(",")
      .toSorted((a, b) => a.localeCompare(b)),
  ).toEqual([
    "business_management",
    "instagram_basic",
    "instagram_content_publish",
    "instagram_manage_insights",
    "pages_manage_engagement",
    "pages_manage_posts",
    "pages_read_engagement",
    "pages_show_list",
    "read_insights",
  ]);
  await back(world.allow(begun.url!));
  const { options } = await api.signInNow(begun.id);
  expect(
    options.map((o) => [o.name, o.profiles.map((p) => p.name), o.missing]),
  ).toEqual([
    ["Page 1", ["films1", "Page 1"], {}],
    ["Page 2", ["Page 2"], { instagram: "not_linked" }],
  ]);
  await expect(connect(begun.id, 7)).rejects.toThrow("No account came back");
  // That cost nothing: the sign-in is still there.
  await connect(begun.id);
  const rows = await db()
    .select()
    .from(account)
    .where(eq(account.channelId, id));
  for (const row of rows) {
    expect(vault.open(row.sealed, place(row.id))).toBe("page-access-1");
    expect(row.endsAt).toBeNull();
  }
  expect(
    rows.map((r) => r.externalId).toSorted((a, b) => a.localeCompare(b)),
  ).toEqual(["801", "901"]);
});

test("a Page of a Business portfolio comes only with that permission, others without it", async () => {
  world.pages[0]!.viaBusiness = true;
  const names = async () => {
    const begun = await api.signIn("instagram", false);
    await back(world.allow(begun.url!));
    return (await api.signInNow(begun.id)).options.map((o) => o.name);
  };
  expect(await names()).toEqual(["Page 1", "Page 2"]);
  world.granted.delete("business_management");
  expect(await names()).toEqual(["Page 2"]);
});

test("Instagram alone asks for less, and brings no Page", async () => {
  const begun = await api.signIn("instagram", true);
  const scope = new URL(begun.url!).searchParams.get("scope")!;
  expect(scope).not.toMatch(/pages_manage|read_insights/);
  await back(world.allow(begun.url!));
  const { options } = await api.signInNow(begun.id);
  expect(options[0]!.profiles.map((p) => p.platform)).toEqual(["instagram"]);
  expect(options[0]!.missing).toEqual({ facebook: "not_allowed" });
});

test("a configuration of Facebook Login for Business takes the place of the permissions", async () => {
  await studio({ meta: { ...APP, configId: "42" } });
  const { url } = await api.signIn("facebook", false);
  const q = new URL(url!).searchParams;
  expect(q.get("config_id")).toBe("42");
  expect(q.has("scope")).toBe(false);
  await expect(api.signIn("youtube_shorts", false)).rejects.toThrow(
    "not set up",
  );
});

test("cancelled, refused, unknown or too late: nothing is asked and nothing changes", async () => {
  const state = async (more: Record<string, string>) => {
    const begun = await api.signIn("facebook", false);
    const q = new URL(begun.url!).searchParams;
    const answer = await app.inject({
      url: "/api/accounts/back",
      query: { state: q.get("state")!, ...more },
    });
    expect(answer.statusCode).toBe(303);
    return (await api.signInNow(begun.id)).state;
  };
  expect(
    await state({ error: "access_denied", error_reason: "user_denied" }),
  ).toBe("cancelled");
  expect(await state({ error: "server_error" })).toBe("failed");
  expect(await state({})).toBe("failed");
  expect(world.calls).toEqual([]);
  // A code of somebody else's.
  expect(await state({ code: "not-ours" })).toBe("failed");
  const odd = await app.inject("/api/accounts/back?state=a&state=b&code=1");
  expect(odd.statusCode).toBe(200);
  const begun = await api.signIn("facebook", false);
  await expect(connect(begun.id)).rejects.toThrow("Sign-in failed");
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16 * 60_000 });
  try {
    expect((await back(world.allow(begun.url!))).headers.location).toContain(
      "over",
    );
    await expect(api.signInNow(begun.id)).rejects.toThrow("is over");
  } finally {
    vi.useRealTimers();
  }
  for (const [url, says] of [
    ["/api/accounts/back", "You can close this window"],
    ["/api/accounts/back?over=1", "This sign-in is over"],
  ] as const)
    expect((await app.inject(url)).body).toContain(says);
});

test("a permission that is missing, no Page, no channel: it says which", async () => {
  const come = async (
    platform: "facebook" | "youtube_shorts",
    scope?: string,
  ) => {
    const begun = await api.signIn(platform, false);
    await back(world.allow(begun.url!, scope === undefined ? {} : { scope }));
    const { state, options, without } = await api.signInNow(begun.id);
    return { state, n: options.length, without };
  };
  world.granted.delete("pages_manage_posts");
  const begun = await api.signIn("facebook", false);
  await back(world.allow(begun.url!));
  expect((await api.signInNow(begun.id)).options[0]).toMatchObject({
    profiles: [{ platform: "instagram" }],
    missing: { facebook: "not_allowed" },
  });
  world.granted.delete("instagram_content_publish");
  expect(await come("facebook")).toEqual({
    state: "ready",
    n: 0,
    without: [1, 2].map((i) => ({
      name: `Page ${i}`,
      missing: { instagram: "not_allowed", facebook: "not_allowed" },
    })),
  });
  world.pages = [];
  expect(await come("facebook")).toEqual({ state: "ready", n: 0, without: [] });
  expect(await come("youtube_shorts", "openid")).toMatchObject({
    n: 0,
    without: [{ missing: { youtube_shorts: "not_allowed" } }],
  });
  world.channels = [];
  expect(await come("youtube_shorts")).toEqual({
    state: "ready",
    n: 0,
    without: [],
  });
});

test("a Page the owner may only look at is not offered", async () => {
  world.pages[0]!.tasks = ["ANALYZE"];
  const begun = await api.signIn("facebook", false);
  await back(world.allow(begun.url!));
  const { options, without } = await api.signInNow(begun.id);
  expect(options.map((o) => o.name)).toEqual(["Page 2"]);
  expect(without.map((o) => o.name)).toEqual(["Page 1"]);
});

test("with an address of its own the way back works everywhere", async () => {
  await studio(undefined, { address: "https://studio.example" });
  const begun = await api.signIn("youtube_shorts", false);
  expect(begun.backHere).toBe(false);
  expect(new URL(begun.url!).searchParams.get("redirect_uri")).toBe(
    "https://studio.example/api/accounts/back",
  );
});

test("no code, state, access or key in a log or an answer", async () => {
  const lines: string[] = [];
  const hear = (text: unknown) => {
    lines.push(String(text));
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(hear);
  try {
    await studio(undefined, { logLevel: "info" });
    const begun = await api.signIn("facebook", false);
    const way = world.allow(begun.url!);
    await back(way);
    world.next(/channels/, { status: 500, body: "refresh-1" });
    const google = await api.signIn("youtube_shorts", false);
    const other = world.allow(google.url!);
    await back(other);
    // Meta's two requests with secrets in the address: cut off, and refused.
    for (const which of [/code=/, /fb_exchange_token/])
      for (const fault of ["lose" as const, { status: 400, body: "code=" }]) {
        const { url } = await api.signIn("facebook", false);
        world.next(which, fault);
        await back(world.allow(url!));
      }
    expect(world.made(/oauth\/access_token/).length).toBeGreaterThan(5);
    const events = JSON.stringify(await db().select().from(event));
    const answers = JSON.stringify([
      events,
      await api.signInNow(begun.id),
      await api.signInNow(google.id),
      await connect(begun.id),
    ]);
    // The logs are there, so that their silence means something.
    expect(lines.join()).toContain("/api/accounts/sign-in");
    for (const secret of [
      ...[way, other].flatMap((w) => [...w.searchParams.values()]),
      "page-access",
      "person-",
      "refresh-",
      APP.appSecret,
      CLIENT.clientSecret,
    ]) {
      expect(lines.join()).not.toContain(secret);
      expect(answers).not.toContain(secret);
    }
  } finally {
    vi.restoreAllMocks();
  }
});
