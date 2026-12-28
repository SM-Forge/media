import { freshReading, LIMIT_INTERVAL, type AiLimits } from "@media/schema";
import { desc, gt, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { aiUsage, event } from "../db/schema.js";
import { agentsLimitedUntil } from "../jobs/lanes.js";
import { videoCosts, type Production } from "./cost.js";
import type { Budget } from "./decision.js";

const fortnight = 14 * 86400000;

/** Use actual agent reports, never the channel's preference. Skip mixed,
 * overlapping, repeated and paused runs. End at the pack, before owner review. */
async function productions(db: Db, since: Date) {
  const { rows } = await db.execute<Production & Record<string, unknown>>(sql`
    with runs as (
      select video_id, min(at) filter(where type='job_started' and step_kind='research') as first,
        max(at) filter(where step_kind='publish_pack' and type in ('gate_opened','step_auto_approved')) as last,
        min(agent) as agent
      from ${event} where at >= ${since} and video_id is not null
      group by video_id
      having count(distinct agent)=1 and count(*) filter(where type='job_started' and step_kind='research')=1
        and not bool_or(type in ('usage_limit','step_regenerated','step_retried'))
    )
    select (extract(epoch from first)*1000)::float8 as start,
      (extract(epoch from last)*1000)::float8 as end, agent
    from runs where first < last and last-first < interval '5 hours'
      and not exists (select 1 from ${event} other
        where other.at between first and last and other.video_id <> runs.video_id
          and other.type in ('job_started','gate_opened','step_auto_approved'))
    order by last desc limit 60`);
  return rows;
}

/** One instance per Studio. Demand expires even when the worker is offline. */
export class AiLimitService {
  private requestedAt = 0;
  private lastCheck = 0;
  constructor(
    private readonly db: Db,
    private readonly hasQueue = true,
  ) {}
  wanted(now = Date.now()) {
    return (
      now - this.requestedAt < LIMIT_INTERVAL &&
      this.lastCheck < this.requestedAt &&
      now - this.lastCheck >= LIMIT_INTERVAL
    );
  }
  finished(now = Date.now()) {
    if (now - this.lastCheck < 5 * 3600000) this.requestedAt = now;
  }
  async report(report: AiLimits, now = Date.now()) {
    const { checkedAt } = report;
    if (
      checkedAt > now ||
      now - checkedAt >= 2 * LIMIT_INTERVAL ||
      checkedAt <= this.lastCheck
    )
      return;
    const limits = clean(report, checkedAt);
    await this.db
      .insert(aiUsage)
      .values({ at: new Date(checkedAt), limits })
      .onConflictDoNothing();
    this.lastCheck = Math.max(this.lastCheck, checkedAt);
    await this.db
      .delete(aiUsage)
      .where(lt(aiUsage.at, new Date(now - fortnight)));
  }
  /** Planner and API both ask here. Return immediately with the last known
   * figures and ask the next claim to refresh them when due. */
  async budget(now = Date.now()): Promise<Budget> {
    this.requestedAt = now;
    const since = new Date(now - fortnight);
    const [rows, videos, pausedUntil] = await Promise.all([
      this.db
        .select()
        .from(aiUsage)
        .where(gt(aiUsage.at, since))
        .orderBy(desc(aiUsage.at)),
      productions(this.db, since),
      this.hasQueue ? agentsLimitedUntil(this.db) : null,
    ]);
    const history = rows.map((r) => r.limits);
    const latest = history[0];
    if (latest) this.lastCheck = Math.max(this.lastCheck, latest.checkedAt);
    return {
      limits: latest ? clean(latest, now) : null,
      costs: videoCosts(history, videos),
      pausedUntil,
    };
  }
}

function clean(r: AiLimits, now: number): AiLimits {
  return {
    checkedAt: r.checkedAt,
    "claude-cli": freshReading(r["claude-cli"], now),
    "codex-cli": freshReading(r["codex-cli"], now),
  };
}
