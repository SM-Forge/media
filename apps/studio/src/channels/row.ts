import { ChannelAvatar, type Channel, type ChannelInput } from "@media/schema";
import type { channel } from "../db/schema.js";

export type ChannelRow = typeof channel.$inferSelect;

/** A channel's settings and id: what its archive carries. */
export function settingsOf(row: ChannelRow): ChannelInput & { id: string } {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    language: row.language,
    platforms: row.platforms,
    brandKit: row.brandKit,
    styleMd: row.styleMd,
    ctaKeyword: row.ctaKeyword,
    voice: row.voice,
    // Rows stored before V11-02e have no presence: parse fills the default.
    avatar: row.avatar ? ChannelAvatar.parse(row.avatar) : null,
    agentOrder: row.agentOrder,
    defaultModes: row.defaultModes,
    topicSources: row.topicSources,
    topicBrief: row.topicBrief,
    drawingsPerVideo: row.drawingsPerVideo,
  };
}

export function toChannel(row: ChannelRow): Channel {
  return {
    ...settingsOf(row),
    ...(row.pictureAssetId && { pictureAssetId: row.pictureAssetId }),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    deletingAt: row.deletingAt?.toISOString() ?? null,
    voiceVersionId: row.voiceVersionId,
  };
}
