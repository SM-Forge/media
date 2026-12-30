import {
  DEFAULT_DISCOVERY,
  DEFAULT_POSTING,
  type ChannelDiscovery,
  type DiscoveryPreferences,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel, channelDiscovery, channelPosting } from "../db/schema.js";
import { NotFoundError } from "../errors.js";
import { notInSample } from "../samples/guard.js";

/** The time of a plain daily cron (`30 5 * * *`, UTC) on the clock of `timeZone`; else 05:30. */
function scanTimeOf(cron: string | null, timeZone: string, now: Date): string {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron ?? "");
  if (!daily) return "05:30";
  const at = new Date(now);
  at.setUTCHours(Number(daily[2]), Number(daily[1]), 0, 0);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** A channel's discovery and retention preferences (V15-01): stored here, followed by the scan later. */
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
      })
      .from(channel)
      .leftJoin(channelDiscovery, eq(channelDiscovery.channelId, channel.id))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .where(eq(channel.id, channelId));
    if (!found) throw new NotFoundError(`unknown channel ${channelId}`);
    const timeZone = found.timeZone ?? DEFAULT_POSTING.timeZone;
    let preferences: DiscoveryPreferences;
    if (found.saved) {
      const saved: Partial<typeof found.saved> = { ...found.saved };
      delete saved.channelId;
      preferences = saved as DiscoveryPreferences;
    } else
      preferences = {
        ...DEFAULT_DISCOVERY,
        dailyScan: this.legacyCron !== null,
        scanTime: scanTimeOf(this.legacyCron, timeZone, this.now()),
      };
    return {
      channelId,
      configured: found.saved !== null,
      timeZone,
      legacyCron: this.legacyCron,
      preferences,
    };
  }

  async save(
    channelId: string,
    preferences: DiscoveryPreferences,
  ): Promise<ChannelDiscovery> {
    await this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ sample: channel.sample })
        .from(channel)
        .where(eq(channel.id, channelId))
        .for("update");
      if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
      notInSample(c);
      await tx
        .insert(channelDiscovery)
        .values({ channelId, ...preferences })
        .onConflictDoUpdate({
          target: channelDiscovery.channelId,
          set: preferences,
        });
    });
    return this.get(channelId);
  }
}
