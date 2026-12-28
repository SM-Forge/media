import {
  autopilotSettings,
  changeAutopilot,
  changedFromMode,
  seenAs,
  settingsThatDiffer,
  type AutopilotChange,
  type AutopilotForAll,
  type AutopilotForAllChange,
  type AutopilotOverview,
  type AutopilotState,
  type DecisionKind,
} from "@media/schema";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelPosting,
  settings as studio,
  video,
} from "../db/schema.js";
import { dayIn } from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";
import { editable } from "../posting/connections.js";
import { lockHours } from "../posting/planning.js";
import type { Sending } from "../posting/sending.js";
import { goOnPosting, PostingService } from "../posting/service.js";
import { settleHours } from "./settle.js";
import { logDecision } from "./log.js";
import { ConflictError } from "../errors.js";
import { countAnew } from "./outcomes.js";
import {
  autopilotForAll,
  autopilots,
  lockAutopilot,
  lockAutopilotForAll,
  stateIn,
} from "./settings.js";
import { holdWaiting } from "./standing.js";
import { startedToday } from "./start.js";
import { isHeld, THIS_MOMENT, VIDEO_BEGUN } from "./stop.js";

const iso = (at: Date | null | undefined) => at?.toISOString() ?? null;

/** The Autopilot as the owner reads and changes it: the settings (FR-AP-1, FR-AP-2), the Stop and the pause (FR-AP-3). */
export class AutopilotService {
  private readonly posting: PostingService;

  constructor(
    private readonly db: Db,
    /** Absent: nothing is posted by the Studio, so nothing is taken back. */
    private readonly sending?: Sending,
  ) {
    this.posting = new PostingService(db, sending);
  }

  async overview(): Promise<AutopilotOverview> {
    const channels = await this.db
      .select({
        id: channel.id,
        stoppedAt: channelPosting.stoppedAt,
        pausedAt: autopilotChannel.pausedAt,
        failures: autopilotChannel.failures,
      })
      .from(channel)
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .leftJoin(autopilotChannel, eq(autopilotChannel.channelId, channel.id))
      .orderBy(asc(channel.name), asc(channel.id));
    const all = await autopilots(this.db);
    const [s] = await this.db.select({ at: studio.stoppedAt }).from(studio);
    return {
      forAll: await autopilotForAll(this.db),
      stop: {
        at: iso(s?.at),
        held: await this.held(),
        left: await this.posting.stuck(),
      },
      today: await this.today(new Date()),
      channels: channels.map(({ id, stoppedAt, pausedAt, failures }) => {
        const state = stateIn(all, id);
        const settings = autopilotSettings(state);
        return {
          channelId: id,
          on: state.on,
          mode: state.mode,
          settings,
          changed: changedFromMode(state.mode, settings),
          stoppedAt: iso(stoppedAt),
          pausedAt: iso(pausedAt),
          failures: failures ?? 0,
        };
      }),
    };
  }

  /**
   * The one Stop, for everything. It holds at once for searching, making and
   * posting (ADR-M25); then the platforms are asked to give back what they have,
   * and what they keep is in the answer (`stop.left`) and in the log. Pressed
   * again it also holds what the owner started since. Only the owner ends it.
   */
  async stop(
    stopped: boolean,
    /** To go on: the Stop the owner saw (`AutopilotStop`). */
    shown?: string | null,
  ): Promise<AutopilotOverview> {
    await this.db.transaction(async (tx) => {
      const now = await lockStudio(tx);
      if (!stopped) {
        stillShown(shown, now.stoppedAt);
        if (shown === null) return goOnPosting(tx);
      }
      if (!stopped && !now.stoppedAt) return;
      await tx.update(studio).set(
        stopped
          ? {
              stoppedAt: THIS_MOMENT,
              postingStopped: true,
              ...(!now.stoppedAt && {
                postingStoppedAlone: now.postingStopped,
              }),
            }
          : {
              stoppedAt: null,
              postingStopped: now.postingStoppedAlone,
              postingStoppedAlone: false,
              wentOnAt: new Date(),
            },
      );
      if (stopped !== !!now.stoppedAt) await logStop(tx, stopped, null);
    });
    return this.afterStop(stopped, undefined);
  }

