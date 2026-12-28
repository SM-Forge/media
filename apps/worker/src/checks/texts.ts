import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { TEXTS_EVERY, type ShownText, type TextSample } from "@media/scenes";
import { FINAL_SPEC, type FilmFinding, type FilmRedo } from "@media/schema";
import { runTool } from "../audio/tools.js";

// V12-47: every text on screen can be read. The film reported its texts while
// it was drawn; what is behind them is looked up in the film itself. The
// limits come from films the owner accepted (2026-12-26 and 2026-12-27).

const TIMEOUT_MS = 5 * 60 * 1000;
const FPS = 30;
const SAMPLE_MS = (TEXTS_EVERY * 1000) / FPS;
/** A text that comes back later than this is shown a second time. */
const SAME_SHOWING = FPS;

/** What can be read at all: solid enough, and not half outside. */
const SOLID = 0.6;
const WHOLE = 0.85;
/** The smallest text of the scenes is 36; on a phone this is about 10 points. */
const SMALL_SIZE = 28;
/** To read a text takes a moment, and some time for each word. */
const readingMs = (words: number) => 300 + 90 * words;
/** A text and a word of the captions share this part of the smaller one, for this long:
 *  two samples. In the accepted films a text that only passes by is there for one. */
const UNDER = 0.15;
const UNDER_MS = 300;

/** What is behind the texts is looked at twice a second, at half the size. */
const LOOK_EVERY = 15;
const HALF = { width: FINAL_SPEC.width / 2, height: FINAL_SPEC.height / 2 };
const FRAME_BYTES = HALF.width * HALF.height * 3;
/** This close to the colour of a text a pixel is part of it; this far, it is behind it. */
const INK = 40;
const BEHIND = 70;
/** The letters fill a tenth of their box at least; more than this, and nothing else is there. */
const LETTERS = { min: 0.1, max: 0.9 } as const;
/** Large text is readable from 3:1 (WCAG); the accepted films go down to 3.4. */
const CONTRAST = 2.5;

type Sampled = ShownText & { frame: number };
interface Showing {
  text: string;
  samples: Sampled[];
}

const readable = (t: ShownText) => t.opacity >= SOLID && t.whole >= WHOLE;
const msOf = (frame: number) => Math.round((frame * 1000) / FPS);
const inSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/** A letter alone is drawn on something, as on a key: nobody has to read it. */
const isLetter = (text: string) => /^\p{L}$/u.test(text);
const quoted = (text: string) =>
  `“${text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text}”`;

/** Each text of the scenes, from when it comes to when it goes. */
function showings(samples: readonly TextSample[]): Showing[] {
  const all: Showing[] = [];
  const open = new Map<string, Showing>();
  for (const { frame, texts } of samples)
    for (const t of texts) {
      if (t.role !== "scene") continue;
      let showing = open.get(t.text);
      if (!showing || frame - showing.samples.at(-1)!.frame > SAME_SHOWING) {
        showing = { text: t.text, samples: [] };
        open.set(t.text, showing);
        all.push(showing);
      }
      showing.samples.push({ ...t, frame });
    }
  return all;
}

/** Text that is being written, or a number that counts, is not read at each step. */
function onItsWay({ text }: Showing, all: readonly Showing[]): boolean {
  return (
    !/\p{L}/u.test(text) ||
    all.some(
      (o) =>
        o.text !== text && (o.text.startsWith(text) || text.startsWith(o.text)),
    )
  );
}

/** How much of the smaller one both share, from 0 to 1: one word on a huge letter counts whole. */
function under(t: ShownText, cover: ShownText): number {
  const side = (from: "x" | "y", long: "width" | "height") =>
    Math.max(
      0,
      Math.min(t[from] + t[long], cover[from] + cover[long]) -
        Math.max(t[from], cover[from]),
    );
  const smaller = Math.min(t.width * t.height, cover.width * cover.height);
  return (side("x", "width") * side("y", "height")) / smaller;
}

/** What the layout says: too small, cut off, gone too fast, under the captions. */
export function layoutFindings(samples: readonly TextSample[]): FilmFinding[] {
  const all = showings(samples);
  const captions = new Map(
    samples.map(({ frame, texts }) => [
      frame,
      texts.filter((t) => t.role === "caption" && t.opacity > 0),
    ]),
  );
  return all.flatMap((showing) => {
    const { text, samples: seen } = showing;
    const found = (
      at: Sampled,
      what: string,
      redo?: FilmRedo,
    ): FilmFinding => ({
      check: "text",
      atMs: msOf(at.frame),
      what: `${quoted(text)} ${what}`,
      ...(redo && { redo }),
    });
    const solid = seen.filter((t) => t.opacity >= SOLID);
    const clear = solid.filter(readable);
    // Seen for a moment on its way in or out only.
    if (!solid[0] || solid.length * SAMPLE_MS < SAMPLE_MS * 2) return [];
    if (!clear[0]) return [found(solid[0], "is cut off.", "storyboard")];
    const findings: FilmFinding[] = [];
    if (Math.max(...clear.map((t) => t.size)) < SMALL_SIZE)
      findings.push(found(clear[0], "is too small to read on a phone."));
    // A sample is a moment: the text may have been there for almost one more.
    const longest = (clear.length + 1) * SAMPLE_MS;
    if (longest < readingMs(text.split(" ").length) && !onItsWay(showing, all))
      findings.push(
        found(
          clear[0],
          `is gone after ${inSeconds(clear.length * SAMPLE_MS)}.`,
        ),
      );
    const covered = clear.filter((t) =>
      captions.get(t.frame)!.some((c) => under(t, c) > UNDER),
    );
    if (covered.length * SAMPLE_MS >= UNDER_MS)
      findings.push(
        found(
          covered[0]!,
          `is under the captions for ${inSeconds(covered.length * SAMPLE_MS)}.`,
          "storyboard",
        ),
      );
    return findings;
  });
}

