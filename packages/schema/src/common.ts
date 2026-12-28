import { z } from "zod";
import { THUMBNAIL_STEP } from "./thumbnail-switch.js";

/**
 * Text somebody typed. Postgres stores no NUL and no half of a pair: refused
 * here, not by the database.
 */
export const FreeText = z
  .string()
  .refine((t) => !t.includes("\0") && !/\p{Cs}/u.test(t), {
    message: "has a character that cannot be stored",
  });

// Shared vocabulary (PRD §2 glossary, TRD §5–§7). Use these exact terms.

export const LANGUAGES = ["en", "fr"] as const;
export const Language = z.enum(LANGUAGES);
export type Language = z.infer<typeof Language>;

export function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}

export const Platform = z.enum([
  "instagram",
  "facebook",
  "tiktok",
  "youtube_shorts",
]);
export type Platform = z.infer<typeof Platform>;

export const PLATFORM_LABELS: Record<Platform, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
};

/** V13-1 can read Facebook on rollback (ADR-M20). */
export const CHANNEL_PLATFORMS: readonly Platform[] = Platform.options;

/** Every kind of step that can be stored, in the pipeline's order. */
export const ALL_STEP_KINDS = [
  "topic",
  "research",
  "script",
  "storyboard",
  "voice",
  "preview",
  "thumbnail",
  "final",
  "publish_pack",
] as const;
export const StepKind = z.enum(ALL_STEP_KINDS);
export type StepKind = z.infer<typeof StepKind>;

/**
 * Pipeline steps in their fixed order (PRD FR-PL-1). A kind left out is read
 * and kept, but not made, needed, or shown: a later Studio left it there.
 */
export const STEP_KINDS: readonly StepKind[] = ALL_STEP_KINDS.filter(
  (kind) => THUMBNAIL_STEP || kind !== "thumbnail",
);
export const isStepOn = (kind: StepKind): boolean => STEP_KINDS.includes(kind);

/** How the owner reads a step's name, in the Studio and in notifications. */
export const STEP_LABELS: Record<StepKind, string> = {
  topic: "Topic",
  research: "Research",
  script: "Script",
  storyboard: "Storyboard",
  voice: "Voice",
  preview: "Preview",
  thumbnail: "Thumbnail",
  final: "Final render",
  publish_pack: "Publish pack",
};

/** Steps that are a gate with no worker job (TRD §6). */
export const GATE_ONLY_STEPS: ReadonlySet<StepKind> = new Set(["topic"]);

export function hasJob(kind: StepKind): boolean {
  return !GATE_ONLY_STEPS.has(kind);
}

/**
 * Steps whose output describes files the job built (the MP4, the cover and
 * the zip, the thumbnails): an edit would not rebuild them, so they change only
 * by regenerating. A thumbnail has actions of its own (`ThumbnailAction`).
 */
export const FILE_STEPS: ReadonlySet<StepKind> = new Set([
  "thumbnail",
  "final",
  "publish_pack",
]);

export function isEditable(kind: StepKind): boolean {
  return !FILE_STEPS.has(kind);
}

export const Mode = z.enum(["manual", "auto"]);
export type Mode = z.infer<typeof Mode>;

/** Step states (TRD §6). */
export const StepStatus = z.enum([
  "pending",
  "running",
  "waiting_owner",
  "approved",
  "failed",
  "paused_usage_limit",
  "stale",
]);
export type StepStatus = z.infer<typeof StepStatus>;

export const VideoStatus = z.enum(["in_progress", "done", "rejected"]);
export type VideoStatus = z.infer<typeof VideoStatus>;

export const AGENT_IDS = ["claude-cli", "codex-cli"] as const;
export const AgentId = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof AgentId>;

export const Id = z.uuid();
export const Slug = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/, "lowercase letters, digits and dashes");

/** `key@version` reference to a library scene (PRD FR-LIB-4). */
export const SceneRef = z
  .string()
  .regex(/^[a-z][a-z0-9-]*@[1-9]\d*$/, "expected key@version");
export type SceneRef = `${string}@${number}`;

export const LibraryScope = z.enum(["global", "channel"]);
export const LibraryItemKind = z.enum([
  "scene",
  "font",
  "icon",
  "music",
  "sfx",
  "caption_style",
  "palette",
  "prompt",
  "drawing",
]);
export type LibraryItemKind = z.infer<typeof LibraryItemKind>;

/** Asset kinds and their TTL class (TRD §9). */
export const ASSET_TTL = {
  /** Third-party videos (FR-CH-5): they never stay. */
  reference: "14d",
  voice_sample: "keep",
  brand: "keep",
  channel_export: "keep",
  /** Real things a video shows (FR-RS-2); as long as the video itself. */
  visual: "60d",
  /** A sound effect cut for one moment of a video (FR-SD-1). */
  sound: "60d",
  /** Files of library items: fonts, music, sound effects, icons (FR-LIB-2). */
  library: "keep",
  voice_take: "14d",
  frames: "14d",
  final: "60d",
  publish_pack: "60d",
  /** The images of a thumbnail step's options (V12-99). */
  thumbnail: "60d",
  /** The same as JPEG: the lists show the chosen one as long as the video is there. */
  thumbnail_jpeg: "keep",
} as const;
export const AssetKind = z.enum(
  Object.keys(ASSET_TTL) as [
    keyof typeof ASSET_TTL,
    ...(keyof typeof ASSET_TTL)[],
  ],
);
export type AssetKind = z.infer<typeof AssetKind>;
/** Those the database knows. */
export const ASSET_KINDS: readonly AssetKind[] = AssetKind.options.filter(
  (kind) => THUMBNAIL_STEP || !kind.startsWith("thumbnail"),
);
export const TtlClass = z.enum(["keep", "14d", "60d"]);
export type TtlClass = z.infer<typeof TtlClass>;

export const Sha256 = z
  .string()
  .regex(/^[a-f0-9]{64}$/, "lowercase hex sha256");
