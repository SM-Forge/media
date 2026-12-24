import {
  DEFAULT_SETTINGS,
  SettingsUpdate,
  type Settings,
  type SystemInfo,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import {
  CAPACITY_ALERT_BYTES,
  STORAGE_LIMIT_BYTES,
  type AssetService,
} from "../storage/assets.js";
import { need } from "./errors.js";

async function read(db: Db): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  return row
    ? {
        globalAuto: row.globalAuto,
        ttlDays: row.ttl,
        telegramChatRef: row.telegramChatRef,
        postReminders: row.postReminders,
      }
    : DEFAULT_SETTINGS;
}

/**
 * PRD FR-PL-5: global auto. Switched on, every step that completes from then
 * on is approved with no gate, through `publish_pack`; a gate already open
 * stays open for the owner. FR-CA-2: the reminders of the calendar.
 */
export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: {
    db: Db | undefined;
    assets: AssetService | undefined;
    telegram: boolean;
  },
): void {
  const db = (): Db => need(deps.db, "the database");
  app.get("/api/settings", async () => read(db()));
  app.get("/api/system", async (): Promise<SystemInfo> => ({
    telegram: deps.telegram,
    storage: deps.assets
      ? {
          bytes: await deps.assets.usage(),
          limitBytes: STORAGE_LIMIT_BYTES,
          alertBytes: CAPACITY_ALERT_BYTES,
        }
      : null,
  }));
  app.put("/api/settings", async (request) => {
    const body = SettingsUpdate.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid settings", body.error.issues);
    const { globalAuto, postReminders } = body.data;
    const change = {
      ...(globalAuto === undefined ? {} : { globalAuto }),
      ...(postReminders === undefined ? {} : { postReminders }),
    };
    const before = await read(db());
    await db().transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ id: 1, ...change })
        .onConflictDoUpdate({ target: settings.id, set: change });
      for (const [key, type] of [
        ["globalAuto", "global_auto_changed"],
        ["postReminders", "post_reminders_changed"],
      ] as const) {
        const on = change[key];
        if (on !== undefined && on !== before[key])
          await recordEvent(tx, { type, actor: "owner", data: { on } });
      }
    });
    return read(db());
  });
}
