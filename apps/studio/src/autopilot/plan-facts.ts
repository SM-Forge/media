import {
  autopilotSettings,
  changeAutopilot,
  DEFAULT_POSTING,
  type AutopilotChange,
  type PostingHours,
} from "@media/schema";
import { and, eq, gte, isNull, inArray, or, gt } from "drizzle-orm";
import type { Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelPosting,
  settings,
  post,
  video,
} from "../db/schema.js";
import { hoursBetween, instantOf, wallClock } from "../domain/posting.js";
import { NotFoundError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import { freeHours } from "../posting/planning.js";
import { leftEmpty } from "./one-yes.js";
import { DAY, type ChannelFacts, type Capacity } from "./plan.js";
import { stateOf, autopilotForAll } from "./settings.js";
import { startedToday } from "./start.js";
import { topicFacts } from "./topics.js";

export async function capacity(
  db: Db | Tx,
  budget: Budget,
  now: number,
): Promise<Capacity> {
  const { dailyMax, weekShare } = await autopilotForAll(db);
  const { started } = await startedToday(db, new Date(now));
  const recent = await db
    .select({ at: autopilotStart.startedAt })
    .from(autopilotStart)
    .where(gte(autopilotStart.startedAt, new Date(now - DAY)));
  return {
    budget: { ...budget, weekShare },
    now,
    remaining: dailyMax - started,
    recent: recent.map((r) => +r.at),
  };
}

export interface Draft {
  change?: AutopilotChange | undefined;
  posting?: PostingHours | undefined;
}

export async function factsOf(
  db: Db | Tx,
  id: string,
  now: number,
  draft?: Draft,
) {
  const [row] = await db
    .select({ c: channel, a: autopilotChannel, p: channelPosting })
    .from(channel)
    .leftJoin(autopilotChannel, eq(channel.id, autopilotChannel.channelId))
    .leftJoin(channelPosting, eq(channel.id, channelPosting.channelId))
    .where(
      and(
        eq(channel.id, id),
        eq(channel.sample, false),
        isNull(channel.archivedAt),
        isNull(channel.deletingAt),
      ),
    );
  if (!row) throw new NotFoundError("Channel not found");
  const { c, a, p } = row;
  const state = changeAutopilot(stateOf(a ?? undefined), draft?.change ?? {});
  const rules = autopilotSettings(state);
  const posting = { ...(p ?? DEFAULT_POSTING), ...draft?.posting };
  const from = draft ? now : (a?.plannedThrough?.getTime() ?? now);
  const to = instantOf(
    posting.timeZone,
    wallClock(posting.timeZone, now) + 7 * DAY,
  );
  const hours = hoursBetween(posting, from, to);
  const free = new Set(
    (await freeHours(db, id, posting, from, to)).map(Number),
  );
  const taken = new Set([
    ...(await leftEmpty(db, id)),
    ...hours.filter((h) => !free.has(h)),
  ]);
  for (const h of await leftByOwner(db, id, from)) taken.add(h);
  const starts = await db
    .select()
    .from(autopilotStart)
    .where(eq(autopilotStart.channelId, id));
  for (const v of starts) if (v.hour) taken.add(+v.hour);
  const decisions = await db
    .select()
    .from(autopilotDecision)
    .where(
      and(
        eq(autopilotDecision.channelId, id),
        gte(autopilotDecision.hour, new Date(from)),
        inArray(autopilotDecision.kind, [
          "hour_filled",
          "hour_empty",
          "topic_chosen",
          "hour_missed",
        ]),
      ),
    )
    .orderBy(autopilotDecision.id);
  const chosen: ChannelFacts["chosen"] = new Map();
  for (const d of decisions) {
    if (d.kind === "topic_chosen")
      chosen.set(+d.hour!, {
        title: (d.details as { title: string }).title,
        topicId: d.topicId,
      });
    else taken.add(+d.hour!);
  }
  const [global] = await db.select({ at: settings.stoppedAt }).from(settings);
  const connected =
    (await db.$count(
      account,
      and(
        eq(account.channelId, id),
        eq(account.state, "connected"),
        isNull(account.closingAt),
        or(isNull(account.endsAt), gt(account.endsAt, new Date(now))),
        inArray(
          account.platform,
          c.platforms.filter((p) => p !== "tiktok"),
        ),
      ),
    )) > 0;
  const topics = await topicFacts(db, id, {
    now: new Date(now),
    hour: new Date(now),
    settings: rules,
  });
  const facts: ChannelFacts = {
    id,
    on: !!draft || state.on,
    stopped: !!(global?.at || p?.stoppedAt),
    paused: !!a?.pausedAt,
    connected,
    settings: rules,
    posting,
    topics,
    hours,
    taken,
    chosen,
    order: c.agentOrder,
    yeses: starts.filter((v) => v.yesAt).length,
    starts: starts.map((v) => ({
      at: +v.startedAt,
      hour: v.hour && +v.hour,
      kept: !!v.videoId && !v.noAt && v.ended !== "failed",
    })),
  };
  return { facts, a, starts, name: c.name, from };
}

/** Any post at this hour, even a stopped one, belongs to the owner. */
export async function leftByOwner(db: Db | Tx, id: string, from: number) {
  const rows = await db
    .select({ at: post.plannedAt })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(
      and(
        eq(video.channelId, id),
        gte(post.plannedAt, new Date(from)),
        eq(post.state, "stopped"),
      ),
    );
  return new Set(rows.map((r) => +r.at));
}
