import type { BrandKit, LookName, Side, StoryboardPlan } from "@media/schema";
import { luminance } from "../colour.js";
import { brandTone, toneFor, type Tone } from "../looks.js";
import type { ThumbnailSettings } from "./layouts.js";

/** What of the plan and the channel a thumbnail's colours come from. */
export interface ThumbnailStyle {
  look: LookName;
  tone: Tone;
  sober: boolean;
  toneOf: (side: Side) => Tone;
}

/** The look of the video, on the side the idea asks for, or the one the video opens on. */
export function styleOf(
  plan: StoryboardPlan,
  brandKit: BrandKit,
  settings: ThumbnailSettings,
): ThumbnailStyle {
  const own = brandTone(brandKit.palette);
  const look = plan.look ?? (own.side === "dark" ? "night" : "paper");
  const toneOf = (side: Side): Tone =>
    // A video from before the looks has the channel's own colours.
    !plan.look && own.side === side
      ? own
      : toneFor(look, side, brandKit.palette);
  const side =
    settings.side ?? (plan.look ? (plan.scenes[0]?.side ?? "dark") : own.side);
  return { look, tone: toneOf(side), sober: plan.sober === true, toneOf };
}

/** Two `#rrggbb` colours mixed: `part` of the first. */
export function mix(a: string, b: string, part: number): string {
  const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(at(a, i) * part + at(b, i) * (1 - part))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export interface Paint {
  ground: string;
  ink: string;
  /** The line that stands out. */
  strong: string;
}

/** A flat ground and the words on it. A sober video has no alarm. */
export function paintOf(
  { tone, sober }: Pick<ThumbnailStyle, "tone" | "sober">,
  paint: ThumbnailSettings["paint"] = "ground",
): Paint {
  // A bold look is painted with the channel's colour on one side already.
  if (paint === "accent" && tone.accent !== tone.ink)
    return { ground: tone.accent, ink: tone.onAccent, strong: tone.onAccent };
  if (paint === "alert" && !sober)
    return { ground: tone.alert, ink: tone.onAlert, strong: tone.onAlert };
  return { ground: tone.ground, ink: tone.ink, strong: tone.accent };
}

export const isDark = (hex: string): boolean => luminance(hex) < 0.18;
