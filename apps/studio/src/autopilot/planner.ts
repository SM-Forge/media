import {
  autopilotModes,
  autopilotSettings,
  changeAutopilot,
  HOUR_EMPTY_LABELS,
  HourEmpty,
  sayDecision,
  type HourDecided,
  type HourLeft,
  type HourSeen,
  type TopicGiven,
  type TopicMoved,
  type TopicOfHour,
  type TopicPick,
  type TopicRefused,
  type TopicSelection,
  type TopicStarted,
} from "@media/schema";
import { recordEvent } from "../activity/events.js";
import { recordTopicHistory } from "../trends/history.js";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { INITIAL_COSTS, type Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  autopilotDecision,
  channel,
  channelPosting,
  account,
  trendScan,
  trendTopic,
} from "../db/schema.js";
import { ConflictError, NotFoundError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import type { VideoService } from "../videos/service.js";
import { roomFor } from "./ai-room.js";
import { logDecision } from "./log.js";
import {
  afterStarts,
  plan,
  startable,
  type Slot,
  type Capacity,
  type ChannelFacts,
  wantsTopics,
  wasPromised,
} from "./plan.js";
import { tellNotices } from "./notices.js";
import {
  capacity,
  factsOf,
  planWeek,
  readChannels,
  readTopics,
  type Read,
} from "./plan-facts.js";
import { lastDecision, lastWord } from "./owner-hours.js";
import { lockAutopilot } from "./settings.js";
import { settleHours } from "./settle.js";
import { startByItself, type Refusal } from "./start.js";
import { keepSelections, lost, release, whyNot } from "./selection.js";
import { leftOutDecision, pickedDecision, sameTopic } from "./topics-choose.js";

const UNKNOWN: Budget = {
  limits: null,
  costs: INITIAL_COSTS,
  weekShare: 0,
  pausedUntil: null,
};

interface Dependencies {
  db: Db;
  videos: Pick<VideoService, "makeByItself">;
  budget: (now: number) => Promise<Budget>;
  tell?: ((message: string) => Promise<boolean>) | undefined;
  /** A lasting fault once, not at every pass. Null: not about one channel. */
  problem?: (channelId: string | null, error: unknown, what: string) => void;
  clock?: () => number;
  /** `TREND_SCAN_CRON`: when channels that follow the Studio are searched. */
  scanCron?: string | null;
}
/** What the time alone changes, as an expiry, is written down this often; a start always plans anew. */
const LOOK_AGAIN = 3 * 3_600_000;
/** As many as the list of the owner's ideas takes. */
const MOST_IDEAS = 50;

const changedSince = () => new ConflictError("This hour has changed since.");

/**
 * Holds a channel for an answer of the owner about one of its hours. Every one
 * comes through here, so none can win over a decision its page or message did
 * not know. True: the channel is switched on.
 */
async function hold(tx: Tx, id: string, { hour, decision }: HourSeen) {
  const on = await lockChannel(tx, id);
  if ((await lastDecision(tx, id, new Date(hour))) !== decision)
    throw changedSince();
  return on;
}

/** Until the transaction ends, nobody else decides about its hours. True: it is switched on. */
async function lockChannel(tx: Tx, id: string) {
  const [c] = await tx
    .select({ id: channel.id })
    .from(channel)
    .where(eq(channel.id, id))
    .for("share");
  if (!c) throw new NotFoundError("Channel not found");
  await tx
    .select()
    .from(channelPosting)
    .where(eq(channelPosting.channelId, id))
    .for("update");
  const [a] = await tx
    .select({ on: autopilotChannel.on })
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, id))
    .for("update");
  return !!a?.on;
}

