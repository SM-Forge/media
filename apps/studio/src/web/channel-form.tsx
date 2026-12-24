import {
  generateLook,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
  type ChannelInput,
  type Platform,
} from "@media/schema";
import { ApiError, type Issue } from "./api.js";
import { PALETTES } from "./channel-draft.js";

// What the pages about a channel share.

/** PRD FR-RD-3: the caption styles a channel picks from. */
export const CAPTION_STYLE_LABELS: Record<string, string> = {
  pop: "Pop: a few words at a time, on a pill, at the bottom",
  calm: "Calm: short lines in colour, at the bottom",
  headline: "Headline: a section label and the phrase, at the top",
};

export const PLATFORM_LABELS: Record<Platform, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
};
/** A new channel's starting values: a neutral dark brand kit and a stock voice. */
export const NEW_CHANNEL: ChannelInput = {
  slug: "",
  name: "",
  language: "en",
  platforms: ["instagram", "tiktok"],
  brandKit: {
    palette: PALETTES.Night!,
    font: "Inter",
    mono: "JetBrains Mono",
    radius: 16,
    captionStyle: "pop",
    logoAssetId: null,
  },
  styleMd: "",
  ctaKeyword: "",
  voice: { source: "library", engine: "kokoro", voice: "af_heart" },
  avatar: null,
  agentOrder: ["claude-cli", "codex-cli"],
  defaultModes: {},
  topicSources: [],
  topicBrief: "",
};

/** Shows what the Studio rejected, field by field. */
export function Problems({ error }: { error: Error | null }) {
  if (!error) return null;
  const issues: Issue[] = error instanceof ApiError ? error.issues : [];
  return (
    <div role="alert" className="error">
      <p>{error.message}</p>
      {issues.length > 0 && (
        <ul>
          {issues.map((i, n) => (
            <li key={n}>
              {i.path.join(".") || "channel"}: {i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const HAIR_LABELS: Record<AvatarLook["hairStyle"], string> = {
  short: "short hair",
  curly: "curly hair",
  long: "long hair",
  bun: "a bun",
  bald: "no hair",
};

/**
 * The avatar drawn from a seed in the brand's colours, keeping the framing,
 * the presence and the drawing (FR-AV-1). New looks are rich (V11-02f).
 */
export function avatarFromSeed(
  seed: string,
  brand: BrandKit,
  framing: AvatarLook["framing"] = "bust",
  presence: ChannelAvatar["presence"] = "scenes",
  style: NonNullable<AvatarLook["style"]> = "rich",
): ChannelAvatar {
  const look = generateLook(seed, {
    accent: brand.palette.accent,
    fg: brand.palette.fg,
  });
  return { seed, look: { ...look, framing, style }, presence };
}

/** A short description of the look, as the Avatar tab shows it. */
export function describeLook(look: AvatarLook): string {
  const extras = [look.glasses && "glasses", look.beard && "a beard"].filter(
    Boolean,
  );
  return [
    look.framing === "head" ? "Head only" : "Head and shoulders",
    HAIR_LABELS[look.hairStyle],
    ...extras,
  ].join(", ");
}
