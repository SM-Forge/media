/** WCAG relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

type Three = readonly [number, number, number];
/** A colour as lightness (0 to 1), chroma (0 is grey) and hue (radians): OKLCH, where equal steps look equal. */
export type Oklch = readonly [lightness: number, chroma: number, hue: number];

const times = (m: readonly [Three, Three, Three], v: Three): Three => {
  const row = ([a, b, c]: Three) => a * v[0] + b * v[1] + c * v[2];
  return [row(m[0]), row(m[1]), row(m[2])];
};

/** Björn Ottosson's matrices for OKLab (public domain). */
const TO_CONES = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
] as const;
const TO_LAB = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
] as const;
const FROM_LAB = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
] as const;
const FROM_CONES = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
] as const;

function toLab(hex: string): Three {
  const light = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [l, m, s] = times(TO_CONES, [light(1), light(3), light(5)]);
  return times(TO_LAB, [Math.cbrt(l), Math.cbrt(m), Math.cbrt(s)]);
}

export function toOklch(hex: string): Oklch {
  const [l, a, b] = toLab(hex);
  return [l, Math.hypot(a, b), Math.atan2(b, a)];
}

/** How far apart two colours look: about 0.02 is just visible, black to white is 1. */
export function distance(a: string, b: string): number {
  const [x, y] = [toLab(a), toLab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Red, green and blue as light; outside 0 to 1, no screen shows it. */
function toLight([l, c, h]: Oklch): Three {
  const [x, y, z] = times(FROM_LAB, [l, c * Math.cos(h), c * Math.sin(h)]);
  return times(FROM_CONES, [x ** 3, y ** 3, z ** 3]);
}

/** The colour as `#rrggbb`, with only as much less chroma as a screen needs. */
export function fromOklch([l, c, h]: Oklch): string {
  const shows = (chroma: number) =>
    toLight([l, chroma, h]).every((v) => v > -1e-4 && v < 1 + 1e-4);
  let [low, high] = shows(c) ? [c, c] : [0, c];
  while (high - low > 1e-4) {
    const middle = (low + high) / 2;
    if (shows(middle)) low = middle;
    else high = middle;
  }
  const hex = toLight([l, low, h]).map((v) => {
    const c = Math.min(1, Math.max(0, v));
    const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(s * 255)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${hex.join("")}`;
}

/** Finer than an eye sees. */
const STEP = 0.004;

/**
 * The colour itself where it stands out enough from the ground; else its
 * nearest shade of the same hue that does: darker on a light ground, lighter
 * on a dark one.
 */
export function readableShade(
  colour: string,
  ground: string,
  enough: number,
): string {
  if (contrast(colour, ground) >= enough) return colour;
  const [start, chroma, hue] = toOklch(colour);
  const [end, way] = luminance(ground) > 0.18 ? [0, -1] : [1, 1];
  for (let l = start; (end - l) * way > 0; l += STEP * way) {
    const shade = fromOklch([l, chroma, hue]);
    if (contrast(shade, ground) >= enough) return shade;
  }
  return end ? "#ffffff" : "#000000";
}
