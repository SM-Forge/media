import {
  autopilotModes,
  autopilotSettings,
  changeAutopilot,
  sayDecision,
  type HourLeft,
  type TopicGiven,
} from "@media/schema";
import { recordEvent } from "../activity/events.js";
import { and, eq, isNull, sql } from "drizzle-orm";
import { INITIAL_COSTS, type Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  autopilotDecision,
  channel,
  channelPosting,
  account,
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
  type Slot,
  type Capacity,
  type ChannelFacts,
  wantsTopics,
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
import { lastWord } from "./owner-hours.js";
import { lockAutopilot } from "./settings.js";
import { settleHours } from "./settle.js";
import { startByItself } from "./start.js";
import { leftOutDecision, pickedDecision } from "./topics-choose.js";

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
}
export interface PickTopic {
  hour: string;
  title: string;
  topicId: string | null;
  /** The topic there that this one replaces, for an hour that does not ask. */
  instead?: string;
  /** They were told that they see the video before it goes out. */
  seeFirst?: true | undefined;
}
/** As many as the list of the owner's ideas takes. */
const MOST_IDEAS = 50;

/**
 * "You see it before it goes out" was said about this topic for this hour.
 * Another topic for the hour does not take it over; the same one has it again
 * when the owner comes back to it.
 */
async function wasPromised(
  tx: Tx,
  channelId: string,
  { hour, title, topicId }: Pick<PickTopic, "hour" | "title" | "topicId">,
): Promise<boolean> {
  const { details } = autopilotDecision;
  const n = await tx.$count(
    autopilotDecision,
    and(
      eq(autopilotDecision.channelId, channelId),
      eq(autopilotDecision.kind, "topic_chosen"),
      eq(autopilotDecision.hour, new Date(hour)),
      topicId
        ? eq(autopilotDecision.topicId, topicId)
        : isNull(autopilotDecision.topicId),
      sql`lower(${details}->>'title') = lower(${title})`,
      sql`${details}->>'seeFirst' = 'true'`,
    ),
  );
  return n > 0;
}

/** The owner answered about this topic (null: none) at that hour; another one there is not touched. */
async function stillThere(
  tx: Tx,
  at: { id: string; now: number; budget: Budget },
  hour: string,
  instead: string | null | undefined,
) {
  if (instead === undefined) return;
  const { slots } = await planWeek(tx, at);
  const slot = slots.find((s) => s.hour === Date.parse(hour));
  if ((slot?.topic?.title ?? null) !== instead) throw changedSince();
}
const changedSince = () => new ConflictError("This hour has changed since.");

