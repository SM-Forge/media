import { onServer } from "../activity/runs.js";
import {
  AGENT_IDS,
  freshClaude,
  freshReading,
  sayDecision,
  SENSITIVE_LABELS,
  type AutopilotAsk,
  type AutopilotDay,
  type AutopilotNote,
  type AutopilotNoteKind,
  type AutopilotStep,
  type ComingHour,
  type OfferedTopic,
  hostWords,
} from "@media/schema";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  sql,
} from "drizzle-orm";
import type { Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  post,
  postingRun,
  postMessage,
  settings as studio,
  step,
  video,
} from "../db/schema.js";
import { wallClock } from "../domain/posting.js";
import { soon, when } from "../notify/post-cards.js";
import {
  DAY,
  WORK,
  type ChannelFacts,
  type Slot,
  wasPromised,
} from "./plan.js";
import { planAll } from "./plan-facts.js";
import { standingsIn } from "./standing.js";
import {
  leftOutDecision,
  type ChosenTopic,
  type LeftOutTopic,
} from "./topics-choose.js";

// The daily view of the Autopilot (PRD FR-AP-8), read anew each time from what is
// stored. Its page and its messages (`notify/autopilot-messages.ts`) say the same.

/** An empty hour is said so long before: a search can still bring something, and the owner can act. */
export const SOON = 2 * DAY;
/** What happened to a film is news for this long, once nobody has to answer. */
const NEWS = 2 * DAY;
const HOUR = 3_600_000;
/** An absence is news for this long. */
const AWAY_NEWS = DAY;
/** Two readings can name the same reset some minutes apart. */
const ABOUT_THEN = 15 * 60_000;
/** An account that was good for so long, and is not again: that is news. */
const GOOD_AGAIN = DAY;

/**
 * Whether what was told or seen before is still the same matter. Mostly its key
 * says so: it names the hour, the video, or the sign-in that ended. The AIs'
 * limits have one key: there it is the window that was used up, until its reset.
 */
export function sameMatter(
  before: { at: Date; doneAt: Date | null },
  kind: AutopilotNoteKind,
  until: number | undefined,
  now: number,
): boolean {
  if (until !== undefined) {
    const reset = before.at.getTime();
    return now < reset || until <= reset + ABOUT_THEN;
  }
  return (
    kind !== "account" ||
    before.doneAt === null ||
    now - before.doneAt.getTime() < GOOD_AGAIN
  );
}
/** For what is about all channels. */
export const NOBODY = "00000000-0000-0000-0000-000000000000";

const iso = (at: number) => new Date(at).toISOString();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `today`, `tomorrow` or `Friday`, where the channel posts. */
export function dayWord(at: number, timeZone: string, now: number): string {
  const day = (t: number) => Math.floor(wallClock(timeZone, t) / DAY);
  const days = day(at) - day(now);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long" }).format(
    at,
  );
}

const offered = (t: ChosenTopic): OfferedTopic => ({
  topicId: t.topicId,
  title: t.title,
  points: t.points,
  why: t.why,
  sensitive: t.needsYes?.reason ?? null,
});
const refusedTopic = (t: LeftOutTopic, floor: number): OfferedTopic => ({
  topicId: t.topicId,
  title: t.title,
  points: t.points,
  why: sayDecision(leftOutDecision(t, floor), String).why,
  sensitive: t.sensitive?.reason ?? null,
});

interface Channel {
  id: string;
  name: string;
  facts: ChannelFacts;
  slots: Slot[];
}
export interface AutopilotNow {
  day: AutopilotDay;
  channels: Channel[];
  /** Everything is stopped: nothing new is said about it. */
  stopped: boolean;
  /** By key: when the window of the AIs that is used up begins anew. */
  resets: ReadonlyMap<string, number>;
}

/** `key`: by kind and by what it is about, so that one matter is told and dismissed once. */
const note = (
  kind: AutopilotNoteKind,
  about: string,
  its: Pick<AutopilotNote, "title" | "text"> & Partial<AutopilotNote>,
): AutopilotNote => ({
  key: `${about}/${kind}`,
  ...{ kind, channelId: null, videoId: null, hour: null },
  ...{ decision: null },
  ...{ bad: false, topics: [], failures: [], ...its },
});

