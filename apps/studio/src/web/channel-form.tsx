import {
  generateLook,
  MAX_DRAWINGS,
  NEW_INK,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
  type ChannelInput,
} from "@media/schema";
import { PALETTES } from "./channel-draft.js";

// What the pages about a channel share.

export { Problems } from "./refusal.js";

/** PRD FR-RD-3: the caption styles a channel picks from. */
export const CAPTION_STYLE_LABELS: Record<string, string> = {
  pop: "Pop: a few words at a time, on a pill, at the bottom",
  calm: "Calm: short lines in colour, at the bottom",
  headline: "Headline: a section label and the phrase, at the top",
};

/** A new channel's starting values: a neutral dark brand kit and a stock voice. */
export const NEW_CHANNEL: ChannelInput = {
  slug: "",
  name: "",
  language: "en",
  platforms: ["instagram", "tiktok"],
  brandKit: {
    palette: PALETTES.Teal!,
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
  drawingsPerVideo: MAX_DRAWINGS,
};

const HAIR_LABELS: Record<AvatarLook["hairStyle"], string> = {
  short: "short hair",
  curly: "curly hair",
  long: "long hair",
  bun: "a bun",
  bald: "no hair",
};

/** 8 hex digits. Not `randomUUID`, which a browser only has over https. */
export const newSeed = () =>
  [...crypto.getRandomValues(new Uint8Array(4))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The avatar drawn from a seed in the brand's colours (FR-AV-1). New looks are rich (V11-02f), with black lines. */
export function avatarFromSeed(
  seed: string,
  { accent }: Pick<BrandKit["palette"], "accent">,
): ChannelAvatar {
  const look = generateLook(seed, { accent, fg: NEW_INK });
  return {
    seed,
    look: { ...look, style: "rich", halo: false },
    presence: "scenes",
  };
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
