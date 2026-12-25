import { createContext, useContext, type ReactNode } from "react";

// V11-02e: with a presenter on screen for the whole video, the scenes are
// drawn in the area above it and the captions sit between the two.

/** The presenter's height, standing on the bottom edge. */
export const PRESENTER_HEIGHT = 660;
/** The captions' bottom edge, from the frame's bottom, with a presenter. */
export const PRESENTER_CAPTION_BOTTOM = 640;
/**
 * V12-28: the window the scenes of a look play in, in px of the frame. `from`:
 * the first line of the scene in it, under the edge that apps cover.
 */
export const PRESENTER_WINDOW = {
  left: 140,
  top: 200,
  width: 800,
  height: 930,
  from: 225,
} as const;
/** Room for two caption lines above that. */
const CAPTION_BAND = 260;
const TOP = 220;

/** A scene's content box without a presenter (Stage's padding: 260 top, 520 bottom, 90 sides). */
export const FULL_BOX = { width: 900, height: 1140 } as const;

export interface Layout {
  /** The scene's content box is scaled by this to fit (1: the whole frame). */
  scale: number;
  /** Padding around the scaled box, in px: top and bottom. */
  top: number;
  bottom: number;
}

export const FULL_LAYOUT: Layout = { scale: 1, top: 260, bottom: 520 };

/** The headline captions' band at the top (V11-02g): label and up to three lines. */
const HEADLINE_TOP = 260 + 300;

/**
 * Where the scenes go. A presenter (V11-02e) takes the bottom, with the
 * bottom captions just above it; headline captions (V11-02g) take the top
 * band instead. The scene's usual content box is scaled into what is left.
 */
export function layoutFor({
  presenter,
  headline,
}: {
  presenter: boolean;
  headline: boolean;
}): Layout {
  if (!presenter && !headline) return FULL_LAYOUT;
  const top = headline ? HEADLINE_TOP : TOP;
  const bottom = presenter
    ? headline
      ? PRESENTER_HEIGHT + 20
      : PRESENTER_CAPTION_BOTTOM + CAPTION_BAND
    : 420;
  return {
    scale: Math.min(1, (1920 - top - bottom) / FULL_BOX.height),
    top,
    bottom,
  };
}

/** With a presenter and bottom captions. */
export const PRESENTER_LAYOUT: Layout = layoutFor({
  presenter: true,
  headline: false,
});

const LayoutContext = createContext<Layout>(FULL_LAYOUT);

export function LayoutProvider({
  presenter,
  headline = false,
  children,
}: {
  presenter: boolean;
  headline?: boolean;
  children: ReactNode;
}) {
  return (
    <LayoutContext.Provider value={layoutFor({ presenter, headline })}>
      {children}
    </LayoutContext.Provider>
  );
}

export const useLayout = (): Layout => useContext(LayoutContext);
