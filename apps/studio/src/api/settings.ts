import { changedChoices, SettingsUpdate, type SystemInfo } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import { readSettings } from "../settings.js";
import {
  CAPACITY_ALERT_BYTES,
  STORAGE_LIMIT_BYTES,
  type AssetService,
} from "../storage/assets.js";
import { backupStatus } from "../storage/backups.js";
import type { ObjectStore } from "../storage/object-store.js";
import { need } from "./errors.js";

/**
 * PRD FR-PL-5: global auto. Switched on, every step that completes from then
 * on is approved with no gate, through `publish_pack`; a gate already open
 * stays open for the owner. FR-CA-2: the reminders of the calendar. FR-PL-11:
 * the model and the effort of each kind of work, for the jobs claimed from
 * then on.
 */
export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: {
    db: Db | undefined;
    assets: AssetService | undefined;
    telegram: boolean;
    store: ObjectStore | undefined;
  },
): void {
  const db = (): Db => need(deps.db, "the database");
  app.get("/api/settings", async () => readSettings(db()));
  // Older Studio tabs still parse the original strict response.
  app.get<{ Querystring: { backup?: string } }>(
    "/api/system",
    async (request): Promise<SystemInfo> => ({
      telegram: deps.telegram,
      ...(request.query.backup === "1" && {
        lastBackupAt: await backupStatus(deps.db ? deps.store : undefined),
      }),
      storage: deps.assets
        ? {
            bytes: await deps.assets.usage(),
            limitBytes: STORAGE_LIMIT_BYTES,
            alertBytes: CAPACITY_ALERT_BYTES,
          }
        : null,
    }),
  );
  app.put("/api/settings", async (request) => {
    const body = SettingsUpdate.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid settings", body.error.issues);
    const { globalAuto, postReminders, agents } = body.data;
    const change = {
      ...(globalAuto === undefined ? {} : { globalAuto }),
      ...(postReminders === undefined ? {} : { postReminders }),
      ...(agents === undefined ? {} : { agents: changedChoices(agents) }),
    };
    const before = await readSettings(db());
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
    return readSettings(db());
  });
}
