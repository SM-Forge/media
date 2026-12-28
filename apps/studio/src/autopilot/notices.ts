import { autopilotSettings, sayDecision, type HourEmpty } from "@media/schema";
import { and, eq, gt, isNotNull, isNull, like, lt, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  channel,
  channelPosting,
  postMessage,
} from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import { isQuiet } from "../domain/one-yes.js";
import { stateOf } from "./settings.js";

/** An hour the owner is still to be told about. */
export interface Notice {
  hour: string;
  why: z.infer<typeof HourEmpty> | "missed";
}

interface Waiting {
  name: string;
  timeZone: string;
  notices: readonly Notice[];
}

/** Telegram takes 4096 characters. */
const MAX_CHANNELS = 15;
const because = (why: Notice["why"]) =>
  why === "missed"
    ? "The video was not finished in time. Its checks are never hurried."
    : sayDecision({ kind: "hour_empty", details: { why } }, String).why;

/** One message, however many channels and hours: which, how many, and why. */
export function sayNotices(all: readonly Waiting[]): string {
  const n = all.reduce((sum, c) => sum + c.notices.length, 0);
  const channels = all.map(({ name, timeZone, notices }) => {
    const clock = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    const times = notices
      .map((x) => Date.parse(x.hour))
      .sort((a, b) => a - b)
      .map((t) => clock.format(t));
    const whys = new Map<Notice["why"], number>();
    for (const { why } of notices) whys.set(why, (whys.get(why) ?? 0) + 1);
    const when =
      times.length === 1
        ? times[0]!
        : `${times.length} hours, ${times[0]!} to ${times.at(-1)!}`;
    return [
      `${name.slice(0, 80)}: ${when}`,
      ...[...whys].map(([why, times]) =>
        whys.size === 1 ? because(why) : `${times} ×: ${because(why)}`,
      ),
    ].join("\n");
  });
  const more = channels.length - MAX_CHANNELS;
  return [
    n === 1
      ? "The Autopilot left a posting hour without a video."
      : `The Autopilot left ${n} posting hours without a video.`,
    ...channels.slice(0, MAX_CHANNELS),
    ...(more > 0 ? [`And ${more} more channels.`] : []),
  ].join("\n\n");
}

/** Which message of the Autopilot said before the hour that it stays empty, and why. */
const SAID = {
  no_topic: "no_topic",
  no_answer: "topic",
  account: "account",
  limits: "limits",
  week_share: "week_share",
} as const;
async function toldBefore(tx: Tx, channelId: string, n: Notice) {
  const said = Object.hasOwn(SAID, n.why)
    ? SAID[n.why as keyof typeof SAID]
    : undefined;
  if (!said) return false;
  const hour = new Date(n.hour);
  const about: Record<NonNullable<typeof said>, string> = {
    topic: `${channelId}/${+hour}`,
    no_topic: `${channelId}/${+hour}/no_topic`,
    account: `${channelId}/%/account`,
    limits: "%/limits",
    week_share: "%/week_share",
  };
  return (
    (await tx.$count(
      postMessage,
      and(
        eq(postMessage.kind, said === "topic" ? "ap_topic" : "ap_note"),
        like(postMessage.about, about[said]),
        or(isNotNull(postMessage.shown), eq(postMessage.muted, true)),
        lt(postMessage.createdAt, hour),
        or(
          isNull(postMessage.doneAt),
          gt(postMessage.doneAt, new Date(+hour - 3 * 3_600_000)),
        ),
      ),
    )) > 0
  );
}

const waiting = sql`${autopilotChannel.notices} <> '[]'::jsonb`;

/**
 * Tells about all channels in one message, those in their quiet hours later.
 * Sent first, then marked (as in ADR-M27): a crash in between says it twice,
 * never not at all. One pass at a time does it, so two do not both send.
 */
export async function tellNotices(
  db: Db,
  tell: ((text: string) => Promise<boolean>) | undefined,
  now: number,
): Promise<void> {
  if ((await db.$count(autopilotChannel, waiting)) === 0) return;
  // Nobody to tell: the log has it.
  if (!tell) {
    await db.update(autopilotChannel).set({ notices: [] }).where(waiting);
    return;
  }
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ mine: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext('autopilot-notices')) as mine`,
    );
    if (!rows[0]!.mine) return;
    const found = await tx
      .select({ a: autopilotChannel, name: channel.name, p: channelPosting })
      .from(autopilotChannel)
      .innerJoin(channel, eq(channel.id, autopilotChannel.channelId))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .where(
        and(waiting, isNull(channel.archivedAt), isNull(channel.deletingAt)),
      )
      .orderBy(channel.name, channel.id);
    const told = found
      .map(({ a, name, p }) => ({
        id: a.channelId,
        name,
        timeZone: p?.timeZone ?? "UTC",
        quiet: autopilotSettings(stateOf(a)).quiet,
        notices: a.notices,
      }))
      .filter((c) => !c.quiet || !isQuiet(c.timeZone, now));
    const news: typeof told = [];
    for (const c of told) {
      const its: Notice[] = [];
      for (const n of c.notices)
        if (!(await toldBefore(tx, c.id, n))) its.push(n);
      if (its.length) news.push({ ...c, notices: its });
    }
    if (!told.length) return;
    // Not taken: it is tried again in a minute.
    if (news.length && !(await tell(sayNotices(news)))) return;
    for (const { id, notices } of told.sort((a, b) => (a.id < b.id ? -1 : 1)))
      await tx
        .update(autopilotChannel)
        .set({
          notices: sql`coalesce((select jsonb_agg(n.value order by n.nr) from jsonb_array_elements(${autopilotChannel.notices}) with ordinality as n(value, nr) where n.nr > ${notices.length}), '[]'::jsonb)`,
        })
        .where(eq(autopilotChannel.channelId, id));
  });
}
