import {
  generateLook,
  HAIR_COLOURS,
  NEW_INK,
  OUTFITS,
  sameAvatar,
  SKIN_TONES,
  type AvatarHistory,
  type AvatarLook,
  type AvatarVersion,
  type ChannelAvatar,
  type Expression,
  type Outfit,
  type PresenterBeat,
  type PresenterPose,
} from "@media/schema";

// The words, colours and rules of the avatar designer (PRD FR-AV-3).

export const HAIR_NAMES: Record<AvatarLook["hairStyle"], string> = {
  short: "Short",
  curly: "Curly",
  long: "Long",
  bun: "Bun",
  bald: "None",
};
export const OUTFIT_NAMES: Record<Outfit, string> = {
  shirt: "Shirt",
  hoodie: "Hoodie",
  blazer: "Blazer",
};
export const POSE_NAMES: Record<PresenterPose, string> = {
  idle: "At rest",
  "point-up": "Point up",
  "point-content": "Point at it",
  present: "Present",
  "hands-up": "Hands up",
  shrug: "Shrug",
  "thumbs-up": "Thumbs up",
  chin: "Thinking",
  wave: "Wave",
};
export const EXPRESSION_NAMES: Record<Expression, string> = {
  neutral: "Neutral",
  smile: "Smile",
  excited: "Excited",
  thinking: "Thinking",
  surprised: "Surprised",
  worried: "Worried",
};

export type Swatch = readonly [colour: string, name: string];
const named = (colours: readonly string[], names: readonly string[]) =>
  colours.map((c, i): Swatch => [c, names[i]!]);
export const SKINS = named(SKIN_TONES, [
  "Light",
  "Fair",
  "Tan",
  "Brown",
  "Dark brown",
  "Deep brown",
]);
export const HAIRS = named(HAIR_COLOURS, [
  "Black",
  "Dark brown",
  "Brown",
  "Light brown",
  "Blond",
  "Grey",
]);
export const CLOTHES: readonly Swatch[] = [
  ["#3d5afe", "Blue"],
  ["#2fbfa7", "Teal"],
  ["#e0662f", "Orange"],
  ["#e9a23b", "Yellow"],
  ["#c2362d", "Red"],
  ["#2b2f3a", "Night"],
  ["#8b8f96", "Grey"],
];
export const INKS: readonly Swatch[] = [
  [NEW_INK, "Black"],
  ["#14161c", "Soft black"],
  ["#ededef", "Light"],
];

/** What the presenter stands on here; a video always has the channel's own. */
export const BACKDROPS = [
  ["checks", "Checkerboard"],
  ["channel", "The channel's colour"],
  ["white", "White"],
  ["black", "Black"],
] as const;
export type Backdrop = (typeof BACKDROPS)[number][0];
export const backdropOf = (kept: string | null): Backdrop =>
  BACKDROPS.find(([b]) => b === kept)?.[0] ?? "checks";

/** Another person, drawn as before: same framing, drawing, colours, motion. */
export function surprise(from: ChannelAvatar, seed: string): ChannelAvatar {
  const { look } = from;
  const { hairStyle, hair, skin, glasses, beard } = generateLook(seed, {
    accent: look.shirt,
    fg: look.ink,
  });
  return {
    ...from,
    seed,
    look: {
      ...look,
      hairStyle,
      hair,
      skin,
      glasses,
      beard,
      halo: false,
      outfit: OUTFITS[seed.charCodeAt(0) % OUTFITS.length]!,
    },
  };
}

/** The version that looks like the draft, if there is one. */
export const versionLike = (
  history: AvatarHistory,
  draft: ChannelAvatar,
): AvatarVersion | undefined =>
  history.versions.find((v) => sameAvatar(v.avatar, draft));

/** The avatar the channel has, or had when it was turned off. */
export const lastUsed = (
  history: AvatarHistory | undefined,
): ChannelAvatar | undefined =>
  history?.versions
    .filter((v) => v.approvedAt)
    .sort((a, b) => b.approvedAt!.localeCompare(a.approvedAt!))[0]?.avatar;

/** Where a version is: what the owner can do with it follows from this. */
export function versionState(history: AvatarHistory, v: AvatarVersion): string {
  if (v.version === history.inUse) return "In use";
  return v.approvedAt ? "Used before" : "Waiting for your approval";
}

/** What the presenter does on the stage, from a time of its clock on. */
export type Act = Pick<PresenterBeat, "pose" | "expression">;
