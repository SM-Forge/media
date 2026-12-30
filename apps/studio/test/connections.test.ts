import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { buildServer } from "../src/api/server.js";
import { ChannelDeletion } from "../src/channels/delete.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  account,
  asset,
  channel,
  channelPosting,
  post,
  video,
} from "../src/db/schema.js";
import { Connections } from "../src/posting/connections.js";
import { Sending } from "../src/posting/sending.js";
import { simulatedPlatforms } from "../src/posting/simulated.js";
import { Vault } from "../src/posting/vault.js";
import { AssetService } from "../src/storage/assets.js";
import { createApi } from "../src/web/api.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { connectAccounts } from "./helpers/sign-in.js";
import { freshStore } from "./helpers/storage.js";

// FR-PO-1, FR-PO-2: exercise the browser contract against Postgres and MinIO.
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
const db = () => fresh.database.db;
let assets: AssetService;
const platforms = simulatedPlatforms(Date.now);
let service: Connections;
let app: ReturnType<typeof buildServer>;
let api: ReturnType<typeof createApi>;
const connect = (id: string, more?: Parameters<typeof connectAccounts>[2]) =>
  connectAccounts(api, id, more);
const disconnect = {
  action: "disconnect",
  platform: "instagram",
  planned: 0,
  keep: true,
} as const;
async function make(slug: string) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(slug),
      platforms: ["instagram", "facebook", "youtube_shorts", "tiktok"],
    })
    .returning();
  return c!.id;
}
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  assets = new AssetService(db(), await freshStore());
  const vault = new Vault(`1:${randomBytes(32).toString("base64")}`);
  const sending = new Sending({ db: db(), vault, platforms, files: assets });
  service = new Connections(db(), vault, platforms, assets, sending);
  app = buildServer({ db: db(), connections: service, assets });
  api = createApi(await app.listen({ port: 0 }));
});
afterAll(async () => {
  await app.close();
  await fresh.drop();
});

test("only public fields cross the API, partial sign-ins and no key", async () => {
  const id = await make("partial");
  const off = new Connections(db(), undefined, platforms);
  expect((await off.list(id)).available).toBe(false);
  await expect(
    off.signIn({ platform: "instagram", instagramOnly: false }),
  ).rejects.toThrow("cannot be connected");
  // The code is used up: a profile that cannot be read does not cost the sign-in.
  platforms.parts.facebook.next("account", "no_answer");
  const bare = await api.signIn("facebook", false);
  expect(bare.options[0]!.profiles).toContainEqual({
    platform: "facebook",
    name: "Simulated Facebook 1",
    picture: null,
  });
  const { options: choices, url, state } = await api.signIn("facebook", false);
  expect({ url, state }).toEqual({ url: null, state: "ready" });
  expect(choices[1]?.missing.instagram).toBe("not_linked");
  expect(
    (await api.signIn("instagram", true)).options[0]?.missing.facebook,
  ).toBe("not_allowed");
  const first = await connect(id, { choice: 1 });
  expect(first.accounts.map((a) => a.platform)).toEqual(["facebook"]);
  const second = await connect(id, { instagramOnly: true });
  expect(second.accounts.find((a) => a.platform === "facebook")?.state).toBe(
    "sign_in",
  );
  const answer = await app.inject({ url: `/api/channels/${id}/accounts` });
  expect(
    /secret|sealed|externalId|simulated-access|pictureUrl/.test(answer.body),
  ).toBe(false);
  await expect(api.signIn("unknown" as "instagram", false)).rejects.toThrow(
    "Invalid sign-in",
  );
});

test("renewal is automatic, a refusal can be checked again, revoked access needs a new sign-in", async () => {
  const id = await make("renew");
  await connect(id);
  const due = () =>
    db()
      .update(account)
      .set({ endsAt: new Date() })
      .where(eq(account.channelId, id));
  await due();
  expect((await service.list(id)).accounts[0]?.state).toBe("ending");
  await service.renewDue();
  expect(
    (await service.list(id)).accounts.every((a) => a.state === "connected"),
  ).toBe(true);
  const check = { action: "check", platform: "instagram" } as const;
  const state = async () =>
    (await service.change(id, check)).accounts.find(
      (a) => a.platform === "instagram",
    )?.state;
  platforms.parts.instagram.next("account", "account_refused");
  expect(await state()).toBe("refused");
  expect(await state()).toBe("connected");
  platforms.parts.instagram.next("account", "no_answer");
  await expect(state()).rejects.toThrow("Try again");
  platforms.parts.instagram.signOut();
  expect(await state()).toBe("sign_in");
  await connect(id);
  expect(await state()).toBe("connected");
});

