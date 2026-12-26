import {
  agentChoices,
  DEFAULT_SETTINGS,
  type AgentChoices,
  type Settings,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { settings } from "./db/schema.js";

/** What applies to the whole studio (one row, PRD FR-PL-5). */
export async function readSettings(db: Db): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  return row
    ? {
        globalAuto: row.globalAuto,
        ttlDays: row.ttl,
        telegramChatRef: row.telegramChatRef,
        postReminders: row.postReminders,
        agents: agentChoices(row.agents),
      }
    : DEFAULT_SETTINGS;
}

/** The model and the effort of each kind of work, as they are now (FR-PL-11). */
export async function currentAgents(db: Db): Promise<AgentChoices> {
  return (await readSettings(db)).agents;
}
