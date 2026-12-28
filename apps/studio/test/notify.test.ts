import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  messageFor,
  Notifications,
  telegramSender,
  testMessage,
  type PipelineEvent,
} from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, video } from "../src/db/schema.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V1-23 (PRD FR-NT-1): one Telegram message per event, with the video title
// and a link to the Studio, never a secret, a path or an agent's error text.

const URL_ = "http://localhost:8080";
const id = "6f1c1b7e-0000-4000-8000-0000000000aa";

describe("messages (FR-NT-1)", () => {
  test("each event names the step and the video, and links to it", () => {
    const link = `${URL_}/videos/${id}`;
    expect(
      messageFor(
        { type: "gate", videoId: id, kind: "script" },
        "Git undo",
        `${URL_}/`,
      ),
    ).toBe(`⏸ Script is waiting for you: “Git undo”\n${link}`);
    expect(
      messageFor(
        {
          type: "gate",
          videoId: id,
          kind: "final",
          why: "The picture is black.",
        },
        "Git undo",
        URL_,
      ),
    ).toBe(
      `⏸ Final render is waiting for you: “Git undo”. The picture is black.\n${link}`,
    );
    expect(messageFor({ type: "done", videoId: id }, "Git undo", URL_)).toBe(
      `✅ Video done: “Git undo”. The MP4 and the publish pack are ready.\n${link}`,
    );
    expect(
      messageFor(
        { type: "failed", videoId: id, kind: "final", reason: "timeout" },
        "Git undo",
        URL_,
      ),
    ).toBe(
      `❌ Final render failed after its retries (it timed out): “Git undo”\n${link}`,
    );
    expect(
      messageFor(
        {
          type: "usage_limit",
          videoId: id,
          kind: "research",
          retryAt: "2026-12-22T18:30:12.000Z",
        },
        "Git undo",
        URL_,
      ),
    ).toBe(
      `⏳ Usage limit: Research of “Git undo” is paused until 2026-12-22 18:30 UTC.\n${link}`,
    );
    expect(
      messageFor({ type: "storage", bytes: 8.6 * 1024 ** 3 }, "", URL_),
    ).toBe(`⚠️ Storage: 8.6 GB used of the 10 GB free tier.\n${URL_}/`);
  });

  test("a failure that was not retried says its reason, from the fixed list", () => {
    expect(
      messageFor(
        {
          type: "failed",
          videoId: id,
          kind: "research",
          reason: "error",
          cause: "app_folder",
        },
        "My app",
        URL_,
      ),
    ).toBe(
      `❌ Research failed (the worker cannot read the folder of the app): “My app”\n${URL_}/videos/${id}`,
    );
  });

  test("an unknown reason or an unreadable time stays readable", () => {
    expect(
      messageFor(
        { type: "failed", videoId: id, kind: "voice", reason: "other" },
        "T",
        URL_,
      ),
    ).toContain("(it failed)");
    expect(
      messageFor(
        { type: "usage_limit", videoId: id, kind: "voice", retryAt: "soon" },
        "T",
        URL_,
      ),
    ).toContain("paused until soon.");
  });

  test("the notify-test message links to the Studio (V1-28b)", () => {
    expect(testMessage(`${URL_}/`)).toBe(
      `🔔 SM Forge Media test message: notifications reach this chat.\n${URL_}/`,
    );
  });
});

describe("telegramSender", () => {
  test("posts plain text to the bot's chat, without a link preview", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const send = telegramSender(
      { botToken: "123:secret", chatId: "-42" },
      async (url, init) => {
        calls.push({ url: String(url), init: init! });
        return new Response("{}", { status: 200 });
      },
    );
    expect(await send("hello")).toBe(true);
    expect(calls[0]!.url).toBe(
      "https://api.telegram.org/bot123:secret/sendMessage",
    );
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      chat_id: "-42",
      text: "hello",
      link_preview_options: { is_disabled: true },
    });
  });

  test("an HTTP error or a network failure resolves false, never throws", async () => {
    const config = { botToken: "123:secret", chatId: "42" };
    expect(
      await telegramSender(
        config,
        async () => new Response("", { status: 401 }),
      )("x"),
    ).toBe(false);
    expect(
      await telegramSender(config, async () => {
        throw new Error("https://api.telegram.org/bot123:secret/ down");
      })("x"),
    ).toBe(false);
  });
});

describe("Notifications", () => {
  let fresh: Awaited<ReturnType<typeof freshDatabase>>;
  let videoId: string;
  beforeAll(async () => {
    fresh = await freshDatabase();
    await runMigrations(fresh.database);
    const [c] = await fresh.database.db
      .insert(channel)
      .values(channelInput())
      .returning();
    const [v] = await fresh.database.db
      .insert(video)
      .values({
        channelId: c!.id,
        title: "Git undo",
        topic: { type: "text", text: "git undo" },
      })
      .returning();
    videoId = v!.id;
  }, 60_000);
  afterAll(() => fresh?.drop());

  const logger = () => {
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    return {
      lines,
      warn: (fields: Record<string, unknown>, msg: string) =>
        lines.push({ fields, msg }),
    };
  };

  test("sends the video's title; a failed send is logged without the text", async () => {
    const sent: string[] = [];
    const log = logger();
    let ok = true;
    const n = new Notifications(
      fresh.database.db,
      async (text) => {
        sent.push(text);
        return ok;
      },
      URL_,
      log,
    );
    expect(n.enabled).toBe(true);
    n.handle({ type: "gate", videoId, kind: "voice" });
    await n.drain();
    expect(sent).toEqual([
      `⏸ Voice is waiting for you: “Git undo”\n${URL_}/videos/${videoId}`,
    ]);
    ok = false;
    n.handle({ type: "done", videoId });
    n.handle({ type: "storage", bytes: 9 * 1024 ** 3 });
    await n.drain();
    // Sends run side by side: the order is not fixed.
    expect(log.lines).toHaveLength(2);
    expect(log.lines).toEqual(
      expect.arrayContaining([
        {
          fields: { event: "done", videoId },
          msg: "telegram notification not sent",
        },
        { fields: { event: "storage" }, msg: "telegram notification not sent" },
      ]),
    );
  });

  test("an unknown video, or no database, is 'a video'", async () => {
    const sent: string[] = [];
    const sender = async (text: string) => (sent.push(text), true);
    const unknown: PipelineEvent = {
      type: "done",
      videoId: "6f1c1b7e-0000-4000-8000-0000000000ff",
    };
    for (const n of [
      new Notifications(fresh.database.db, sender, URL_, logger()),
      new Notifications(undefined, sender, URL_, logger()),
    ]) {
      n.handle(unknown);
      await n.drain();
    }
    expect(sent.every((t) => t.includes("“a video”"))).toBe(true);
    expect(sent).toHaveLength(2);
  });

  test("without a bot (no token yet) nothing is sent", async () => {
    const n = new Notifications(fresh.database.db, undefined, URL_, logger());
    expect(n.enabled).toBe(false);
    n.handle({ type: "done", videoId });
    await n.drain();
  });
});
