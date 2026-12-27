import { z } from "zod";
import { SceneRef } from "./common.js";
import { cuesOf, findCue, spokenWords } from "./cues.js";
import type { Side } from "./looks.js";
import { numbersIn } from "./steps.js";
import {
  nodesOf,
  readSvg,
  textOf,
  UnreadableDrawing,
  writeSvg,
  type DrawnNode,
} from "./svg.js";

// V12-27 (FR-SB-6, ADR-M14): a drawing an agent makes for one video, as data:
// shapes, and movements that start on spoken words. The scene library plays
// it; nothing in it runs.

/** A video has at most this many: a drawing is for what nothing else can show. */
export const MAX_DRAWINGS = 2;
/** What a channel allows of them (V12-29): none, one, or both. */
export const DrawingsPerVideo = z.number().int().min(0).max(MAX_DRAWINGS);
/** A plan names a drawing the way it names any scene. */
export const isDrawing = (scene: string): boolean =>
  scene.startsWith("drawing@");
/** Text smaller than this cannot be read on a phone. */
export const SMALLEST_TEXT = 30;

/** What is behind a drawing, and the side of the look it belongs to; `look`: the video's own ground. */
export const DRAWING_GROUNDS = {
  look: null,
  night: "dark",
  dusk: "dark",
  deep: "dark",
  lamplight: "dark",
  paper: "light",
  day: "light",
} as const satisfies Record<string, Side | null>;
export type DrawingGround = keyof typeof DRAWING_GROUNDS;
export const groundsFor = (side: Side): DrawingGround[] =>
  (Object.keys(DRAWING_GROUNDS) as DrawingGround[]).filter(
    (g) => (DRAWING_GROUNDS[g] ?? side) === side,
  );

const n = z.number();
const Colour = z.string().regex(/^#[0-9a-f]{6}$/i, "a colour as #rrggbb");
/** When a beat starts and how long it takes: `on` a spoken word (null: as the scene opens), plus `delayMs`. */
const beat = {
  on: z.string().min(1).max(60).nullable(),
  delayMs: n,
  forMs: n,
};
const id = z.string().min(1).max(60);

export const Drawing = z.strictObject({
  /** One sentence: what the shot shows. */
  idea: z.string().min(1).max(600),
  ground: z.enum(
    Object.keys(DRAWING_GROUNDS) as [DrawingGround, ...DrawingGround[]],
  ),
  /** The colour of its light, for what glows. */
  light: Colour,
  svg: z.string().min(1),
  moves: z
    .array(
      z.strictObject({
        id,
        prop: z.enum([
          "x",
          "y",
          "scale",
          "scaleX",
          "scaleY",
          "rotate",
          "opacity",
          "draw",
        ]),
        from: n,
        to: n,
        ...beat,
        ease: z.enum(["out", "in", "inout", "bounce", "linear"]),
      }),
    )
    .max(120),
  loops: z
    .array(
      z.strictObject({
        id,
        prop: z.enum(["x", "y", "rotate", "scale", "opacity"]),
        amount: n,
        everyMs: n,
      }),
    )
    .max(40),
  finish: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(["shadow", "glow", "soft"]),
        amount: n,
      }),
    )
    .max(40),
  particles: z
    .array(
      z.strictObject({
        kind: z.enum(["dust", "drips", "sparks", "bubbles", "smoke"]),
        x: n,
        y: n,
        width: n,
        height: n,
        colour: Colour,
        count: n,
        ...beat,
      }),
    )
    .max(8),
  words: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(18),
        y: n,
        size: n,
        style: z.enum(["slam", "stamp"]),
        ...beat,
      }),
    )
    .max(3),
  camera: z
    .array(z.strictObject({ x: n, y: n, zoom: n, shake: n, ...beat }))
    .max(12),
});
export type Drawing = z.infer<typeof Drawing>;

/** A drawing of the version before, and all it was made from (`drawnFrom`), as V12-52 compares it. */
export const KeptDrawing = z.strictObject({
  drawing: Drawing,
  madeFrom: z.unknown(),
  /** The owner's comments that are still open and were read when it was made, as `commentLine` writes them. */
  answered: z.array(z.string()).default([]),
});
export type KeptDrawing = z.infer<typeof KeptDrawing>;

/** What the storyboard asks for, and the scene that takes its place when the drawing fails. */
export const DrawingRequest = z.strictObject({
  brief: z
    .string()
    .min(20)
    .max(500)
    .describe(
      "what the drawing must show that no picture and no other scene can, and what changes in it",
    ),
  instead: z
    .strictObject({ scene: SceneRef, props: z.unknown() })
    .nullable()
    .describe(
      "the scene that is shown when the drawing fails: another one of the catalogue, with its props",
    ),
});
export type DrawingRequest = z.infer<typeof DrawingRequest>;

/**
 * The words something in a scene waits for. What is planned instead of a
 * drawing is not on screen: it moves no cut and has no pace (V12-57).
 */
export const shownCues = ({
  scene,
  props,
}: {
  scene: string;
  props?: unknown;
}): string[] =>
  cuesOf(isDrawing(scene) ? { ...(props as object), instead: null } : props);

