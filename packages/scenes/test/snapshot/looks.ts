import { LOOK_NAMES, type LookName, type Side } from "@media/schema";

/** One snapshot for each side of each look (V12-25). */
export const LOOK_IDS = LOOK_NAMES.flatMap((name) =>
  (["dark", "light"] as const).map((side) => `look-${name}-${side}`),
);

export function lookOf(id: string): { look: LookName; side: Side } {
  const [, look, side] = id.split("-");
  return { look: look as LookName, side: side as Side };
}
