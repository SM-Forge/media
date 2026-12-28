import {
  autopilotSettings,
  REPAIRS_PER_VIDEO,
  type HourEmpty,
} from "@media/schema";
import { and, asc, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  autopilotStart,
  channel,
  channelPosting,
  video,
} from "../db/schema.js";
import { dayIn } from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";
import { clearCheck } from "./checks.js";
import { logDecision } from "./log.js";
import type { Repaired } from "./repairs.js";
import { lockAutopilot, lockAutopilotForAll } from "./settings.js";
import { readStops } from "./stop.js";

type Empty = z.infer<typeof HourEmpty>;

/** Why nothing was started. All but the last four are reasons of `hour_empty` in the log. */
export interface Refusal {
  why:
    | Extract<
        Empty,
        | "stopped"
        | "paused"
        | "daily_maximum"
        | "week_share"
        | "limits"
        | "limits_unknown"
      >
    /** Its Autopilot is switched off. */
    | "off"
    /** It is archived, a sample, or gone. */
    | "no_channel"
    /** Only of a repair: its video has none coming, or had it already. */
    | "not_due"
    /** Only of a repair: the owner wants to be asked first, by now. */
    | "asks_first";
  /** When it is worth asking again, where that is known. */
  until?: Date | undefined;
}

/**
 * Whether the AI has room for a whole video (#398). Called while the locks are
 * held, so it only looks at what is known already and asks nobody.
 */
export type AiCheck = (now: {
  tx: Tx;
  channelId: string;
  /** Percent of an AI's week. */
  weekShare: number;
  now: Date;
}) => Promise<Refusal | null> | Refusal | null;

/** What the Autopilot may begin. Only a video counts against the daily maximum. */
type Work = "video" | "topics" | "repair";

/**
 * The permission to begin one thing, in the transaction that checked it. It can
 * only come from `startByItself`: the class is not exported, and with its private
 * part nothing else has this type. Code that begins something for the Autopilot
 * takes one, not a `Tx`, and calls `use` before it begins.
 */
