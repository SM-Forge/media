import { randomBytes, randomUUID } from "node:crypto";
import { STEP_KINDS, type PostingPlatform } from "@media/schema";
import { and, eq, sql } from "drizzle-orm";
import { vi } from "vitest";
import { CalendarService } from "../../src/calendar/service.js";
import { OneYes } from "../../src/autopilot/one-yes.js";
import type { Db } from "../../src/db/client.js";
import { runMigrations } from "../../src/db/migrate.js";
import {
  account,
  asset,
  channel,
  channelPosting,
  event,
  post,
  postingRun,
  postMessage,
  settings,
  step,
  video,
} from "../../src/db/schema.js";
import { PostMessages } from "../../src/notify/post-messages.js";
import type { Bot, Card, Said } from "../../src/notify/telegram.js";
import { Accounts, place } from "../../src/posting/accounts.js";
import { Connections } from "../../src/posting/connections.js";
import type { NewAccount, Platforms } from "../../src/posting/platform.js";
import { Sending } from "../../src/posting/sending.js";
import { PostingService } from "../../src/posting/service.js";
import {
  simulatedPlatforms,
  type SimulatedPlatforms,
} from "../../src/posting/simulated.js";
import { Vault } from "../../src/posting/vault.js";
import { freshDatabase } from "./db.js";
import { channelInput } from "./fixtures.js";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** The hour of the post in every story. */
export const AT = Date.UTC(2027, 0, 6, 17);
/** When the Studio runs, in minutes from the hour: often around it, and on for hours. */
export const RUNS = [
  -40, -39, -37, -20, -5, -4, -3, -2, -1, 0, 1, 2, 3, 5, 8, 12, 20, 45, 90, 150,
  182, 200, 215, 260,
];

/** The process was killed: from now on it reaches nothing. */
export class Killed extends Error {}

/** Other platforms than the simulated ones, with an account at each. */
export interface OtherPlatforms {
  make(): Platforms;
  account(platform: PostingPlatform): Pick<NewAccount, "externalId" | "secret">;
}

