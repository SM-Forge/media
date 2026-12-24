import {
  ChannelAvatar,
  sameAvatar,
  type AvatarHistory,
  type EventType,
} from "@media/schema";
import { asc, desc, eq, sql } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { avatarVersion, channel } from "../db/schema.js";
import { ConflictError, NotFoundError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";

type VersionRow = typeof avatarVersion.$inferSelect;
type Wearer = { id: string; name: string; avatar: ChannelAvatar | null };

const avatarColumns = {
  id: channel.id,
  name: channel.name,
  avatar: channel.avatar,
};

/** The version approved last is the one in use, unless the avatar is off. */
function toHistory(c: Wearer, rows: readonly VersionRow[]): AvatarHistory {
  const worn = rows.reduce<VersionRow | undefined>(
    (last, v) =>
      v.approvedAt && (!last || v.approvedAt > last.approvedAt!) ? v : last,
    undefined,
  );
  return {
    channelId: c.id,
    inUse: (c.avatar && worn?.version) ?? null,
    versions: rows.map((v) => ({
      version: v.version,
      // Stored before V11-02e, it has no presence: parse fills the default.
      avatar: ChannelAvatar.parse(v.avatar),
      createdAt: v.createdAt.toISOString(),
      approvedAt: v.approvedAt?.toISOString() ?? null,
    })),
  };
}

/** The versions of a channel's avatar, newest first. */
const versionsOf = (tx: Tx | Db, channelId: string): Promise<VersionRow[]> =>
  tx
    .select()
    .from(avatarVersion)
    .where(eq(avatarVersion.channelId, channelId))
    .orderBy(desc(avatarVersion.version));

/** Approved now, by the database's clock: later than any approval before it. */
const approvedNow = { approvedAt: sql`clock_timestamp()` };

const approve = (tx: Tx, v: VersionRow) =>
  tx.update(avatarVersion).set(approvedNow).where(eq(avatarVersion.id, v.id));

/**
 * An avatar set with the channel's own settings (created, imported, turned on
 * again) is approved as it is: the owner put it on the channel themselves. It
 * is one of the versions if it looks the same, a new one otherwise.
 */
export async function wearAvatar(
  tx: Tx,
  channelId: string,
  avatar: ChannelAvatar,
): Promise<void> {
  const versions = await versionsOf(tx, channelId);
  const known = versions.find((v) =>
    sameAvatar(ChannelAvatar.parse(v.avatar), avatar),
  );
  if (known) await approve(tx, known);
  else
    await tx.insert(avatarVersion).values({
      channelId,
      version: (versions[0]?.version ?? 0) + 1,
      avatar,
      ...approvedNow,
    });
}

/**
 * The avatar designer (PRD FR-AV-3): versions of a channel's avatar that never
 * change. New videos use a version only once the owner approved it: approving
 * copies it to the channel, where the steps read it.
 */
export class AvatarService {
  constructor(private readonly db: Db) {}

  /** Every channel, whether it has an avatar or not. */
  async list(): Promise<AvatarHistory[]> {
    const channels = await this.db
      .select(avatarColumns)
      .from(channel)
      .orderBy(asc(channel.name), asc(channel.id));
    const versions = await this.db
      .select()
      .from(avatarVersion)
      .orderBy(desc(avatarVersion.version));
    return channels.map((c) =>
      toHistory(
        c,
        versions.filter((v) => v.channelId === c.id),
      ),
    );
  }

  /** The next version; the channel keeps the one it has until it is approved. */
  save(channelId: string, avatar: ChannelAvatar): Promise<AvatarHistory> {
    return this.change(channelId, async (tx, c, [latest]) => {
      if (latest && sameAvatar(ChannelAvatar.parse(latest.avatar), avatar))
        throw new ConflictError(
          `nothing changed since version ${latest.version}`,
        );
      const version = (latest?.version ?? 0) + 1;
      await tx.insert(avatarVersion).values({ channelId, version, avatar });
      await ownerDid(tx, "avatar_saved", c, version);
    });
  }

  /** The channel's next videos show this version; it can be an earlier one. */
  approve(channelId: string, version: number): Promise<AvatarHistory> {
    return this.change(channelId, async (tx, c, versions) => {
      const chosen = versions.find((v) => v.version === version);
      if (!chosen)
        throw new NotFoundError(`${c.name} has no avatar version ${version}`);
      if (toHistory(c, versions).inUse === version) return;
      await approve(tx, chosen);
      await tx
        .update(channel)
        .set({ avatar: chosen.avatar })
        .where(eq(channel.id, channelId));
      await ownerDid(tx, "avatar_approved", c, version);
    });
  }

  private change(
    channelId: string,
    act: (tx: Tx, c: Wearer, versions: VersionRow[]) => Promise<void>,
  ): Promise<AvatarHistory> {
    return this.db.transaction(async (tx) => {
      const read = () =>
        tx.select(avatarColumns).from(channel).where(eq(channel.id, channelId));
      const [c] = await read().for("update");
      if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
      await act(tx, c, await versionsOf(tx, channelId));
      const [now] = await read();
      return toHistory(now!, await versionsOf(tx, channelId));
    });
  }
}

const ownerDid = (
  tx: Tx,
  type: EventType,
  c: Wearer,
  version: number,
): Promise<void> =>
  recordEvent(tx, {
    type,
    actor: "owner",
    channelId: c.id,
    data: { version },
  });
