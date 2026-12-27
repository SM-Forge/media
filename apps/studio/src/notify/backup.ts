import { desc, eq, inArray } from "drizzle-orm";
import { event } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import type { NotifyLog, Sender } from "./notifications.js";

const TWO_DAYS = 48 * 60 * 60 * 1000;

/** Keep the alert state in Postgres so a bucket outage or a restart cannot reset it. */
export async function watchBackup(
  tx: Tx,
  lastGood: Date | undefined,
  send: Sender | undefined,
  log: NotifyLog,
  now: Date,
): Promise<void> {
  const [last] = await tx
    .select({ at: event.at })
    .from(event)
    .where(inArray(event.type, ["backup_monitoring_started", "backup_saved"]))
    .orderBy(desc(event.id))
    .limit(1);
  if (lastGood && (!last || lastGood > last.at))
    await tx
      .insert(event)
      .values({ type: "backup_saved", actor: "system", at: lastGood });
  if (!last && !lastGood) {
    await tx
      .insert(event)
      .values({ type: "backup_monitoring_started", actor: "system", at: now });
    return;
  }
  const since = Math.max(last?.at.getTime() ?? 0, lastGood?.getTime() ?? 0);
  if (!send || now.getTime() - since < TWO_DAYS) return;
  const [alert] = await tx
    .select({ at: event.at })
    .from(event)
    .where(eq(event.type, "backup_overdue"))
    .orderBy(desc(event.id))
    .limit(1);
  if (alert && alert.at.getTime() >= since) return;
  if (
    await send(
      "The Studio has gone two days without a successful database backup. Check Settings.",
    )
  )
    await tx
      .insert(event)
      .values({ type: "backup_overdue", actor: "system", at: now });
  else log.warn({}, "Database backup alert could not be sent");
}
