import type { BrandKit, LookName, Side } from "@media/schema";
import { contrast, distance, luminance, readableShade } from "./colour.js";

// V12-25: the four looks of a video, as data. A scene never names a colour:
// it takes the tone of the side it is on.

/** The colours of one side of a look. */
export interface Tone {
  side: Side;
  /** The ground, and the light that falls on it. */
  ground: string;
  glow: string;
  ink: string;
  dim: string;
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  card: string;
  onCard: string;
  line: string;
  alert: string;
  onAlert: string;
  /** The highlighter on a page. */
  marker: string;
}

type Base = Omit<Tone, "side" | "onAccent">;

const INK = "#14130f";
const PALE = "#ffffff";
const MARKER = "#ffe14a";

const LOOKS: Record<LookName, Record<Side, Base>> = {
  night: {
    dark: {
      ground: "#06070d",
      glow: "#1d2450",
      ink: "#f7f2e7",
      dim: "#9298ad",
      accent: "#ffb21a",
      card: "#f7f2e7",
      onCard: INK,
      line: "#2a2f4a",
      alert: "#ff4438",
      onAlert: PALE,
      marker: MARKER,
    },
    light: {
      ground: "#dfe5f3",
      glow: "#ffffff",
      ink: "#0b0e1c",
      dim: "#565d78",
      accent: "#2f4bff",
      card: PALE,
      onCard: "#0b0e1c",
      line: "#bcc6de",
      alert: "#e02d22",
      onAlert: PALE,
      marker: MARKER,
    },
  },
  paper: {
    dark: {
      ground: "#1b1510",
      glow: "#4a3524",
      ink: "#f8efdf",
      dim: "#b0a08a",
      accent: "#ff9d4d",
      card: "#f8efdf",
      onCard: INK,
      line: "#46382b",
      alert: "#ff5a3c",
      onAlert: PALE,
      marker: MARKER,
    },
    light: {
      ground: "#efe7d6",
      glow: "#fffaf0",
      ink: INK,
      dim: "#6d6655",
      accent: "#c43d17",
      card: "#fffdf8",
      onCard: INK,
      line: "#d3c8b1",
      alert: "#d42a1c",
      onAlert: PALE,
      marker: MARKER,
    },
  },
  // The brand's accent is one of the two grounds: see `toneFor`.
  bold: {
    dark: {
      ground: "#101014",
      glow: "#2c2c38",
      ink: "#ffffff",
      dim: "#a3a3b2",
      accent: "#ffd02e",
      card: PALE,
      onCard: "#101014",
      line: "#3a3a48",
      alert: "#ff3d57",
      onAlert: PALE,
      marker: MARKER,
    },
    light: {
      ground: "#fff8ea",
      glow: "#ffffff",
      ink: "#101014",
      dim: "#62606b",
      accent: "#e5263f",
      card: PALE,
      onCard: "#101014",
      line: "#e2d8c4",
      alert: "#e5263f",
      onAlert: PALE,
      marker: MARKER,
    },
  },
  print: {
    dark: {
      ground: "#15120f",
      glow: "#3a312a",
      ink: "#f1eadb",
      dim: "#a89f8f",
      accent: "#ff5545",
      card: "#ece5d6",
      onCard: "#14120f",
      line: "#40372f",
      alert: "#e23326",
      onAlert: PALE,
      marker: MARKER,
    },
    light: {
      ground: "#e6e0d2",
      glow: "#f8f4ea",
      ink: "#12100d",
      dim: "#5f594d",
      accent: "#b8141b",
      card: "#f8f4ea",
      onCard: "#12100d",
      line: "#c2baa8",
      alert: "#b8141b",
      onAlert: PALE,
      marker: MARKER,
    },
  },
};

const readableOn = (ground: string): string =>
  contrast(INK, ground) >= contrast(PALE, ground) ? INK : PALE;

/** Big type needs less contrast than small, but a dull accent on black never lands. */
const ENOUGH: Record<Side, number> = { dark: 5, light: 3 };

/** Two colours closer than this pass for one: a red alert on a red ground. */
const ALIKE = 0.14;

/**
 * One side of a look in a channel's colours: the brand's accent, or its
 * nearest shade that can be read on that ground (V12-91). `bold` fills the
 * side that suits the accent with it.
 */
export function toneFor(
  look: LookName,
  side: Side,
  palette: Pick<BrandKit["palette"], "accent">,
): Tone {
  const base = LOOKS[look][side];
  const brand = palette.accent;
  if (look === "bold" && luminance(brand) > 0.3 === (side === "light")) {
    const ink = readableOn(brand);
    return {
      ...base,
      side,
      ground: brand,
      glow: `color-mix(in srgb, ${brand} 72%, ${PALE})`,
      ink,
      dim: `color-mix(in srgb, ${ink} 68%, ${brand})`,
      accent: ink,
      onAccent: brand,
      line: `color-mix(in srgb, ${ink} 24%, ${brand})`,
      ...(distance(base.alert, brand) < ALIKE && {
        alert: MARKER,
        onAlert: INK,
      }),
    };
  }
  const accent = readableShade(brand, base.ground, ENOUGH[side]);
  // A shade made darker for a light ground is deep: dark words on it look muddy.
  const deep = side === "light" && accent !== brand;
  return {
    ...base,
    side,
    accent,
    onAccent: deep ? PALE : readableOn(accent),
  };
}

/** The brand kit's own colours as a tone, for a scene in a video without a look. */
export function brandTone(palette: BrandKit["palette"]): Tone {
  return {
    side: luminance(palette.bg) > 0.3 ? "light" : "dark",
    ground: palette.bg,
    glow: palette.card,
    ink: palette.fg,
    dim: palette.muted,
    accent: palette.accent,
    onAccent: readableOn(palette.accent),
    card: palette.card,
    onCard: palette.fg,
    line: palette.grid,
    alert: palette.warn,
    onAlert: readableOn(palette.warn),
    marker: MARKER,
  };
}

/** A look's tone as a brand palette, so scenes made before the looks take it too. */
export function tonePalette(tone: Tone): BrandKit["palette"] {
  // Words in the accent stand on it: on a light ground there is no contrast to spare.
  const soft =
    tone.side === "light" && tone.accent !== tone.ink
      ? `${tone.accent} 10%, ${tone.card}`
      : `${tone.accent} 22%, ${tone.ground}`;
  return {
    bg: tone.ground,
    grid: tone.line,
    fg: tone.ink,
    muted: tone.dim,
    card: tone.side === "light" ? tone.card : tone.line,
    accent: tone.accent,
    accentSoft: `color-mix(in srgb, ${soft})`,
    warn: tone.alert,
  };
}