  /** The same for one channel. The Stop for everything holds it as well, whatever is said here. */
  async stopChannel(
    channelId: string,
    stopped: boolean,
    shown?: string | null,
  ): Promise<AutopilotOverview> {
    await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      const now = await lockHours(tx, channelId);
      if (!stopped) stillShown(shown, now.stoppedAt);
      // Whoever begins something holds this row, not the channel's (`readStops`).
      await lockStudio(tx);
      if (!stopped && !now.stoppedAt) return;
      await tx
        .update(channelPosting)
        .set(
          stopped
            ? {
                stoppedAt: THIS_MOMENT,
                paused: true,
                ...(!now.stoppedAt && { pausedAlone: now.paused }),
              }
            : {
                stoppedAt: null,
                paused: now.pausedAlone,
                pausedAlone: false,
                wentOnAt: new Date(),
              },
        )
        .where(eq(channelPosting.channelId, channelId));
      if (stopped !== !!now.stoppedAt) await logStop(tx, stopped, channelId);
    });
    return this.afterStop(stopped, channelId);
  }

  private async afterStop(
    stopped: boolean,
    channelId: string | undefined,
  ): Promise<AutopilotOverview> {
    await this.sending?.settle({ ...(channelId && { channelId }) });
    const left = stopped ? await this.posting.stuck(channelId) : [];
    if (left.length > 0)
      await this.db.transaction((tx) =>
        logDecision(tx, {
          kind: "posts_left",
          channelId: channelId ?? null,
          details: {
            posts: left.map(({ title, platform }) => ({ title, platform })),
          },
        }),
      );
    return this.overview();
  }

  /** The owner lets a channel go on that had paused itself. */
  async goOn(channelId: string, shown?: string): Promise<AutopilotOverview> {
    await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      await lockAutopilot(tx, channelId);
      const [row] = await tx
        .select({ pausedAt: autopilotChannel.pausedAt })
        .from(autopilotChannel)
        .where(eq(autopilotChannel.channelId, channelId));
      if (!row!.pausedAt) return;
      if (shown !== undefined && shown !== iso(row!.pausedAt))
        throw new ConflictError(
          "It paused again since. Look at the new failures first.",
        );
      await countAnew(tx, channelId);
      await logDecision(tx, { kind: "resumed", channelId, details: {} });
    });
    return this.overview();
  }

  private async held(): Promise<number> {
    const rows = await this.db
      .select({ id: video.id })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .leftJoin(channelPosting, eq(channelPosting.channelId, video.channelId))
      .leftJoin(studio, eq(studio.id, 1))
      .where(
        and(
          eq(video.status, "in_progress"),
          isNull(channel.archivedAt),
          eq(channel.sample, false),
          isHeld(VIDEO_BEGUN),
        ),
      );
    return rows.length;
  }

  private async today(now: Date): Promise<AutopilotOverview["today"]> {
    const today = await startedToday(this.db, now);
    const rows = await this.db
      .select({ at: video.createdAt })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .leftJoin(autopilotStart, eq(autopilotStart.videoId, video.id))
      .where(
        and(
          isNull(autopilotStart.id),
          eq(channel.sample, false),
          gt(video.createdAt, new Date(now.getTime() - 2 * 86_400_000)),
        ),
      );
    return {
      ...today,
      byHand: rows.filter((r) => dayIn(today.timeZone, r.at) === today.day)
        .length,
    };
  }

  async change(
    channelId: string,
    { from, undoes, ...change }: AutopilotChange,
  ): Promise<AutopilotOverview> {
    const decision = await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      await holdWaiting(tx, channelId);
      await settleHours(tx, channelId);
      const before = await lockAutopilot(tx, channelId);
      if (
        from &&
        !seenAs(from, { ...before, settings: autopilotSettings(before) })
      )
        throw new ConflictError(CHANNEL_CHANGED);
      if (undoes && (await newer(tx, undoes, channelId, OF_CHANNEL)).length)
        throw new ConflictError(CHANNEL_CHANGED);
      const after = changeAutopilot(before, change);
      await tx
        .update(autopilotChannel)
        .set({
          ...after,
          ...(before.on !== after.on && {
            plannedThrough: after.on ? new Date(Date.now()) : null,
            pending: {},
          }),
        })
        .where(eq(autopilotChannel.channelId, channelId));
      // Switched on again, the owner starts it anew after failures too.
      if (after.on && !before.on) await countAnew(tx, channelId);
      return logChange(tx, channelId, before, after);
    });
    await this.sending?.settle({ channelId, autopilotOnly: true });
    return { ...(await this.overview()), decision };
  }

  async changeForAll({
    from,
    undoes,
    ...change
  }: AutopilotForAllChange): Promise<AutopilotOverview> {
    const decision = await this.db.transaction(async (tx) => {
      // Global limits currently affect starts only. Keep the same boundary
      // for all settings, acquiring channel locks in a stable order.
      const channels = await tx
        .select({ id: autopilotChannel.channelId })
        .from(autopilotChannel)
        .orderBy(asc(autopilotChannel.channelId));
      for (const { id } of channels) {
        await holdWaiting(tx, id);
      }
      const before = await lockAutopilotForAll(tx);
      const keys = Object.keys(change) as (keyof typeof change)[];
      if (from && keys.some((k) => from[k] !== before[k]))
        throw new ConflictError(LIMIT_CHANGED);
      if (undoes) {
        // Its own row and those since: each has both limits, and the other one may have changed.
        const [its, ...since] = (
          await newer(tx, undoes - 1, null, ["for_all_changed"])
        ).map((d) => d.details as AutopilotForAll);
        if (since.some((d) => keys.some((k) => d[k] !== its![k])))
          throw new ConflictError(LIMIT_CHANGED);
      }
      const after = { ...before, ...change };
      if (
        after.dailyMax === before.dailyMax &&
        after.weekShare === before.weekShare
      )
        return null;
      await tx.update(autopilot).set(after);
      return logDecision(tx, {
        kind: "for_all_changed",
        channelId: null,
        details: after,
      });
    });
    await this.sending?.settle({ autopilotOnly: true });
    return { ...(await this.overview()), decision };
  }
}

