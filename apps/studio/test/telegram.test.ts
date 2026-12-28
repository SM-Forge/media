import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TelegramAnswers } from "../src/notify/answers.js";
import {
  telegramBot,
  type Press,
  type Said,
  type Update,
} from "../src/notify/telegram.js";

// PRD FR-NT-3, ADR-M21: whose presses count, that the token stays inside, and
// how the Studio asks Telegram for answers. No test reaches Telegram.

const TOKEN = "123:secret";
const press = (from: unknown, chat: unknown, data = "post:x:yes") => ({
  update_id: 7,
  callback_query: {
    id: "q",
    from: { id: from },
    data,
    message: { message_id: 5, chat: { id: chat } },
  },
});
function botWith(
  answer: () => Response | Promise<Response>,
  ownerId = "42",
  chatId = "42",
) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const bot = telegramBot(
    { botToken: TOKEN, chatId, ownerId },
    async (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(init!.body as string) as Record<string, unknown>,
      });
      return answer();
    },
  )!;
  return { bot, calls };
}
const json = (result: unknown) => () => Response.json({ ok: true, result });
const card = {
  text: "Head 🎬\nMore",
  buttons: [
    [{ text: "Stop it", data: "post:x:stop" }],
    [{ text: "Open", url: "http://a.b/" }],
  ],
};

describe("the bot", () => {
  test("sends plain text with a bold first line and its buttons", async () => {
    const { bot, calls } = botWith(json({ message_id: 9 }));
    expect(await bot.send(card)).toEqual({ ok: true, result: 9 });
    expect(calls[0]).toEqual({
      url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
      body: {
        chat_id: "42",
        text: card.text,
        entities: [{ type: "bold", offset: 0, length: 7 }],
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            [{ text: "Stop it", callback_data: "post:x:stop" }],
            [{ text: "Open", url: "http://a.b/" }],
          ],
        },
      },
    });
    await bot.edit(9, card);
    await bot.clear(9);
    await bot.answer("q", "x".repeat(300), true);
    expect(calls.slice(1).map((c) => c.url.split("/").pop())).toEqual([
      "editMessageText",
      "editMessageReplyMarkup",
      "answerCallbackQuery",
    ]);
    expect(calls[1]!.body.message_id).toBe(9);
    expect(calls[2]!.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect((calls[3]!.body.text as string).length).toBe(200);
  });

  test("only the owner, in their chat: everything else is no press", async () => {
    const updates = [
      press(42, 42),
      press(43, 42),
      press(42, -9),
      { update_id: 8, message: { text: "Yes" } },
      { update_id: 9, callback_query: { id: "q", inline_message_id: "z" } },
    ];
    const { bot, calls } = botWith(json(updates));
    const said = await bot.updates(3, 0, new AbortController().signal);
    expect(said).toEqual({
      ok: true,
      result: [
        { id: 7, press: { id: "q", data: "post:x:yes", messageId: 5 } },
        { id: 7 },
        { id: 7 },
        { id: 8 },
        { id: 9 },
      ],
    });
    expect(calls[0]!.body).toEqual({
      offset: 3,
      timeout: 0,
      allowed_updates: ["callback_query"],
    });
  });

  test("a group counts one person only, and without one there are no buttons", async () => {
    expect(telegramBot({ botToken: TOKEN, chatId: "-9" })).toBeUndefined();
    const { bot } = botWith(json([press(42, -9), press(43, -9)]), "42", "-9");
    const said = await bot.updates(undefined, 0, new AbortController().signal);
    expect(said.ok && said.result.map((u) => u.press !== undefined)).toEqual([
      true,
      false,
    ]);
  });

  test("whatever goes wrong, only a number comes out", async () => {
    const refusing = botWith(() => new Response(TOKEN, { status: 409 }));
    expect(await refusing.bot.send(card)).toEqual({ ok: false, status: 409 });
    const down = botWith(() => {
      throw new Error(`https://api.telegram.org/bot${TOKEN}/ down`);
    });
    expect(await down.bot.send(card)).toEqual({ ok: false, status: 0 });
    const odd = botWith(() => new Response("<html>"));
    expect(await odd.bot.updates(1, 0, new AbortController().signal)).toEqual({
      ok: false,
      status: 0,
    });
  });
});

