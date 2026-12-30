import type { AutopilotCount, AutopilotDay } from "@media/schema";
import { inArray, sql } from "drizzle-orm";
import type { Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  account,
  aiUsage,
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotMark,
  autopilotStart,
  channel,
  channelDiscovery,
  channelPosting,
  post,
  postingRun,
  postMessage,
  settings,
  step,
  trendTopic,
  video,
} from "../db/schema.js";
import { PLANNED_STATES } from "../posting/planning.js";
import { autopilotDay, SOON } from "./day.js";
import { WORK } from "./plan.js";
import { promise } from "./promise.js";

// The daily view reads the plan of a whole week and every video there is, and an
// open window asks again and again. So it is read once for all windows, and read
// anew when something it is made from has changed, or after a while: the time
// passes too (PRD FR-AP-8).

/** The page itself, while nothing changes. */
const PAGE_MS = 55_000;
/** The numbers in the menu, as often as the messages look. */
const COUNT_MS = 5 * 60_000;

interface Known {
  print: string;
  at: number;
  /** When the time alone changes it: an hour or a last moment to answer has come. */
  ends: number;
  day: Promise<AutopilotDay>;
}

/** The next moment at which the time alone changes what it says. */
function endOf({ asks, coming, notes }: AutopilotDay, now: number): number {
  const hours = coming.map((c) => Date.parse(c.hour));
  return Math.min(
    ...[
      // Until that moment an answer still counts.
      ...asks.map((a) => Date.parse(a.until) + 1),
      ...hours.flatMap((h) => [h, h - WORK + 1, h - SOON + 1]),
      ...notes.flatMap((n) => (n.until ? Date.parse(n.until) : [])),
    ].filter((t) => t > now),
  );
}

/** One for a Studio. */
export class DayView {
  private known: Known | undefined;
  constructor(
    private readonly db: Db,
    private readonly budget: (now: number) => Promise<Budget>,
    private readonly now: () => number = Date.now,
  ) {}

  page(): Promise<AutopilotDay> {
    return this.read(PAGE_MS).then(({ day }) => day);
  }

  /** For the menu and the Inbox, on every page. */
  async count(): Promise<AutopilotCount> {
    const { day, stopped, planned } = await this.read(COUNT_MS);
    const { asks, steps, notes } = day;
    return {
      ...{ asks, steps: steps.length, notes: notes.length },
      ...{ planned, stopped },
    };
  }

  /**
   * For the pass of every minute: "you see it before it goes out" is written down
   * for each question about a sensitive topic. The reads only read, and the page
   * says it once it is there (ADR-M29).
   */
  async promise(): Promise<void> {
    const { day } = await this.read(COUNT_MS);
    for (const a of day.asks)
      if (a.sensitive && !a.promised) await promise(this.db, a);
  }

  private async read(maxAge: number) {
    const now = this.now();
    const { print, at, posting, planned } = await this.look();
    const { known } = this;
    const good =
      known?.print === print &&
      now >= known.at &&
      now - known.at < maxAge &&
      now < known.ends;
    const its = good ? known : this.anew(print, now);
    return {
      day: await its.day,
      stopped: { all: at !== null, at, posting },
      planned,
    };
  }

  private anew(print: string, now: number): Known {
    const its: Known = {
      ...{ print, at: now, ends: Infinity },
      day: this.budget(now).then(async (budget) => {
        const day = await autopilotDay(this.db, { now, budget });
        its.ends = endOf(day, now);
        return day;
      }),
    };
    this.known = its;
    // Who asks next tries again.
    its.day.catch(() => {
      if (this.known === its) this.known = undefined;
    });
    return its;
  }

  /** One query: whether everything is stopped, and a print of all the view is made from. */
  private async look() {
    const all = (t: unknown) =>
      sql`(select md5(string_agg(x::text, '' order by x::text)) from ${t} x)`;
    const { rows } = await this.db.execute<{
      print: string;
      at: Date | string | null;
      posting: boolean | null;
      planned: number;
    }>(sql`select concat_ws('/',
      ${all(channel)}, ${all(channelPosting)}, ${all(autopilotChannel)},
      ${all(autopilot)}, ${all(settings)}, ${all(channelDiscovery)},
      (select md5(string_agg(concat_ws(',', ${account.channelId}, ${account.platform}, ${account.state}, ${account.endsAt}, ${account.closingAt}, ${account.connectedAt}), '' order by ${account.id})) from ${account}),
      (select max(${autopilotDecision.id}) from ${autopilotDecision}),
      (select concat(count(*), ',', sum(hashtext(concat_ws(',', ${autopilotStart.id}, ${autopilotStart.videoId}, ${autopilotStart.checkState}, ${autopilotStart.ended}, ${autopilotStart.noAt}, ${autopilotStart.yesAt}, ${autopilotStart.yes}, ${autopilotStart.told}, ${autopilotStart.waits}, ${autopilotStart.held}, ${autopilotStart.refused})))) from ${autopilotStart}),
      (select concat(count(*), ',', sum(hashtext(concat_ws(',', ${trendTopic.id}, ${trendTopic.status}, ${trendTopic.mark})))) from ${trendTopic} where ${trendTopic.status} <> 'dismissed'),
      (select concat(count(*), ',', sum(hashtext(${autopilotMark.mark}::text))) from ${autopilotMark}),
      (select concat(count(*), ',', sum(hashtext(concat_ws(',', ${video.id}, ${video.status}, ${video.title})))) from ${video}),
      (select concat(count(*), ',', sum(hashtext(concat_ws(',', ${post.videoId}, ${post.platform}, ${post.state}, ${post.plannedAt}, ${post.postedAt}, ${post.approvedAt})))) from ${post}),
      (select sum(hashtext(concat_ws(',', ${step.id}, ${step.status}))) from ${step} join ${video} on ${video.id} = ${step.videoId} where ${video.status} = 'in_progress'),
      (select concat(${postingRun.awayFrom}, ${postingRun.awayTo}) from ${postingRun}),
      (select concat(count(*), ',', sum(hashtext(concat_ws(',', ${postMessage.id}, ${postMessage.at}, ${postMessage.doneAt})))) from ${postMessage} where ${postMessage.muted} and ${postMessage.kind} = 'ap_note'),
      (select max(${aiUsage.at}) from ${aiUsage})
    ) as print,
    (select ${settings.stoppedAt} from ${settings}) as at,
    (select ${settings.postingStopped} from ${settings}) as posting,
    (select count(distinct ${post.videoId})::int from ${post} where ${inArray(post.state, PLANNED_STATES)} and ${post.postedAt} is null) as planned`);
    const [r] = rows;
    return {
      print: r!.print,
      at: r!.at === null ? null : new Date(r!.at).toISOString(),
      posting: !!r!.posting,
      planned: r!.planned,
    };
  }
}