/** How bright a colour is to the eye, from 0 to 1 (WCAG). */
function brightness(rgb: ArrayLike<number>, at = 0): number {
  const part = (k: number) => {
    const v = rgb[at + k]! / 255;
    return v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * part(0) + 0.7152 * part(1) + 0.0722 * part(2);
}

/**
 * How far a text stands out from what is behind it in a frame, as WCAG
 * counts it: 1 is not at all, 21 is black on white. Undefined when something
 * is in front of it.
 */
export function contrastOf(
  t: ShownText,
  frame: Uint8Array,
): number | undefined {
  if (!t.ink) return undefined;
  const [red, green, blue] = t.ink;
  const from = (v: number) => Math.max(0, Math.floor(v / 2));
  const right = Math.min(HALF.width, Math.ceil((t.x + t.width) / 2));
  const bottom = Math.min(HALF.height, Math.ceil((t.y + t.height) / 2));
  let letters = 0;
  let pixels = 0;
  const behind: number[] = [];
  for (let y = from(t.y); y < bottom; y += 1)
    for (let x = from(t.x); x < right; x += 1) {
      const at = (y * HALF.width + x) * 3;
      const apart = Math.max(
        Math.abs(red - frame[at]!),
        Math.abs(green - frame[at + 1]!),
        Math.abs(blue - frame[at + 2]!),
      );
      pixels += 1;
      if (apart < INK) letters += 1;
      if (apart > BEHIND) behind.push(brightness(frame, at));
    }
  if (pixels === 0 || letters < pixels * LETTERS.min) return undefined;
  if (letters > pixels * LETTERS.max) return 1;
  behind.sort((a, b) => a - b);
  const other = behind[Math.floor(behind.length / 2)];
  // Everything around it is close to its colour.
  if (other === undefined) return 1;
  const own = brightness(t.ink);
  return (Math.max(own, other) + 0.05) / (Math.min(own, other) + 0.05);
}

/** The texts that cannot be told from what is behind them, at any moment they are shown. */
async function contrastFindings(
  exec: Exec,
  cwd: string,
  film: string,
  samples: readonly TextSample[],
): Promise<FilmFinding[]> {
  const raw = "half.rgb";
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y", "-i", film, "-an"],
      "-vf",
      `select='not(mod(n,${LOOK_EVERY}))',scale=${HALF.width}:${HALF.height}:flags=area`,
      ...["-fps_mode", "passthrough"],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", raw],
    ],
    { cwd, timeoutMs: TIMEOUT_MS },
  );
  const best = new Map<Showing, { at: Sampled; contrast: number }>();
  const all = showings(samples).filter(({ text }) => !isLetter(text));
  const file = await open(join(cwd, raw), "r");
  try {
    const rgb = new Uint8Array(FRAME_BYTES);
    for (
      let frame = 0;
      (await file.read(rgb, 0, FRAME_BYTES)).bytesRead === FRAME_BYTES;
      frame += LOOK_EVERY
    )
      for (const showing of all) {
        const at = showing.samples.find((t) => t.frame === frame);
        // One that still comes in is mixed with what is behind it.
        if (!at || at.opacity < 0.95 || at.whole < WHOLE) continue;
        const contrast = contrastOf(at, rgb);
        if (
          contrast !== undefined &&
          contrast > (best.get(showing)?.contrast ?? 0)
        )
          best.set(showing, { at, contrast });
      }
  } finally {
    await file.close();
  }
  return [...best].flatMap(([{ text }, { at, contrast }]) =>
    contrast < CONTRAST
      ? [
          {
            check: "text" as const,
            atMs: msOf(at.frame),
            what: `${quoted(text)} is hard to tell from what is behind it.`,
          },
        ]
      : [],
  );
}

export async function textFindings(
  exec: Exec,
  cwd: string,
  film: string,
  samples: readonly TextSample[],
): Promise<FilmFinding[]> {
  if (samples.length === 0) throw new Error("the render reported no texts");
  return [
    ...layoutFindings(samples),
    ...(await contrastFindings(exec, cwd, film, samples)),
  ];
}