const CHANNEL_CHANGED =
  "The Autopilot of this channel was changed since. Nothing was saved.";
const LIMIT_CHANGED = "This limit was changed since.";
/** What `logChange` writes: each is a decision an Undo from before it must not touch. */
const OF_CHANNEL: DecisionKind[] = [
  "mode_changed",
  "settings_changed",
  "switched_on",
  "switched_off",
];
/** The decisions of these kinds after that one. Equal values would not tell that something was decided between. */
const newer = (
  tx: Tx,
  than: number,
  channelId: string | null,
  kinds: DecisionKind[],
) =>
  tx
    .select()
    .from(autopilotDecision)
    .where(
      and(
        gt(autopilotDecision.id, than),
        channelId
          ? eq(autopilotDecision.channelId, channelId)
          : isNull(autopilotDecision.channelId),
        inArray(autopilotDecision.kind, kinds),
      ),
    )
    .orderBy(autopilotDecision.id);

/** "Go on" ends what the owner saw stopped, and nothing that was stopped after that. */
function stillShown(shown: string | null | undefined, at: Date | null) {
  if (shown !== undefined && at && shown !== iso(at))
    throw new ConflictError("It was stopped again since.");
}

/** The row of `settings`, held: whoever begins something or posts is before this, or after. */
async function lockStudio(tx: Tx) {
  await tx.insert(studio).values({ id: 1 }).onConflictDoNothing();
  const [row] = await tx.select().from(studio).for("update");
  return row!;
}

const logStop = (tx: Tx, stopped: boolean, channelId: string | null) =>
  logDecision(tx, {
    kind: stopped ? "stopped" : "resumed",
    channelId,
    details: {},
  });

/** One line for each thing the owner did; none for a change that changes nothing. The number of the last. */
async function logChange(
  tx: Tx,
  channelId: string,
  before: AutopilotState,
  after: AutopilotState,
): Promise<number | null> {
  let last: number | null = null;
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
    last = await logDecision(tx, {
      kind: "mode_changed",
      channelId,
      details: { from: before.mode, to: after.mode },
    });
  if (keys.length > 0)
    last = await logDecision(tx, {
      kind: "settings_changed",
      channelId,
      details: { keys },
    });
  if (after.on && !before.on)
    last = await logDecision(tx, {
      kind: "switched_on",
      channelId,
      details: { mode: after.mode },
    });
  if (before.on && !after.on)
    last = await logDecision(tx, {
      kind: "switched_off",
      channelId,
      details: {},
    });
  return last;
}
