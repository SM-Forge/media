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
import { autopilotDay } from "./day.js";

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
  day: Promise<AutopilotDay>;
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

  private async read(maxAge: number) {
    const now = this.now();
    const { print, all, posting, planned } = await this.look();
    const { known } = this;
    const good =
      known?.print === print && now >= known.at && now - known.at < maxAge;
    const its = good ? known : this.anew(print, now);
    return { day: await its.day, stopped: { all, posting }, planned };
  }

  private anew(print: string, now: number): Known {
    const its: Known = {
      ...{ print, at: now },
      day: this.budget(now).then((budget) =>
        autopilotDay(this.db, { now, budget }),
      ),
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
      all: boolean | null;
      posting: boolean | null;
      planned: number;
    }>(sql`select concat_ws('/',
      ${all(channel)}, ${all(channelPosting)}, ${all(autopilotChannel)},
      ${all(autopilot)}, ${all(settings)},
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
    (select ${settings.stoppedAt} is not null from ${settings}) as "all",
    (select ${settings.postingStopped} from ${settings}) as posting,
    (select count(distinct ${post.videoId})::int from ${post} where ${inArray(post.state, PLANNED_STATES)} and ${post.postedAt} is null) as planned`);
    const [r] = rows;
    return {
      print: r!.print,
      all: !!r!.all,
      posting: !!r!.posting,
      planned: r!.planned,
    };
  }
}