/** The owner's choice for an hour, in the log and in the topics' histories. */
async function choose(
  tx: Tx,
  id: string,
  hour: number,
  { title, topicId }: Pick<TopicOfHour, "title" | "topicId">,
  was: TopicSelection | undefined,
  { state, seeFirst }: { state: TopicSelection["state"]; seeFirst: boolean },
): Promise<number> {
  const its = { title, topicId };
  const mine = was?.actor === "owner" && sameTopic(was, its);
  const chosen = await logDecision(tx, {
    channelId: id,
    hour: new Date(hour),
    topicId: topicId ?? undefined,
    kind: "topic_chosen",
    details: {
      title,
      ...(seeFirst && { seeFirst }),
      ...(state === "locked" && { state }),
    },
  });
  if (was && !sameTopic(was, its))
    await lost(tx, was, hour, "owner", "owner", true);
  if (topicId) {
    const entry = {
      actor: "owner" as const,
      data: { hour: new Date(hour).toISOString() },
    };
    if (!mine)
      await recordTopicHistory(tx, topicId, { kind: "chosen", ...entry });
    if (state === "locked" || (mine && was.state === "locked"))
      await recordTopicHistory(tx, topicId, {
        kind: state === "locked" ? "selection_locked" : "selection_confirmed",
        ...entry,
      });
  }
  return chosen;
}

/**
 * What an hour ahead has of this topic: the stored selection, or what the
 * Autopilot has in mind there now. Refused when the topic is not there any more.
 */
function heldAt(
  facts: ChannelFacts,
  slots: readonly Slot[],
  { hour: at, title, topicId }: TopicOfHour,
  now: number,
) {
  const hour = Date.parse(at);
  const its = { title, topicId };
  const was = facts.selections.get(hour);
  const slot = slots.find((s) => s.hour === hour);
  const planned = slot?.topic && sameTopic(slot.topic, its) ? slot : undefined;
  const stored = was && sameTopic(was, its) ? was : undefined;
  if (
    hour <= now ||
    facts.taken.has(hour) ||
    !(stored || (planned && was?.actor !== "owner"))
  )
    throw changedSince();
  return {
    hour,
    its,
    was,
    stored,
    /** They were told that they see its video first, or it is sensitive. */
    seeFirst: !!planned?.topic?.needsYes || wasPromised(facts, hour, its),
  };
}

const OFF = "The Autopilot of this channel is off. Switch it on first.";
/** Why nothing can begin now, for the owner who asked for it. */
function notNow(
  why: Refusal["why"] | Slot["reason"] | undefined,
): ConflictError {
  if (why === "off") return new ConflictError(OFF);
  const known = HourEmpty.safeParse(why);
  return new ConflictError(
    `It cannot start now.${known.success ? ` ${HOUR_EMPTY_LABELS[known.data]}` : ""}`,
  );
}

async function record(
  tx: Tx,
  slot: Slot,
  c: ChannelFacts,
  videoId: string,
  now: number,
) {
  const t = slot.topic!;
  const about = { channelId: c.id, hour: new Date(slot.hour) };
  for (const skipped of slot.choice!.leftOut)
    await logDecision(tx, {
      ...about,
      ...leftOutDecision(skipped, c.settings.floor),
    });
  const picked = pickedDecision(t, slot.choice!);
  const was = c.selections.get(slot.hour);
  if (was && !sameTopic(was, t)) {
    const why = await whyNot(tx, was, slot, c);
    if (was.actor === "owner")
      await release(tx, c.id, slot.hour, was, why, "autopilot");
    else await lost(tx, was, slot.hour, why, "autopilot", true);
  }
  if (
    (!c.chosen.has(slot.hour) || slot.gaveWay) &&
    picked.kind === "topic_picked"
  )
    await logDecision(tx, { ...about, ...picked });
  await logDecision(tx, {
    ...about,
    videoId,
    topicId: t.topicId ?? undefined,
    kind: "hour_filled",
    details: { title: t.title, makeAt: new Date(now).toISOString() },
  });
}

/** For the log: never a text of the database, which can quote a topic or a setting. */
export function faultName(e: unknown): string {
  const cause = e instanceof Error && e.cause ? e.cause : e;
  if (!(cause instanceof Error)) return "unknown";
  const { code } = cause as { code?: unknown };
  return typeof code === "string" ? `${cause.name} ${code}` : cause.name;
}

/**
 * Once the Studio answers: nothing here may keep it from starting. The first
 * look at once, then `schedule`, which is tried again until it holds.
 */
export async function beginPlanning(
  planner: Pick<Planner, "run">,
  schedule: () => Promise<void>,
  problem: (error: unknown) => void,
  waitMs = 60_000,
): Promise<void> {
  for (let first = true; ; first = false) {
    try {
      await planner.run();
      await schedule();
      return;
    } catch (e) {
      if (first) problem(e);
      await new Promise((r) => setTimeout(r, waitMs).unref());
    }
  }
}

