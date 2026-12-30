import {
  AGENT_IDS,
  type AgentId,
  type AutopilotSettings,
  type HourEmpty,
  type PlanWarning,
  type PostingSettings,
  type TopicSelection,
  type WeekHour,
} from "@media/schema";
import type { z } from "zod";
import { videoFits, type Budget } from "../ai-limits/decision.js";
import { dayIn } from "../domain/autopilot.js";
import { instantOf, wallClock } from "../domain/posting.js";
import { tellingOf } from "../domain/one-yes.js";
import { afterSearch, searchOn, type Searches } from "./searches.js";
import {
  chooseTopics,
  sameTopic,
  bestThree,
  type TopicChoice,
  type TopicFacts,
  type ChosenTopic,
} from "./topics-choose.js";

export const DAY = 86400000;
const HOUR = 3600000;
export const WORK = 3 * HOUR;
export const PROMISED = {
  kind: "unsure" as const,
  reason: "You were told that you see it before it goes out.",
};
export type Empty = z.infer<typeof HourEmpty>;
export interface ChannelFacts {
  id: string;
  on: boolean;
  stopped: boolean;
  paused: boolean;
  connected: boolean;
  settings: AutopilotSettings;
  posting: PostingSettings;
  /** Null: not read, as no hour near enough needs a topic (`wantsTopics`). */
  topics: TopicFacts | null;
  /** The whole week is asked for, not only the hours a pass can begin now. */
  whole: boolean;
  hours: number[];
  taken: Set<number>;
  /** By hour: the number of its latest decision (`HourDecision`). */
  decisions: Map<number, number>;
  /** What is selected for each hour ahead (`selection.ts`). */
  selections: Map<number, TopicSelection>;
  /** Of these, what the owner chose: confirmed or locked. */
  chosen: Map<number, { title: string; topicId: string | null }>;
  searches: Searches;
  /**
   * "You see it before it goes out" was said of this topic for this hour: when it
   * was asked about (`topic_asked`), or when it was chosen (`seeFirst`). It holds
   * for the two together, so not for another topic, and again when this one is back.
   */
  promised: { hour: number; title: string; topicId: string | null }[];
  /** Those of the last two weeks, and those for hours ahead. */
  starts: { at: number; hour: number | null; kept: boolean }[];
  /** The owner wants the video of this hour made now, whenever it was planned (`startable`). */
  makeNow?: number;
  /** When it last began a video, ever. */
  last: number;
  order: AgentId[];
  yeses: number;
}
export const wasPromised = (
  { promised }: ChannelFacts,
  hour: number,
  { title, topicId }: { title: string; topicId: string | null },
) =>
  promised.some(
    (p) =>
      p.hour === hour &&
      p.topicId === topicId &&
      // The owner's own ideas are the same whatever their capitals.
      p.title.toLowerCase() === title.toLowerCase(),
  );
export interface Capacity {
  now: number;
  budget: Budget;
  remaining: number;
  /** The clock of the owner's day, which `remaining` counts in. */
  zone: string;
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
  const schedule = c.makeNow === hour ? "now" : s.make;
  if (schedule === "now")
    return {
      makeAt: now,
      requestedMakeAt: null,
      notice,
      earlyStarts: [] as WeekHour["earlyStarts"],
    };
  const { daysBefore, time } =
    typeof schedule === "object"
      ? schedule
      : schedule === "day"
        ? { daysBefore: 0, time: "07:00" }
        : { daysBefore: 1, time: "20:00" };
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const requestedMakeAt = instantOf(
    zone,
    midnight - daysBefore * DAY + hours * HOUR + minutes * 60_000,
  );
  const latest = notice - WORK;
  const earlyStarts: WeekHour["earlyStarts"] = [];
  if (requestedMakeAt > latest)
    earlyStarts.push(notice < hour ? "owner_notice" : "production_deadline");
  return {
    makeAt: Math.min(requestedMakeAt, latest),
    requestedMakeAt,
    notice,
    earlyStarts,
  };
}

/** What holds back the whole channel, whatever the hour. */
function holds(c: ChannelFacts): Empty | null {
  if (c.stopped) return "stopped";
  if (c.paused) return "paused";
  return c.connected || c.settings.byHand ? null : "account";
}

