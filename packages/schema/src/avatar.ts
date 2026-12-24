import { z } from "zod";
import { Id } from "./common.js";

// The channel's avatar (PRD FR-AV-1, V11-02): a 2D vector character whose
// look is data, so it stays identical across the channel's videos, and whose
// mouth follows lip-sync cues.

/**
 * Rhubarb Lip Sync's mouth shapes (TRD §2): A closed (M, B, P), B slightly
 * open (most consonants), C open (E), D wide open (A), E rounded (O),
 * F puckered (U, W), G upper teeth on the lip (F, V), H tongue up (L),
 * X at rest.
 */
export const MOUTH_SHAPES = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "X",
] as const;
export const MouthShape = z.enum(MOUTH_SHAPES);
export type MouthShape = z.infer<typeof MouthShape>;

/** One mouth shape over a span of the take, in ms from its start. */
export const MouthCue = z
  .strictObject({
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(1),
    shape: MouthShape,
  })
  .refine((c) => c.endMs > c.startMs, "a cue ends after it starts");
export type MouthCue = z.infer<typeof MouthCue>;

/**
 * What the presenter does with its arms and hands (V11-02f, from the owner's
 * reference on #44): at rest, pointing up for attention, pointing at the
 * content above it, presenting with an open palm, both hands up, a shrug,
 * a thumbs up, a hand on the chin, a wave.
 */
export const PRESENTER_POSES = [
  "idle",
  "point-up",
  "point-content",
  "present",
  "hands-up",
  "shrug",
  "thumbs-up",
  "chin",
  "wave",
] as const;
export const PresenterPose = z.enum(PRESENTER_POSES);
export type PresenterPose = z.infer<typeof PresenterPose>;

/** The presenter's face (V11-02f): brows, eyes and the mouth at rest; the sweat drop when worried. */
export const EXPRESSIONS = [
  "neutral",
  "smile",
  "excited",
  "thinking",
  "surprised",
  "worried",
] as const;
export const Expression = z.enum(EXPRESSIONS);
export type Expression = z.infer<typeof Expression>;

/** From `startMs` on the take's clock, until the next beat: a pose and an expression. */
export const PresenterBeat = z.strictObject({
  startMs: z.number().int().min(0),
  pose: PresenterPose,
  expression: Expression,
});
export type PresenterBeat = z.infer<typeof PresenterBeat>;

