import {
  EXPRESSIONS,
  OUTFITS,
  PRESENTER_POSES,
  type Expression,
  type Outfit,
  type PresenterBeat,
  type PresenterPose,
} from "@media/schema";

// V11-02f: the snapshot compositions of the presenter's poses and
// expressions. Plain data, so the snapshot test reads it without Remotion.

/** V11-02f: the presenter in each pose, with the expression it goes with. */
const POSE_FACE: Record<PresenterPose, Expression> = {
  idle: "neutral",
  "point-up": "excited",
  "point-content": "smile",
  present: "smile",
  "hands-up": "excited",
  shrug: "thinking",
  "thumbs-up": "smile",
  chin: "thinking",
  wave: "smile",
};
export const POSE_IDS = [
  ...PRESENTER_POSES.map((p) => `pose-${p}`),
  ...EXPRESSIONS.map((e) => `face-${e}`),
  "pose-move",
] as const;
/**
 * V11-02f: the rich style, on a few poses and a face, and head only.
 * Each is the same composition as the one without `rich-`.
 */
export const RICH_IDS = [
  "rich-pose-point-up",
  "rich-pose-present",
  "rich-pose-chin",
  "rich-face-worried",
  "rich-head",
] as const;
/** V12-09: the outfits a look can opt in to, flat and rich, arms raised. */
export const OUTFIT_IDS = [
  "outfit-hoodie",
  "outfit-blazer",
  "rich-outfit-hoodie",
  "rich-outfit-blazer",
] as const;
export const outfitOf = (id: string): Outfit | undefined =>
  OUTFITS.find((o) => id.endsWith(`outfit-${o}`));
export function beatsOf(id: string): PresenterBeat[] {
  if (outfitOf(id)) return beatsOf("pose-hands-up");
  if (id === "rich-head") return beatsOf("pose-idle");
  if (id.startsWith("rich-")) return beatsOf(id.slice(5));
  if (id === "pose-move")
    // Caught mid-move at 500 ms: from pointing up to presenting.
    return [
      { startMs: 0, pose: "point-up", expression: "excited" },
      { startMs: 400, pose: "present", expression: "smile" },
    ];
  const [kind, name] = [id.slice(0, 4), id.slice(5)];
  return kind === "pose"
    ? [
        {
          startMs: 0,
          pose: name as PresenterPose,
          expression: POSE_FACE[name as PresenterPose],
        },
      ]
    : [{ startMs: 0, pose: "idle", expression: name as Expression }];
}