/** The topics: what is asked, what there is none for, and what was left out as sensitive. */
function aboutTopics({ id, name, facts, slots }: Channel, now: number) {
  const zone = facts.posting.timeZone;
  const { settings } = facts;
  const asks: AutopilotAsk[] = [];
  const notes: AutopilotNote[] = [];
  /** The hour as it is now, for the answer to it. */
  const seen = (hour: number) => ({
    hour: iso(hour),
    decision: facts.decisions.get(hour) ?? null,
  });
  if (facts.stopped || facts.paused) return { asks, notes };
  // One question at a time: the hours after it depend on the answer.
  const ask = slots.find((s) => s.ask && !s.late && !s.dead);
  if (ask) {
    const chosen = facts.chosen.get(ask.hour);
    const out = ask.choice!.leftOut.find(
      (t) => t.title === chosen?.title && t.topicId === chosen.topicId,
    );
    asks.push({
      ...{ channelId: id, ...seen(ask.hour), until: iso(ask.hour - WORK) },
      options: ask.options.map(offered),
      sensitive: settings.topic !== "me" && !!ask.options[0]!.needsYes,
      ...(wasPromised(facts, ask.hour, ask.options[0]!) && { promised: true }),
      ...(chosen && {
        gone: {
          title: chosen.title,
          why: out ? refusedTopic(out, settings.floor).why : null,
        },
      }),
    });
  }
  const none = slots.find((s) => s.reason === "no_topic");
  if (none && none.hour - now < SOON) {
    const day = dayWord(none.hour, zone, now);
    const found = none.choice!.leftOut.filter((t) => t.points !== null);
    const best = none.choice!.empty?.best ?? null;
    const what =
      best === null
        ? "No idea was found in the last days."
        : best < settings.floor
          ? `The best of ${plural(found.length, "idea")} has ${best} points; you ask for ${settings.floor}.`
          : `Of ${plural(found.length, "idea")}, none passes your rules.`;
    notes.push(
      note("no_topic", `${id}/${none.hour}`, {
        ...{ channelId: id, ...seen(none.hour) },
        title: `Nothing good enough for ${day}`,
        text: `${name}: ${what} So nothing is made. If the next search brings nothing better, the hour on ${when(new Date(none.hour), zone)} stays empty. You can give it a topic.`,
        topics: found
          .sort((a, b) => b.points! - a.points!)
          .slice(0, 5)
          .map((t) => refusedTopic(t, settings.floor)),
      }),
    );
  }
  const next = slots.find((s) => s.topic && !s.late);
  const out =
    settings.sensitive === "leave" &&
    next?.choice?.leftOut.find(
      (t) =>
        t.leftOut === "sensitive" &&
        t.sensitive?.kind !== "unsure" &&
        next.topic!.points !== null &&
        (t.points ?? 0) > next.topic!.points,
    );
  if (out && next && next.hour - now < SOON)
    notes.push(
      note("sensitive", `${id}/${out.topicId ?? out.title.slice(0, 80)}`, {
        ...{ channelId: id, ...seen(next.hour) },
        title: "A sensitive topic was left out",
        text: `The best idea for ${name} was “${out.title}”. It is about ${SENSITIVE_LABELS[out.sensitive!.kind]}. Here the Studio leaves such topics out and takes the next one: “${next.topic!.title}”. Nothing is late.`,
        topics: [refusedTopic(out, settings.floor)],
      }),
    );
  return { asks, notes };
}

