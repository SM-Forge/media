import { autopilotModes, HourEmpty } from "@media/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { INITIAL_COSTS, type Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  channel,
  channelPosting,
  account,
  video,
  trendTopic,
} from "../db/schema.js";
import { isQuiet } from "../domain/one-yes.js";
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
} from "./plan.js";
import { factsOf, capacity } from "./plan-facts.js";
import { startByItself } from "./start.js";
import { leftOutDecision, pickedDecision } from "./topics-choose.js";

const unknown: Budget = {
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
  problem?: (id: string) => void;
  clock?: () => number;
}
export interface PickTopic {
  hour: string;
  title: string;
  topicId: string | null;
}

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
  await tx
    .select()
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, id))
    .for("update");
}

type Read = Awaited<ReturnType<typeof factsOf>>;

async function missed(tx: Tx, { facts, starts, from, a }: Read, now: number) {
  const { id: channelId } = facts;
  const notices = [...a!.notices];
  for (const at of facts.hours) {
    if (at > now || facts.taken.has(at)) continue;
    const why = HourEmpty.catch("too_late").parse(a!.pending[at]);
    await logDecision(tx, {
      kind: "hour_empty",
      channelId,
      hour: new Date(at),
      details: { why },
    });
    notices.push(new Date(at).toISOString());
  }
  for (const v of starts) {
    if (
      !v.hour ||
      +v.hour < from ||
      +v.hour > now ||
      !v.videoId ||
      v.noAt ||
      v.ended === "done"
    )
      continue;
    const [film] = await tx
      .select({ title: video.title })
      .from(video)
      .where(eq(video.id, v.videoId));
    if (!film) continue;
    await logDecision(tx, {
      kind: "hour_missed",
      channelId,
      hour: v.hour,
      videoId: v.videoId,
      details: film,
    });
    notices.push(v.hour.toISOString());
  }
  return notices;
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
  for (const skipped of slot.choice.leftOut)
    await logDecision(tx, {
      ...about,
      ...leftOutDecision(skipped, c.settings.floor),
    });
  const picked = pickedDecision(t, slot.choice);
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

export class Planner {
  private readonly clock: () => number;
  constructor(private readonly o: Dependencies) {
    this.clock = o.clock ?? Date.now;
  }

  /** A choice is durable even if making must wait for the limits to reset. */
  async pick(id: string, pick: PickTopic) {
    await this.o.db.transaction(async (tx) => {
      await hold(tx, id);
      const now = this.clock();
      const { facts } = await factsOf(tx, id, now);
      const hour = Date.parse(pick.hour);
      const slot = plan([facts], {
        now,
        budget: unknown,
        remaining: 0,
        recent: [],
      }).slots.find((s) => s.hour === hour);
      if (
        !slot?.ask ||
        slot.full ||
        !slot.options.some(
          (t) => t.title === pick.title && t.topicId === pick.topicId,
        )
      )
        throw new ConflictError("This choice is no longer available.");
      await logDecision(tx, {
        channelId: id,
        hour: new Date(hour),
        topicId: pick.topicId ?? undefined,
        kind: "topic_chosen",
        details: { title: pick.title },
      });
    });
    await this.run();
    return { chosen: true };
  }

  async run() {
    const { db } = this.o;
    const ids = await db
      .select({ id: channel.id })
      .from(channel)
      .innerJoin(autopilotChannel, eq(channel.id, autopilotChannel.channelId))
      .where(
        and(
          eq(autopilotChannel.on, true),
          isNull(channel.archivedAt),
          isNull(channel.deletingAt),
          eq(channel.sample, false),
        ),
      );
    if (!ids.length) return;
    const now = this.clock();
    const cap = await capacity(db, unknown, now);
    const channels: ChannelFacts[] = [];
    let needsBudget = false;
    for (const { id } of ids) {
      try {
        const result = await this.observe(id, cap);
        if (!result) continue;
        channels.push(result.facts);
        needsBudget ||= result.needsBudget;
        for (const message of result.messages) await this.o.tell?.(message);
      } catch (e) {
        this.problem(id, e);
      }
    }
    // A probe is work too. Ask for it only when a film could otherwise begin.
    if (!needsBudget) return;
    cap.budget = await this.o.budget(now);
    const { slots, turns } = plan(channels, cap);
    // Only amend this pass. A newer pass or a switch off wins.
    for (const slot of slots) {
      if (
        slot.due &&
        slot.reason &&
        ["limits", "week_share", "daily_maximum"].includes(slot.reason)
      ) {
        await db
          .update(autopilotChannel)
          .set({
            pending: sql`jsonb_set(${autopilotChannel.pending}, ARRAY[${String(slot.hour)}]::text[], to_jsonb(${slot.reason}::text))`,
          })
          .where(
            and(
              eq(autopilotChannel.channelId, slot.channelId),
              eq(autopilotChannel.plannedThrough, new Date(now + 1)),
            ),
          );
      }
    }
    for (const slot of turns) {
      try {
        await this.start(slot, cap.budget);
      } catch (e) {
        this.problem(slot.channelId, e);
      }
    }
  }

  private problem(id: string, e: unknown) {
    if (e instanceof NotFoundError || e instanceof ConflictError) return;
    if (!this.o.problem) throw e;
    this.o.problem(id);
  }

  private observe(id: string, cap: Capacity) {
    return this.o.db.transaction(async (tx) => {
      await hold(tx, id);
      const read = await factsOf(tx, id, cap.now);
      const { facts, a, name } = read;
      if (!a?.on || +(a.plannedThrough ?? 0) > cap.now + 1) return;
      const notices = await missed(tx, read, cap.now);
      const { slots } = plan([facts], cap);
      const pending = Object.fromEntries(
        slots
          .filter((s) => s.due && s.reason)
          .map((s) => [
            s.hour,
            s.reason === "too_late"
              ? (a.pending[s.hour] ?? s.reason)
              : s.reason!,
          ]),
      );
      const quiet =
        facts.settings.quiet && isQuiet(facts.posting.timeZone, cap.now);
      const messages = quiet
        ? []
        : notices.map(
            (h) =>
              name +
              " missed its posting hour on " +
              new Date(h).toLocaleString("en-GB", {
                timeZone: facts.posting.timeZone,
              }) +
              ". Its checks will not be hurried.",
          );
      await tx
        .update(autopilotChannel)
        .set({
          plannedThrough: new Date(cap.now + 1),
          pending,
          notices: quiet ? notices : [],
        })
        .where(eq(autopilotChannel.channelId, id));
      return {
        facts,
        messages,
        needsBudget: slots.some((s) => s.due && s.reason === "limits_unknown"),
      };
    });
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