async function hold(tx: Tx, id: string) {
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
  if (!c.chosen.has(slot.hour) && picked.kind === "topic_picked")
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
  async pick(id: string, pick: PickTopic) {
    const budget = await this.budget(this.clock());
    await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id);
      const now = this.clock();
      const hour = Date.parse(pick.hour);
      const { facts, slots } = await planWeek(tx, { id, now, budget });
      const slot = slots.find((s) => s.hour === hour);
      const its = (t: Omit<PickTopic, "hour">) =>
        t.title === pick.title && t.topicId === pick.topicId;
      const replaces = pick.instead !== undefined;
      if (replaces && slot?.topic?.title !== pick.instead) throw changedSince();
      const open = slot?.ask || replaces;
      const offered = open && slot?.options.some(its);
      // Left out by a rule the owner can overrule for once, not by one about videos there are.
      const overruled = slot?.choice?.leftOut.find(
        (t) => its(t) && ["points", "sensitive"].includes(t.leftOut),
      );
      const seeFirst =
        pick.seeFirst ||
        overruled?.sensitive ||
        slot?.options.find(its)?.needsYes ||
        (await wasPromised(tx, id, pick));
      if (!on || !(offered || overruled))
        throw new ConflictError("This choice is no longer available.");
      // Something else was chosen for it meanwhile, which this answer did not see.
      if (!open && slot?.topic && !its(slot.topic) && facts.chosen.has(hour))
        throw changedSince();
      await logDecision(tx, {
        channelId: id,
        hour: new Date(hour),
        topicId: pick.topicId ?? undefined,
        kind: "topic_chosen",
        details: { title: pick.title, ...(seeFirst && { seeFirst: true }) },
      });
      await this.madeThere(tx, { id, now, budget }, pick);
    });
    await this.run();
    return { chosen: true };
  }

  /** What the owner chose is really made for this hour, else they are told why not and nothing is kept. */
  private async madeThere(
    tx: Tx,
    at: { id: string; now: number; budget: Budget },
    { hour, title, topicId }: Omit<PickTopic, "seeFirst" | "instead">,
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
    const out = slot.choice?.leftOut.find(its);
    throw new ConflictError(
      out
        ? sayDecision(leftOutDecision(out, 0), String).why
        : "This topic does not fit this hour.",
    );
  }

  /** The owner's own topic for an hour: the first of their ideas, and chosen for it. */
  async give(id: string, { hour, title, instead }: TopicGiven) {
    const budget = await this.budget(this.clock());
    await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id);
      const now = this.clock();
      const at = Date.parse(hour);
      await stillThere(tx, { id, now, budget }, hour, instead);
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
      await logDecision(tx, {
        ...{ channelId: id, hour: new Date(at) },
        kind: "topic_chosen",
        details: {
          title,
          ...((await wasPromised(tx, id, { hour, title, topicId: null })) && {
            seeFirst: true,
          }),
        },
      });
      if (!on) throw new ConflictError("This hour is not free any more.");
      await this.madeThere(
        tx,
        { id, now, budget },
        { hour, title, topicId: null },
      );
    });
    await this.run();
    return { chosen: true };
  }

  /** The owner leaves an hour empty, or takes that back. */
  async leave(id: string, { hour, empty, instead }: HourLeft) {
    const budget = await this.budget(this.clock());
    await this.o.db.transaction(async (tx) => {
      const on = await hold(tx, id);
      const now = this.clock();
      const at = new Date(hour);
      const { facts } = await factsOf(tx, id, now);
      const last = await lastWord(tx, id, at);
      if (empty && last === "left") return;
      const free = facts.hours.includes(+at) && !facts.taken.has(+at);
      if (!on || +at <= now || (empty ? !free : last !== "left"))
        throw changedSince();
      if (empty) await stillThere(tx, { id, now, budget }, hour, instead);
      const about = { channelId: id, hour: at };
      if (empty)
        await logDecision(tx, {
          ...about,
          kind: "hour_empty",
          details: { why: "owner" },
        });
      else
        await logDecision(tx, { ...about, kind: "hour_opened", details: {} });
    });
    return { empty };
  }

  /** "Leave it out": this topic is not suggested again, and the next best takes its place. */
  async refuse(
    id: string,
    { title, topicId }: { title: string; topicId: string | null },
  ) {
    await this.o.db.transaction(async (tx) => {
      await hold(tx, id);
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
      await logDecision(tx, {
        ...{ channelId: id, topicId: topicId ?? undefined },
        kind: "topic_refused",
        details: { title },
      });
    });
    return { refused: true };
  }

  /**
   * One look at every channel. It never fails: what goes wrong is told to
   * `problem` once, for as long as it lasts, and the next pass tries again.
   */
  async run(): Promise<void> {
    const now = this.clock();
    await this.attempt("pass", null, () => this.pass(now));
    await this.attempt("message", null, () =>
      tellNotices(this.o.db, this.o.tell, now),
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

  private async start(slot: Slot, budget: Budget) {
    const { db, videos } = this.o;
    const { channelId, hour } = slot;
    const topic = slot.topic!;
    const now = this.clock();
    let checked: Capacity;
    await startByItself(
      db,
      {
        what: "video",
        channelId,
        hour: new Date(hour),
        now: new Date(now),
        ...(topic.topicId && { topicId: topic.topicId }),
        sensitive: !!topic.needsYes,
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
        const { facts } = await factsOf(tx, channelId, now);
        // Do not use a permission that slept through a minute boundary.
        if (this.clock() - now >= 60000)
          throw new ConflictError("The clock moved.");
        const fresh = plan([facts], checked).turns[0];
        if (
          !fresh ||
          fresh.hour !== hour ||
          fresh.topic?.topicId !== topic.topicId ||
          fresh.topic.title !== topic.title ||
          !!fresh.topic.needsYes !== !!topic.needsYes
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