/** The AIs are used up: once for all channels, with the hours it costs. */
function aboutLimits(
  channels: readonly Channel[],
  budget: Budget,
  zone: string,
  now: number,
  resets: Map<string, number>,
): AutopilotNote[] {
  const all = channels.flatMap((c) =>
    c.facts.stopped || c.facts.paused
      ? []
      : c.slots.map((s) => ({
          ...s,
          name: c.name,
          zone: c.facts.posting.timeZone,
        })),
  );
  const notes: AutopilotNote[] = [];
  for (const kind of ["limits", "week_share"] as const) {
    const hit = all.filter((s) => s.reason === kind && (s.due || s.dead));
    const paused = kind === "limits" ? budget.pausedUntil : null;
    const until = Math.max(paused ?? 0, ...hit.map((s) => s.until));
    if (hit.length === 0 && !(paused && paused > now)) continue;
    // Without a reset (the share is less than one video) it holds until the owner changes it.
    resets.set(
      `${NOBODY}/${kind}`,
      until > now ? until : now + (kind === "limits" ? 5 * HOUR : 7 * DAY),
    );
    const from = resets.get(`${NOBODY}/${kind}`)!;
    const back = until > now ? soon(new Date(until), zone, now) : null;
    const lost = hit
      .filter((s) => s.dead)
      .map((s) => `${s.name}, ${when(new Date(s.hour), s.zone)}`);
    const empty = lost.length
      ? ` ${lost.length === 1 ? "This hour stays" : "These hours stay"} empty: ${lost.slice(0, 5).join("; ")}.`
      : "";
    notes.push({
      ...note(
        kind,
        NOBODY,
        kind === "limits"
          ? {
              title: `The AI is used up${back ? ` until ${back.replace(/^(today|tonight) at /, "")}` : ""}`,
              text: `Claude and Codex have no room for a whole video now. What is being made waits at its step and goes on by itself${back ? ` ${back}` : " when they are back"}. Nothing is lost, and nothing is bought.${empty}`,
            }
          : {
              title: "Your weekly share of the AI is used",
              text: `Claude and Codex are at the ${budget.weekShare} % of their week that you set, so the rest stays for your own work. No new video starts${back ? ` before ${back.replace(/^on /, "")}` : " until their week begins again"}.${empty}`,
            },
      ),
      until: iso(from),
    });
  }
  return notes;
}

const FILM = ["video_asked", "film_unchecked", "video_left_out"] as const;

