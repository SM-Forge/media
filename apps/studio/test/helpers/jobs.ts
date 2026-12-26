import { sql } from "drizzle-orm";
import type { Db } from "../../src/db/client.js";
import { JOB_QUEUE } from "../../src/jobs/queue.js";

/** Empties the queue between two tests: a job left at work holds the next one of its kind and channel (ADR-M17). */
export async function forgetJobs(db: Db): Promise<void> {
  await db.execute(sql`delete from pgboss.job where name = ${JOB_QUEUE}`);
}