class Permission<W extends Work> {
  readonly #work: W;
  #good = true;
  constructor(
    readonly tx: Tx,
    readonly channelId: string,
    work: W,
  ) {
    this.#work = work;
  }
  get work(): W {
    return this.#work;
  }
  /** Good for one thing, as only one is counted, and only until `begin` is done. */
  use(): void {
    if (!this.#good)
      throw new Error("this permission of the Autopilot is used up");
    this.#good = false;
  }
  end(): void {
    this.#good = false;
  }
}
export type MayStart<W extends Work> = Permission<W>;

interface Ask {
  channelId: string;
  /** The planner's clock (tests move it). */
  now?: Date;
}
/** A new video; the check of the AI limits cannot be forgotten. */
export interface AskVideo extends Ask {
  what: "video";
  ai: AiCheck;
  /** The posting hour it is for. */
  hour?: Date;
  sensitive?: boolean;
  topicId?: string;
}
/** Work of an AI on topics: a search, or choosing among them. */
export interface AskTopics extends Ask {
  what: "topics";
}

/** The one repair of a video whose check asked for it (#402). It takes none of the day's videos. */
export interface AskRepair extends Ask {
  what: "repair";
  videoId: string;
  ai: AiCheck;
}

export type Started<T> =
  { started: true; result: T } | ({ started: false } & Refusal);

/**
 * THE ONLY WAY the Autopilot begins anything (PRD FR-AP-2, FR-AP-3, ADR-M25).
 * Nothing else may create a video, start one, or give an AI work for it: not
 * the planner, not a page, not a check that repairs.
 *
 * In one transaction with the start it looks at the Stop (for everything and for
 * the channel), the channel's switch, its pause, for a video the daily
 * maximum, for a video and a repair the AI limits, and writes the start down. The locks last until the
 * start is committed, so a Stop pressed at that moment waits for it or prevents
 * it, and of two starts at one moment the second one counts the first.
 *
 * `begin` does all of its work in `may.tx`; if it throws, nothing has happened.
 * A refusal is an answer, not an error, and is not logged here: who asks every
 * minute logs it once (`hour_empty`).
 *
 * Locks, in this order: for a repair its video, then channel, `settings`, the channel's `autopilot_channel`,
 * `autopilot`, then what `begin` takes: the new video, the queue.
 */
export function startByItself(
  db: Db,
  ask: AskVideo,
  begin: (may: MayStart<"video">) => Promise<{ id: string; title: string }>,
): Promise<Started<{ id: string; title: string }>>;
export function startByItself<T>(
  db: Db,
  ask: AskTopics,
  begin: (may: MayStart<"topics">) => Promise<T>,
): Promise<Started<T>>;
export function startByItself(
  db: Db,
  ask: AskRepair,
  begin: (may: MayStart<"repair">) => Promise<Repaired | null>,
): Promise<Started<Repaired>>;
export function startByItself(
  db: Db,
  ask: AskVideo | AskTopics | AskRepair,
  begin: (may: never) => Promise<unknown>,
): Promise<Started<unknown>> {
  return db.transaction(async (tx) => {
    const { channelId, now = new Date() } = ask;
    if (ask.what === "repair" && !(await repairDue(tx, ask)))
      return { started: false, why: "not_due" };
    const refused = await channelRefuses(
      tx,
      channelId,
      ask.what === "video" && !!ask.hour,
    );
    if (refused) return { started: false, ...refused };
    const run = async () => {
      const may = new Permission<Work>(tx, channelId, ask.what);
      try {
        return await (begin as (may: Permission<Work>) => unknown)(may);
      } finally {
        may.end();
      }
    };
    if (ask.what === "topics") return { started: true, result: await run() };

    if (ask.what === "repair") {
      // It may have waited, and the owner changed the mode meanwhile.
      const { check } = autopilotSettings(await lockAutopilot(tx, channelId));
      if (check === "ask") return { started: false, why: "asks_first" };
      const { weekShare } = await lockAutopilotForAll(tx);
      const full = await ask.ai({ tx, channelId, weekShare, now });
      if (full) return { started: false, ...full };
      const { videoId } = ask;
      const repaired = (await run()) as Repaired | null;
      await clearCheck(tx, videoId);
      if (!repaired) return { started: false, why: "not_due" };
      await tx
        .update(autopilotStart)
        .set({ repairs: sql`${autopilotStart.repairs} + 1` })
        .where(eq(autopilotStart.videoId, videoId));
      await logDecision(tx, {
        kind: "video_repaired",
        channelId,
        videoId,
        details: repaired,
      });
      return { started: true, result: repaired };
    }

    const { dailyMax, weekShare } = await lockAutopilotForAll(tx);
    const { started } = await startedToday(tx, now);
    if (started >= dailyMax) return { started: false, why: "daily_maximum" };
    const full = await ask.ai({ tx, channelId, weekShare, now });
    if (full) return { started: false, ...full };

    const made = (await run()) as { id: string; title: string };
    await tx.insert(autopilotStart).values({
      channelId,
      videoId: made.id,
      startedAt: now,
      sensitive: ask.sensitive ?? false,
      hour: ask.hour ?? null,
    });
    await logDecision(tx, {
      kind: "video_started",
      channelId,
      videoId: made.id,
      topicId: ask.topicId,
      hour: ask.hour,
      details: { title: made.title, today: started + 1, dailyMax },
    });
    return { started: true, result: made };
  });
}

/** Locks the video; whoever repairs it first leaves nothing for the second. */
async function repairDue(
  tx: Tx,
  { videoId, channelId }: AskRepair,
): Promise<boolean> {
  await tx
    .select({ id: video.id })
    .from(video)
    .where(eq(video.id, videoId))
    .for("update");
  const [its] = await tx
    .select()
    .from(autopilotStart)
    .where(eq(autopilotStart.videoId, videoId));
  return (
    its?.channelId === channelId &&
    its.checkState === "repair" &&
    its.repairs < REPAIRS_PER_VIDEO
  );
}

/** What holds the channel back, whatever is to be started. Its rows stay locked. */
async function channelRefuses(
  tx: Tx,
  channelId: string,
  calendar: boolean,
): Promise<Refusal | null> {
  const [c] = await tx
    .select({ archivedAt: channel.archivedAt, sample: channel.sample })
    .from(channel)
    .where(eq(channel.id, channelId))
    .for("share");
  if (!c || c.archivedAt || c.sample) return { why: "no_channel" };
  if (calendar)
    await tx
      .select({ id: channelPosting.channelId })
      .from(channelPosting)
      .where(eq(channelPosting.channelId, channelId))
      .for("update");
  const stops = await readStops(tx, channelId);
  if (stops.all || stops.channel) return { why: "stopped" };
  const { on } = await lockAutopilot(tx, channelId);
  if (!on) return { why: "off" };
  const [row] = await tx
    .select({ pausedAt: autopilotChannel.pausedAt })
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, channelId));
  return row!.pausedAt ? { why: "paused" } : null;
}

const DAY_MS = 24 * 60 * 60_000;

/** The clock of the owner's day: that of the oldest channel with posting hours. */
export async function ownerZone(db: Db | Tx): Promise<string> {
  const [oldest] = await db
    .select({ zone: channelPosting.timeZone })
    .from(channelPosting)
    .innerJoin(channel, eq(channel.id, channelPosting.channelId))
    .where(
      and(
        sql`${channel.archivedAt} is null`,
        eq(channel.sample, false),
        ne(channelPosting.hours, []),
      ),
    )
    .orderBy(asc(channel.createdAt), asc(channel.id))
    .limit(1);
  return oldest?.zone ?? "UTC";
}

/**
 * The owner's day and what the Autopilot began in it, on all channels. The day
 * is that of the oldest channel with posting hours, UTC without one: a new
 * channel never moves it, which would open the daily maximum a second time.
 */
export async function startedToday(
  db: Db | Tx,
  now: Date,
): Promise<{ day: string; timeZone: string; started: number }> {
  const timeZone = await ownerZone(db);
  const day = dayIn(timeZone, now);
  // No day is longer than 25 hours; the calendar there decides about the rest.
  const near = await db
    .select({ at: autopilotStart.startedAt })
    .from(autopilotStart)
    .where(
      and(
        gt(autopilotStart.startedAt, new Date(now.getTime() - 2 * DAY_MS)),
        lt(autopilotStart.startedAt, new Date(now.getTime() + 2 * DAY_MS)),
      ),
    );
  const started = near.filter((s) => dayIn(timeZone, s.at) === day).length;
  return { day, timeZone, started };
}