/** One Studio with simulated platforms, on a clock that only the test moves. */
export async function postingWorld(other?: OtherPlatforms) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AT - HOUR);
  const fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const db = fresh.database.db;
  const newVault = () => new Vault(`1:${randomBytes(32).toString("base64")}`);
  let vault = newVault();
  let platforms!: SimulatedPlatforms;
  /** Telegram, as far as the owner sees it: each message as it is now. */
  let chat: { id: number; card: Card }[] = [];
  let notes: { text: string; alert: boolean }[] = [];
  let online = true;
  const reply = <T>(result: T): Promise<Said<T>> =>
    Promise.resolve(online ? { ok: true, result } : { ok: false, status: 0 });
  const bot: Bot = {
    send: (card) => {
      if (online) chat.push({ id: chat.length + 1, card });
      return reply(chat.length);
    },
    edit: (id, card) => {
      const message = chat.find((m) => m.id === id);
      if (online && message) message.card = card;
      return reply(null);
    },
    clear: (id) => {
      const message = chat.find((m) => m.id === id);
      if (message) message.card = { ...message.card, buttons: [] };
      return reply(null);
    },
    answer: (_, text, alert) => {
      notes.push({ text, alert });
      return reply(null);
    },
    updates: () => reply([]),
  };
  let videoId = "";
  let channelId = "";
  const words = (title: string) => ({
    coverTitle: "One",
    posts: {
      instagram: { caption: title },
      facebook: { text: title },
      tiktok: { caption: title },
      youtube_shorts: { title, description: title },
    },
    hashtags: ["#git", "#devtips", "#terminal"],
    ctaKeyword: null,
    coverAssetId: randomUUID(),
    zipAssetId: randomUUID(),
  });

  /** A process of the Studio. `alive` false: nothing it writes arrives any more. */
  const studio = (
    alive: (what: string) => boolean = () => true,
    before?: () => Promise<unknown>,
  ) => {
    const guarded = new Proxy(db, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (!alive(String(name))) throw new Killed();
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as Db;
    const sending = new Sending({
      db: guarded,
      vault,
      platforms,
      files: {
        downloadUrl: (id) =>
          Promise.resolve({ url: `https://files.invalid/${id}` }),
      },
      ...(before && { before: async () => void (await before()) }),
      tell: async () => {
        await messages.run();
      },
    });
    const calendar = new CalendarService(guarded, sending);
    const oneYes = new OneYes(guarded, sending);
    const messages: PostMessages = new PostMessages({
      db: guarded,
      calendar,
      oneYes,
      bot,
      manage: (platform, ref) => sending.manage(platform, ref),
      studioUrl: "http://studio.invalid",
      log: { warn: () => {} },
    });
    return {
      sending,
      calendar,
      messages,
      oneYes,
      accounts: new Accounts(guarded, vault),
      connections: new Connections(
        guarded,
        vault,
        platforms,
        undefined,
        sending,
      ),
      posting: new PostingService(guarded, sending),
    };
  };

  const film = async (
    id: string,
    kind: "final" | "thumbnail_jpeg" = "final",
  ) => {
    const [a] = await db
      .insert(asset)
      .values({
        kind,
        objectKey: `60d/${randomUUID()}`,
        ttlClass: "60d",
        bytes: 1000,
        sha256: "a".repeat(64),
        mime: kind === "final" ? "video/mp4" : "image/jpeg",
        videoId: id,
        verifiedAt: new Date(),
      })
      .returning();
    return a!.id;
  };

  return {
    db,
    url: fresh.url,
    get vault() {
      return vault;
    },
    /** Another key, without the old one: for the next `studio`. */
    rekey: () => void (vault = newVault()),
    drop: async () => {
      vi.useRealTimers();
      await fresh.drop();
    },
    studio,
    film,
    get platforms() {
      return platforms;
    },
    /** The text of each message, with where its links go. */
    get told() {
      return chat.map(({ card }) =>
        [
          card.text,
          ...card.buttons.flat().flatMap((b) => ("url" in b ? b.url : [])),
        ].join("\n"),
      );
    },
    get chat() {
      return chat;
    },
    get notes() {
      return notes;
    },
    bot,
    telegram(on: boolean) {
      online = on;
    },
    get videoId() {
      return videoId;
    },
    get channelId() {
      return channelId;
    },
    /** Everything from the start: one finished video, planned on these platforms. */
    async begin(
      on: readonly PostingPlatform[],
      rules: Partial<typeof channelPosting.$inferInsert> = {},
      at = AT,
    ) {
      vi.setSystemTime(at - 41 * MINUTE);
      platforms = other
        ? (other.make() as SimulatedPlatforms)
        : simulatedPlatforms(Date.now);
      chat = [];
      notes = [];
      online = true;
      await db.delete(postMessage);
      await db.delete(event);
      await db.delete(video);
      await db.delete(channel);
      await db.delete(settings);
      await db.delete(postingRun);
      const [c] = await db
        .insert(channel)
        .values({
          ...channelInput("sending"),
          // Each account is connected by `connect`, which puts it on the list.
          platforms: ["instagram"],
        })
        .returning();
      channelId = c!.id;
      await db.insert(channelPosting).values({
        channelId,
        hours: [],
        timeZone: "Europe/Paris",
        before: "nothing",
        ...rules,
      });
      for (const platform of on) await this.connect(platform);
      videoId = await this.finished("First text");
      await this.plan(on, at);
      return videoId;
    },
    /** `listed` false: the channel does not post there (FR-PO-12). */
    async connect(platform: PostingPlatform, listed = true) {
      const id = randomUUID();
      const its = other
        ? { name: "Films", ...other.account(platform) }
        : platforms.parts[platform].newAccount();
      await db.insert(account).values({
        id,
        channelId,
        platform,
        externalId: its.externalId,
        name: its.name,
        sealed: vault.seal(its.secret, place(id)),
        state: "connected",
        connectedAt: new Date(),
        checkedAt: new Date(),
      });
      const [c] = await db
        .select({ list: channel.platforms })
        .from(channel)
        .where(eq(channel.id, channelId));
      if (listed && !c!.list.includes(platform))
        await db
          .update(channel)
          .set({ platforms: [...c!.list, platform] })
          .where(eq(channel.id, channelId));
    },
    async finished(title: string) {
      const [v] = await db
        .insert(video)
        .values({
          channelId,
          title,
          status: "done",
          topic: { type: "text", text: title },
        })
        .returning();
      const videoAssetId = await film(v!.id);
      await db.insert(step).values(
        STEP_KINDS.map((kind) => ({
          videoId: v!.id,
          kind,
          version: 1,
          status: "approved" as const,
          output:
            kind === "final"
              ? { durationMs: 40_000, videoAssetId }
              : kind === "publish_pack"
                ? words(title)
                : null,
        })),
      );
      return v!.id;
    },
    async plan(on: readonly PostingPlatform[], at = AT, id = videoId) {
      await db.insert(post).values(
        on.map((platform) => ({
          videoId: id,
          channelId,
          platform,
          plannedAt: new Date(at),
          state: "planned" as const,
        })),
      );
    },
    /** The owner approved other texts. */
    async rewrite(title: string) {
      await db
        .update(step)
        .set({ output: words(title) })
        .where(and(eq(step.videoId, videoId), eq(step.kind, "publish_pack")));
    },
    /** The owner chose another thumbnail. */
    async draw() {
      const jpegAssetId = await film(videoId, "thumbnail_jpeg");
      await db
        .update(step)
        .set({ output: { options: [{ jpegAssetId }], choice: { option: 0 } } })
        .where(and(eq(step.videoId, videoId), eq(step.kind, "thumbnail")));
    },
    async row(platform: PostingPlatform, id = videoId) {
      const [r] = await db
        .select()
        .from(post)
        .where(and(eq(post.videoId, id), eq(post.platform, platform)));
      return r;
    },
    async events() {
      return (
        await db
          .select({ type: event.type, data: event.data })
          .from(event)
          .orderBy(event.at, sql`${event.id}::text`)
      ).map((e) => e.type);
    },
    /** What a worker does: it takes what waits and sends it. */
    async work(sending: Sending) {
      for (let i = 0; i < 4; i += 1) {
        const claim = await sending.upload();
        if (!claim) return;
        platforms.parts.youtube_shorts.receive(claim.to);
        await sending.uploadNews(claim.id, { state: "sent" });
      }
    },
  };
}
export type PostingWorld = Awaited<ReturnType<typeof postingWorld>>;