/** Whether the AIs have room, and until when they surely have none. */
function room(c: ChannelFacts, cap: Capacity) {
  const b = afterStarts(cap.budget, cap.recent);
  const fit = videoFits(b, cap.now, b.weekShare, c.order);
  if ("agent" in fit) return null;
  if (fit.reason === "not known")
    return { why: "limits_unknown" as const, until: 0 };
  const share = c.order.every(
    (id) => (b.limits?.[id]?.week.used ?? 0) + b.costs[id].week > b.weekShare,
  );
  return {
    why: share ? ("week_share" as const) : ("limits" as const),
    until: "from" in fit ? fit.from : 0,
  };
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

function forChannel(c: ChannelFacts, real: Capacity, left: Capacity) {
  const { now } = left;
  const {
    settings: s,
    posting: { timeZone: zone },
  } = c;
  const previous = [...(c.topics?.used ?? [])];
  const thisWeek = week(zone, now);
  const today = dayIn(left.zone, new Date(now));
  const perWeek = new Map<number, number>();
  const allocate = (hour: number) => {
    const w = week(zone, hour);
    perWeek.set(w, (perWeek.get(w) ?? 0) + 1);
  };
  for (const v of c.starts) if (v.hour !== null) allocate(v.hour);
  const started = c.starts.filter((v) => week(zone, v.at) === thisWeek).length;
  const held = holds(c);
  const ai = { now: room(c, left), later: room(c, real) };
  let reserve =
    s.reserve -
    c.starts.filter((v) => v.kept && v.hour !== null && v.hour > now).length;
  /** Nothing fits, and nothing about a later hour could change that. */
  let barren: TopicChoice | null = null;
  let wants = false;
  const keptFrom = (t: { title: string; topicId: string | null }, at: number) =>
    [...c.chosen].some(
      ([h, k]) => h !== at && h > now && !c.taken.has(h) && sameTopic(k, t),
    );
  /**
   * What the owner chose for the hours after this one is there already: nothing
   * is taken before it that would leave it out as a repeat.
   */
  const keptAfter = (at: number) =>
    [...c.chosen].flatMap(([h, k]) => {
      const t =
        h > at && !c.taken.has(h) && c.hours.includes(h)
          ? c.topics?.candidates.find((x) => sameTopic(x, k))
          : undefined;
      return t ? [used({ ...t, needsYes: null }, h)] : [];
    });
  const keptPlaces = (at: number) =>
    c.chosen.has(at)
      ? 0
      : [...c.chosen.keys()].filter(
          (h) =>
            h > at &&
            !c.taken.has(h) &&
            c.hours.includes(h) &&
            week(zone, h) === week(zone, at),
        ).length;
  const { searches } = c;
  const older = !searches.olderFallback
    ? ("never" as const)
    : searches.waitForSearch
      ? ("last" as const)
      : undefined;
  /** Selected for this hour: what an expired topic needs to be taken. */
  const selectedFor = (
    t: { title: string; topicId: string | null },
    hour: number,
  ) => {
    const chosen = c.chosen.get(hour);
    return (
      (!!chosen && sameTopic(chosen, t)) ||
      c.promised.some(
        (p) =>
          p.hour === hour && p.title === t.title && p.topicId === t.topicId,
      )
    );
  };
  const slots = [];
  for (const hour of c.hours) {
    if (hour <= now || c.taken.has(hour)) continue;
    const { makeAt, requestedMakeAt, notice, earlyStarts } = timing(
      c,
      hour,
      now,
    );
    const early = makeAt > now && reserve > 0;
    const due = makeAt <= now || early;
    // A later hour is never due before an earlier one.
    if (!due && !c.whole) break;
    const late = hour - now < WORK;
    // What the owner chose for later hours has its place in the week already.
    const full =
      (perWeek.get(week(zone, hour)) ?? 0) + keptPlaces(hour) >= s.maxPerWeek;
    let choice: TopicChoice | null = null;
    if (!full && !late && (!held || c.whole)) {
      if (!c.topics) {
        wants = true;
        break;
      }
      const wanted = c.chosen.get(hour);
      choice =
        (!wanted && !c.promised.some((p) => p.hour === hour) && barren) ||
        chooseTopics({
          ...c.topics,
          // What the owner chose for another hour is kept for it.
          candidates: c.topics.candidates.filter(
            (t) =>
              !keptFrom(t, hour) && (!t.selectedOnly || selectedFor(t, hour)),
          ),
          ...{ settings: s, at: hour, wanted, older },
          used: wanted ? previous : [...previous, ...keptAfter(hour)],
        });
      if (
        !wanted &&
        !choice.ranked.length &&
        !choice.leftOut.some((t) => ["repeat", "alike"].includes(t.leftOut))
      )
        barren = choice;
    }
    const options = choice ? bestThree(choice) : [];
    const pick = c.chosen.get(hour);
    const selected = pick && choice?.ranked.find((t) => sameTopic(t, pick));
    const best = selected ?? options[0];
    /** The owner's choice cannot be made any more, and their settings let the next best take its place. */
    const gaveWay =
      !!best &&
      !!pick &&
      !selected &&
      c.selections.get(hour)?.state !== "locked" &&
      !searches.lockConfirmed;
    const ask =
      !!best &&
      !selected &&
      (s.topic === "me" || !!best.needsYes || (!!pick && !gaveWay));
    // A promise is kept, answered or not, also when nothing speaks against the
    // topic any more: then it is made, and waits for a yes.
    const promised = !!best && wasPromised(c, hour, best);
    const topic = best && {
      ...best,
      needsYes: best.needsYes ?? (promised ? PROMISED : null),
    };
    // Only a choice of its own waits, and only among found topics: the owner's
    // ideas come first whatever a search brings.
    const free = !selected && best?.topicId !== null;
    // Some minutes are left to begin while the owner can still be told in time.
    const last = notice - WORK - 10 * 60_000;
    const begins = early ? now : makeAt;
    const beginAt = free
      ? afterSearch(searches, { makeAt: begins, last, now })
      : begins;
    const searching = due && beginAt > now;
    const spent = started >= s.maxPerWeek;
    const limits = due ? ai.now : ai.later;
    const deadline = hour - WORK;
    /** What is in the way until it is too late; null: nothing, or it passes. */
    const dead = ((): Empty | null => {
      if (spent && week(zone, deadline) === thisWeek) return "weekly_maximum";
      if (left.remaining <= 0 && dayIn(left.zone, new Date(deadline)) === today)
        return "daily_maximum";
      return limits && limits.until > deadline ? limits.why : null;
    })();
    const reason = ((): Empty | null => {
      if (held) return held;
      if (full) return "weekly_maximum";
      if (late) return "too_late";
      if (!topic) return "no_topic";
      if (ask) return "no_answer";
      if (spent && (due || dead)) return "weekly_maximum";
      if (left.remaining <= 0 && (due || dead)) return "daily_maximum";
      if (searching && !dead) return "search_pending";
      return limits?.why ?? null;
    })();
    const search = searchOn(searches, Math.max(begins, now), now);
    const warnings = ((): PlanWarning[] => {
      if (late || full) return [];
      const out: PlanWarning[] = [];
      const start = Math.max(beginAt, now);
      if (free) {
        if (searches.waitForSearch) {
          if (beginAt > begins) out.push("waits_for_search");
          else if (search.at === null) out.push("no_daily_search");
          else if (!search.over && search.at >= last)
            out.push("search_too_late");
        } else if (!search.over && search.at !== null && search.at > start)
          out.push("search_after_making");
        if (searches.scans[0]?.status === "failed") out.push("search_failed");
        if (topic?.topicId && topic.order + searches.eligibleDays * DAY < start)
          out.push("topic_expires");
      }
      if (s.before === "stop" && start + WORK > notice)
        out.push("no_time_to_tell");
      return out;
    })();
    // Only an hour that can still get its video takes a place, a topic or a
    // part of the reserve from those after it.
    if (topic && !dead) {
      previous.push(used(topic, hour));
      allocate(hour);
      if (early && !ask) reserve--;
    }
    if (early) earlyStarts.push("reserve");
    slots.push({
      channelId: c.id,
      hour,
      makeAt: beginAt,
      searchAt: search.at,
      warnings,
      gaveWay,
      requestedMakeAt,
      earlyStarts,
      notice,
      yes:
        s.before === "yes" ||
        !!topic?.needsYes ||
        c.yeses < s.gentle ||
        !c.connected ||
        (s.before === "stop" && now + WORK > notice),
      ask,
      options,
      topic,
      choice,
      reason,
      due,
      full,
      late,
      dead,
      /** Until when the AIs surely have no room; 0: not known, or they have. */
      until: limits?.until ?? 0,
      ready: due && !reason,
    });
  }
  return { slots, wants };
}
export type Slot = ReturnType<typeof forChannel>["slots"][number];

/** Whether an hour is near enough, and nothing else in its way, that a topic decides. */
export const wantsTopics = (c: ChannelFacts, cap: Capacity): boolean =>
  forChannel({ ...c, topics: null }, cap, cap).wants;

/**
 * One hour as if its making were set to now. Every other rule of the plan
 * holds as before: what is in the way is its `reason`.
 */
export const startable = (
  c: ChannelFacts,
  cap: Capacity,
  hour: number,
): Slot | undefined =>
  forChannel({ ...c, makeNow: hour }, cap, cap).slots.find(
    (s) => s.hour === hour,
  );

/**
 * Least recently served first, and every channel a turn before a second start.
 * `turns` begin now. `slots` are the hours as they look once everything that
 * can begin now has begun: what is left for one channel depends on the others.
 */
export function plan(channels: ChannelFacts[], cap: Capacity) {
  const left = { ...cap, recent: [...cap.recent] };
  const turns: Slot[] = [];
  const ordered = channels
    .filter((c) => c.on)
    .sort((a, b) => a.last - b.last || a.id.localeCompare(b.id))
    .map((c) => ({ c, begun: [] as Slot[], rows: [] as Slot[] }));
  for (let round = 0, more = true; more; round++) {
    more = false;
    for (const each of ordered) {
      const { c } = each;
      each.rows = forChannel(c, cap, left).slots;
      const next = each.rows.find((s) => s.ready);
      if (!next) continue;
      more = true;
      if (round === 0) turns.push(next);
      each.begun.push(next);
      left.remaining--;
      left.recent.push(cap.now);
      each.c = {
        ...c,
        taken: new Set(c.taken).add(next.hour),
        starts: [...c.starts, { at: cap.now, hour: next.hour, kept: true }],
        topics: c.topics && {
          ...c.topics,
          used: [...c.topics.used, used(next.topic!, next.hour)],
        },
      };
    }
  }
  const slots = ordered.flatMap(({ begun, rows }) =>
    [...begun, ...rows].sort((a, b) => a.hour - b.hour),
  );
  return { slots, turns };
}