/** The checks that stopped a video, and the channels that stopped themselves. */
async function aboutVideos(
  db: Db,
  channels: readonly Channel[],
  now: number,
): Promise<{ notes: AutopilotNote[]; steps: AutopilotStep[] }> {
  const notes: AutopilotNote[] = [];
  const ids = channels.map((c) => c.id);
  const said = (d: { kind: string; details: unknown }, zone: string) =>
    sayDecision(d, (at) => when(new Date(at), zone));
  const checks = await db
    .selectDistinctOn([autopilotDecision.videoId], {
      d: autopilotDecision,
      ...{ title: video.title, status: video.status },
      state: autopilotStart.checkState,
      noAt: autopilotStart.noAt,
      online: sql<boolean>`exists (select 1 from ${post} where ${post.videoId} = ${video.id} and ${post.postedAt} is not null)`,
    })
    .from(autopilotDecision)
    .innerJoin(video, eq(video.id, autopilotDecision.videoId))
    .innerJoin(autopilotStart, eq(autopilotStart.videoId, video.id))
    .where(
      and(
        inArray(autopilotDecision.channelId, ids),
        inArray(autopilotDecision.kind, [
          ...FILM,
          ...(["sources_asked", "film_blocked"] as const),
          // Made again since: what was wrong before is over.
          ...(["video_made", "video_repaired"] as const),
        ]),
        or(
          gt(autopilotDecision.at, new Date(now - NEWS)),
          isNotNull(autopilotStart.checkState),
        ),
      ),
    )
    .orderBy(autopilotDecision.videoId, desc(autopilotDecision.id));
  for (const { d, title, status, state, noAt, online } of checks) {
    const its = channels.find((c) => c.id === d.channelId)!;
    const zone = its.facts.posting.timeZone;
    const { why } = said(d, zone);
    const about = `${d.videoId}/${d.id}`;
    const more = {
      ...{
        channelId: its.id,
        videoId: d.videoId,
        hour: d.hour?.toISOString() ?? null,
      },
      bad: true,
    };
    const fresh = now - d.at.getTime() < NEWS;
    if (d.kind === "sources_asked" && state === "asked")
      notes.push(
        note("sources", about, {
          ...{ ...more, bad: false },
          title:
            (d.details as { why?: string }).why === "contradict"
              ? "Two sources contradict each other"
              : "It is not clear whether the sources agree",
          text: `“${title}” (${its.name}). The story hangs on it, so the Studio did not choose. It has written nothing yet: read what it found, and decide.`,
        }),
      );
    else if (
      d.kind === "film_blocked" &&
      status === "done" &&
      fresh &&
      !noAt &&
      !online
    )
      notes.push(
        note("film", about, {
          ...more,
          title: "A film is broken and was not posted",
          text: `“${title}” (${its.name}). ${why} The Studio never posts such a film, in no mode. You can have the film made again on its page.`,
        }),
      );
    else if (
      status === "in_progress" &&
      ((state === "asked" && FILM.some((k) => k === d.kind)) ||
        (state === "left_out" && fresh))
    )
      notes.push(
        note("film", about, {
          ...more,
          title:
            state === "left_out"
              ? "A film with a fault was left out"
              : "A film needs your decision",
          text: `“${title}” (${its.name}). ${why}${state === "left_out" ? " It does not go out. You can still repair it on its page." : " Without your answer it does not go out."}`,
        }),
      );
  }
  const paused = await db
    .select({ id: autopilotChannel.channelId, at: autopilotChannel.pausedAt })
    .from(autopilotChannel)
    .where(
      and(
        inArray(autopilotChannel.channelId, ids),
        isNotNull(autopilotChannel.pausedAt),
      ),
    );
  for (const p of paused) {
    const its = channels.find((c) => c.id === p.id)!;
    const zone = its.facts.posting.timeZone;
    const failed = await db
      .select()
      .from(autopilotDecision)
      .where(
        and(
          eq(autopilotDecision.channelId, p.id),
          inArray(autopilotDecision.kind, [
            "video_failed",
            "video_left_out",
            "video_asked",
          ]),
          // The third is written in the same moment as the pause.
          gte(autopilotDecision.at, new Date(+p.at! - 30 * DAY)),
        ),
      )
      .orderBy(desc(autopilotDecision.id))
      .limit(3);
    notes.push(
      note("paused", `${p.id}/${+p.at!}`, {
        ...{ channelId: p.id, bad: true },
        title: `${its.name} paused itself: 3 failures in a row`,
        text: "Three videos could not be finished, or still had a fault after their repair. To save your AI limits, the Studio makes nothing more for this channel until you say so. What was finished before still goes out.",
        failures: failed.reverse().map((d) => {
          const { text, why } = said(d, zone);
          return { text, why: `${when(d.at, zone)}. ${why}` };
        }),
      }),
    );
  }
  const waiting = await db
    .selectDistinctOn([step.videoId, step.kind], {
      s: step,
      channelId: video.channelId,
      title: video.title,
      state: autopilotStart.checkState,
    })
    .from(step)
    .innerJoin(video, eq(video.id, step.videoId))
    .innerJoin(autopilotStart, eq(autopilotStart.videoId, video.id))
    .where(and(inArray(video.channelId, ids), eq(video.status, "in_progress")))
    .orderBy(step.videoId, step.kind, desc(step.version));
  const steps = waiting.flatMap(({ s, channelId, title, state }) => {
    const failed = s.status === "failed";
    if (!failed && s.status !== "waiting_owner") return [];
    // What a check stopped is said there; what the owner cancelled is no news.
    if (state !== null || s.failure?.reason === "cancelled") return [];
    return [
      {
        ...{ videoId: s.videoId, channelId, title, failed },
        ...{ step: s.kind, version: s.version },
      },
    ];
  });
  return { notes, steps };
}