/** The sizes of a text, once its groups are scaled. */
function* textSizes(
  node: DrawnNode,
  scale = 1,
  size = 16,
): Generator<{ parent: DrawnNode | null; node: DrawnNode; px: number }> {
  const own = [
    ...(node.attrs.transform ?? "").matchAll(
      /(scale|matrix)\(\s*([+-]?[\d.]+)(?:[\s,]+([+-]?[\d.]+))?/gi,
    ),
  ].reduce(
    (s, [, kind, a, b]) =>
      s *
      (kind!.toLowerCase() === "matrix"
        ? Math.hypot(Number(a), Number(b ?? 0))
        : Math.abs(Number(a))),
    scale,
  );
  const now = Number.parseFloat(node.attrs["font-size"] ?? "") || size;
  if (node.name === "text") {
    const inside = [...nodesOf(node)].map(
      (c) => Number.parseFloat(c.attrs["font-size"] ?? "") || now,
    );
    yield { parent: null, node, px: Math.min(...inside) * own };
    return;
  }
  for (const c of node.children)
    if (typeof c !== "string")
      for (const found of textSizes(c, own, now))
        yield { ...found, parent: found.parent ?? node };
}

export interface CheckedDrawing {
  /** Only what the player can honour. */
  drawing: Drawing;
  /** What was wrong and is left out, in words the agent can use. */
  problems: string[];
}

/**
 * The checks before anybody sees a drawing (FR-SB-6). What breaks a rule is
 * left out and named: an unknown shape, a movement of something that is not
 * there or on a word that is not spoken, a number the script does not say, a
 * text too small to read. A drawing that cannot be read, or in which nothing
 * is left to see, throws `UnreadableDrawing`.
 */
export function checkDrawing(
  drawing: Drawing,
  {
    text,
    figures,
    side,
  }: {
    /** What is spoken while it shows. */
    text: string;
    /** The numbers it may write, as `numbersIn` gives them. */
    figures: ReadonlySet<string>;
    side: Side;
  },
): CheckedDrawing {
  const { root, refused } = readSvg(drawing.svg);
  const problems = refused.map(
    (r) => `${r} is not one of the shapes and attributes allowed`,
  );
  const drop = (parent: DrawnNode | null, node: DrawnNode, why: string) => {
    if (parent) parent.children = parent.children.filter((c) => c !== node);
    problems.push(why);
  };
  for (const { parent, node, px } of [...textSizes(root)]) {
    const said = textOf(node).trim();
    const strange = numbersIn(said).filter((f) => !figures.has(f));
    if (strange.length > 0)
      drop(
        parent,
        node,
        `the text "${said}" has the number ${strange.join(", ")}, which the script does not say`,
      );
    else if (px < SMALLEST_TEXT)
      drop(
        parent,
        node,
        `the text "${said.slice(0, 40)}" is ${Math.round(px)} px high, too small to read (at least ${SMALLEST_TEXT}): make it larger, or draw lines instead of letters`,
      );
  }

  const ids = new Set<string>();
  for (const node of nodesOf(root)) {
    const own = node.attrs.id;
    if (own === undefined) continue;
    if (ids.has(own)) {
      problems.push(`the id ${own} is used twice`);
      delete node.attrs.id;
    }
    ids.add(own);
  }
  for (const node of nodesOf(root))
    for (const [key, value] of Object.entries(node.attrs)) {
      const target = /^url\(#(.+)\)$/.exec(value)?.[1];
      if (target === undefined || ids.has(target)) continue;
      problems.push(`${key} points to #${target}, which is not in the svg`);
      delete node.attrs[key];
    }

  const words = spokenWords(text);
  const spoken = (what: string, on: string | null) => {
    if (on === null || findCue(words, on) >= 0) return true;
    problems.push(
      `${what} waits for "${on}", which is not spoken during the shot`,
    );
    return false;
  };
  const there = (what: string, target: string) => {
    if (ids.has(target)) return true;
    problems.push(`${what} moves ${target}, which is not in the svg`);
    return false;
  };
  const checked: Drawing = {
    ...drawing,
    svg: writeSvg(root),
    moves: drawing.moves.filter(
      (m) => there("a move", m.id) && spoken(`the move of ${m.id}`, m.on),
    ),
    loops: drawing.loops.filter((l) => there("a loop", l.id)),
    finish: drawing.finish.filter((f) => there("a finish", f.id)),
    particles: drawing.particles.filter((p) => spoken(`the ${p.kind}`, p.on)),
    words: drawing.words.filter((w) => {
      const strange = numbersIn(w.text).filter((f) => !figures.has(f));
      if (strange.length > 0)
        problems.push(
          `the word "${w.text}" has a number the script does not say`,
        );
      return strange.length === 0 && spoken(`the word "${w.text}"`, w.on);
    }),
    camera: drawing.camera.filter((c) => spoken("the camera", c.on)),
  };
  if (!groundsFor(side).includes(checked.ground)) {
    problems.push(
      `the ground ${checked.ground} is not a ${side} one: use ${groundsFor(side).join(", ")}`,
    );
    checked.ground = "look";
  }
  if (readSvg(checked.svg).shapes === 0)
    throw new UnreadableDrawing("there is no shape left in the drawing");
  return { drawing: checked, problems };
}