const Hex = z.string().regex(/^#[0-9a-f]{6}$/, "a colour as #rrggbb");

export const HAIR_STYLES = ["short", "curly", "long", "bun", "bald"] as const;
export const OUTFITS = ["shirt", "hoodie", "blazer"] as const;
export type Outfit = (typeof OUTFITS)[number];

/** What the designer's sliders allow (FR-AV-3), and what a look without them has. */
export const AVATAR_MOTION = {
  blinkMs: { min: 2_000, max: 6_000, as: 3_300 },
  movement: { min: 0, max: 160, as: 100 },
} as const;
const motion = ({ min, max }: { min: number; max: number }) =>
  z.number().int().min(min).max(max).optional();

/** How the avatar looks. Every colour is here: scenes never invent one (TRD §4.4). */
export const AvatarLook = z.strictObject({
  /** ❓ OWNER (FR-AV-1) head only, or head and shoulders. */
  framing: z.enum(["head", "bust"]),
  skin: Hex,
  hair: Hex,
  hairStyle: z.enum(HAIR_STYLES),
  glasses: z.boolean(),
  beard: z.boolean(),
  /** The outfit; the channel's accent colour by default. */
  shirt: Hex,
  /** Lines, pupils and the inside of the mouth; the brand's text colour by default. */
  ink: Hex,
  /** Teeth and eye highlights. */
  light: Hex,
  /**
   * V11-02f: `rich` adds ink outlines, halftone shading, a collar and
   * glasses highlights, as in the owner's reference (#44). Looks stored
   * before have none, and stay `flat`.
   */
  style: z.enum(["flat", "rich"]).optional(),
  /**
   * The rich style's dots: the halo behind the presenter, and the shade under
   * the chin and on the clothes. The owner had them taken out (#189, #193):
   * the designer sets false. A rich look stored before has none of this, and
   * keeps its dots, so its videos render as they did (ADR-M3).
   */
  halo: z.boolean().optional(),
  /*
   * V12-09 (FR-AV-3). Looks stored before have none of these, and are drawn
   * as they always were: in a shirt, with the usual blinks and movement.
   */
  outfit: z.enum(OUTFITS).optional(),
  /** The time between two blinks, on average. */
  blinkMs: motion(AVATAR_MOTION.blinkMs),
  /** How much the head sways and the body breathes, in % of the usual. */
  movement: motion(AVATAR_MOTION.movement),
});
export type AvatarLook = z.infer<typeof AvatarLook>;

/**
 * A channel's avatar setting (FR-AV-1, V11-02c): the seed its look was drawn
 * from, and the look itself, stored so it stays the same when the brand's
 * colours change. A channel without an avatar stores null.
 */
export const ChannelAvatar = z.strictObject({
  seed: z.string().min(1).max(60),
  look: AvatarLook,
  /**
   * V11-02e (owner decision on #44): `always`, a presenter on screen for the
   * whole video; `scenes`, only in the avatar scenes the storyboard picks.
   */
  presence: z.enum(["always", "scenes"]).default("scenes"),
});
export type ChannelAvatar = z.infer<typeof ChannelAvatar>;

/** A look with every choice filled in, as it is drawn. */
export const fullLook = (look: AvatarLook): Required<AvatarLook> => ({
  ...look,
  style: look.style ?? "flat",
  halo: look.style === "rich" && look.halo !== false,
  outfit: look.outfit ?? "shirt",
  blinkMs: look.blinkMs ?? AVATAR_MOTION.blinkMs.as,
  movement: look.movement ?? AVATAR_MOTION.movement.as,
});

/** Whether two settings draw the same presenter, on screen as often. */
export function sameAvatar(a: ChannelAvatar, b: ChannelAvatar): boolean {
  const [one, two] = [fullLook(a.look), fullLook(b.look)];
  return (
    a.presence === b.presence &&
    (Object.keys(AvatarLook.shape) as (keyof AvatarLook)[]).every(
      (k) => one[k] === two[k],
    )
  );
}

/** A saved version of a channel's avatar (FR-AV-3); it never changes. */
export const AvatarVersion = z.strictObject({
  version: z.number().int().min(1),
  avatar: ChannelAvatar,
  createdAt: z.iso.datetime(),
  /** When the owner approved it last; null: never, so no video can use it. */
  approvedAt: z.iso.datetime().nullable(),
});
export type AvatarVersion = z.infer<typeof AvatarVersion>;

/** `PUT /api/channels/:id/avatar`: the version its new videos show. */
export const AvatarApproval = z.strictObject({
  version: z
    .number()
    .int()
    .min(1)
    .max(2 ** 31 - 1),
});
export type AvatarApproval = z.infer<typeof AvatarApproval>;

/** A row of `GET /api/avatars`: a channel and its avatar's versions, newest first. */
export const AvatarHistory = z.strictObject({
  channelId: Id,
  /** The version its new videos show; null: no presenter. */
  inUse: z.number().int().min(1).nullable(),
  versions: z.array(AvatarVersion),
});
export type AvatarHistory = z.infer<typeof AvatarHistory>;
export const AvatarHistoryList = z.array(AvatarHistory);

/** Skin tones from light to deep; the generator picks one. */
export const SKIN_TONES = [
  "#f6d7bf",
  "#eac4a3",
  "#d9a77c",
  "#b97f55",
  "#8d5a3b",
  "#5f3a26",
] as const;

/** The lines of a new avatar: black, the owner's choice (#187). A saved look keeps its own. */
export const NEW_INK = "#000000";

export const HAIR_COLOURS = [
  "#1f1a17",
  "#3b2a20",
  "#6a4529",
  "#a8743f",
  "#d8b16a",
  "#8b8f96",
] as const;

/** FNV-1a, then mulberry32: the same seed always gives the same draws. */
function draws(seed: string): () => number {
  let h = 0x811c9dc5;
  for (const c of seed) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(next: () => number, options: readonly T[]): T =>
  options[Math.floor(next() * options.length)]!;

/**
 * A look drawn from a seed (the channel's slug, say) and the brand's
 * colours: the owner asked for a random look first, refined later (#44).
 * The same seed and colours always give the same look.
 */
export function generateLook(
  seed: string,
  colours: { accent: string; fg: string },
): AvatarLook {
  const next = draws(seed);
  return AvatarLook.parse({
    framing: "bust",
    skin: pick(next, SKIN_TONES),
    hair: pick(next, HAIR_COLOURS),
    hairStyle: pick(next, HAIR_STYLES),
    glasses: next() < 0.4,
    beard: next() < 0.3,
    shirt: colours.accent.toLowerCase(),
    ink: colours.fg.toLowerCase(),
    light: "#ffffff",
  });
}