/** The hours to come: those that have a video, those the owner left empty, and the plan for the others. */
async function comingHours(
  db: Db,
  channels: readonly Channel[],
  now: number,
): Promise<ComingHour[]> {
  const ids = channels.map((c) => c.id);
  const until = new Date(now + 7 * DAY);
  const begun = await db
    .select({ its: autopilotStart, title: video.title, status: video.status })
    .from(autopilotStart)
    .innerJoin(video, eq(video.id, autopilotStart.videoId))
    .where(
      and(
        inArray(autopilotStart.channelId, ids),
        inArray(video.status, ["in_progress", "done"]),
        gt(autopilotStart.startedAt, new Date(now - 30 * DAY)),
      ),
    );
  const posts = begun.length
    ? await db
        .select()
        .from(post)
        .where(
          and(
            inArray(
              post.videoId,
              begun.map((b) => b.its.videoId!),
            ),
            isNull(post.postedAt),
          ),
        )
        .orderBy(post.plannedAt)
    : [];
  const standings = await standingsIn(db, posts, now);
  const coming: ComingHour[] = [];
  for (const { its, title, status } of begun) {
    const { videoId, channelId } = its;
    const own = posts.filter((p) => p.videoId === videoId);
    const going = own.filter((p) => p.state !== "stopped");
    const hour = (going[0] ?? own[0])?.plannedAt ?? its.hour;
    if (!hour || +hour <= now || hour >= until) continue;
    const { facts } = channels.find((c) => c.id === channelId)!;
    const { settings } = facts;
    const all = [...(standings.get(videoId!) ?? [])]
      .filter(([p]) => going.some((g) => g.platform === p))
      .map(([, s]) => s.is);
    const is = ((): ComingHour["is"] => {
      if (its.noAt || (own.length > 0 && going.length === 0)) return "stopped";
      if (all.includes("waits")) return "needs_yes";
      if (all.length > 0)
        return all.every((s) => s === "approved") ? "yes" : "by_itself";
      return its.waits ||
        its.sensitive ||
        settings.before === "yes" ||
        facts.yeses < settings.gentle
        ? "needs_yes"
        : "by_itself";
    })();
    coming.push({
      ...{ channelId: channelId!, hour: hour.toISOString(), videoId, title },
      ...{ finished: status === "done", is, why: null },
    });
  }
  const left = await db
    .selectDistinctOn([autopilotDecision.channelId, autopilotDecision.hour])
    .from(autopilotDecision)
    .where(
      and(
        inArray(autopilotDecision.channelId, ids),
        gt(autopilotDecision.hour, new Date(now)),
        inArray(autopilotDecision.kind, [
          "hour_filled",
          "hour_empty",
          "hour_opened",
        ]),
      ),
    )
    .orderBy(
      autopilotDecision.channelId,
      autopilotDecision.hour,
      desc(autopilotDecision.id),
    );
  const nothing = { videoId: null, finished: false };
  for (const d of left)
    if (
      d.kind === "hour_empty" &&
      d.hour! < until &&
      !coming.some(
        (c) => c.channelId === d.channelId && c.hour === d.hour!.toISOString(),
      )
    )
      coming.push({
        ...{ ...nothing, channelId: d.channelId!, hour: d.hour!.toISOString() },
        ...{ title: null, is: "empty", why: sayDecision(d, String).why },
      });
  for (const { id, slots } of channels)
    for (const s of slots) {
      const why = s.reason
        ? sayDecision(
            { kind: "hour_empty", details: { why: s.reason } },
            String,
          ).why
        : null;
      // What is in the way now can pass before it is too late.
      const lost =
        s.dead ||
        !s.topic ||
        s.late ||
        ["stopped", "paused", "account", "weekly_maximum"].includes(
          s.reason ?? "",
        );
      const is = lost
        ? "empty"
        : s.ask
          ? "ask"
          : s.yes
            ? "needs_yes"
            : "by_itself";
      coming.push({
        ...{ ...nothing, channelId: id, hour: iso(s.hour) },
        title: lost ? null : s.topic!.title,
        ...{ is, why: lost || (!s.ask && s.due) ? why : null },
      });
    }
  return coming.sort((a, b) => a.hour.localeCompare(b.hour));
}

