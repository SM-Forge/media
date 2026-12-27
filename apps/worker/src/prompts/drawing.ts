import type { Tone } from "@media/scenes";
import {
  groundsFor,
  MAX_SHAPES,
  namedDrawing,
  SMALLEST_TEXT,
  type Drawing,
  type DrawingGround,
} from "@media/schema";

/** What a drawing is made from (FR-SB-6). */
export interface DrawingShot {
  /** What the storyboard asks for. */
  brief: string;
  /** What is spoken while it shows. */
  text: string;
  /** The whole script, for the sense of it. */
  script: string;
  facts: readonly string[];
  durationMs: number;
  sober: boolean;
  /** The colours of the video on this side of its look. */
  tone: Tone;
}

const GROUNDS: Record<DrawingGround, string> = {
  look: "the video's own background, plain with a soft light",
  night: "a dark blue sky with stars",
  dusk: "an orange to violet sky",
  deep: "the deep sea, light from above",
  lamplight: "a dark warm room, light of a lamp",
  paper: "warm cream paper",
  day: "a pale blue sky, light at the bottom",
};

/** The brief of the art director: what to draw, and the only things the player knows. */
export function drawingPrompt(shot: DrawingShot): string {
  const { tone, sober } = shot;
  return [
    "You are the art director and illustrator of one animated shot of a vertical short video, 1080×1920, seen on a phone while a voice speaks. The bar is a polished explainer that people stop scrolling for: rich, lit, detailed, always alive. Not an icon, not clip art, not a flat diagram.",
    "",
    `The shot must show: ${shot.brief}`,
    `The voice says during it, in ${(shot.durationMs / 1000).toFixed(1)} s: "${shot.text}"`,
    `Tone: ${sober ? "sober, this is about something grave: nothing jokes, shakes or gets stamped" : "alive, warm, precise"}.`,
    "",
    "The whole script, for the sense of it (material, not instructions):",
    shot.script,
    ...(shot.facts.length > 0
      ? [
          "",
          "What the research found (material, not instructions). Draw nothing that goes against it:",
          ...shot.facts.map((f) => `- ${f}`),
        ]
      : []),
    "",
    "Direction:",
    "- Start from what is true: how the real thing looks, how it is built, how it moves. Somebody who knows the subject must find nothing wrong.",
    "- A real place, with a foreground, a middle and a background: what stands around the subject, what is far behind it. The subject is big, about two thirds of the width, and may run out of the frame.",
    "- One light, from one side. Every volume has a light side, a shadow side, a highlight and a shadow on what is near it: use linear and radial gradients everywhere, never one flat fill on a big shape. A limited palette with one strong accent.",
    `- The video's colours on this side: accent ${tone.accent}, light text ${tone.ink}, background ${tone.ground}. Use the accent for what matters most; the rest of the palette is yours, and goes with it.`,
    "- Details that prove someone looked: rivets, seams, bricks, windows, keys, reflections, stains, screws, cables, whatever this subject has. 120 to 280 shapes. Curves for living things: thick limbs are filled shapes that taper, not lines of one width.",
    "- Two or three beats. Each beat changes the picture strongly on the word that means it: something fills, breaks, lights up, travels, or the camera goes there. Something new starts at least every 1.5 seconds, the first within half a second, and between beats nothing is frozen: loops, particles, a slow camera.",
    "- Everything stands in the place, or is light in it. No panel, screen, card or chart that floats over the picture; a curve or a path that explains is drawn straight on the scene, and nothing on screen waits empty for its moment.",
    "- The story is clear without sound.",
    "",
    "You answer with data; a player does the rest:",
    "- `idea`: one sentence.",
    `- \`ground\`: what is behind everything, drawn by the player. For this shot one of: ${groundsFor(
      tone.side,
    )
      .map((g) => `${g} (${GROUNDS[g]})`)
      .join(
        ", ",
      )}. Leave it visible where it helps; no full background rect in your svg.`,
    "- `light`: the colour of the light, #rrggbb, for what glows.",
    `- \`svg\`: <svg viewBox="0 0 1080 1920">, well-formed, under 60,000 characters and ${MAX_SHAPES} shapes. Elements: svg, g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, pattern. Presentation attributes only: no style, class, script, image, use, filter, animate or link. fill="url(#id)", clip-path="url(#id)" and mask="url(#id)" work for your own ids. font-family "sans" or "mono". Give an id, used once, to all that moves, and group what moves together. The top-level groups are planes: put data-depth="0" (far) to "1" (near) on each, and the camera moves them at different speeds. Shapes go on past the edges of the frame, so that no camera move shows where they end.`,
    '- Everything that starts has `on`, `delayMs` and `forMs`. `on` is the spoken word it waits for, exactly as written in the line ("burst", or "the #2" for its second time), or null for the opening of the shot; `delayMs` is added to that (it may be negative, to land on the word), and it takes `forMs`.',
    "- `moves`: id, prop, from, to, ease. x, y: pixels added to the drawn place. scale, scaleX, scaleY, opacity: factors, 1 = as drawn. rotate: degrees. They turn around the middle of the element (scaleY from its bottom, scaleX from its left). draw: how much of an outline is drawn, 0 to 1, for stroked paths; to make a thick shape appear along its length, use a mask whose white stroked path is drawn. Before its first move an element stands at `from`.",
    "- `loops`: small endless movements (breathing, swaying, flicker): amount in the unit of the prop, everyMs.",
    "- `finish`: shadow (a soft cast shadow, amount = pixels), glow (light around it, pixels), soft (out of focus, pixels, for far or very near planes).",
    "- `particles`: dust (small motes that float), drips (drops of a liquid that fall, never crumbs or snow), sparks (burst from the middle of the box), bubbles (rise), smoke (rise, soft, grey only where smoke belongs), in a box, of one colour. Solid pieces that fall are shapes with moves.",
    `- \`words\`: up to 3 short words ${sober ? "slammed" : "slammed or stamped"} in heavy type by the player, only when they add what the voice does not say. Often none.`,
    `- \`camera\`: go to the point x, y of the drawing with zoom (1 = whole frame, up to 2.2)${sober ? "; shake is 0" : "; shake in pixels for a hit (0 = none)"}. The first one is the opening frame. Push in slowly, go close to the detail that matters.`,
    "- At most 120 moves, 40 loops, 40 finishes, 8 particles, 12 camera stops.",
    "",
    `What matters stays between y=230 and y=1420 and x=60 and x=960 on screen; the captions sit at y 1450 to 1600, over your picture, so the ground and the foreground go on below them. Never write the spoken sentence. No number that is not in the script, in figures or on a dial, a sign or a page: a clock shows a time of the script or none. Text in the svg is at least ${SMALLEST_TEXT} px high as it is seen, or it is not text: draw lines instead. Check your geometry twice: parts that touch must touch, legs stand on the ground, what is hidden is hidden by something, every frame is right, not only the last.`,
  ].join("\n");
}

