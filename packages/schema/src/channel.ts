import { z } from "zod";
import { ChannelAvatar } from "./avatar.js";
import { DrawingsPerVideo, MAX_DRAWINGS } from "./drawing.js";
import { VoiceSettings } from "./voice-settings.js";
import {
  AgentId,
  AssetKind,
  Id,
  LibraryItemKind,
  Language,
  Mode,
  CHANNEL_PLATFORMS,
  Platform,
  Sha256,
  Slug,
  StepKind,
} from "./common.js";

export const HexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "expected #rrggbb");

/** Colours and fonts every scene reads through the brand-kit context (TRD §4.4). */
export const BrandKit = z.strictObject({
  palette: z.strictObject({
    bg: HexColor,
    grid: HexColor,
    fg: HexColor,
    muted: HexColor,
    card: HexColor,
    accent: HexColor,
    accentSoft: HexColor,
    warn: HexColor,
  }),
  font: z.string().min(1),
  mono: z.string().min(1),
  radius: z.number().int().min(0).max(80),
  captionStyle: z.string().min(1),
  logoAssetId: Id.nullable(),
});
export type BrandKit = z.infer<typeof BrandKit>;

export const CLONE_DELIVERIES = ["native", "clone"] as const;
export type CloneDelivery = (typeof CLONE_DELIVERIES)[number];

/** PRD FR-VO-1: a library AI voice or the owner's clone (always polished, FR-VO-2). */
export const VoiceConfig = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("library"),
    engine: z.string().min(1),
    voice: z.string().min(1),
    /** FR-VO-7; without them, the voice as it was before v1.2. */
    settings: VoiceSettings.optional(),
  }),
  z.strictObject({
    source: z.literal("clone"),
    engine: z.string().min(1),
    sampleAssetIds: z.array(Id).min(1),
    /**
     * FR-VO-4, `en` channels only: `native` (the default, the owner's pick
     * after T1/T2) speaks with a native English voice, then gives it the
     * owner's timbre; `clone` speaks with the owner's clone directly.
     */
    delivery: z.enum(CLONE_DELIVERIES).optional(),
    settings: VoiceSettings.optional(),
  }),
]);
export type VoiceConfig = z.infer<typeof VoiceConfig>;

/** Trend sources (used from v1.1, PRD FR-TP-2); free APIs and feeds only. */
export const TopicSource = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("hacker_news") }),
  z.strictObject({
    type: z.literal("github_trending"),
    language: z.string().min(1).nullable(),
  }),
  z.strictObject({ type: z.literal("product_hunt") }),
  // No subreddits: Reddit refuses requests without an API login, and the
  // owner chose to drop it (V11-01d, #103).
  z.strictObject({
    type: z.literal("youtube_search"),
    query: z.string().min(1),
  }),
  z.strictObject({ type: z.literal("rss"), url: z.url() }),
]);
export type TopicSource = z.infer<typeof TopicSource>;

export const CtaKeyword = z
  .string()
  .regex(/^[A-Z0-9]{2,20}$/, "2–20 uppercase letters or digits");

const unique = <T>(xs: T[]) => new Set(xs).size === xs.length;

/** Editable channel fields (PRD FR-CH-1). One language per channel. */
export const ChannelInput = z.strictObject({
  slug: Slug,
  name: z.string().min(1).max(60),
  language: Language,
  platforms: z
    .array(Platform)
    .min(1)
    .refine(unique, "platforms must be unique"),
  brandKit: BrandKit,
  styleMd: z.string(),
  ctaKeyword: CtaKeyword,
  voice: VoiceConfig,
  /** The channel's avatar (PRD FR-AV-1, V11-02c); null: none. */
  avatar: ChannelAvatar.nullable(),
  agentOrder: z
    .array(AgentId)
    .min(1)
    .refine(unique, "agentOrder must be unique"),
  defaultModes: z.partialRecord(StepKind, Mode),
  topicSources: z.array(TopicSource),
  /** What the channel covers, for trend scoring (FR-TP-2); archives from before V11-01 have none. */
  topicBrief: z.string().max(1000).default(""),
  /** At most this many drawings in a video (FR-SB-6, V12-29); archives from before have none. */
  drawingsPerVideo: DrawingsPerVideo.default(MAX_DRAWINGS),
});
export type ChannelInput = z.infer<typeof ChannelInput>;

/**
 * `POST /api/channels`, and the settings of a `PUT`. With `voiceVersionId`, the
 * channel speaks with that saved version (FR-VO-8), whatever `voice` says.
 */
export const ChannelSave = ChannelInput.extend({
  platforms: ChannelInput.shape.platforms.refine(
    (all) => all.every((p) => CHANNEL_PLATFORMS.includes(p)),
    "a channel cannot post there yet",
  ),
  voiceVersionId: Id.optional(),
});
export type ChannelSave = z.infer<typeof ChannelSave>;

/**
 * What the owner changed in the list of platforms, in the window they save. Another
 * window can have changed the list since, so this goes on top of what it is now.
 */
export const PlatformChange = z
  .strictObject({ add: z.array(Platform), off: z.array(Platform) })
  .refine(
    ({ add, off }) => unique([...add, ...off]),
    "a platform is added or taken off, once",
  )
  .refine(
    ({ add }) => add.every((p) => CHANNEL_PLATFORMS.includes(p)),
    "a channel cannot post there yet",
  );
export type PlatformChange = z.infer<typeof PlatformChange>;

