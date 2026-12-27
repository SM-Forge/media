import {
  PostingPlatform,
  type PostingChange,
  type PostingOverview,
} from "@media/schema";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  account,
  channel,
  channelPosting,
  post,
  settings,
  video,
} from "../db/schema.js";
import { editable } from "./connections.js";
import {
  freeHours,
  PLANNED_STATES,
  postingOf,
  settingsIn,
} from "./planning.js";

/** The next free hours a page offers. */
const NEXT = 3;

/** When and how the channels post, and the one Stop for all (FR-PO-3 to FR-PO-5). */
export class PostingService {
  constructor(private readonly db: Db) {}

  async overview(): Promise<PostingOverview> {
    const [s] = await this.db
      .select({ stopped: settings.postingStopped })
      .from(settings);
    const channels = await this.db
      .select({ id: channel.id, archivedAt: channel.archivedAt })
      .from(channel)
      .orderBy(asc(channel.name));
    const accounts = await this.db
      .select({ channelId: account.channelId, platform: account.platform })
      .from(account);
    const planned = await this.db
      .select({
        channelId: video.channelId,
        n: sql`count(distinct ${post.videoId})`.mapWith(Number),
      })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(and(inArray(post.state, PLANNED_STATES), isNull(post.postedAt)))
      .groupBy(video.channelId);
    const all = await postingOf(this.db);
    return {
      stopped: s?.stopped ?? false,
      channels: await Promise.all(
        channels.map(async ({ id, archivedAt }) => {
          const { hours, timeZone, before, noticeHours, lateHours, paused } =
            settingsIn(all, id);
          const own = accounts
            .filter((a) => a.channelId === id)
            .map((a) => a.platform);
          const next = archivedAt
            ? []
            : await freeHours(this.db, id, { hours, timeZone });
          return {
            channelId: id,
            hours,
            timeZone,
            before,
            noticeHours,
            lateHours,
            paused,
            accounts: PostingPlatform.options.filter((p) => own.includes(p)),
            next: next.slice(0, NEXT).map((d) => d.toISOString()),
            planned: planned.find((p) => p.channelId === id)?.n ?? 0,
          };
        }),
      ),
    };
  }

  /** What is planned keeps its hour, whatever the new hours are. */
  async change(
    channelId: string,
    set: PostingChange,
  ): Promise<PostingOverview> {
    await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      await tx
        .insert(channelPosting)
        .values({ channelId, ...set })
        .onConflictDoUpdate({ target: channelPosting.channelId, set });
    });
    return this.overview();
  }

  /** Works at once: whatever sends reads it before each post. */
  async stop(postingStopped: boolean): Promise<PostingOverview> {
    await this.db
      .insert(settings)
      .values({ id: 1, postingStopped })
      .onConflictDoUpdate({ target: settings.id, set: { postingStopped } });
    return this.overview();
  }
}