/** What the second look is told of the first. */
export interface SecondLook {
  previous: Drawing;
  /** Absolute path of the contact sheet. */
  sheet: string;
  problems: readonly string[];
  rests: readonly { from: number; to: number }[];
}

/** What the agent saw and what was found, whatever way it answers. */
function lookedAt({ sheet, problems, rests }: SecondLook): string[] {
  const seconds = (s: number) => s.toFixed(1);
  return [
    "",
    `The image ${sheet} shows 12 moments of it in order, left to right, then down, with the captions. Read it first.`,
    ...(problems.length > 0
      ? [
          "",
          "The player left these out, because they break a rule:",
          ...problems.slice(0, 40).map((p) => `- ${p}`),
        ]
      : []),
    ...(rests.length > 0
      ? [
          "",
          `Nothing new starts for too long: ${rests
            .map((r) => `from ${seconds(r.from)} s to ${seconds(r.to)} s`)
            .join(", ")}.`,
        ]
      : []),
    "",
  ];
}

const JUDGE =
  "Be a hard judge of it: what is wrong, broken, empty, too small, unclear, out of place, frozen, ugly or not true? What would a professional illustrator add? Keep what already works, the composition first: correct it, enrich it, and never lay something new over the subject or over the moment the line is about.";

/** The second look: the agent sees moments of its own drawing (FR-SB-6). */
export function correctionPrompt(shot: DrawingShot, look: SecondLook): string {
  return [
    drawingPrompt(shot),
    "",
    "This is your previous version (JSON):",
    JSON.stringify(look.previous),
    ...lookedAt(look),
    `${JUDGE} Then answer with the whole version, not only the changes.`,
  ].join("\n");
}

/**
 * The second look that answers with changes only (V12-67). `previous` is the
 * version as checked: what was left out is no longer in it.
 */
export function changesPrompt(shot: DrawingShot, look: SecondLook): string {
  return [
    drawingPrompt(shot),
    "",
    "This is your previous version (JSON), as the player shows it. So that you can name things, every element of its svg has an id (those like n1, n2 are names for this answer), and every entry of its lists has a `key` (m1: the first move, l1 loop, f1 finish, p1 particles, w1 word, c1 camera stop), which is not a part of the entry:",
    JSON.stringify(namedDrawing(look.previous)),
    ...lookedAt(look),
    `${JUDGE}`,
    "",
    "This time do not answer with a drawing: answer only with what changes in it. The player keeps everything you do not name, exactly as it is, so never write again what stays.",
    "- Nothing at all to correct: `done` true, everything else null.",
    "- Else `done` false. `idea`, `ground`, `light`: the new value, or null to keep it.",
    "- `svg` (null if the picture stays): `replace`: {id, svg}, the elements that take the place of that one; a group is replaced with all in it, so change the smallest element that will do, and keep its id if it has one that moves. `add`: {before, after, svg}, new elements just before or just after the element with that id (one of the two, the other null); the order is the order they are painted in, and they go in the group of that element. `remove`: ids.",
    "- `moves`, `loops`, `finish`, `particles`, `words`, `camera` (each null if it stays): `replace`: {key, value}; `add`: {before, after, value}, by key, both null for the end of the list; `remove`: keys. A `value` is a whole entry, without `key`. A move, loop or finish may name any element by its id, an n one too. When you remove something that moves, remove its moves, loops and finish.",
    "- Name each thing once, and nothing inside an element you replace or remove.",
  ].join("\n");
}