describe("asking for answers", () => {
  let now = 0;
  let running: TelegramAnswers | undefined;
  beforeEach(() => {
    now = 1_000_000_000;
  });
  afterEach(async () => {
    await running?.stop();
    running = undefined;
  });

  /** Telegram: answers what is queued, and holds the question open when there is nothing. */
  function telegram() {
    const asked: { offset: number | undefined; wait: number }[] = [];
    const queue: Said<Update[]>[] = [];
    let release: (() => void) | undefined;
    return {
      asked,
      give(...said: Said<Update[]>[]) {
        queue.push(...said);
        release?.();
      },
      updates(offset: number | undefined, wait: number, signal: AbortSignal) {
        asked.push({ offset, wait });
        const next = queue.shift();
        if (next) return Promise.resolve(next);
        if (wait === 0)
          return Promise.resolve<Said<Update[]>>({ ok: true, result: [] });
        return new Promise<Said<Update[]>>((resolve) => {
          release = () => resolve(queue.shift() ?? { ok: true, result: [] });
          signal.addEventListener("abort", () =>
            resolve({ ok: false, status: 0 }),
          );
        });
      },
    };
  }
  const update = (id: number, data = `d${id}`): Update => ({
    id,
    press: { id: `q${id}`, data, messageId: 1 },
  });
  function answers(
    bot: ReturnType<typeof telegram>,
    handle: (
      p: Press,
      more: { together: readonly Press[]; waitedMs: number },
    ) => Promise<void>,
    heardAt?: number,
  ) {
    const warnings: string[] = [];
    const written: number[] = [];
    running = new TelegramAnswers({
      bot,
      handle,
      heard: {
        read: () => Promise.resolve(heardAt),
        write: (at) => {
          written.push(at);
          return Promise.resolve();
        },
      },
      log: { warn: (_, msg) => warnings.push(msg) },
      now: () => now,
    });
    return { its: running, warnings, written };
  }

  test("in order, each done once, with how long they can have waited", async () => {
    const bot = telegram();
    const got: unknown[] = [];
    bot.give({ ok: true, result: [update(1), { id: 2 }, update(3)] });
    const { its, written } = answers(
      bot,
      async (p, { together, waitedMs }) => {
        got.push([p.data, together.length, waitedMs]);
      },
      now - 5000,
    );
    await its.caughtUp();
    expect(bot.asked).toEqual([]);
    its.start();
    await vi.waitFor(() => expect(bot.asked).toHaveLength(2));
    expect(got).toEqual([
      ["d1", 2, 5000],
      ["d3", 2, 5000],
    ]);
    expect(bot.asked[1]!.offset).toBe(4);
    expect(written).toEqual([]);
    now += 60_000;
    bot.give({ ok: true, result: [] });
    await vi.waitFor(() => expect(written).toEqual([now]));
  });

  test("after a sleep it asks at once, and posting waits until all is followed", async () => {
    const bot = telegram();
    const got: string[] = [];
    const { its } = answers(bot, async (p) => {
      await new Promise((r) => setTimeout(r, 20));
      got.push(p.data);
    });
    its.start();
    bot.give({ ok: true, result: [] });
    await vi.waitFor(() => expect(bot.asked).toHaveLength(2));
    await its.caughtUp();
    expect(bot.asked).toHaveLength(2);
    now += 3_600_000;
    // Not to the question from before the sleep: its connection is dead.
    const waiting = its.caughtUp();
    const real = bot.updates.bind(bot);
    let first = true;
    bot.updates = (o, w, s) => {
      if (first) {
        first = false;
        return Promise.resolve({ ok: true, result: [update(1), update(2)] });
      }
      return real(o, w, s);
    };
    await waiting;
    expect(got).toEqual(["d1", "d2"]);
  });

  test("Telegram is down: posting goes on after the limit", async () => {
    const bot = telegram();
    bot.updates = () => Promise.resolve({ ok: false, status: 0 });
    const { its } = answers(bot, async () => {});
    its.start();
    const before = performance.now();
    await its.caughtUp(100);
    expect(performance.now() - before).toBeLessThan(2000);
  });

  test("another program has the bot: said once, and nobody waits for it", async () => {
    const bot = telegram();
    let asked = 0;
    bot.updates = () => {
      asked += 1;
      return Promise.resolve({ ok: false, status: 409 });
    };
    const { its, warnings } = answers(bot, async () => {});
    its.start();
    // Each time it is asked for, the pause is cut short.
    for (let i = 0; i < 6 && warnings.length === 0; i += 1)
      await its.caughtUp(1200);
    expect(warnings).toEqual([
      "telegram buttons do not work: another program reads the messages of this bot",
    ]);
    const before = asked;
    await its.caughtUp(60_000);
    expect(asked).toBe(before);
  });

  test("an answer that fails is tried again, and does not block the others for ever", async () => {
    const bot = telegram();
    const all = { ok: true as const, result: [update(1), update(2)] };
    bot.give(all, all, all);
    const got: string[] = [];
    const { its, warnings } = answers(bot, async (p) => {
      got.push(p.data);
      if (p.data === "d1") throw new Error("database down");
    });
    its.start();
    for (let i = 0; i < 5 && !got.includes("d2"); i += 1)
      await its.caughtUp(1500);
    expect(got).toEqual(["d1", "d1", "d1", "d2"]);
    expect(warnings.at(-1)).toContain("left out");
  });
});
