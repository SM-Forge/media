import { LOOK_NAMES, type LookName, type Side } from "@media/schema";

/** One snapshot for each side of each look (V12-25), and one with a presenter in front (V12-28). */
export const LOOK_IDS = [
  ...LOOK_NAMES.flatMap((name) =>
    (["dark", "light"] as const).map((side) => `look-${name}-${side}`),
  ),
  "look-night-dark-presenter",
];

/** Captions as wide as they get (V12-96). */
export const WIDE_IDS = ["captions-wide", "captions-wide-look"] as const;

export function lookOf(id: string): {
  look: LookName;
  side: Side;
  presenter: boolean;
} {
  const [, look, side, presenter] = id.split("-");
  return {
    look: look as LookName,
    side: side as Side,
    presenter: presenter !== undefined,
  };
}
