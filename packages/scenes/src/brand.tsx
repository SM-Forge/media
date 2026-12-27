import type { BrandKit } from "@media/schema";
import { createContext, useContext, type ReactNode } from "react";

/** What scenes read: the channel's brand kit, with fonts as CSS families. */
export interface Brand {
  palette: BrandKit["palette"];
  /** CSS font-family for text. */
  font: string;
  /** CSS font-family for code. */
  mono: string;
  radius: number;
}

/**
 * Placeholder brand for previews and tests: neutral, light, clearly not a
 * real brand. A channel always passes its own kit.
 */
export const DEFAULT_BRAND_KIT: BrandKit = {
  palette: {
    bg: "#f4f3ef",
    grid: "#e6e4de",
    fg: "#16181d",
    muted: "#6b6f78",
    card: "#ffffff",
    accent: "#3d5afe",
    accentSoft: "#dde3ff",
    warn: "#e5484d",
  },
  font: "Inter",
  mono: "JetBrains Mono",
  radius: 28,
  captionStyle: "pop",
  logoAssetId: null,
};

const family = (name: string, fallback: string) =>
  `"${name.replace(/["\\]/g, "")}", ${fallback}`;

export function toBrand(kit: BrandKit): Brand {
  return {
    palette: kit.palette,
    font: family(kit.font, "'Helvetica Neue', Arial, sans-serif"),
    mono: family(kit.mono, "Menlo, monospace"),
    radius: kit.radius,
  };
}

const BrandContext = createContext<Brand>(toBrand(DEFAULT_BRAND_KIT));

/**
 * The italic serif of the headline captions' accent words (V11-02g): bundled
 * from npm (OFL) wherever scenes are drawn, so every machine draws the same.
 */
export const ACCENT_SERIF = "Instrument Serif";
export const ACCENT_SERIF_CSS = `"${ACCENT_SERIF}", Georgia, serif`;

/**
 * The same face upright, for the quiet words of a thumbnail (V12-100). A name
 * of its own: without the italic, the scenes would take this one instead.
 */
export const UPRIGHT_SERIF = "Instrument Serif Upright";
export const UPRIGHT_SERIF_CSS = `"${UPRIGHT_SERIF}", Georgia, serif`;

/** Every scene reads colours and fonts from here, never from literals (TRD §4.4). */
export function BrandProvider({
  kit,
  children,
}: {
  kit: BrandKit;
  children: ReactNode;
}) {
  return (
    <BrandContext.Provider value={toBrand(kit)}>
      {children}
    </BrandContext.Provider>
  );
}

export const useBrand = (): Brand => useContext(BrandContext);

/** A brand colour at a given opacity (shadows, overlays), without a colour literal. */
export const fade = (colour: string, percent: number): string =>
  `color-mix(in srgb, ${colour} ${percent}%, transparent)`;
