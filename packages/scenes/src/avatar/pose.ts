import type { Expression, PresenterBeat, PresenterPose } from "@media/schema";

// V11-02f: the presenter's poses and expressions, as data. Arms are two
// segments, shoulder → elbow → hand, in the bust's 400 × 520 view box; the
// face is a few numbers. Between two beats every number eases from the
// previous value to the next, so a pose change is a move, not a cut.

export interface Point {
  x: number;
  y: number;
}

/** The hand's shape; `point` and `thumb` show one finger, `open` the palm. */
export type HandShape = "fist" | "open" | "point" | "thumb";

export interface ArmPose {
  elbow: Point;
  hand: Point;
  shape: HandShape;
  /** Hand rotation in degrees, 0 = fingers up. */
  turn: number;
  /** Drawn over the face (the hand on the chin), not behind the head. */
  front?: boolean;
  /** The hand waves: its rotation swings by this many degrees. */
  wave?: number;
}

export interface Pose {
  /** The viewer's left arm (the presenter's right). */
  left: ArmPose;
  right: ArmPose;
}

/** Where the arms hang from: the shirt's shoulders. */
export const SHOULDERS = {
  left: { x: 80, y: 418 },
  right: { x: 320, y: 418 },
} as const;

/** An arm at rest: along the body, its hand below the frame. */
const DOWN: ArmPose = {
  elbow: { x: 352, y: 560 },
  hand: { x: 360, y: 690 },
  shape: "fist",
  turn: 180,
};

/** Each pose for the viewer's right arm; `mirror` gives the other one. */
const RIGHT: Record<PresenterPose, ArmPose> = {
  idle: DOWN,
  "point-up": {
    elbow: { x: 398, y: 350 },
    hand: { x: 372, y: 226 },
    shape: "point",
    turn: -8,
  },
  "point-content": {
    elbow: { x: 392, y: 330 },
    hand: { x: 430, y: 214 },
    shape: "point",
    turn: 22,
  },
  present: {
    elbow: { x: 418, y: 452 },
    hand: { x: 470, y: 372 },
    shape: "open",
    turn: 58,
  },
  "hands-up": {
    elbow: { x: 404, y: 352 },
    hand: { x: 366, y: 238 },
    shape: "fist",
    turn: -10,
  },
  shrug: {
    elbow: { x: 410, y: 470 },
    hand: { x: 452, y: 400 },
    shape: "open",
    turn: 70,
  },
  "thumbs-up": {
    elbow: { x: 384, y: 500 },
    hand: { x: 318, y: 404 },
    shape: "thumb",
    turn: -6,
  },
  chin: {
    elbow: { x: 336, y: 512 },
    hand: { x: 238, y: 326 },
    shape: "fist",
    turn: -24,
    front: true,
  },
  wave: {
    elbow: { x: 404, y: 360 },
    hand: { x: 410, y: 228 },
    shape: "open",
    turn: 6,
    wave: 14,
  },
};

const mirror = (a: ArmPose): ArmPose => ({
  ...a,
  elbow: { x: 400 - a.elbow.x, y: a.elbow.y },
  hand: { x: 400 - a.hand.x, y: a.hand.y },
  turn: -a.turn,
  ...(a.wave ? { wave: -a.wave } : {}),
});

/** Poses that use both arms; the others raise the right arm only. */
const BOTH: ReadonlySet<PresenterPose> = new Set(["hands-up", "shrug"]);
/** Poses done with the viewer's left arm, toward the content on that side. */
const LEFT_ONLY: ReadonlySet<PresenterPose> = new Set(["present"]);

export function poseOf(name: PresenterPose): Pose {
  const raised = RIGHT[name];
  if (BOTH.has(name)) return { left: mirror(raised), right: raised };
  if (LEFT_ONLY.has(name)) return { left: mirror(raised), right: DOWN };
  return { left: mirror(DOWN), right: raised };
}