/** All of it. `budget` comes from a reader of its own: looking asks no AI. */
export async function autopilotNow(
  db: Db,
  { now, budget }: { now: number; budget: Budget },
): Promise<AutopilotNow> {
  const { all, slots, cap } = await planAll(db, now, budget);
  const { weekShare } = cap.budget;
  const [s] = await db.select({ at: studio.stoppedAt }).from(studio);
  const names = all.length
    ? await db
        .select({ id: channel.id, name: channel.name })
        .from(channel)
        .where(
          inArray(
            channel.id,
            all.map((c) => c.id),
          ),
        )
        .orderBy(channel.name)
    : [];
  const channels = names.map(({ id, name }) => ({
    ...{ id, name },
    facts: all.find((c) => c.id === id)!,
    slots: slots.filter((x) => x.channelId === id),
  }));
  const day: AutopilotDay = {
    ...{ asks: [], steps: [], notes: [], coming: [] },
    ai: AGENT_IDS.map((agent) => {
      const r =
        agent === "claude-cli"
          ? freshClaude(budget.limits?.[agent], now)
          : freshReading(budget.limits?.[agent], now);
      const cost = budget.costs[agent].week;
      return {
        agent,
        fiveHours: r?.fiveHours.used ?? null,
        week: r?.week.used ?? null,
        fits: r && Math.max(0, Math.floor((weekShare - r.week.used) / cost)),
      };
    }),
  };
  const resets = new Map<string, number>();
  if (channels.length > 0) {
    // Which sign-in ended: a new one that ends is another matter.
    const signedIn = await db
      .select({
        channelId: account.channelId,
        at: max(account.connectedAt),
      })
      .from(account)
      .groupBy(account.channelId);
    const { notes, steps } = await aboutVideos(db, channels, now);
    day.notes.push(...notes);
    day.steps.push(...steps);
    for (const c of channels) {
      const its = aboutTopics(c, now);
      day.asks.push(...its.asks);
      day.notes.push(...its.notes);
      const { connected, settings, stopped } = c.facts;
      if (!connected && !settings.byHand && !stopped)
        day.notes.push(
          note(
            "account",
            `${c.id}/${+(signedIn.find((a) => a.channelId === c.id)?.at ?? 0)}`,
            {
              ...{ channelId: c.id, bad: true },
              title: `${c.name} has no account to post to`,
              text: "No platform on its list is connected, or its sign-in has ended. What is finished keeps. New videos are not made, so they don’t use your AI limits for nothing. Sign in again, or say that you post by hand.",
            },
          ),
        );
    }
    day.notes.push(
      ...aboutLimits(channels, { ...budget, weekShare }, cap.zone, now, resets),
    );
    day.coming.push(...(await comingHours(db, channels, now)));
    day.asks.sort((a, b) => a.hour.localeCompare(b.hour));
  }
  const [run] = await db.select().from(postingRun);
  if (
    channels.length > 0 &&
    run?.awayFrom &&
    run.awayTo &&
    now - +run.awayTo < AWAY_NEWS
  ) {
    const [from, to] = [run.awayFrom, run.awayTo].map((t) => when(t, cap.zone));
    const words = hostWords(await onServer(db));
    day.notes.push(
      note("asleep", `${NOBODY}/${+run.awayFrom}`, {
        title: `The Studio was ${words.gone}`,
        text: `From ${from!} to ${to!}. A post missed its hour in that time: it goes out now if it is not too late, else you are asked.${words.keepOpen}`,
      }),
    );
  }
  day.notes.sort((a, b) => Number(b.bad) - Number(a.bad));
  return { day, channels, stopped: !!s?.at, resets };
}

/** For the page: without what the owner has seen already. */
export async function autopilotDay(
  db: Db,
  at: { now: number; budget: Budget },
): Promise<AutopilotDay> {
  const { day, resets } = await autopilotNow(db, at);
  const seen = await db
    .select({
      about: postMessage.about,
      at: postMessage.at,
      doneAt: postMessage.doneAt,
    })
    .from(postMessage)
    .where(and(eq(postMessage.kind, "ap_note"), eq(postMessage.muted, true)));
  return {
    ...day,
    notes: day.notes.filter(
      (n) =>
        !seen.some(
          (s) =>
            s.about === n.key &&
            sameMatter(s, n.kind, resets.get(n.key), at.now),
        ),
    ),
  };
}
