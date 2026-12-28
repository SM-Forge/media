import {
  DECISIONS,
  kindsShown,
  sayDecision,
  type DecisionDetails,
  type DecisionKind,
  type DecisionPage,
  type DecisionQuery,
} from "@media/schema";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilotDecision, channelPosting } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";

export interface NewDecision<K extends DecisionKind> {
  kind: K;
  details: DecisionDetails<K>;
  /** Null: about all channels. */
  channelId: string | null;
  videoId?: string | undefined;
  topicId?: string | undefined;
  /** The posting hour it is about. */
  hour?: Date | undefined;
}

/** Writes a decision down, in the transaction that carries it out: only a `Tx` will do. Its number. */
export async function logDecision<K extends DecisionKind>(
  tx: Tx,
  { kind, details, ...about }: NewDecision<K>,
): Promise<number> {
  const [row] = await tx
    .insert(autopilotDecision)
    .values({
      ...about,
      kind,
      details: DECISIONS[kind].details.parse(details),
    })
    .returning({ id: autopilotDecision.id });
  return row!.id;
}

/** Without a channel there is no clock of its own, and it says so. */
const clock = (timeZone: string | undefined) => {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: timeZone ?? "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(!timeZone && { timeZoneName: "short" as const }),
  });
  return (iso: string) => `on ${format.format(new Date(iso))}`;
};

export async function listDecisions(
  db: Db,
  q: DecisionQuery,
): Promise<DecisionPage> {
  const d = autopilotDecision;
  const rows = await db
    .select({ d, timeZone: channelPosting.timeZone })
    .from(d)
    .leftJoin(channelPosting, eq(channelPosting.channelId, d.channelId))
    .where(
      and(
        q.channelId ? eq(d.channelId, q.channelId) : undefined,
        q.videoId ? eq(d.videoId, q.videoId) : undefined,
        q.show ? inArray(d.kind, kindsShown(q.show)) : undefined,
        q.before ? lt(d.id, q.before) : undefined,
      ),
    )
    .orderBy(desc(d.id))
    .limit(q.limit + 1);
  const decisions = rows
    .slice(0, q.limit)
    .map(({ d: { details, ...row }, timeZone }) => ({
      ...row,
      at: row.at.toISOString(),
      hour: row.hour?.toISOString() ?? null,
      ...sayDecision({ kind: row.kind, details }, clock(timeZone ?? undefined)),
    }));
  return {
    decisions,
    next: rows.length > q.limit ? decisions.at(-1)!.id : null,
  };
}
