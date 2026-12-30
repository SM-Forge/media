import {
  DEFAULT_DISCOVERY,
  DEFAULT_POSTING,
  type ChannelDiscovery,
  type DiscoveryPreferences,
  type LastScan,
  type NextScan,
} from "@media/schema";
import { count, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  channel,
  channelDiscovery,
  channelPosting,
  settings,
  trendScan,
  trendTopic,
} from "../db/schema.js";
import { dailyCronTime, dueSlot, nextSlot } from "../domain/index.js";
import { NotFoundError } from "../errors.js";
import { notInSample } from "../samples/guard.js";
import {
  OLD_STUDIO_MARKER,
  rulesOf,
  searchedFor,
  type ScanRules,
} from "./schedule.js";
import { toSummary } from "./service.js";

/** The time of a plain daily cron (UTC) on the clock of `timeZone`; else 05:30. */
function scanTimeOf(cron: string | null, timeZone: string, now: Date): string {
  const time = dailyCronTime(cron);
  if (!time) return "05:30";
  const at = new Date(`${now.toISOString().slice(0, 10)}T${time}:00Z`);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** A channel's discovery and retention preferences (V15-01), with its next and last search (V15-02). */
export class DiscoveryService {
  constructor(
    private readonly db: Db,
    /** The Studio's daily schedule (`TREND_SCAN_CRON`); null when off. */
    private readonly legacyCron: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async get(channelId: string): Promise<ChannelDiscovery> {
    const [found] = await this.db
      .select({
        saved: channelDiscovery,
        timeZone: channelPosting.timeZone,
        stopped: channelPosting.stoppedAt,
        allStopped: settings.stoppedAt,
        channel,
      })
      .from(channel)
      .leftJoin(channelDiscovery, eq(channelDiscovery.channelId, channel.id))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .leftJoin(settings, eq(settings.id, 1))
      .where(eq(channel.id, channelId));
    if (!found) throw new NotFoundError(`unknown channel ${channelId}`);
    const timeZone = found.timeZone ?? DEFAULT_POSTING.timeZone;
    const rules = rulesOf(found.saved, found.timeZone);
    const saved: Partial<NonNullable<typeof found.saved>> = { ...found.saved };
    delete saved.channelId;
    // Told only when the Studio's schedule is followed, below.
    delete saved.studioSchedule;
    const preferences = {
      ...DEFAULT_DISCOVERY,
      ...saved,
      ...(rules.follows === "studio" && {
        studioSchedule: true,
        dailyScan: this.legacyCron !== null,
        scanTime: scanTimeOf(this.legacyCron, timeZone, this.now()),
      }),
    } as DiscoveryPreferences;
    const own =
      rules.follows === "studio" && found.saved?.scanTime !== OLD_STUDIO_MARKER
        ? found.saved
        : null;
    const { archivedAt, sample, topicSources } = found.channel;
    return {
      channelId,
      configured: found.saved !== null,
      timeZone,
      legacyCron: this.legacyCron,
      preferences,
      ...(own && {
        own: { dailyScan: own.dailyScan, scanTime: own.scanTime },
      }),
      nextScan:
        archivedAt || sample
          ? { state: "off", at: null }
          : await this.nextScan(channelId, rules, {
              stopped: Boolean(found.stopped ?? found.allStopped),
              sources: topicSources.length > 0,
            }),
      lastScan: await this.lastScan(channelId),
    };
  }

  private async nextScan(
    channelId: string,
    rules: ScanRules,
    { stopped, sources }: { stopped: boolean; sources: boolean },
  ): Promise<NextScan> {
    const own = rules.follows === "channel";
    const only = (state: NextScan["state"]): NextScan => ({ state, at: null });
    if (own ? !rules.dailyScan : this.legacyCron === null) return only("off");
    if (!sources) return only("no_sources");
    if (stopped) return only("stopped");
    const time = own ? rules.time : dailyCronTime(this.legacyCron);
    if (!time) return only("custom");
    const clock = { time, timeZone: own ? rules.timeZone : "UTC" };
    const now = this.now();
    // The Studio's own cron is not looked at again after its minute.
    const due = own ? dueSlot(clock, now) : undefined;
    if (due && !(await searchedFor(this.db, channelId, due, now)))
      return { state: "due", at: due.at.toISOString() };
    const days = await this.db
      .selectDistinct({ date: trendScan.date })
      .from(trendScan)
      .where(eq(trendScan.channelId, channelId));
    const next = nextSlot(clock, now, new Set(days.map((d) => d.date)));
    return { state: "scheduled", at: next.at.toISOString() };
  }

  private async lastScan(channelId: string): Promise<LastScan | null> {
    const [row] = await this.db
      .select()
      .from(trendScan)
      .where(eq(trendScan.channelId, channelId))
      .orderBy(desc(trendScan.createdAt))
      .limit(1);
    if (!row) return null;
    const [kept] = await this.db
      .select({ n: count() })
      .from(trendTopic)
      .where(eq(trendTopic.scanId, row.id));
    // A failed scan is not written again, so its last change is its end.
    const ended =
      row.completedAt ?? (row.status === "failed" ? row.updatedAt : null);
    return {
      ...toSummary(row),
      endedAt: ended?.toISOString() ?? null,
      topics: kept!.n,
    };
  }

  async save(
    channelId: string,
    { studioSchedule, ...preferences }: DiscoveryPreferences,
  ): Promise<ChannelDiscovery> {
    const values = {
      ...preferences,
      studioSchedule: studioSchedule === true,
    };
    await this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ sample: channel.sample })
        .from(channel)
        .where(eq(channel.id, channelId))
        .for("update");
      if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
      notInSample(c);
      // On the Studio's schedule, `dailyScan` and `scanTime` only show it, so
      // the channel's own stay. The old marker is no time to keep.
      const [kept] = await tx
        .select({ scanTime: channelDiscovery.scanTime })
        .from(channelDiscovery)
        .where(eq(channelDiscovery.channelId, channelId));
      const changed: Partial<typeof values> = { ...values };
      if (studioSchedule && kept?.scanTime !== OLD_STUDIO_MARKER) {
        delete changed.dailyScan;
        delete changed.scanTime;
      }
      await tx
        .insert(channelDiscovery)
        .values({ channelId, ...values })
        .onConflictDoUpdate({
          target: channelDiscovery.channelId,
          set: changed,
        });
    });
    return this.get(channelId);
  }
}
