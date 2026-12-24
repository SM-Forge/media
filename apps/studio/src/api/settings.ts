import { DEFAULT_SETTINGS, SettingsUpdate, type Settings } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import { need } from "./errors.js";

async function read(db: Db): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  return row
    ? {
        globalAuto: row.globalAuto,
        ttlDays: row.ttl,
        telegramChatRef: row.telegramChatRef,
      }
    : DEFAULT_SETTINGS;
}

/**
 * PRD FR-PL-5: global auto. Switched on, every step that completes from then
 * on is approved with no gate, through `publish_pack`; a gate already open
 * stays open for the owner.
 */
export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: { db: Db | undefined },
): void {
  const db = (): Db => need(deps.db, "the database");
  app.get("/api/settings", async () => read(db()));
  app.put("/api/settings", async (request) => {
    const body = SettingsUpdate.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid settings", body.error.issues);
    const { globalAuto: on } = body.data;
    const before = await read(db());
    await db().transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ id: 1, ...body.data })
        .onConflictDoUpdate({ target: settings.id, set: body.data });
      if (on !== before.globalAuto)
        await recordEvent(tx, {
          type: "global_auto_changed",
          actor: "owner",
          data: { on },
        });
    });
    return read(db());
  });
}
