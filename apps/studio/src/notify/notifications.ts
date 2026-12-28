import {
  besideOf,
  CAUSE_LABELS,
  PLATFORM_LABELS,
  PRODUCT_NAME,
  STEP_KINDS,
  STEP_LABELS,
  type FailCause,
  type Platform,
  type StepKind,
} from "@media/schema";
import { and, desc, eq, exists, gt } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  event as activity,
  autopilotStart,
  post,
  video,
} from "../db/schema.js";

/** What the pipeline tells the owner about (PRD FR-NT-1; TRD §9 for storage). */
export type PipelineEvent =
  | {
      type: "gate";
      videoId: string;
      kind: StepKind;
      /** What a check found: a sentence of the Studio's own. */
      why?: string;
    }
  | { type: "done"; videoId: string }
  | {
      type: "failed";
      videoId: string;
      kind: StepKind;
      reason: string;
      cause?: FailCause;
    }
  | { type: "usage_limit"; videoId: string; kind: StepKind; retryAt: string }
  | { type: "autopilot_paused"; name: string; failures: number }
  | { type: "storage"; bytes: number };

export type PipelineListener = (event: PipelineEvent) => void;

/** Sends one plain-text message; resolves false when it could not. */
export type Sender = (text: string) => Promise<boolean>;

const REASONS: Record<string, string> = {
  usage_limit: "every agent reached its usage limit",
  invalid_output: "the output was refused",
  timeout: "it timed out",
  error: "it failed",
};

const GB = 1024 ** 3;

/** `2026-12-22 18:30 UTC`. */
function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** "Preview is", or "Preview and thumbnail are". */
function waits(kind: StepKind, both: boolean): string {
  const pair = STEP_KINDS.filter((k) => k === kind || k === besideOf(kind));
  if (!both || pair.length < 2) return `${STEP_LABELS[kind]} is`;
  const [first, second] = pair.map((k) => STEP_LABELS[k]);
  return `${first} and ${second!.toLowerCase()} are`;
}

/**
 * The message for an event (FR-NT-1): the video title and a link to the
 * Studio, never a secret, a path or an agent's error text (the Studio shows
 * the details).
 */
export function messageFor(
  event: PipelineEvent,
  title: string,
  studioUrl: string,
  /** The one beside it waits too: the storyboard and the voice, or the preview and the thumbnail. */
  both = false,
): string {
  const base = studioUrl.replace(/\/+$/, "");
  if (event.type === "storage")
    return `⚠️ Storage: ${(event.bytes / GB).toFixed(1)} GB used of the 10 GB free tier.\n${base}/`;
  if (event.type === "autopilot_paused")
    return `⏸ ${event.name}: the Autopilot paused itself. ${event.failures} videos in a row failed or still had a fault after the repair, so it makes no more until you say so.\n${base}/`;
  const link = `${base}/videos/${event.videoId}`;
  const name = `“${title}”`;
  switch (event.type) {
    case "gate":
      return `⏸ ${waits(event.kind, both)} waiting for you: ${name}${event.why ? `. ${event.why}` : ""}\n${link}`;
    case "done":
      return `✅ Video done: ${name}. The MP4 and the publish pack are ready.\n${link}`;
    case "failed":
      if (event.cause)
        return `❌ ${STEP_LABELS[event.kind]} failed (${CAUSE_LABELS[event.cause]}): ${name}\n${link}`;
      return `❌ ${STEP_LABELS[event.kind]} failed after its retries (${REASONS[event.reason] ?? "it failed"}): ${name}\n${link}`;
    case "usage_limit":
      return `⏳ Usage limit: ${STEP_LABELS[event.kind]} of ${name} is paused until ${when(event.retryAt)}.\n${link}`;
  }
}

/** FR-CA-2: a planned post is due. The link opens it in the calendar, with its files and texts. */
export function postMessage(
  due: { videoId: string; title: string; platforms: readonly Platform[] },
  studioUrl: string,
): string {
  const where = due.platforms.map((p) => PLATFORM_LABELS[p]).join(", ");
  return `📅 Time to post: “${due.title}” on ${where}\n${studioUrl.replace(/\/+$/, "")}/calendar?video=${due.videoId}`;
}