test("priority, disconnect, owner override, letters and deletion including stored files", async () => {
  const id = await make("pictures");
  const picture = () =>
    api.uploadAsset("brand", new Blob(["profile"], { type: "image/png" }), id);
  const instagram = await picture(),
    facebook = await picture(),
    youtube_shorts = await picture();
  const current = async () => (await api.channel(id)).pictureAssetId;
  await connect(id, {
    platform: "youtube_shorts",
    pictures: { youtube_shorts },
  });
  expect(await current()).toBe(youtube_shorts);
  await connect(id, {
    choice: 1,
    pictures: { facebook },
  });
  expect(await current()).toBe(facebook);
  const both = { pictures: { instagram, facebook } };
  await connect(id, both);
  await api.changeAccounts(id, disconnect);
  expect(await current()).toBe(instagram);
  const choose = (assetId: string | null) =>
    api.changeAccounts(id, { action: "picture", assetId });
  await choose(facebook);
  await connect(id, both);
  expect(await current()).toBe(facebook);
  await choose(null);
  await connect(id, both);
  expect(await current()).toBeUndefined();
  await expect(
    api.changeAccounts(await make("another"), {
      action: "picture",
      assetId: facebook,
    }),
  ).rejects.toThrow("this channel");
  await choose(instagram);
  const deletion = new ChannelDeletion(db(), undefined, undefined, assets);
  expect((await api.storage()).parts).toContainEqual(
    expect.objectContaining({
      channelId: id,
      bytes: 21,
      kind: "brand",
      files: 3,
    }),
  );
  expect((await deletion.plan(id)).bytes).toBe(21);
  await deletion.remove(id, { name: channelInput("pictures").name });
  expect((await service.list(id)).accounts).toHaveLength(0);
  expect(
    await db().select().from(asset).where(eq(asset.channelId, id)),
  ).toHaveLength(0);
});

test.each([true, false])(
  "disconnect affects only planned posts, keep by hand %s",
  async (keep) => {
    const id = await make(keep ? "keep" : "omit");
    await connect(id);
    const [v] = await db()
      .insert(video)
      .values({
        channelId: id,
        title: "Ready",
        topic: { type: "text", text: "Ready" },
        status: "done",
      })
      .returning();
    const plan = {
      videoId: v!.id,
      plannedAt: new Date(),
      state: "planned",
    } as const;
    await db()
      .insert(post)
      .values([
        { ...plan, platform: "instagram" },
        { ...plan, platform: "facebook" },
      ]);
    await expect(service.change(id, disconnect)).rejects.toThrow(
      "plans changed",
    );
    await service.change(id, { ...disconnect, keep, planned: 1 });
    const rows = await db().select().from(post).where(eq(post.videoId, v!.id));
    expect(rows.find((r) => r.platform === "instagram")?.state).toBe(
      keep ? "hand" : undefined,
    );
    expect(rows.find((r) => r.platform === "facebook")?.state).toBe("planned");
  },
);

test("take back an early upload before removing access, keep it on uncertain answers", async () => {
  const id = await make("early");
  const platform = "youtube_shorts";
  await connect(id, { platform });
  const part = platforms.parts[platform];
  const who = part.newAccount();
  const plannedAt = new Date(Date.now() + 3600000);
  const started = await part.start(who, {
    film: { url: "https://films.example/a.mp4", bytes: 123 },
    coverUrl: null,
    texts: { title: "Example", description: "A film" },
    aiLabel: true,
    publishAt: plannedAt,
  });
  part.receive(started.upload!);
  const look = await part.look(who, started);
  if (look.state !== "scheduled")
    throw new Error("expected a scheduled upload");
  const [v] = await db()
    .insert(video)
    .values({
      channelId: id,
      title: "Early",
      topic: { type: "text", text: "A film" },
      status: "done",
    })
    .returning();
  await db().insert(post).values({
    videoId: v!.id,
    platform,
    plannedAt,
    state: "handed",
    remote: "scheduled",
    remoteAt: plannedAt,
    remoteRef: look.ref,
  });
  const remove = () =>
    service.change(id, { ...disconnect, platform, planned: 1 });
  part.next("takeBack", "no_answer");
  await expect(remove()).rejects.toThrow("take the video back");
  expect((await service.list(id)).accounts).toHaveLength(1);
  await remove();
  expect((await part.look(who, started)).state).toBe("gone");
  expect((await service.list(id)).accounts).toHaveLength(0);
});

test("the AI label is on by default, can go off for a channel, and touches no other setting (FR-PO-9)", async () => {
  const id = await make("ai-label");
  expect((await service.list(id)).aiLabel).toBe(true);
  expect(
    (await service.change(id, { action: "ai_label", on: false })).aiLabel,
  ).toBe(false);
  await db()
    .update(channelPosting)
    .set({ lateHours: 6 })
    .where(eq(channelPosting.channelId, id));
  await service.change(id, { action: "ai_label", on: true });
  const [row] = await db()
    .select()
    .from(channelPosting)
    .where(eq(channelPosting.channelId, id));
  expect(row).toMatchObject({ aiLabel: true, lateHours: 6, before: "yes" });
});
