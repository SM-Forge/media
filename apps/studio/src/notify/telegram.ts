import { z } from "zod";
import type { TelegramConfig } from "./notifications.js";

// The Bot API with buttons (PRD FR-NT-3, ADR-M21). Every call goes out from the
// Studio, the answers too: Telegram never calls it, so it opens no port.

export type Button =
  | { text: string; url: string }
  /** What Telegram gives back on a press: which message, which answer. No secret. */
  | { text: string; data: string };

/** Plain text, so a title needs no escaping. The first line is bold. */
export interface Card {
  text: string;
  buttons: Button[][];
}

/** `status` 0: no answer. Never an error text: the token is part of each address. */
export type Said<T> = { ok: true; result: T } | { ok: false; status: number };

export interface Press {
  /** To answer it with. */
  id: string;
  data: string;
  messageId: number;
}
export interface Update {
  id: number;
  /** Absent: not the owner, or not in their chat. */
  press?: Press;
}

export interface Bot {
  send(card: Card): Promise<Said<number>>;
  edit(messageId: number, card: Card): Promise<Said<unknown>>;
  /** Takes the buttons off a message whose text is not known any more. */
  clear(messageId: number): Promise<Said<unknown>>;
  /** The short note over the chat; `alert`: one to be closed. */
  answer(pressId: string, text: string, alert: boolean): Promise<Said<unknown>>;
  /** What came since. Asking from `offset` tells Telegram that the ones before are done. */
  updates(
    offset: number | undefined,
    waitSeconds: number,
    signal: AbortSignal,
  ): Promise<Said<Update[]>>;
}

const TIMEOUT_MS = 10_000;
const NOTE_LIMIT = 200;

const Sent = z.object({ message_id: z.number() });
const Id = z.union([z.number(), z.string()]).transform(String);
/** Loose: one update that looks different must not block those after it. */
const Updates = z.array(
  z.object({ update_id: z.number(), callback_query: z.unknown().optional() }),
);
const Query = z.object({
  id: z.string(),
  from: z.object({ id: Id }),
  data: z.string(),
  message: z.object({ message_id: z.number(), chat: z.object({ id: Id }) }),
});

/** Undefined: nobody is known whose press would count, so there are no buttons. */
export function telegramBot(
  config: TelegramConfig,
  fetchImpl: typeof fetch = fetch,
): Bot | undefined {
  const { botToken, chatId, ownerId } = config;
  if (!ownerId) return undefined;

  const call = async <T>(
    method: string,
    body: object,
    shape: z.ZodType<T>,
    signal: AbortSignal = AbortSignal.timeout(TIMEOUT_MS),
  ): Promise<Said<T>> => {
    try {
      const res = await fetchImpl(
        `https://api.telegram.org/bot${botToken}/${method}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
      );
      if (!res.ok) {
        await res.body?.cancel();
        return { ok: false, status: res.status };
      }
      const { result } = z
        .object({ result: z.unknown() })
        .parse(await res.json());
      return { ok: true, result: shape.parse(result) };
    } catch {
      return { ok: false, status: 0 };
    }
  };
  const content = ({ text, buttons }: Card) => ({
    chat_id: chatId,
    text,
    entities: [
      { type: "bold", offset: 0, length: text.split("\n")[0]!.length },
    ],
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: buttons.map((row) =>
        row.map((b) =>
          "url" in b
            ? { text: b.text, url: b.url }
            : { text: b.text, callback_data: b.data },
        ),
      ),
    },
  });
  const its = (callback: unknown): Press | undefined => {
    const q = Query.safeParse(callback).data;
    if (!q || q.from.id !== ownerId || q.message.chat.id !== chatId) return;
    return { id: q.id, data: q.data, messageId: q.message.message_id };
  };

  return {
    async send(card) {
      const said = await call("sendMessage", content(card), Sent);
      return said.ok ? { ok: true, result: said.result.message_id } : said;
    },
    edit: (messageId, card) =>
      call(
        "editMessageText",
        { ...content(card), message_id: messageId },
        z.unknown(),
      ),
    clear: (messageId) =>
      call(
        "editMessageReplyMarkup",
        {
          chat_id: chatId,
          message_id: messageId,
          reply_markup: { inline_keyboard: [] },
        },
        z.unknown(),
      ),
    answer: (id, text, alert) =>
      call(
        "answerCallbackQuery",
        {
          callback_query_id: id,
          text:
            text.length > NOTE_LIMIT
              ? `${text.slice(0, NOTE_LIMIT - 1)}…`
              : text,
          show_alert: alert,
        },
        z.unknown(),
      ),
    async updates(offset, waitSeconds, signal) {
      const said = await call(
        "getUpdates",
        {
          ...(offset !== undefined && { offset }),
          timeout: waitSeconds,
          allowed_updates: ["callback_query"],
        },
        Updates,
        AbortSignal.any([
          signal,
          AbortSignal.timeout(waitSeconds * 1000 + TIMEOUT_MS),
        ]),
      );
      if (!said.ok) return said;
      return {
        ok: true,
        result: said.result.map((u) => {
          const press = its(u.callback_query);
          return { id: u.update_id, ...(press && { press }) };
        }),
      };
    },
  };
}