/** The list with this change; what is there already, or gone already, stays so. */
export const withChange = (
  list: readonly Platform[],
  { add, off }: PlatformChange,
): Platform[] => [
  ...list.filter((p) => !off.includes(p)),
  ...add.filter((p) => !list.includes(p)),
];

/** What makes one list of the other. */
export const changeOf = (
  from: readonly Platform[],
  to: readonly Platform[],
): PlatformChange => ({
  add: to.filter((p) => !from.includes(p)),
  off: from.filter((p) => !to.includes(p)),
});

/**
 * `PUT /api/channels/:id`. The list changes by `platformChange` alone. Without it, as
 * from a page older than the Studio, `platforms` must be the list as it is.
 */
export const ChannelUpdate = ChannelSave.extend({
  platformChange: PlatformChange.optional(),
});
export type ChannelUpdate = z.infer<typeof ChannelUpdate>;

export const Channel = ChannelInput.extend({
  id: Id,
  archivedAt: z.iso.datetime().nullable(),
  /** Its deletion has begun and not ended: part of it may be gone (V12-93). */
  pictureAssetId: Id.nullable().optional(),
  deletingAt: z.iso.datetime().nullable(),
  /** The saved version `voice` comes from (FR-VO-8); null: a voice set on the channel only. */
  voiceVersionId: Id.nullable(),
});
export type Channel = z.infer<typeof Channel>;

/** What became of a post whose platform was taken off the list (FR-PO-12). */
export const StoppedPost = z.strictObject({
  videoId: Id,
  title: z.string(),
  platform: Platform,
  /**
   * `there`: the platform has not given it back yet, and may show it.
   * `unsure`: it was being sent, so only a look there can tell.
   */
  what: z.enum(["stopped", "there", "unsure", "online"]),
});
export type StoppedPost = z.infer<typeof StoppedPost>;

/** The answer to `PUT /api/channels/:id`. `stopped`: only where the change stopped posts. */
export const ChannelSaved = Channel.extend({
  stopped: z.array(StoppedPost).optional(),
});
export type ChannelSaved = z.infer<typeof ChannelSaved>;

/** `GET /api/channels/:id/stops?off=…`: how many posts stop without these platforms, by platform. */
export const PlatformStops = z.array(
  z.strictObject({ platform: Platform, posts: z.int().positive() }),
);
export type PlatformStops = z.infer<typeof PlatformStops>;
export const PlatformStopsQuery = z.strictObject({
  off: z
    .string()
    .transform((all) => all.split(","))
    .pipe(ChannelInput.shape.platforms),
});

const Count = z.number().int().min(0);

/** `GET /api/channels/:id/deletion`: what a deletion of the channel takes with it. */
export const ChannelDeletionPlan = z.strictObject({
  videos: Count,
  /** Of them, those still being made: their work stops. */
  making: Count,
  /** Posts in the calendar that are not out yet, and those that are. */
  planned: Count,
  posted: Count,
  /** Films the owner keeps past their days (V12-94). */
  keptFilms: Count,
  references: Count,
  libraryItems: Count,
  /** Files nothing else uses, and the space they give back; `voices` are not in it. */
  files: Count,
  bytes: Count,
  /** Of them, recordings of a voice: they cannot be made again. */
  recordings: Count,
  /** Saved voices of the channel that no other channel uses. */
  voices: z.array(z.strictObject({ id: Id, name: z.string() })),
});
export type ChannelDeletionPlan = z.infer<typeof ChannelDeletionPlan>;

/** `POST /api/channels/:id/deletion`: the channel's name, and the voices that go too. */
export const ChannelDelete = z.strictObject({
  name: z.string(),
  voiceIds: z.array(Id).default([]),
});
export type ChannelDelete = z.input<typeof ChannelDelete>;

/** A channel-scoped library item as it travels in a channel export. */
export const ExportedLibraryItem = z.strictObject({
  id: Id,
  kind: LibraryItemKind,
  key: z.string().min(1),
  version: z.number().int().min(1),
  meta: z.record(z.string(), z.unknown()),
  assetId: Id.nullable(),
  licence: z.string(),
  source: z.string(),
});
export type ExportedLibraryItem = z.infer<typeof ExportedLibraryItem>;

/** An asset whose bytes are in the archive, under `assets/<id>`. */
export const ExportedAsset = z.strictObject({
  id: Id,
  kind: AssetKind,
  mime: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: Sha256,
});
export type ExportedAsset = z.infer<typeof ExportedAsset>;

export const CHANNEL_EXPORT_FORMAT = "media-channel-export";

/**
 * `manifest.json` of a channel archive (PRD FR-CH-2): the channel's settings,
 * brand kit, STYLE.md, its channel-scoped library items, and every asset they
 * reference (logo, voice samples, item files). The archive can move a channel
 * and its bundled files between Studios (ADR-M5).
 */
export const ChannelExport = z.strictObject({
  format: z.literal(CHANNEL_EXPORT_FORMAT),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  channel: ChannelInput.extend({ id: Id }),
  /** The named voice the channel uses (FR-VO-8); its settings are in `channel.voice`. */
  namedVoice: z
    .strictObject({
      name: z.string().min(1).max(60),
      version: z.number().int().min(1),
    })
    .nullable()
    .default(null),
  libraryItems: z.array(ExportedLibraryItem),
  assets: z.array(ExportedAsset),
});
export type ChannelExport = z.infer<typeof ChannelExport>;
