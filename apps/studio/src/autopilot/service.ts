import {
  autopilotSettings,
  changeAutopilot,
  changedFromMode,
  settingsThatDiffer,
  type AutopilotChange,
  type AutopilotForAllChange,
  type AutopilotOverview,
  type AutopilotState,
} from "@media/schema";
import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilot, autopilotChannel, channel } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import { editable } from "../posting/connections.js";
import { logDecision } from "./log.js";
import {
  autopilotForAll,
  autopilots,
  lockAutopilot,
  lockAutopilotForAll,
  stateIn,
} from "./settings.js";

/** The settings of the Autopilot, as the owner reads and changes them (FR-AP-1, FR-AP-2). */
export class AutopilotService {
  constructor(private readonly db: Db) {}

  async overview(): Promise<AutopilotOverview> {
    const channels = await this.db
      .select({ id: channel.id })
      .from(channel)
      .orderBy(asc(channel.name), asc(channel.id));
    const all = await autopilots(this.db);
    return {
      forAll: await autopilotForAll(this.db),
      channels: channels.map(({ id }) => {
        const state = stateIn(all, id);
        const settings = autopilotSettings(state);
        return {
          channelId: id,
          on: state.on,
          mode: state.mode,
          settings,
          changed: changedFromMode(state.mode, settings),
        };
      }),
    };
  }

  async change(
    channelId: string,
    change: AutopilotChange,
  ): Promise<AutopilotOverview> {
    await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      const before = await lockAutopilot(tx, channelId);
      const after = changeAutopilot(before, change);
      await tx
        .update(autopilotChannel)
        .set(after)
        .where(eq(autopilotChannel.channelId, channelId));
      await logChange(tx, channelId, before, after);
    });
    return this.overview();
  }

  async changeForAll(
    change: AutopilotForAllChange,
  ): Promise<AutopilotOverview> {
    await this.db.transaction(async (tx) => {
      const before = await lockAutopilotForAll(tx);
      const after = { ...before, ...change };
      if (
        after.dailyMax === before.dailyMax &&
        after.weekShare === before.weekShare
      )
        return;
      await tx.update(autopilot).set(after);
      await logDecision(tx, {
        kind: "for_all_changed",
        channelId: null,
        details: after,
      });
    });
    return this.overview();
  }
}

/** One line for each thing the owner did; none for a change that changes nothing. */
async function logChange(
  tx: Tx,
  channelId: string,
  before: AutopilotState,
  after: AutopilotState,
): Promise<void> {
  // What a new mode presets is said by the mode, not setting by setting.
  const from =
    after.mode === before.mode
      ? before
      : changeAutopilot(before, { mode: after.mode });
  const keys = settingsThatDiffer(
    autopilotSettings(from),
    autopilotSettings(after),
  );
  if (after.mode !== before.mode)
    await logDecision(tx, {
      kind: "mode_changed",
      channelId,
      details: { from: before.mode, to: after.mode },
    });
  if (keys.length > 0)
    await logDecision(tx, {
      kind: "settings_changed",
      channelId,
      details: { keys },
    });
  if (after.on && !before.on)
    await logDecision(tx, {
      kind: "switched_on",
      channelId,
      details: { mode: after.mode },
    });
  if (before.on && !after.on)
    await logDecision(tx, { kind: "switched_off", channelId, details: {} });
}
