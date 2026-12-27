import { BUTTONS_FROM, safeZoneFor, type SafeZone } from "@media/schema";
import {
  createContext,
  Fragment,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { z } from "zod";
import { textEm } from "./caption-fit.js";
import { defineScene, type SceneDefinition } from "./scene.js";

// V12-98: what a scene writes stays clear of what the platforms cut off or
// cover (TRD §8). The margins are the video's own, as for the captions; only
// the words keep them: grounds, pictures and shapes still fill the frame.

/** Where a scene's own px are on the frame: a presenter's window holds it smaller. */
interface Place {
  zone: SafeZone;
  x: number;
  y: number;
  scale: number;
}
const PlaceContext = createContext<Place>({
  zone: safeZoneFor([]),
  x: 0,
  y: 0,
  scale: 1,
});
export function PlaceProvider({
  zone,
  x = 0,
  y = 0,
  scale = 1,
  children,
}: Pick<Place, "zone"> & Partial<Place> & { children: ReactNode }) {
  const place = useMemo(() => ({ zone, x, y, scale }), [zone, x, y, scale]);
  return (
    <PlaceContext.Provider value={place}>{children}</PlaceContext.Provider>
  );
}

const ClearContext = createContext(false);

/** The next version of a scene, whose words keep clear. The versions before it draw what they always drew. */
export function withClearText<S extends z.ZodType>(
  scene: SceneDefinition<S>,
): SceneDefinition<S> {
  const Scene = scene.component;
  return defineScene({
    ...scene,
    version: scene.version + 1,
    component: (props: z.infer<S>) => (
      <ClearContext.Provider value>
        <Scene {...(props as z.infer<S> & object)} />
      </ClearContext.Provider>
    ),
  });
}

/** The rest of a word being typed, unseen: the word stands on its line from its first letter, instead of jumping there halfway. */
export function RestOfWord({ text, typed }: { text: string; typed: number }) {
  const clear = useContext(ClearContext);
  const [rest] = /^\S*/.exec(text.slice(typed))!;
  return clear && rest ? (
    <span style={{ visibility: "hidden" }}>{rest}</span>
  ) : null;
}

/** Instrument Serif in italics: letters by their width, in hundredths of an em. */
const SERIF_WIDTHS: readonly (readonly [number, string])[] = [
  [20, " ’‘"],
  [24, "l.,'"],
  [28, "fjtIJ1!/"],
  [32, "is:;“”"],
  [36, "ce?()"],
  [40, 'rz3457"_'],
  [44, "bgoqvyFLSZ2689-$«»ß"],
  [48, "adhkpxABCEPTVY0*"],
  [52, "uGK–€"],
  [56, "nDHNOQRUX&£+=<>…"],
  [60, "%"],
  [64, "w#æœ"],
  [68, "MW@"],
  [72, "—"],
  [80, "mŒÆ"],
];
const SERIF_EM = new Map(
  SERIF_WIDTHS.flatMap(([em, letters]) =>
    [...letters].map((l) => [l, em / 100]),
  ),
);

export interface Type {
  /** Between the letters, in em. */
  tracking?: number;
  leading?: number;
  serif?: boolean;
  /** How wide a text is in another face, in em, without its tracking. */
  em?: (text: string) => number;
}
const SPACE_EM = 0.22;
/** The heaviest letters are a little wider than the captions'. */
const HEAVY = 1.02;

/** How wide a line is, in em. */
export function lineEm(
  line: string,
  { tracking = -0.045, serif = false, em: face }: Type = {},
): number {
  const letters = [...line.normalize("NFD").replace(/\p{M}/gu, "")];
  const em = face
    ? face(line)
    : serif
      ? letters.reduce((n, l) => n + (SERIF_EM.get(l) ?? 0.8), 0)
      : line.split(" ").reduce((n, word) => n + textEm(word) * HEAVY, 0) +
        letters.filter((l) => l === " ").length * SPACE_EM;
  return Math.max(0.3, em + letters.length * tracking);
}

/** The largest size at which every line fits in `width` px. */
export const sized = (
  lines: readonly string[],
  width: number,
  max: number,
  type?: Type,
): number =>
  Math.floor(Math.min(max, ...lines.map((l) => width / lineEm(l, type))));

/** How a text breaks in `width` px at a size. */
export function broken(
  text: string,
  width: number,
  size: number,
  type?: Type,
): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const longer = `${lines.at(-1)} ${word}`;
    if (lines.length > 0 && lineEm(longer, type) * size <= width)
      lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** A line less is worth this much of the size. */
const WORTH_A_LINE = 0.86;

/** The largest size at which a text, on as many lines as it takes, fits its box. */
export function wrapped(
  text: string,
  width: number,
  height: number,
  max: number,
  type: Type = {},
): number {
  const most = sized(text.split(/\s+/), width, max, type);
  const linesAt = (size: number) => broken(text, width, size, type).length;
  for (let size = most; size > 24; size -= 2) {
    const lines = linesAt(size);
    if (lines * size * (type.leading ?? 1.12) > height) continue;
    for (let less = size; less >= size * WORTH_A_LINE; less -= 1)
      if (linesAt(less) < lines) return less;
    return size;
  }
  return Math.min(24, most);
}

export interface Lines {
  lines: string[];
  size: number;
}
/** Big type on the one, two or three even lines that make it largest: more of them only when it gains. */
export function largest(
  text: string,
  width: number,
  height: number,
  max: number,
  type: Type = {},
): Lines {
  const words = text.split(/\s+/);
  let best: Lines = { lines: [text], size: sized([text], width, max, type) };
  const tryLines = (lines: string[]) => {
    const tall = height / lines.length / (type.leading ?? 0.94);
    const size = sized(lines, width, Math.min(max, tall), type);
    if (size > best.size * (lines.length > best.lines.length ? 1.12 : 1))
      best = { lines, size };
  };
  const join = (from: number, to?: number) => words.slice(from, to).join(" ");
  for (let i = 1; i < words.length; i += 1) {
    tryLines([join(0, i), join(i)]);
  }
  for (let i = 1; i < words.length; i += 1)
    for (let k = i + 1; k < words.length; k += 1)
      tryLines([join(0, i), join(i, k), join(k)]);
  return best;
}
/** Lines of one text, broken where `largest` says. */
export const inLines = (lines: readonly string[]): ReactNode =>
  lines.map((line, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {line}
    </Fragment>
  ));

/** What the camera's hand moves the words by. */
const HAND = 5;
/** The camera grows a scene around this point. */
const EYE = { x: 540, y: 864 };

interface Sides {
  left: number;
  right: number;
}
export interface Room {
  /** False in a version from before: it keeps its own margins. */
  clear: boolean;
  /** How far down the buttons begin, in the scene's own px. */
  buttons: number;
  /** What is clear between two heights, inside the sides a scene has itself. */
  sides(top: number, bottom: number, left?: number, right?: number): Sides;
  /** How wide words around `x` can be there, at most `most`. */
  width(most: number, top: number, bottom: number, x?: number): number;
}

/** The room for a scene's words, under a camera that ends at `zoom`. */
export function useRoom(zoom = 1): Room {
  const clear = useContext(ClearContext);
  const { zone, x, y, scale } = useContext(PlaceContext);
  return useMemo(() => {
    // A shot stays a moment under the next one, and the camera goes on.
    const push = 1 + (zoom - 1) * 1.1;
    const hand = zoom === 1 ? 0 : HAND;
    const inScene = (px: number) => EYE.x + ((px - x) / scale - EYE.x) / push;
    const buttons = EYE.y + ((BUTTONS_FROM - y) / scale - EYE.y) / push;
    const sides: Room["sides"] = (_top, bottom, left = 0, right = 1080) =>
      clear
        ? {
            left: Math.max(left, inScene(zone.left) + hand),
            right: Math.min(
              right,
              inScene(1080 - (bottom > buttons ? zone.right : zone.left)) -
                hand,
            ),
          }
        : { left, right };
    return {
      clear,
      buttons: clear ? buttons : Infinity,
      sides,
      width: (most, top, bottom, middle = 540) => {
        if (!clear) return most;
        const { left, right } = sides(top, bottom);
        return Math.min(most, 2 * Math.min(middle - left, right - middle));
      },
    };
  }, [clear, zone, x, y, scale, zoom]);
}

export interface Block {
  size: number;
  top: number;
  bottom: number;
  width: number;
  left: number;
}
/** The same for lines of big type, that must stay big. */
const WORTH_MOVING = 0.96;
/** Smaller by less than this is no reason to leave the middle of its place. */
const WORTH = 0.92;

/**
 * Where a text on several lines is largest: in the whole height it has,
 * beside the buttons, or in the part above them, as wide as the frame shows.
 */
export function blockFor(
  room: Room,
  text: string,
  {
    top,
    bottom,
    left,
    right,
    max,
    centred = true,
    ...type
  }: Sides & {
    top: number;
    bottom: number;
    max: number;
    /** Around the middle of its own sides; false: it starts at the left. */
    centred?: boolean;
  } & Type,
): Block {
  const middle = (left + right) / 2;
  const [whole, above] = [bottom, Math.min(bottom, room.buttons)].map((end) => {
    const clear = room.sides(top, end, left, right);
    const half = Math.min(middle - clear.left, clear.right - middle);
    const sides = centred
      ? { left: middle - half, right: middle + half }
      : clear;
    // Words that no longer fit beside the buttons have no width at all.
    const width = Math.max(1, sides.right - sides.left);
    return {
      size: wrapped(text, width, end - top, max, type),
      top,
      bottom: end,
      width,
      left: sides.left,
    };
  }) as [Block, Block];
  return whole.size >= above.size * WORTH ? whole : above;
}

export interface Row extends Type {
  text: string;
  max: number;
  width: number;
}
/**
 * Lines of big type under one another, each as large as it can be. They move
 * up from the middle only as far as it makes them larger: a line beside the
 * buttons has less room than one above them.
 */
export function stacked(
  room: Room,
  rows: readonly Row[],
  { top, bottom, gap }: { top: number; bottom: number; gap: number },
  /** What a line grows by after it is there. */
  grows = 1,
): { sizes: number[]; shift: number } {
  const wide = rows.map((r) =>
    sized([r.text], room.width(r.width, top, top) / grows, r.max, r),
  );
  const tall = (sizes: readonly number[]) =>
    sizes.reduce((n, s, i) => n + s * (rows[i]!.leading ?? 0.94), 0) +
    gap * (rows.length - 1);
  const at = (shift: number) => {
    let sizes = wide;
    // A smaller line moves the others, which may then stand beside the buttons.
    for (let turn = 0; turn < 6; turn += 1) {
      let y = (top + bottom) / 2 + shift - tall(sizes) / 2;
      sizes = rows.map((r, i) => {
        const start = y;
        y += sizes[i]! * (r.leading ?? 0.94) + gap;
        // Its letters end a little above its box; they grow, and the hand moves.
        const end = y - gap - sizes[i]! * 0.06 + HAND;
        const width = room.width(r.width, start, end) / grows;
        return Math.min(sizes[i]!, sized([r.text], width, r.max, r));
      });
    }
    return {
      sizes,
      shift,
      // What is meant to be the largest counts the most.
      sum: sizes.reduce((n, s, i) => n + s * rows[i]!.max ** 2, 0),
    };
  };
  const highest = Math.min(0, top - (top + bottom) / 2 + tall(wide) / 2);
  const tries = Array.from({ length: Math.floor(-highest / 20) + 1 }, (_, i) =>
    at(-20 * i),
  );
  const best = Math.max(...tries.map((s) => s.sum));
  return tries.find((s) => s.sum >= best * WORTH_MOVING)!;
}