export interface Face {
  /** Brow lift in px (up is positive), and the inner end's extra lift. */
  browLeft: number;
  browRight: number;
  browTilt: number;
  /** Eye height: 1 as drawn, below 1 a squint. */
  eye: number;
  /** Where the pupils look, in px. */
  look: Point;
  /** The mouth at rest: a smile (1), flat (0), a small "o" (-1). */
  smile: number;
  /** 0–1: the sweat drop's opacity. */
  sweat: number;
}

export const FACES: Record<Expression, Face> = {
  neutral: {
    browLeft: 0,
    browRight: 0,
    browTilt: 0,
    eye: 1,
    look: { x: 0, y: 0 },
    smile: 0,
    sweat: 0,
  },
  smile: {
    browLeft: 3,
    browRight: 3,
    browTilt: 0,
    eye: 0.82,
    look: { x: 0, y: 0 },
    smile: 1,
    sweat: 0,
  },
  excited: {
    browLeft: 9,
    browRight: 9,
    browTilt: -2,
    eye: 1.15,
    look: { x: 0, y: -1 },
    smile: 1,
    sweat: 0,
  },
  thinking: {
    browLeft: 9,
    browRight: -2,
    browTilt: 0,
    eye: 0.9,
    look: { x: 4, y: -4 },
    smile: 0,
    sweat: 0,
  },
  surprised: {
    browLeft: 13,
    browRight: 13,
    browTilt: 0,
    eye: 1.25,
    look: { x: 0, y: 0 },
    smile: -1,
    sweat: 0,
  },
  worried: {
    browLeft: 5,
    browRight: 5,
    browTilt: 7,
    eye: 1,
    look: { x: -2, y: 1 },
    smile: 0,
    sweat: 1,
  },
};

/** A pose change takes this long, eased in and out. */
export const MOVE_MS = 300;

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpPoint = (a: Point, b: Point, t: number): Point => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
});

function lerpArm(a: ArmPose, b: ArmPose, t: number): ArmPose {
  return {
    elbow: lerpPoint(a.elbow, b.elbow, t),
    hand: lerpPoint(a.hand, b.hand, t),
    // The hand changes shape halfway, when it moves fastest.
    shape: t < 0.5 ? a.shape : b.shape,
    turn: lerp(a.turn, b.turn, t),
    ...((t < 0.5 ? a.front : b.front) ? { front: true } : {}),
    ...(b.wave ? { wave: b.wave * t } : {}),
  };
}

function lerpFace(a: Face, b: Face, t: number): Face {
  return {
    browLeft: lerp(a.browLeft, b.browLeft, t),
    browRight: lerp(a.browRight, b.browRight, t),
    browTilt: lerp(a.browTilt, b.browTilt, t),
    eye: lerp(a.eye, b.eye, t),
    look: lerpPoint(a.look, b.look, t),
    smile: lerp(a.smile, b.smile, t),
    sweat: lerp(a.sweat, b.sweat, t),
  };
}

const REST: Pick<PresenterBeat, "pose" | "expression"> = {
  pose: "idle",
  expression: "neutral",
};

/**
 * The presenter at `ms` on the take's clock: the pose and face of the beat
 * that covers it, eased from the beat before (at rest before the first).
 * Beats are sorted by `startMs`.
 */
export function presenterAt(
  beats: readonly PresenterBeat[],
  ms: number,
): { pose: Pose; face: Face } {
  let i = -1;
  for (let k = 0; k < beats.length && beats[k]!.startMs <= ms; k += 1) i = k;
  const now = i >= 0 ? beats[i]! : { ...REST, startMs: 0 };
  const before = i >= 1 ? beats[i - 1]! : REST;
  const t = i >= 0 ? ease(Math.min(1, (ms - now.startMs) / MOVE_MS)) : 1;
  const from = poseOf(before.pose);
  const to = poseOf(now.pose);
  return {
    pose: {
      left: lerpArm(from.left, to.left, t),
      right: lerpArm(from.right, to.right, t),
    },
    face: lerpFace(FACES[before.expression], FACES[now.expression], t),
  };
}
