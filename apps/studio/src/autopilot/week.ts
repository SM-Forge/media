import {
  autopilotModes,
  freshClaude,
  freshReading,
  type AgentId,
  type AiLimits,
  type WeekPreview,
} from "@media/schema";
import { and, eq, inArray } from "drizzle-orm";
import { storedBudget } from "../ai-limits/service.js";
import type { Db } from "../db/client.js";
import { autopilotStart, post, video } from "../db/schema.js";
import { lastWord } from "./owner-hours.js";
import {
  PROMISED,
  wasPromised,
  WORK,
  type ChannelFacts,
  type Slot,
} from "./plan.js";
import { sameTopic } from "./topics-choose.js";
import type { Sensitivity } from "./topics-sensitive.js";
import { planWeek, type Draft } from "./plan-facts.js";

/** As many ideas as anybody reads. */
const MAX_IDEAS = 30;

/** With what is stored of the AI limits, as the daily view: no worker is asked for a reading. */
export async function previewWeek(
  db: Db,
  id: string,
  draft: Draft = {},
  now = Date.now(),
  cron?: string | null,
): Promise<WeekPreview> {
  const budget = await storedBudget(db, now);
  const { facts, slots, cap } = await planWeek(db, {
    ...{ id, draft, now, budget, cron },
  });
  const videos = slots.filter((s) => s.topic && !s.dead).length;
  const ai = facts.order.map((agent) => ({
    agent,
    ...budget.costs[agent],
    weekForVideos: videos * budget.costs[agent].week,
    used: weekUsed(budget.limits, agent, now),
  }));
  const hours = slots.map((slot) => ({
    hour: iso(slot.hour),
    decision: facts.decisions.get(slot.hour) ?? null,
    makeAt: iso(slot.makeAt),
    requestedMakeAt:
      slot.requestedMakeAt === null ? null : iso(slot.requestedMakeAt),
    earlyStarts: slot.earlyStarts,
    tellAt:
      facts.settings.before === "stop" && !slot.yes ? iso(slot.notice) : null,
    yes: slot.yes,
    yesWhy: yesWhy(facts, slot),
    ask: slot.ask,
    topic: slot.topic?.title ?? null,
    topicId: slot.topic?.topicId ?? null,
    chosen: isChosen(facts, slot),
    selection: facts.selections.get(slot.hour) ?? null,
    searchAt: slot.searchAt === null ? null : iso(slot.searchAt),
    warnings: slot.warnings,
    options: withTopic(slot).map(
      ({ topicId, title, points, why, needsYes }) => {
        const told = wasPromised(facts, slot.hour, { title, topicId });
        const its = needsYes ?? (told ? PROMISED : null);
        return {
          ...{ topicId, title, points, why },
          sensitive: !!its,
          unsure: unsure(its),
        };
      },
    ),
    reason: slot.reason,
    latest: iso(slot.hour - WORK),
    empty: emptyWhy(slot),
  }));
  return {
    timeZone: facts.posting.timeZone,
    connected: facts.connected,
    held: facts.stopped ? "stopped" : facts.paused ? "paused" : null,
    hours,
    taken: await takenHours(db, facts, now),
    ideas: ideasOf(slots),
    videos,
    ai,
    weekShare: budget.weekShare,
    remainingToday: cap.remaining,
    modes: autopilotModes(facts.settings),
  };
}

const unsure = (s: Sensitivity | null | undefined) =>
  s?.kind === "unsure" ? s.reason : null;

const iso = (at: number) => new Date(at).toISOString();

function weekUsed(limits: AiLimits | null, agent: AgentId, now: number) {
  const reading =
    agent === "claude-cli"
      ? freshClaude(limits?.[agent], now)
      : freshReading(limits?.[agent], now);
  return reading?.week.used ?? null;
}

const isChosen = ({ chosen }: ChannelFacts, { hour, topic }: Slot) => {
  const its = chosen.get(hour);
  return !!its && !!topic && sameTopic(its, topic);
};
/** What the owner chose can have fewer points than the best three. */
const withTopic = ({ topic, options }: Slot) =>
  topic &&
  !options.some((o) => o.title === topic.title && o.topicId === topic.topicId)
    ? [topic, ...options]
    : options;

/** Whatever holds the whole channel now, this hour would get no video. */
function emptyWhy({ topic, full, late, dead }: Slot) {
  if (full) return "weekly_maximum";
  if (late) return "too_late";
  return topic ? dead : "no_topic";
}

/** The first of the planner's reasons that holds (`forChannel`). */
function yesWhy(
  c: ChannelFacts,
  { yes, topic }: Slot,
): WeekPreview["hours"][number]["yesWhy"] {
  if (!yes) return null;
  if (!c.connected && c.settings.byHand) return "by_hand";
  if (c.settings.before === "yes") return "always";
  if (topic?.needsYes)
    return topic.needsYes === PROMISED ? "promised" : "sensitive";
  if (c.yeses < c.settings.gentle) return "first";
  return c.connected ? "short" : "by_hand";
}

/** What the first free hour could choose from: nothing of the week is used yet. */
function ideasOf(slots: Slot[]): WeekPreview["ideas"] {
  const choice = slots.find((s) => s.choice)?.choice;
  if (!choice) return [];
  const { ranked, leftOut } = choice;
  return [
    ...ranked.map((t) => ({ ...t, leftOut: null, sensitive: t.needsYes })),
    ...leftOut.toSorted((a, b) => (b.points ?? 0) - (a.points ?? 0)),
  ]
    .slice(0, MAX_IDEAS)
    .map(({ title, points, why, leftOut: left, sensitive }) => ({
      title,
      points,
      why,
      leftOut: left,
      unsure: unsure(sensitive),
    }));
}

/** The hours of the week that are not free: a post, a video being made, or left empty. */
async function takenHours(
  db: Db,
  { id, hours, taken, decisions }: ChannelFacts,
  now: number,
): Promise<WeekPreview["taken"]> {
  const at = hours.filter((h) => h > now && taken.has(h));
  if (!at.length) return [];
  const dates = at.map((h) => new Date(h));
  const about = { videoId: video.id, title: video.title };
  const found = [
    ...(await db
      .selectDistinct({ hour: post.plannedAt, ...about })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(and(eq(video.channelId, id), inArray(post.plannedAt, dates)))),
    ...(await db
      .select({ hour: autopilotStart.hour, ...about })
      .from(autopilotStart)
      .innerJoin(video, eq(video.id, autopilotStart.videoId))
      .where(
        and(
          eq(autopilotStart.channelId, id),
          inArray(autopilotStart.hour, dates),
        ),
      )),
  ];
  const last = await Promise.all(dates.map((hour) => lastWord(db, id, hour)));
  return at.map((h, i) => {
    const its = found.find((f) => Number(f.hour) === h);
    return {
      hour: iso(h),
      decision: decisions.get(h) ?? null,
      title: its?.title ?? null,
      videoId: its?.videoId ?? null,
      left: !its && last[i] === "left",
    };
  });
}
