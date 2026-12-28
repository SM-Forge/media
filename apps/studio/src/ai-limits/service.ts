import {
  freshReading,
  freshClaude,
  PROBE_INTERVAL,
  LIMIT_INTERVAL,
  type AgentId,
  type AiLimits,
} from "@media/schema";
import { desc, gt, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { aiProbe, aiUsage, event } from "../db/schema.js";
import { autopilotForAll } from "../autopilot/settings.js";
import { agentsLimitedUntil } from "../jobs/lanes.js";
import { videoCosts, type Production } from "./cost.js";
import { stillUsedUp, type Budget } from "./decision.js";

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
  private lastCodex = 0;
  private probeUntil = 0;
  constructor(
    private readonly db: Db,
    private readonly hasQueue = true,
  ) {}
  wanted(now = Date.now()) {
    return (
      now - this.requestedAt < LIMIT_INTERVAL &&
      this.lastCodex < this.requestedAt &&
      now - this.lastCodex >= LIMIT_INTERVAL
    );
  }
  finished(now = Date.now()) {
    if (now - this.lastCodex < 5 * 3600000) this.requestedAt = now;
  }
  async report(report: AiLimits, now = Date.now()) {
    const { checkedAt } = report;
    if (checkedAt > now || now - checkedAt >= 2 * LIMIT_INTERVAL) return;
    const limits: AiLimits = { checkedAt };
    if (report["claude-cli"] !== undefined) {
      limits["claude-cli"] = freshClaude(report["claude-cli"], checkedAt);
      if (limits["claude-cli"]) this.probeUntil = 0;
    }
    const codexAt = report["codex-cli"]?.at ?? checkedAt;
    if (report["codex-cli"] !== undefined && codexAt > this.lastCodex) {
      limits["codex-cli"] = freshReading(report["codex-cli"], checkedAt);
    }
    if (limits["claude-cli"] === undefined && limits["codex-cli"] === undefined)
      return;
    await this.db
      .insert(aiUsage)
      .values({ at: new Date(checkedAt), limits })
      .onConflictDoNothing();
    if (limits["codex-cli"] !== undefined)
      this.lastCodex = Math.max(
        this.lastCodex,
        limits["codex-cli"]?.at ?? checkedAt,
      );
    await this.db
      .delete(aiUsage)
      .where(lt(aiUsage.at, new Date(now - fortnight)));
  }

  /** Only a planner about to start a video may spend a probe. */
  async planningBudget(now = Date.now()): Promise<Budget> {
    const budget = await this.budget(now);
    if (
      !budget.limits?.["claude-cli"] &&
      !budget.pausedUntil &&
      now >= this.blockedUntil
    ) {
      this.probeUntil = now + LIMIT_INTERVAL;
    }
    return budget;
  }

  private blockedUntil = 0;
  /** Only on an idle claim. Atomic reservation survives concurrent lanes and restarts. */
  async takeProbe(now = Date.now()) {
    if (now >= this.probeUntil || now < this.blockedUntil) return false;
    this.probeUntil = 0;
    const requestedAt = new Date(now);
    const rows = await this.db
      .insert(aiProbe)
      .values({ id: 1, requestedAt })
      .onConflictDoUpdate({
        target: aiProbe.id,
        set: { requestedAt },
        setWhere: sql`${aiProbe.requestedAt} <= ${new Date(now - PROBE_INTERVAL)}`,
      })
      .returning();
    return rows.length > 0;
  }

  /** `looking`: nothing starts with it, and what was used up stays so until its reset. */
  async budget(now = Date.now(), looking = false): Promise<Budget> {
    this.requestedAt = now;
    const since = new Date(now - fortnight);
    const [rows, videos, pausedUntil, { weekShare }] = await Promise.all([
      this.db
        .select()
        .from(aiUsage)
        .where(gt(aiUsage.at, since))
        .orderBy(desc(aiUsage.at)),
      productions(this.db, since),
      this.hasQueue ? agentsLimitedUntil(this.db) : null,
      autopilotForAll(this.db),
    ]);
    const history = rows.map((r) => r.limits);
    const codex = history.find((r) => r["codex-cli"] !== undefined);
    this.lastCodex = Math.max(
      this.lastCodex,
      codex?.["codex-cli"]?.at ?? codex?.checkedAt ?? 0,
    );
    const claude = history.find((r) => r["claude-cli"] !== undefined)?.[
      "claude-cli"
    ];
    const known = history.find((r) => r["claude-cli"])?.["claude-cli"];
    if (known) {
      for (const window of [known.fiveHours, known.week]) {
        if (window.used === 100)
          this.blockedUntil = Math.max(this.blockedUntil, window.reset ?? 0);
      }
    }
    if (pausedUntil || now < this.blockedUntil) this.probeUntil = 0;
    const costs = videoCosts(history, videos);
    const lasting = (id: AgentId) =>
      looking
        ? stillUsedUp(
            history.find((r) => r[id])?.[id],
            costs[id],
            weekShare,
            now,
          )
        : null;
    const limits = history[0]
      ? {
          checkedAt: history[0].checkedAt,
          "claude-cli": freshClaude(claude, now) ?? lasting("claude-cli"),
          "codex-cli":
            freshReading(codex?.["codex-cli"], now) ?? lasting("codex-cli"),
        }
      : null;
    return {
      limits,
      costs,
      pausedUntil,
      weekShare,
    };
  }
}

/** For who only looks: it asks no worker for a reading. The queue may not be there yet. */
export async function storedBudget(db: Db, now: number): Promise<Budget> {
  const budget = await new AiLimitService(db, false).budget(now, true);
  const { rows } = await db.execute<{ there: boolean }>(
    sql`select to_regclass('pgboss.job') is not null as there`,
  );
  return {
    ...budget,
    pausedUntil: rows[0]!.there ? await agentsLimitedUntil(db) : null,
  };
}