export class Planner {
  private readonly clock: () => number;
  constructor(private readonly o: Dependencies) {
    this.clock = o.clock ?? Date.now;
  }

  /** A choice is durable even if making must wait for the limits to reset. */
  async pick(id: string, pick: TopicPick): Promise<HourDecided> {
    const budget = await this.budget(this.clock());
    const decision = await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id, pick);
      const now = this.clock();
      const hour = Date.parse(pick.hour);
      const at = { id, now, budget, cron: this.o.scanCron };
      const { facts, slots } = await planWeek(tx, at);
      const was = facts.selections.get(hour);
      const mine = was?.actor === "owner" && sameTopic(was, pick);
      const state = pick.state ?? (mine ? was.state : "confirmed");
      if (mine && state !== was.state && (hour <= now || facts.taken.has(hour)))
        throw new ConflictError("This hour is not free any more.");
      const slot = slots.find((s) => s.hour === hour);
      const its = (t: { title: string; topicId: string | null }) =>
        t.title === pick.title && t.topicId === pick.topicId;
      // The week has its videos: what the owner chooses goes before one the
      // Autopilot only planned, so it is held against the topics of another hour.
      const choice =
        slot?.choice ??
        (slot?.full ? slots.find((s) => s.choice)?.choice : undefined);
      const offered = choice?.ranked.find(its);
      // Left out by a rule the owner can overrule for once, not by one about videos there are.
      const overruled = choice?.leftOut.find(
        (t) =>
          its(t) &&
          ["points", "sensitive", "older", "removed"].includes(t.leftOut),
      );
      // The Autopilot has it in mind for another hour: that binds nobody.
      const elsewhere = slots.some(
        (s) =>
          s.hour !== hour &&
          s.topic &&
          its(s.topic) &&
          !facts.chosen.has(s.hour),
      );
      const seeFirst =
        pick.seeFirst ||
        overruled?.sensitive ||
        offered?.needsYes ||
        wasPromised(facts, hour, pick);
      // It is made by itself, as nothing speaks against it any more: their yes still counts.
      const same = slot?.topic && its(slot.topic);
      if (!on || !(offered || overruled || same || mine || elsewhere))
        throw new ConflictError("This choice is no longer available.");
      const chosen = await choose(tx, id, hour, pick, was, {
        state,
        seeFirst: !!seeFirst,
      });
      // Locking or unlocking what is chosen promises nothing new.
      if (!mine || state === was.state) await this.madeThere(tx, at, pick);
      return chosen;
    });
    await this.run();
    return { decision };
  }

  /** What the owner chose is really made for this hour, else they are told why not and nothing is kept. */
  private async madeThere(
    tx: Tx,
    at: {
      id: string;
      now: number;
      budget: Budget;
      cron?: string | null | undefined;
    },
    { hour, title, topicId }: Pick<TopicPick, "hour" | "title" | "topicId">,
  ) {
    const { slots } = await planWeek(tx, at);
    const slot = slots.find((s) => s.hour === Date.parse(hour));
    if (!slot || slot.late)
      throw new ConflictError("This hour is not free any more.");
    const its = (t: { title: string; topicId: string | null }) =>
      t.title === title && t.topicId === topicId;
    if (slot.topic && its(slot.topic) && !slot.ask) {
      if (!slot.dead) return;
      throw new ConflictError(
        `This hour stays empty. ${sayDecision({ kind: "hour_empty", details: { why: slot.reason } }, String).why}`,
      );
    }
    if (slot.full)
      throw new ConflictError(
        `This hour stays empty. ${HOUR_EMPTY_LABELS.weekly_maximum}`,
      );
    const out = slot.choice?.leftOut.find(its);
    throw new ConflictError(
      out
        ? sayDecision(leftOutDecision(out, 0), String).why
        : "This topic does not fit this hour.",
    );
  }

  /** The owner's own topic for an hour: the first of their ideas, and chosen for it. */
  async give(id: string, given: TopicGiven): Promise<HourDecided> {
    const { hour, title } = given;
    const budget = await this.budget(this.clock());
    const decision = await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id, given);
      const now = this.clock();
      const { facts } = await factsOf(tx, id, now);
      const before = await lockAutopilot(tx, id);
      const others = autopilotSettings(before).ideas.filter(
        (i) => i.toLowerCase() !== title.toLowerCase(),
      );
      if (others.length >= MOST_IDEAS)
        throw new ConflictError(
          `Your list has ${MOST_IDEAS} ideas, and it takes no more. Take one out in the settings of the channel first.`,
        );
      const after = changeAutopilot(before, {
        settings: { ideas: [title, ...others] },
      });
      await tx
        .update(autopilotChannel)
        .set({ changes: after.changes })
        .where(eq(autopilotChannel.channelId, id));
      const was = facts.selections.get(Date.parse(hour));
      if (was && !sameTopic(was, { title, topicId: null }))
        await lost(tx, was, Date.parse(hour), "owner", "owner", true);
      const chosen = await logDecision(tx, {
        ...{ channelId: id, hour: new Date(hour) },
        kind: "topic_chosen",
        details: { title },
      });
      if (!on) throw new ConflictError("This hour is not free any more.");
      await this.madeThere(
        tx,
        { id, now, budget, cron: this.o.scanCron },
        { hour, title, topicId: null },
      );
      return chosen;
    });
    await this.run();
    return { decision };
  }

  /** The owner takes back what they chose for an hour: the Autopilot picks again, by its settings. */
  async release(id: string, seen: HourSeen): Promise<HourDecided> {
    const decision = await this.o.db.transaction(async (tx) => {
      await hold(tx, id, seen);
      const now = this.clock();
      const hour = Date.parse(seen.hour);
      const { facts } = await factsOf(tx, id, now);
      const was = facts.selections.get(hour);
      if (was?.actor !== "owner" || hour <= now || facts.taken.has(hour))
        throw changedSince();
      return release(tx, id, hour, was, "owner", "owner");
    });
    await this.run();
    return { decision };
  }

  /**
   * The topic goes to another hour in one step: it is chosen there and free
   * here, or, refused, everything is as before. A lock and the promise that the
   * owner sees the video first go with it.
   */
  async move(id: string, moved: TopicMoved): Promise<HourDecided> {
    const budget = await this.budget(this.clock());
    const decision = await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id, moved);
      const { to } = moved;
      const target = Date.parse(to.hour);
      if ((await lastDecision(tx, id, new Date(target))) !== to.decision)
        throw changedSince();
      if (!on) throw new ConflictError(OFF);
      const now = this.clock();
      const at = { id, now, budget, cron: this.o.scanCron };
      const { facts, slots } = await planWeek(tx, at);
      const { hour, its, stored, seeFirst } = heldAt(facts, slots, moved, now);
      if (stored?.actor === "owner")
        await release(tx, id, hour, stored, "chosen_elsewhere", "owner");
      else if (stored) {
        await lost(tx, stored, hour, "chosen_elsewhere", "owner", false);
        await logDecision(tx, {
          ...{ channelId: id, hour: new Date(hour) },
          topicId: its.topicId ?? undefined,
          kind: "topic_unplanned",
          details: { title: stored.title, why: "chosen_elsewhere" },
        });
      }
      const chosen = await choose(
        tx,
        ...([id, target, its, facts.selections.get(target)] as const),
        {
          state: stored?.state === "locked" ? "locked" : "confirmed",
          seeFirst: seeFirst || wasPromised(facts, target, its),
        },
      );
      await this.madeThere(tx, at, { hour: to.hour, ...its });
      return chosen;
    });
    await this.run();
    return { decision };
  }

  /**
   * Out of the plan: the hour is free for another topic, and the Autopilot does
   * not take this one again by itself. It stays in the library, and the owner
   * can choose it for any hour.
   */
  async remove(id: string, removed: TopicOfHour): Promise<HourDecided> {
    const budget = await this.budget(this.clock());
    const decision = await this.o.db.transaction(async (tx) => {
      await hold(tx, id, removed);
      const now = this.clock();
      const { facts, slots } = await planWeek(tx, {
        ...{ id, now, budget, cron: this.o.scanCron },
      });
      const { hour, its } = heldAt(facts, slots, removed, now);
      return release(tx, id, hour, its, "removed", "owner");
    });
    await this.run();
    return { decision };
  }

  /**
   * The video of a planned hour is made now, for that hour. It goes the way of
   * every start (`startByItself`): Stops, pause, both maximums and the AI
   * limits hold it back, and then nothing is changed.
   */
  async startNow(id: string, its: TopicOfHour): Promise<TopicStarted> {
    const now = this.clock();
    const budget = await this.budget(now);
    const hour = Date.parse(its.hour);
    const { facts, slots } = await planWeek(this.o.db, {
      ...{ id, now, budget, cron: this.o.scanCron },
    });
    const { seeFirst } = heldAt(facts, slots, its, now);
    const done = await this.begin(
      {
        ...{ channelId: id, hour, budget, sensitive: seeFirst },
        topic: { title: its.title, topicId: its.topicId },
      },
      async (tx, read, cap) => {
        if (!(await hold(tx, id, its))) throw new ConflictError(OFF);
        const { facts } = await read();
        const held = heldAt(facts, plan([facts], cap).slots, its, now);
        // Their word on it, as when they pick it: nothing asks them again.
        if (held.stored?.actor !== "owner")
          await choose(tx, id, hour, held.its, held.was, {
            state: "confirmed",
            seeFirst: held.seeFirst,
          });
        const chosen = (await read()).facts;
        const slot = startable(chosen, cap, hour);
        if (!slot?.ready) throw notNow(slot?.reason);
        return { slot, facts: chosen };
      },
    );
    if (!done.started) throw notNow(done.why);
    await this.run();
    return { videoId: done.result.id };
  }

  /** The owner leaves an hour empty, or takes that back. */
  async leave(id: string, left: HourLeft): Promise<HourDecided> {
    const { hour, empty } = left;
    const decision = await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id, left);
      const now = this.clock();
      const at = new Date(hour);
      const { facts } = await factsOf(tx, id, now);
      const last = await lastWord(tx, id, at);
      if (empty && last === "left") return left.decision!;
      const free = facts.hours.includes(+at) && !facts.taken.has(+at);
      if (!on || +at <= now || (empty ? !free : last !== "left"))
        throw changedSince();
      const about = { channelId: id, hour: at };
      return empty
        ? logDecision(tx, {
            ...about,
            kind: "hour_empty",
            details: { why: "owner" },
          })
        : logDecision(tx, { ...about, kind: "hour_opened", details: {} });
    });
    return { decision };
  }

  /** "Leave it out": this topic is not suggested again, and the next best takes its place. */
  async refuse(id: string, refused: TopicRefused): Promise<HourDecided> {
    const { hour, title, topicId } = refused;
    const decision = await this.o.db.transaction(async (tx) => {
      await hold(tx, id, refused);
      if (topicId) {
        const [row] = await tx
          .update(trendTopic)
          .set({ status: "dismissed" })
          .where(
            and(
              eq(trendTopic.id, topicId),
              eq(trendTopic.channelId, id),
              eq(trendTopic.status, "new"),
            ),
          )
          .returning({ id: trendTopic.id });
        if (!row) throw new ConflictError("This topic has changed since.");
        await recordEvent(tx, {
          type: "topic_dismissed",
          actor: "owner",
          channelId: id,
          topicId,
        });
      } else {
        const before = await lockAutopilot(tx, id);
        const { ideas } = autopilotSettings(before);
        if (!ideas.includes(title))
          throw new ConflictError("This topic has changed since.");
        const { changes } = changeAutopilot(before, {
          settings: { ideas: ideas.filter((i) => i !== title) },
        });
        await tx
          .update(autopilotChannel)
          .set({ changes })
          .where(eq(autopilotChannel.channelId, id));
      }
      return logDecision(tx, {
        ...{ channelId: id, topicId: topicId ?? undefined },
        hour: new Date(hour),
        kind: "topic_refused",
        details: { title },
      });
    });
    return { decision };
  }

  /**
   * One look at every channel. It never fails: what goes wrong is told to
   * `problem` once, for as long as it lasts, and the next pass tries again.
   */
  async run(): Promise<void> {
    const now = this.clock();
    await this.attempt("pass", null, () => this.pass(now));
    await this.attempt("message", null, () =>
      tellNotices(this.o.db, this.o.tell, this.clock()),
    );
  }

  /** What failed at its last try. */
  private readonly failing = new Set<string>();
  private failed(what: string, channelId: string | null, e: unknown) {
    const key = `${what}/${channelId}`;
    if (this.failing.has(key)) return;
    this.failing.add(key);
    this.o.problem?.(channelId, e, what);
  }
  private async attempt<T>(
    what: string,
    channelId: string | null,
    act: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      const done = await act();
      this.failing.delete(`${what}/${channelId}`);
      return done;
    } catch (e) {
      // The owner was quicker, or the channel is gone: no fault.
      if (!(e instanceof NotFoundError || e instanceof ConflictError))
        this.failed(what, channelId, e);
      return undefined;
    }
  }

  /** Unread, the limits are not known: then nothing starts, and the log says why. */
  private budget = async (now: number): Promise<Budget> =>
    (await this.attempt("limits", null, () => this.o.budget(now))) ?? UNKNOWN;

  private async pass(now: number) {
    const { db } = this.o;
    const { reads, starts } = await readChannels(db, {
      now,
      cron: this.o.scanCron,
      problem: (id, e) => this.failed("read", id, e),
    });
    const looked: { read: Read; facts: ChannelFacts; through: Date }[] = [];
    if (reads.length === 0) return;
    const cap = await capacity(db, UNKNOWN, now, starts);
    for (const read of reads) {
      const { id } = read.facts;
      this.failing.delete(`read/${id}`);
      await this.attempt("channel", id, async () => {
        if (read.over) await db.transaction((tx) => settleHours(tx, id, now));
        const facts = wantsTopics(read.facts, cap)
          ? await readTopics(db, read.facts, now)
          : read.facts;
        looked.push({
          read,
          facts,
          through: read.over ? new Date(now + 1) : read.plannedThrough!,
        });
      });
    }
    const all = looked.map((l) => l.facts);
    let { slots, turns } = plan(all, cap);
    // A reading of the limits is work too: only when a film could begin with it.
    if (slots.some((s) => s.due && s.reason === "limits_unknown")) {
      cap.budget = {
        ...(await this.budget(now)),
        weekShare: cap.budget.weekShare,
      };
      ({ slots, turns } = plan(all, cap));
    }
    for (const { read, through } of looked)
      await this.attempt("reasons", read.facts.id, () =>
        this.remember(read, through, slots),
      );
    for (const slot of turns)
      await this.attempt("start", slot.channelId, () =>
        this.start(slot, cap.budget),
      );
    await this.attempt("selections", null, () =>
      this.keep(
        looked.map((l) => l.facts),
        now,
      ),
    );
  }

  /** By channel: what its selections were last made from. */
  private readonly kept = new Map<string, string>();
  /**
   * Writes down what is selected for the whole week, for the channels where a
   * search was done, something was decided or three hours passed since. A failed
   * search is none of these, so it leaves every plan as it is.
   */
  private async keep(all: readonly ChannelFacts[], now: number) {
    const { db } = this.o;
    // Under a Stop or a pause nothing is planned.
    const held = new Set(
      all.filter((c) => c.stopped || c.paused).map((c) => c.id),
    );
    const prints = await db
      .select({
        id: channel.id,
        print: sql<string>`concat_ws('/',
          (select max(${autopilotDecision.id}) from ${autopilotDecision} where ${autopilotDecision.channelId} = ${channel}."id" and ${notInArray(autopilotDecision.kind, ["topic_planned", "topic_unplanned"])}),
          (select max(${trendScan.completedAt}) from ${trendScan} where ${trendScan.channelId} = ${channel}."id" and ${trendScan.status} = 'done'),
          (select count(*) from ${trendTopic} where ${trendTopic.channelId} = ${channel}."id" and ${trendTopic.status} = 'new'),
          ${String(Math.floor(now / LOOK_AGAIN))}::text)`,
      })
      .from(channel)
      .where(
        inArray(
          channel.id,
          all.map((c) => c.id),
        ),
      );
    for (const { id, print } of prints) {
      if (held.has(id) || this.kept.get(id) === print) continue;
      await this.attempt("select", id, async () => {
        await db.transaction(async (tx) => {
          if (!(await lockChannel(tx, id))) return;
          // The limits hold a start back, not a choice.
          // Only this channel: the others are not read again for each one.
          const { facts } = await factsOf(
            tx,
            id,
            now,
            undefined,
            this.o.scanCron,
          );
          const { slots } = plan([facts], await capacity(tx, UNKNOWN, now));
          if (!facts.stopped && !facts.paused)
            await keepSelections(tx, facts, slots);
        });
        this.kept.set(id, print);
      });
    }
  }

  /** Keeps what is in the way of the hours that are due, for the day one is over. */
  private async remember({ facts, pending }: Read, through: Date, all: Slot[]) {
    const { id } = facts;
    const next = Object.fromEntries(
      all
        .filter((s) => s.channelId === id && s.due && s.reason)
        .map((s) => [
          s.hour,
          // Three hours before, it is decided: what comes later was not the cause.
          (s.late && pending[s.hour]) || s.reason!,
        ]),
    );
    const same = (a: Record<string, string>, b: Record<string, string>) =>
      Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([k, v]) => b[k] === v);
    if (same(next, pending)) return;
    await this.o.db
      .update(autopilotChannel)
      .set({ pending: next })
      .where(
        and(
          eq(autopilotChannel.channelId, id),
          eq(autopilotChannel.on, true),
          // A newer look, or a change by the owner, wins.
          eq(autopilotChannel.plannedThrough, through),
        ),
      );
  }

  private start(slot: Slot, budget: Budget) {
    const { channelId, hour } = slot;
    const topic = slot.topic!;
    return this.begin(
      { channelId, hour, budget, topic, sensitive: !!topic.needsYes },
      async (_, read, cap) => {
        const { facts } = await read();
        return { slot: plan([facts], cap).turns[0], facts };
      },
    );
  }

  /** `find` says, under the locks of the start, which hour begins now. */
  private async begin(
    {
      channelId,
      hour,
      topic,
      sensitive,
      budget,
    }: {
      channelId: string;
      hour: number;
      topic: Pick<TopicOfHour, "title" | "topicId">;
      sensitive: boolean;
      budget: Budget;
    },
    find: (
      tx: Tx,
      read: () => ReturnType<typeof factsOf>,
      cap: Capacity,
    ) => Promise<{ slot: Slot | undefined; facts: ChannelFacts }>,
  ) {
    const { db, videos } = this.o;
    const now = this.clock();
    let checked: Capacity;
    return startByItself(
      db,
      {
        what: "video",
        channelId,
        hour: new Date(hour),
        now: new Date(now),
        ...(topic.topicId && { topicId: topic.topicId }),
        sensitive,
        ai: async (check) => {
          checked = await capacity(check.tx, budget, now);
          return roomFor(afterStarts(budget, checked.recent))(check);
        },
      },
      async (may) => {
        const { tx } = may;
        await tx
          .select({ id: account.channelId })
          .from(account)
          .where(eq(account.channelId, channelId))
          .for("share");
        const read = () =>
          factsOf(tx, channelId, now, undefined, this.o.scanCron);
        const { slot: fresh, facts } = await find(tx, read, checked);
        // Do not use a permission that slept through a minute boundary.
        if (this.clock() - now >= 60000)
          throw new ConflictError("The clock moved.");
        if (
          !fresh ||
          fresh.hour !== hour ||
          fresh.topic?.topicId !== topic.topicId ||
          fresh.topic.title !== topic.title ||
          !!fresh.topic.needsYes !== sensitive
        )
          throw new ConflictError("The plan changed.");
        const title = topic.title.slice(0, 120);
        const text = topic.title.slice(0, 500);
        const [source] = topic.topicId
          ? await tx
              .select({ url: trendTopic.url })
              .from(trendTopic)
              .where(eq(trendTopic.id, topic.topicId))
          : [];
        const made = await videos.makeByItself(may, {
          title,
          topic: source
            ? { type: "url", url: source.url }
            : {
                type: "text",
                text: text.length < 3 ? "About " + text : text,
              },
          topicId: topic.topicId ?? undefined,
          modes: autopilotModes(facts.settings),
        });
        await record(tx, fresh, facts, made.id, now);
        return made;
      },
    );
  }
}