/** The `notify-test` message (V1-28b): proves the bot reaches the owner's chat. */
export function testMessage(studioUrl: string): string {
  return `🔔 ${PRODUCT_NAME} test message: notifications reach this chat.\n${studioUrl.replace(/\/+$/, "")}/`;
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  /** Whose presses count (FR-NT-3). In a chat of two it is the chat's own id; a group must name them. */
  ownerId?: string | undefined;
}

const TELEGRAM_TIMEOUT_MS = 10_000;

/**
 * Telegram's sendMessage, as plain text (no parse mode, so a title needs no
 * escaping). The token is part of the URL: the URL is never logged or thrown.
 */
export function telegramSender(
  config: TelegramConfig,
  fetchImpl: typeof fetch = fetch,
): Sender {
  const url = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
  return async (text) => {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: config.chatId,
          text,
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  };
}

export interface NotifyLog {
  warn(fields: Record<string, unknown>, msg: string): void;
}

/**
 * Turns pipeline events into messages. A failed send is logged (event type
 * and video only) and never fails the pipeline: notifications are best
 * effort. Without a sender (no bot token yet) events are dropped.
 */
export class Notifications {
  private pending = new Set<Promise<void>>();

  constructor(
    private readonly db: Db | undefined,
    private readonly send: Sender | undefined,
    private readonly studioUrl: string,
    private readonly log: NotifyLog,
  ) {}

  get enabled(): boolean {
    return this.send !== undefined;
  }

  /** A listener for JobService.onEvent; returns at once. */
  readonly handle: PipelineListener = (event) => {
    if (!this.send) return;
    const p = this.deliver(event, this.send).finally(() =>
      this.pending.delete(p),
    );
    this.pending.add(p);
  };

  /** Waits for the messages in flight (tests, shutdown). */
  async drain(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  private async deliver(event: PipelineEvent, send: Sender): Promise<void> {
    if (event.type === "done" && (await this.asksItself(event.videoId))) return;
    const title = "videoId" in event ? await this.title(event.videoId) : "";
    const pair = event.type === "gate" ? await this.pair(event) : undefined;
    // One message for the two: the owner was told, and has not been back since.
    if (pair === "told") return;
    const ok = await send(
      messageFor(event, title, this.studioUrl, pair === "both"),
    );
    if (!ok)
      this.log.warn(
        {
          event: event.type,
          ...("videoId" in event && { videoId: event.videoId }),
        },
        "telegram notification not sent",
      );
  }

  /** A finished video of the Autopilot is told by its own message, the one with the buttons. */
  private async asksItself(videoId: string): Promise<boolean> {
    const db = this.db;
    if (!db) return false;
    const rows = await db
      .select({ id: autopilotStart.id })
      .from(autopilotStart)
      .where(
        and(
          eq(autopilotStart.videoId, videoId),
          exists(
            db
              .select({ at: post.plannedAt })
              .from(post)
              .where(eq(post.videoId, videoId)),
          ),
        ),
      )
      // Best effort: better one message too many than none.
      .catch(() => []);
    return rows.length > 0;
  }

  /**
   * For a gate that opened while the one beside it waited: `told` when the owner
   * did nothing on the video since that one rang, `both` when they did.
   */
  private async pair({
    videoId,
    kind,
  }: {
    videoId: string;
    kind: StepKind;
  }): Promise<"told" | "both" | undefined> {
    const db = this.db;
    if (!db || !besideOf(kind)) return;
    const gate = async (of: StepKind) => {
      const [row] = await db
        .select({ id: activity.id, data: activity.data })
        .from(activity)
        .where(
          and(
            eq(activity.videoId, videoId),
            eq(activity.stepKind, of),
            eq(activity.type, "gate_opened"),
          ),
        )
        .orderBy(desc(activity.id))
        .limit(1);
      return row;
    };
    try {
      const beside = (await gate(kind))?.data.beside;
      const first = beside && (await gate(beside));
      if (!first) return;
      const [acted] = await db
        .select({ id: activity.id })
        .from(activity)
        .where(
          and(
            eq(activity.videoId, videoId),
            eq(activity.actor, "owner"),
            gt(activity.id, first.id),
          ),
        )
        .limit(1);
      return acted ? "both" : "told";
    } catch {
      // Best effort: better one message too many than none.
      return;
    }
  }

  private async title(videoId: string): Promise<string> {
    const [row] = this.db
      ? await this.db
          .select({ title: video.title })
          .from(video)
          .where(eq(video.id, videoId))
          .catch(() => [])
      : [];
    return row?.title ?? "a video";
  }
}
