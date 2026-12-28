import { JobKind, type Lane } from "@media/schema";
import { sql } from "drizzle-orm";
import { holdStops, isHeld, VIDEO_BEGUN } from "../autopilot/stop.js";
import type { Db } from "../db/client.js";
import {
  channelPosting,
  settings,
  step,
  styleRun,
  trendScan,
  video,
} from "../db/schema.js";
import {
  barred,
  EVERY_AGENT,
  LANE_OF,
  type LabelledJobs,
  type LabelMark,
} from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";
import { JOB_QUEUE, type JobQueue, type QueuedJob } from "./queue.js";

/** Any number, the same for every Studio: one claim chooses at a time. */
const CLAIM_LOCK = 12_061;

/**
 * The label of a waiting job that a Stop holds (ADR-M25): never handed out, and
 * labelled anew when it is not held any more. A job a worker has keeps its own.
 */
const HELD = "held";

/** Undoes a claim: the job waits as before, with no attempt used. */
class GiveBack extends Error {}

/**
 * The next job a worker may start (TRD §7, ADR-M17): the first in the queue's
 * order whose lane asks, whose channel is not making the same thing, and whose
 * agents are not all limited. Claims come one after the other, so two at the
 * same moment see each other. The lock is held for this short transaction only.
 */
export async function nextJob(
  db: Db,
  queue: JobQueue,
  lane: Lane | undefined,
  draws: boolean,
  signal?: AbortSignal,
  ahead = false,
  thumbnails = false,
  covers = false,
  measures = false,
): Promise<QueuedJob | undefined> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${CLAIM_LOCK})`);
      // A Stop waits for this claim, or this claim sees it.
      await holdStops(tx);
      await label(tx);
      const waiting = await labels(tx);
      // A job whose label could not be written now: its channel is not known.
      if (waiting.some((g) => g.label === null && g.active)) return undefined;
      const job = await queue.fetch(tx, [
        HELD,
        ...barred(
          waiting.filter((g): g is LabelledJobs => g.label !== null),
          lane,
          (await agentsLimitedUntil(tx)) !== null,
          draws,
          ahead,
          thumbnails,
          covers,
          measures,
        ),
      ]);
      // Sent since the labels were read, so not checked; or nobody listens any more.
      if (job && (!job.groupId || signal?.aborted)) throw new GiveBack();
      // The label only spares the queue: it is old if the job's row was in use.
      // What decides is this look, with the Stops held until it is handed out.
      if (job && (await isJobHeld(tx, job.id))) throw new GiveBack();
      return job;
    });
  } catch (error) {
    if (error instanceof GiveBack) return undefined;
    throw error;
  }
}

const mark = (of: LabelMark) => sql.raw(`'/${of}'`);

/** What a job `j` is about. */
const ABOUT = sql`
      left join ${step} on ${step.id} = (j.data ->> 'stepId')::uuid
      left join ${video} on ${video.id} = coalesce(${step.videoId}, (j.data ->> 'picturesFor')::uuid)
      left join ${trendScan} on ${trendScan.id} = (j.data ->> 'scanId')::uuid
      left join ${channelPosting} on ${channelPosting.channelId} = coalesce(${video.channelId}, ${trendScan.channelId})
      left join ${settings} on ${settings.id} = 1`;
/** Of a video, or of a topic search: begun before a Stop that still holds. */
const HELD_JOB = isHeld(sql`coalesce(${VIDEO_BEGUN}, ${trendScan.createdAt})`);
/** A job a worker has is not held. */
const HELD_NOW = sql`(j.state <> 'active' and ${HELD_JOB})`;

async function isJobHeld(tx: Tx, id: string): Promise<boolean> {
  const { rows } = await tx.execute<{ held: boolean }>(sql`
    select ${HELD_JOB} as held from pgboss.job j ${ABOUT}
    where j.name = ${JOB_QUEUE} and j.id = ${id}`);
  return rows[0]?.held ?? false;
}

/**
 * Writes what each job is on the job itself, as pg-boss's group: its kind, the
 * channel of a step, and what sets it apart from others of its kind. Done here and not when it is sent, so the jobs an older
 * Studio left count too. A row in use is passed by: a claim waits for nobody.
 */
async function label(tx: Tx): Promise<void> {
  await tx.execute(sql`
    update pgboss.job set group_id = found.label
    from (
      select j.id, case when ${HELD_NOW} then ${HELD} else coalesce(
        case when j.data ? 'sceneId' then 'drawing' else ${step.kind}::text end || '/' || ${video.channelId}::text || case
          when ${step.input} -> 'task' ->> 'type' = 'redraw' then ${mark("redraw")}
          when ${step.kind} = 'publish_pack' and jsonb_typeof(${step.input} -> 'write') = 'array' then ${mark("cover")}
          when ${step.kind} = 'publish_pack' and jsonb_typeof(${step.input} -> 'kept') = 'object' then ${mark("kept")}
          when ${step.kind} = 'publish_pack' and jsonb_typeof(${step.input} -> 'cover') = 'object' then ${mark("cover")}
          else '' end,
        case
          when j.data ? 'picturesFor' then 'pictures'
          when j.data ->> 'scanId' is not null then 'trend_scan'
          when j.data ->> 'takeId' is not null then 'voice_test'
          when j.data ->> 'styleRunId' is not null then 'style'
        end,
        'gone'
      ) end as label
      from pgboss.job j ${ABOUT}
      where j.name = ${JOB_QUEUE}
        and j.state in ('created', 'retry', 'active')
        and (j.group_id is null
          or (j.state <> 'active' and (j.group_id = ${HELD}) <> ${HELD_NOW}))
      for update of j skip locked
    ) found
    where pgboss.job.name = ${JOB_QUEUE} and pgboss.job.id = found.id`);
}

const labels = async (tx: Tx) =>
  (
    await tx.execute<{ label: string | null; active: boolean }>(sql`
      select group_id as label, bool_or(state = 'active') as active
      from pgboss.job
      where name = ${JOB_QUEUE} and state in ('created', 'retry', 'active')
      group by group_id`)
  ).rows;

/**
 * Whether every agent is at its usage limit: the last job that said so still
 * waits for the reset. Nothing is stored, so nothing can stay behind: the
 * reset comes, or the owner stops that job, and the lane goes on. An agent's job
 * that started after it means newer news: the wait was over; a redraw and a pack with its old texts have none. The limit of a
 * channel that uses fewer agents says nothing about the others.
 */
export async function agentsLimitedUntil(tx: Tx | Db): Promise<number | null> {
  const every = JSON.stringify(EVERY_AGENT);
  const kinds = JobKind.options.filter((kind) => LANE_OF[kind] === "ai");
  const { rows } = await tx.execute<{ limited: number | null }>(sql`
    select case when j.start_after > now() and not exists (
      select 1 from pgboss.job later
      where later.name = ${JOB_QUEUE} and later.started_on > j.created_on
        and split_part(later.group_id, '/', 1) in ${kinds}
        and later.group_id not like ${"%/redraw"}
        and later.group_id not like ${"%/kept"}
    ) then (extract(epoch from j.start_after)*1000)::float8 end as limited
    from pgboss.job j
    left join ${step} on ${step.id} = (j.data ->> 'stepId')::uuid
    left join ${trendScan} on ${trendScan.id} = (j.data ->> 'scanId')::uuid
    left join ${styleRun} on ${styleRun.id} = (j.data ->> 'styleRunId')::uuid
    where j.name = ${JOB_QUEUE} and j.state = 'created'
      and 'paused_usage_limit' in (
        ${step.status}::text, ${trendScan.status}::text, ${styleRun.status}::text
      )
      and coalesce(${step.input}, ${trendScan.input}, ${styleRun.input})
        -> 'agentOrder' @> ${every}::jsonb
    order by j.created_on desc
    limit 1`);
  return rows[0]?.limited ?? null;
}
