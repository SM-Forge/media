import {
  AGENT_IDS,
  type AgentId,
  type AutopilotSettings,
  type HourEmpty,
  type PostingSettings,
} from "@media/schema";
import type { z } from "zod";
import { videoFits, type Budget } from "../ai-limits/decision.js";
import { instantOf, wallClock } from "../domain/posting.js";
import { tellingOf } from "../domain/one-yes.js";
import {
  chooseTopics,
  bestThree,
  type TopicFacts,
  type ChosenTopic,
} from "./topics-choose.js";

export const DAY = 86400000;
const HOUR = 3600000;
const WORK = 3 * HOUR;
export type Empty = z.infer<typeof HourEmpty>;
export interface ChannelFacts {
  id: string;
  on: boolean;
  stopped: boolean;
  paused: boolean;
  connected: boolean;
  settings: AutopilotSettings;
  posting: PostingSettings;
  topics: TopicFacts;
  hours: number[];
  taken: Set<number>;
  chosen: Map<number, { title: string; topicId: string | null }>;
  starts: { at: number; hour: number | null; kept: boolean }[];
  order: AgentId[];
  yeses: number;
}
export interface Capacity {
  now: number;
  budget: Budget;
  remaining: number;
  recent: number[];
}

/** Monday on the channel clock, expressed as a calendar date, not elapsed hours. */
export function week(zone: string, at: number) {
  const wall = wallClock(zone, at);
  return Math.floor(wall / DAY) - ((new Date(wall).getUTCDay() + 6) % 7);
}

/** The worker can switch AIs mid-film. Reserve room on either until its own reading catches up. */
export function afterStarts(budget: Budget, starts: readonly number[]): Budget {
  const copy = structuredClone(budget);
  for (const id of AGENT_IDS) {
    const reading = copy.limits?.[id];
    if (!reading) continue;
    const n = starts.filter((t) => t >= reading.at).length;
    if (!n) continue;
    for (const window of ["fiveHours", "week"] as const) {
      const w = reading[window];
      w.used = Math.min(100, w.used + n * budget.costs[id][window]);
      w.reset ??= reading.at + (window === "week" ? 168 : 5) * HOUR;
    }
  }
  return copy;
}

function timing(c: ChannelFacts, hour: number, now: number) {
  const { posting, settings: s } = c;
  const zone = posting.timeZone;
  const midnight = Math.floor(wallClock(zone, hour) / DAY) * DAY;
  const notice =
    s.before === "stop" ? tellingOf(hour, posting, s.quiet).at : hour;
  const night = instantOf(zone, midnight - 4 * HOUR);
  const day = instantOf(zone, midnight + 7 * HOUR);
  const makeAt =
    s.make === "now"
      ? now
      : Math.min(s.make === "day" ? day : night, notice - WORK);
  return { makeAt, notice };
}

function limit(c: ChannelFacts, cap: Capacity): Empty | null {
  if (c.stopped) return "stopped";
  if (c.paused) return "paused";
  if (!c.connected && !c.settings.byHand) return "account";
  if (cap.remaining <= 0) return "daily_maximum";
  const b = afterStarts(cap.budget, cap.recent);
  const fit = videoFits(b, cap.now, b.weekShare, c.order);
  if (fit.reason === "not known") return "limits_unknown";
  if ("agent" in fit) return null;
  return c.order.every(
    (id) => (b.limits?.[id]?.week.used ?? 0) + b.costs[id].week > b.weekShare,
  )
    ? "week_share"
    : "limits";
}

function used(t: ChosenTopic, at: number) {
  return {
    at,
    title: t.title,
    keys: t.keys,
    area: t.mark?.area ?? "",
    subject: t.mark?.subject ?? "",
  };
}

function forChannel(c: ChannelFacts, cap: Capacity) {
  const { now } = cap;
  const {
    settings: s,
    posting: { timeZone: zone },
  } = c;
  const previous = [...c.topics.used];
  const allocated = c.starts.flatMap((v) => (v.hour === null ? [] : [v.hour]));
  const count = (times: number[], at: number) =>
    times.filter((t) => week(zone, t) === week(zone, at)).length;
  const started = count(
    c.starts.map((v) => v.at),
    now,
  );
  const held = limit(c, cap);
  let reserve =
    s.reserve -
    c.starts.filter((v) => v.kept && v.hour !== null && v.hour > now).length;
  return c.hours
    .filter((h) => h > now && !c.taken.has(h))
    .map((hour) => {
      const choice = chooseTopics({
        ...c.topics,
        settings: s,
        at: hour,
        used: previous,
      });
      const options = bestThree(choice);
      const pick = c.chosen.get(hour);
      const selected = choice.ranked.find(
        (t) => t.title === pick?.title && t.topicId === pick.topicId,
      );
      const topic = selected ?? options[0];
      const ask =
        !!topic &&
        !selected &&
        (s.topic === "me" || !!topic.needsYes || !!pick);
      const { makeAt, notice } = timing(c, hour, now);
      const early = makeAt > now && reserve > 0;
      const due = makeAt <= now || early;
      const full = count(allocated, hour) >= s.maxPerWeek;
      const why: Empty | null = full
        ? "weekly_maximum"
        : !topic
          ? "no_topic"
          : ask
            ? "no_answer"
            : null;
      if (!full && topic) {
        previous.push(used(topic, hour));
        allocated.push(hour);
        if (early) reserve--;
      }
      const blocked =
        held ?? (started >= s.maxPerWeek ? "weekly_maximum" : null);
      const reason = why ?? (hour - now < WORK ? "too_late" : blocked);
      const yes =
        s.before === "yes" ||
        !!topic?.needsYes ||
        c.yeses < s.gentle ||
        !c.connected ||
        (s.before === "stop" && now + WORK > notice);
      return {
        channelId: c.id,
        hour,
        makeAt: early ? now : makeAt,
        notice,
        yes,
        ask,
        options,
        topic,
        choice,
        reason,
        due,
        full,
        ready: due && !reason,
      };
    });
}
export type Slot = ReturnType<typeof forChannel>[number];

/** Least recently served first. Give every channel a turn before a second start. */
export function plan(channels: ChannelFacts[], cap: Capacity) {
  const last = (c: ChannelFacts) =>
    c.starts.reduce((n, v) => Math.max(n, v.at), 0);
  const available = { ...cap, recent: [...cap.recent] };
  const slots: Slot[] = [];
  const turns: Slot[] = [];
  const ordered = channels
    .filter((c) => c.on)
    .sort((a, b) => last(a) - last(b) || a.id.localeCompare(b.id));
  for (const c of ordered) {
    const row = forChannel(c, available);
    slots.push(...row);
    const next = row.find((s) => s.ready);
    if (!next) continue;
    turns.push(next);
    available.remaining--;
    available.recent.push(cap.now);
  }
  return { slots, turns };
}
